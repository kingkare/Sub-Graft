import { createHandler } from './handler.mjs';
import { parseAcceptLanguage, translateServerText } from './i18n.mjs';
import { publicationOptions } from './publications.mjs';
import { createOptimisticSqlDb, isNeonPostgresUrl, openLibsqlDatabase, openNeonHttpDatabase } from './storage/http-sql.mjs';
import { createObjectStorage } from './storage/objects.mjs';
import { resolvePublicDns, upstreamUrl } from './upstream-policy.mjs';

const initializedD1 = new WeakMap();
const handlerCache = new WeakMap();
const utilitiesByLoader = new WeakMap();
const EXTERNAL_DB_CACHE_KEY = Object.freeze({});

async function ensureD1Schema(database, schemaStatements = []) {
  if (!Array.isArray(schemaStatements) || !schemaStatements.length) return;
  let pending = initializedD1.get(database);
  if (!pending) {
    pending = Promise.resolve()
      .then(() => database.batch(schemaStatements.map((sql) => database.prepare(sql))))
      .catch((error) => {
        initializedD1.delete(database);
        throw error;
      });
    initializedD1.set(database, pending);
  }
  await pending;
}

function openD1(database, schemaStatements = []) {
  const prepare = (sql, params = []) => (params.length ? database.prepare(sql).bind(...params) : database.prepare(sql));
  const runBatch = async (queries) => {
    const results = await database.batch(queries.map(([sql, params = []]) => prepare(sql, params)));
    return results.map((entry) => entry?.results || []);
  };
  return createOptimisticSqlDb({
    ensureReady: () => ensureD1Schema(database, schemaStatements),
    execute: async (sql, params = []) => (await prepare(sql, params).all()).results,
    executeBatch: runBatch,
    executeReadBatch: runBatch,
    notReadyMessage: 'D1 发布数据库尚未初始化',
  });
}

function createD1Objects(database, remote, schemaStatements = []) {
  const ensureReady = () => ensureD1Schema(database, schemaStatements);
  const chunkSize = 256 * 1024;
  return {
    canWriteInTransaction(binding, totalBytes = 0) {
      return binding.type === 'd1' && totalBytes <= 1536 * 1024;
    },
    async writeInTransaction(tx, binding, key, payload) {
      if (binding.type !== 'd1') throw Error('对象存储不支持事务内写入');
      for (let offset = 0, part = 0; offset < payload.length; offset += chunkSize, part++) {
        await tx.all(
          'INSERT INTO subgraft_blob (object_key, part, payload) VALUES (?, ?, ?)',
          key,
          part,
          payload.slice(offset, offset + chunkSize),
        );
      }
    },
    readQuery(binding, key) {
      if (binding.type !== 'd1') return null;
      return ['SELECT payload FROM subgraft_blob WHERE object_key = ? ORDER BY part', [key]];
    },
    async put(binding, key, payload) {
      if (binding.type !== 'd1') return remote.put(binding, key, payload);
      await ensureReady();
      // Keep the encrypted chunks and the publication index below D1's per-row limit.
      const queries = [];
      for (let offset = 0; offset < payload.length; offset += chunkSize) {
        queries.push(database.prepare('INSERT INTO subgraft_blob (object_key, part, payload) VALUES (?, ?, ?)')
          .bind(key, queries.length, payload.slice(offset, offset + chunkSize)));
      }
      await database.batch(queries);
    },
    async get(binding, key) {
      if (binding.type !== 'd1') return remote.get(binding, key);
      await ensureReady();
      const { results } = await database.prepare('SELECT payload FROM subgraft_blob WHERE object_key = ? ORDER BY part').bind(key).all();
      if (!results.length) throw Error('D1 发布对象不存在');
      return results.map(({ payload }) => payload).join('');
    },
    async remove(binding, key) {
      if (binding.type !== 'd1') return remote.remove(binding, key);
      await ensureReady();
      await database.prepare('DELETE FROM subgraft_blob WHERE object_key = ?').bind(key).run();
    },
    async removeBatch(keys) {
      if (!keys.length) return;
      await ensureReady();
      for (let i = 0; i < keys.length; i += 50) {
        const chunk = keys.slice(i, i + 50);
        const placeholders = chunk.map(() => '?').join(', ');
        await database.prepare(`DELETE FROM subgraft_blob WHERE object_key IN (${placeholders})`).bind(...chunk).run();
      }
    },
  };
}

async function requestUpstream(value, options = {}) {
  const { method = 'GET', headers, body, redirectLimit = 2, maxBytes = 1024 * 1024, policy } = options;
  const signal = options.signal || AbortSignal.timeout(15000);
  const effectivePolicy = {
    publicMode: policy?.publicMode ?? true,
    allowHosts: policy?.allowHosts || [],
    ignoreFragment: Boolean(policy?.ignoreFragment),
  };
  const { url, hostname, trusted } = upstreamUrl(value, effectivePolicy);
  if (!trusted) await resolvePublicDns(hostname, signal);
  const requestHeaders = new Headers(headers);
  const response = await fetch(url, { method, headers: requestHeaders, body, redirect: 'manual', signal, cache: 'no-store' });
  const location = response.headers.get('location');
  if ([301, 302, 303, 307, 308].includes(response.status) && location) {
    await response.body?.cancel();
    if (!redirectLimit || body || requestHeaders.has('authorization')) throw Error('上游重定向不受支持');
    let nextUrl;
    try {
      nextUrl = new URL(location, url);
    } catch {
      throw Error('上游重定向地址无效');
    }
    nextUrl.hash = '';
    return requestUpstream(nextUrl, { ...options, signal, redirectLimit: redirectLimit - 1 });
  }
  if (method !== 'HEAD' && Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw Error('上游响应超过大小限制');
  }
  const chunks = [];
  let bytes = 0;
  if (response.body) {
    let exceeded = false;
    if (typeof response.body.getReader === 'function') {
      const reader = response.body.getReader();
      try {
        while (true) {
          const { done, value: chunk } = await reader.read();
          if (done) break;
          bytes += chunk.byteLength;
          if (bytes > maxBytes) {
            exceeded = true;
            await reader.cancel().catch(() => {});
            break;
          }
          chunks.push(chunk);
        }
      } finally {
        reader.releaseLock();
      }
    } else {
      for await (const chunk of response.body) {
        bytes += chunk.byteLength;
        if (bytes > maxBytes) {
          exceeded = true;
          break;
        }
        chunks.push(chunk);
      }
      if (exceeded) await response.body?.cancel?.().catch(() => {});
    }
    if (exceeded) throw Error('上游响应超过大小限制');
  }
  return { status: response.status, headers: Object.fromEntries(response.headers), text: Buffer.concat(chunks).toString('utf8') };
}

function resolveWorkerDatabase(env, runtimeOptions) {
  const {
    schemaStatements = [],
    mainSchemaStatements,
    openPostgresDatabase,
  } = runtimeOptions;
  const mainStatements = Array.isArray(mainSchemaStatements) && mainSchemaStatements.length
    ? mainSchemaStatements
    : schemaStatements.filter((sql) => !/\bsubgraft_blob\b/i.test(sql));
  const hyperdriveUrl = typeof env?.HYPERDRIVE?.connectionString === 'string'
    ? env.HYPERDRIVE.connectionString.trim()
    : '';
  const databaseUrl = (
    env?.SUBGRAFT_DATABASE_URL ||
    env?.POSTGRES_URL ||
    env?.DATABASE_URL ||
    env?.TURSO_DATABASE_URL ||
    hyperdriveUrl ||
    ''
  ).trim();
  const authToken = (env?.SUBGRAFT_DATABASE_AUTH_TOKEN || env?.TURSO_AUTH_TOKEN || '').trim();
  const explicit = String(env?.SUBGRAFT_DB_DRIVER || '').trim().toLowerCase();
  const hasD1 = Boolean(env?.DB);

  let driver = explicit;
  if (!driver) {
    if (databaseUrl) {
      if (/^(?:libsql|https?):\/\//i.test(databaseUrl)) driver = 'libsql';
      else if (/^(?:postgres|postgresql):\/\//i.test(databaseUrl)) driver = 'postgres';
      else throw Error('INVALID_DATABASE_URL');
    } else if (hasD1) {
      driver = 'd1';
    } else {
      throw Error('MISSING_DB_CONFIG');
    }
  }

  if (!['d1', 'libsql', 'postgres'].includes(driver)) {
    throw Error('INVALID_WORKER_DB_DRIVER');
  }

  if (driver === 'd1') {
    if (!hasD1) throw Error('MISSING_D1_BINDING');
    return {
      driver: 'd1',
      cacheKey: env.DB,
      openDatabase: () => openD1(env.DB, schemaStatements),
    };
  }

  if (driver === 'libsql') {
    if (!databaseUrl || !/^(?:libsql|https?):\/\//i.test(databaseUrl)) {
      throw Error('MISSING_LIBSQL_URL');
    }
    return {
      driver: 'libsql',
      cacheKey: EXTERNAL_DB_CACHE_KEY,
      openDatabase: () => openLibsqlDatabase({
        databaseUrl,
        authToken,
        schemaStatements: mainStatements,
      }),
    };
  }

  if (!databaseUrl || !/^(?:postgres|postgresql):\/\//i.test(databaseUrl)) {
    throw Error('MISSING_POSTGRES_URL');
  }
  if (isNeonPostgresUrl(databaseUrl) && databaseUrl !== hyperdriveUrl) {
    return {
      driver: 'postgres',
      cacheKey: EXTERNAL_DB_CACHE_KEY,
      openDatabase: () => openNeonHttpDatabase({
        databaseUrl,
        schemaStatements: mainStatements,
      }),
    };
  }
  if (typeof openPostgresDatabase !== 'function') {
    throw Error('POSTGRES_DRIVER_UNAVAILABLE');
  }
  return {
    driver: 'postgres',
    cacheKey: env?.HYPERDRIVE || EXTERNAL_DB_CACHE_KEY,
    openDatabase: () => openPostgresDatabase({
      databaseUrl,
      schemaStatements: mainStatements,
      stateless: true,
    }),
  };
}

function workerConfigFingerprint(env, runtimeOptions, driver) {
  const envEntries = Object.entries(env || {})
    .filter(([, value]) => value !== undefined && (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'))
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([
    driver,
    envEntries,
    Boolean(env?.DB),
    Boolean(env?.ASSETS),
    typeof env?.HYPERDRIVE?.connectionString === 'string' ? env.HYPERDRIVE.connectionString : '',
    Boolean(runtimeOptions.allowPostgresStorage),
    Boolean(runtimeOptions.openPostgresDatabase),
    Array.isArray(runtimeOptions.schemaStatements) ? runtimeOptions.schemaStatements.length : 0,
    Array.isArray(runtimeOptions.mainSchemaStatements) ? runtimeOptions.mainSchemaStatements.length : 0,
  ]);
}

function createWorkerApiHandler(
  env,
  runtimeOptions = {},
) {
  const {
    initializeUtilities,
    createProtection,
    schemaStatements = [],
    allowPostgresStorage = false,
    createPostgresObjectRequest,
    openPostgresDatabase,
  } = runtimeOptions;
  const resolvedDb = resolveWorkerDatabase(env, runtimeOptions);
  const fingerprint = workerConfigFingerprint(env, runtimeOptions, resolvedDb.driver);
  let byConfig = handlerCache.get(resolvedDb.cacheKey);
  const cached = byConfig?.get(fingerprint);
  if (
    cached &&
    cached.initializeUtilities === initializeUtilities &&
    cached.createProtection === createProtection &&
    cached.createPostgresObjectRequest === createPostgresObjectRequest &&
    cached.openPostgresDatabase === openPostgresDatabase
  ) {
    return cached.handler;
  }
  const options = publicationOptions(env || {}, {
    createProtection,
    allowPostgresStorage,
    driver: resolvedDb.driver,
    openDatabase: resolvedDb.openDatabase,
  });
  options.loadUtilities = () => {
    if (typeof initializeUtilities !== 'function') return initializeUtilities;
    let promise = utilitiesByLoader.get(initializeUtilities);
    if (!promise) {
      promise = Promise.resolve()
        .then(() => initializeUtilities())
        .catch((error) => {
          utilitiesByLoader.delete(initializeUtilities);
          throw error;
        });
      utilitiesByLoader.set(initializeUtilities, promise);
    }
    return promise;
  };
  options.request = requestUpstream;
  options.resolvePublicAddress = resolvePublicDns;
  options.leasePollInterval = 1000;
  options.runtimeMode = env?.ASSETS ? 'full' : 'backend';
  if (allowPostgresStorage && typeof createPostgresObjectRequest === 'function') {
    options.postgresRequest = createPostgresObjectRequest({ ...options, stateless: true });
  }
  const remoteObjects = createObjectStorage(options);
  if (resolvedDb.driver === 'd1') {
    options.embeddedStorageType = 'd1';
    options.objectKeySuffix = (binding, bytes) => (binding.type === 'd1' ? ':' + bytes : '');
    options.objectBytes = (value) => {
      const match = value.match(/^subgraft\/[\w-]+\/(?:config|artifact)-[\w-]+:(\d+)$/);
      if (match) return Number(match[1]);
    };
    options.cleanupBatchSize = 40;
    options.cleanupMaxJobs = 120;
    options.cleanupMaxRemoteJobs = 24;
    options.cleanupTimeBudgetMs = 15000;
    if (options.defaultStorage.type === 'default') options.defaultStorage = { type: 'd1', defaultStorage: true };
    options.objects = createD1Objects(env.DB, remoteObjects, schemaStatements);
  } else {
    options.cleanupBatchSize = 24;
    options.cleanupMaxJobs = 24;
    options.cleanupMaxRemoteJobs = 24;
    options.cleanupTimeBudgetMs = 15000;
    options.objects = remoteObjects;
  }
  const handler = createHandler(options);
  if (!byConfig) {
    byConfig = new Map();
    handlerCache.set(resolvedDb.cacheKey, byConfig);
  }
  if (byConfig.size >= 8) byConfig.clear();
  byConfig.set(fingerprint, {
    initializeUtilities,
    createProtection,
    createPostgresObjectRequest,
    openPostgresDatabase,
    handler,
  });
  return handler;
}

function workerConfigErrorMessage(error) {
  if (error?.message === 'MISSING_DB_CONFIG') {
    return 'Workers 后端缺少数据库配置：请绑定 D1（DB）或配置 SUBGRAFT_DATABASE_URL（Turso libSQL / PostgreSQL）';
  }
  if (error?.message === 'MISSING_D1_BINDING') return 'Workers 后端缺少 D1 数据库绑定 DB';
  if (error?.message === 'INVALID_WORKER_DB_DRIVER') return 'Workers 后端的 SUBGRAFT_DB_DRIVER 须为 d1、libsql 或 postgres';
  if (error?.message === 'MISSING_LIBSQL_URL') return 'Workers 后端缺少有效的 libSQL 连接地址（SUBGRAFT_DATABASE_URL 或 TURSO_DATABASE_URL）';
  if (error?.message === 'MISSING_POSTGRES_URL') return 'Workers 后端缺少有效的 PostgreSQL 连接地址（SUBGRAFT_DATABASE_URL 或 HYPERDRIVE 绑定）';
  if (error?.message === 'POSTGRES_DRIVER_UNAVAILABLE') {
    return '精简版 Workers 后端不含 PostgreSQL TCP 驱动，请改用 D1、Turso (libSQL)、Neon PostgreSQL 或全栈版 Workers';
  }
  if (error?.message === 'INVALID_DATABASE_URL') return 'Workers 后端的数据库连接地址协议无效，仅支持 libsql://、https:// 或 postgresql://';
  if (error?.message?.includes('SUBGRAFT_STORAGE_KEY')) return 'Workers 后端缺少存储密钥 SUBGRAFT_STORAGE_KEY';
  return 'Workers 后端配置无效，请检查环境变量和数据库绑定';
}

function parseAllowedOriginsSafe(raw) {
  const list = [];
  for (const item of String(raw || '').split(',')) {
    const value = item.trim();
    if (!value) continue;
    if (value === '*') {
      list.push('*');
      continue;
    }
    try {
      const parsed = new URL(value);
      if (['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password) {
        list.push(parsed.origin);
      }
    } catch {}
  }
  return list;
}

function errorCorsHeaders(request, env) {
  const origin = request.headers.get('origin');
  if (!origin) return {};
  const allowed = parseAllowedOriginsSafe(env?.SUBGRAFT_ALLOWED_ORIGINS);
  const allowAny = allowed.includes('*');
  if (!allowAny && !allowed.includes(origin)) return {};
  return {
    'Access-Control-Allow-Origin': allowAny ? '*' : origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept-Language, X-SubGraft-Management, X-SubGraft-Browser',
    ...(request.method === 'OPTIONS' && { 'Access-Control-Max-Age': '600' }),
    ...(!allowAny && { Vary: 'Origin' }),
  };
}

export async function handleWorkerApiRequest(request, env, runtimeOptions) {
  const url = new URL(request.url);
  const locale = parseAcceptLanguage(request.headers.get('accept-language'));
  let handler;
  try {
    handler = createWorkerApiHandler(env, runtimeOptions);
  } catch (error) {
    const corsHeaders = errorCorsHeaders(request, env);
    if (request.method === 'OPTIONS' && corsHeaders['Access-Control-Allow-Origin']) {
      return new Response(null, {
        status: 204,
        headers: { 'Cache-Control': 'no-store', ...corsHeaders },
      });
    }
    return Response.json({ error: translateServerText(workerConfigErrorMessage(error), locale) }, {
      status: 503,
      headers: { 'Cache-Control': 'no-store', ...corsHeaders },
    });
  }
  const req = {
    url: url.pathname + url.search,
    method: request.method,
    headers: { ...Object.fromEntries(request.headers), host: url.host },
    socket: { encrypted: url.protocol === 'https:', remoteAddress: request.headers.get('CF-Connecting-IP') },
    async *[Symbol.asyncIterator]() {
      if (!request.body) return;
      if (typeof request.body.getReader === 'function') {
        const reader = request.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            yield value;
          }
        } finally {
          reader.releaseLock();
        }
      } else {
        yield* request.body;
      }
    },
  };
  const headers = new Headers();
  let status;
  let response;
  try {
    await handler(req, {
      setHeader(name, value) { headers.set(name, value); },
      writeHead(code, values = {}) {
        status = code;
        for (const [name, value] of Object.entries(values)) headers.set(name, value);
      },
      end(body) { response = new Response(request.method === 'HEAD' ? null : body, { status, headers }); },
    });
  } catch {
    const corsHeaders = errorCorsHeaders(request, env);
    return Response.json({ error: translateServerText('服务暂不可用', locale) }, {
      status: 500,
      headers: { 'Cache-Control': 'no-store', ...corsHeaders },
    });
  }
  if (!response) {
    const corsHeaders = errorCorsHeaders(request, env);
    return Response.json({ error: translateServerText('服务暂不可用', locale) }, {
      status: 500,
      headers: { 'Cache-Control': 'no-store', ...corsHeaders },
    });
  }
  return response;
}

export async function handleWorkerScheduled(env, runtimeOptions) {
  await createWorkerApiHandler(env, runtimeOptions).cleanup();
}

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { CLIENTS, embedsSubscriptionNodes } from '../shared/model/clients.js';
import { validatePublishedArtifact } from '../shared/compiler/validate.js';
import { protectionRequested } from './protection-options.mjs';
import { createObjectStorage, normalizeBinding, openVault, storageMode } from './storage/objects.mjs';
import { compilePublished, mapSources, normalizeSources, parseUpstream, parseUpstreamAll, parseUserinfo, userinfoHeader } from './subscriptions.mjs';
import { createSourceSnapshots } from './storage/source-snapshots.mjs';

const day = 86400000;
const token = () => randomBytes(24).toString('base64url');
export const validToken = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{32}$/.test(value);
const digest = (value) => createHash('sha256').update(value).digest('hex');

export function serviceError(status, message) {
  return Object.assign(new Error(message), { status });
}

function integer(env, key, defaultValue, min = 1) {
  const raw = env[key];
  if (raw === undefined || raw === null) return defaultValue;
  const text = typeof raw === 'string' ? raw.trim() : raw;
  if (text === '') return defaultValue;
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < min) throw Error(key + ' 设置无效');
  return value;
}

function parseAllowedOrigins(raw) {
  const list = [];
  for (const item of String(raw || '').split(',')) {
    const value = item.trim();
    if (!value) continue;
    if (value === '*') {
      list.push('*');
      continue;
    }
    let parsed;
    try { parsed = new URL(value); } catch {}
    if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
      throw Error('SUBGRAFT_ALLOWED_ORIGINS 包含无效的源地址');
    }
    list.push(parsed.origin);
  }
  return [...new Set(list)];
}

function normalizePlatformOrigin(value) {
  const trimmed = String(value || '').trim().replace(/\/$/, '');
  if (!trimmed) return '';
  return /^https?:\/\//i.test(trimmed) ? trimmed : 'https://' + trimmed;
}

function detectDatabaseDriver(databaseUrl) {
  if (!databaseUrl) return '';
  if (/^(?:libsql|https?):\/\//i.test(databaseUrl)) return 'libsql';
  if (/^(?:postgres|postgresql):\/\//i.test(databaseUrl)) return 'postgres';
  return '';
}

export function publicationOptions(env = process.env, { openDatabase, driver: forcedDriver, createProtection, allowPostgresStorage } = {}) {
  const isCloudRuntime = Boolean(openDatabase) || Boolean(forcedDriver) || env.VERCEL === '1';
  const publicMode = env.SUBGRAFT_PUBLIC === '0'
    ? false
    : isCloudRuntime || env.SUBGRAFT_PUBLIC === '1';
  const hyperdriveUrl = typeof env.HYPERDRIVE?.connectionString === 'string' ? env.HYPERDRIVE.connectionString.trim() : '';
  const databaseUrl = (
    env.SUBGRAFT_DATABASE_URL ||
    env.POSTGRES_URL ||
    env.DATABASE_URL ||
    env.TURSO_DATABASE_URL ||
    hyperdriveUrl ||
    ''
  ).trim();
  const databaseAuthToken = (env.SUBGRAFT_DATABASE_AUTH_TOKEN || env.TURSO_AUTH_TOKEN || '').trim();
  const requestedDriver = String(env.SUBGRAFT_DB_DRIVER || '').trim().toLowerCase();
  const driver = forcedDriver || (openDatabase ? 'd1' : requestedDriver || detectDatabaseDriver(databaseUrl) || (databaseUrl ? 'postgres' : 'sqlite'));
  if (env.VERCEL === '1' && !['postgres', 'libsql'].includes(driver)) throw Error('Vercel 需要配置 PostgreSQL 或 libSQL 主库');
  if (!forcedDriver && !openDatabase && !['sqlite', 'postgres', 'libsql'].includes(driver)) {
    throw Error('SUBGRAFT_DB_DRIVER 须为 sqlite、postgres 或 libsql');
  }
  const rawPublicUrl = (env.SUBGRAFT_PUBLIC_URL || '').trim()
    || normalizePlatformOrigin(env.VERCEL_PROJECT_PRODUCTION_URL)
    || normalizePlatformOrigin(env.VERCEL_URL)
    || normalizePlatformOrigin(env.RAILWAY_PUBLIC_DOMAIN);
  let publicUrl = '';
  if (rawPublicUrl) {
    const url = new URL(rawPublicUrl);
    if (url.origin !== rawPublicUrl.replace(/\/$/, '') ||
      (url.protocol !== 'https:' && (publicMode || isCloudRuntime || url.protocol !== 'http:'))) throw Error('公开站点地址无效');
    publicUrl = url.origin;
  }
  if ((publicMode || isCloudRuntime) && !env.SUBGRAFT_STORAGE_KEY?.trim()) {
    throw Error('公共模式或云端部署需要配置存储密钥 SUBGRAFT_STORAGE_KEY');
  }
  if (publicMode && !isCloudRuntime && !publicUrl) {
    throw Error('公共模式需要配置公开站点地址和存储密钥');
  }
  const postgresStorageEnabled = allowPostgresStorage ?? env.SUBGRAFT_ALLOW_POSTGRES_STORAGE !== '0';
  const trustProxy = env.SUBGRAFT_TRUST_PROXY === '1' || env.VERCEL === '1';
  const options = {
    publicMode, trustProxy, driver, publicUrl, openDatabase,
    sqlitePath: path.resolve(env.SUBGRAFT_SQLITE_PATH || '.runtime/subgraft.sqlite'),
    databaseUrl, databaseAuthToken, key: env.SUBGRAFT_STORAGE_KEY,
    allowedOrigins: parseAllowedOrigins(env.SUBGRAFT_ALLOWED_ORIGINS),
    policy: {
      publicMode: publicMode || isCloudRuntime,
      allowHosts: (env.SUBGRAFT_TRUSTED_UPSTREAM_HOSTS || '').split(',').map((value) => value.trim()).filter(Boolean),
    },
    allowUserStorage: env.SUBGRAFT_ALLOW_USER_STORAGE !== '0',
    allowPostgresStorage: postgresStorageEnabled,
    postgresStorageHosts: (env.SUBGRAFT_POSTGRES_STORAGE_HOSTS || '').split(',').map((value) => value.trim().toLowerCase()).filter(Boolean),
    refreshMs: integer(env, 'SUBGRAFT_REFRESH_SECONDS', publicMode ? 60 : 0, publicMode ? 15 : 0) * 1000,
    unusedMs: integer(env, 'SUBGRAFT_UNUSED_DAYS', publicMode ? 30 : 0, 0) * day,
    unbuiltMs: integer(env, 'SUBGRAFT_NEVER_PULLED_DAYS', publicMode ? 7 : 0, 0) * day,
    maxSources: integer(env, 'SUBGRAFT_MAX_SOURCES', 8),
    maxConfigBytes: integer(env, 'SUBGRAFT_MAX_CONFIG_BYTES', 512 * 1024),
    maxArtifactBytes: integer(env, 'SUBGRAFT_MAX_ARTIFACT_BYTES', 1024 * 1024),
    maxDbBytes: integer(env, 'SUBGRAFT_MAX_DB_BYTES', 128 * 1024 * 1024),
    maxPublications: integer(env, 'SUBGRAFT_MAX_PUBLICATIONS', publicMode ? 500 : 1000),
    maxPerOwner: integer(env, 'SUBGRAFT_MAX_PER_BROWSER', publicMode ? Object.keys(CLIENTS).length : 100),
    upstreamBytes: integer(env, 'SUBGRAFT_MAX_UPSTREAM_BYTES', 1024 * 1024),
    upstreamTimeout: integer(env, 'SUBGRAFT_UPSTREAM_TIMEOUT_MS', 15000),
    concurrency: integer(env, 'SUBGRAFT_UPSTREAM_CONCURRENCY', 3),
    cronSecret: env.CRON_SECRET,
    githubToken: (env.GITHUB_TOKEN || '').trim(),
  };
  const defaultMode = env.SUBGRAFT_DEFAULT_STORAGE || 'database';
  if (!['database', 's3'].includes(defaultMode)) throw Error('SUBGRAFT_DEFAULT_STORAGE 须为 database 或 s3');
  if (env.SUBGRAFT_S3_ENDPOINT || defaultMode === 's3') {
    options.environmentStorage = normalizeBinding({
      mode: 's3', endpoint: env.SUBGRAFT_S3_ENDPOINT, bucket: env.SUBGRAFT_S3_BUCKET,
      region: env.SUBGRAFT_S3_REGION, accessKeyId: env.SUBGRAFT_S3_ACCESS_KEY, secretAccessKey: env.SUBGRAFT_S3_SECRET_KEY,
    }, { ...options, allowUserStorage: true });
  }
  options.defaultStorage = { type: 'default' };
  if (defaultMode === 's3') {
    options.defaultStorage = { ...options.environmentStorage, defaultStorage: true };
  } else if (env.SUBGRAFT_DEFAULT_DATABASE_URL?.trim()) {
    const defaultDatabaseUrl = env.SUBGRAFT_DEFAULT_DATABASE_URL.trim();
    let url;
    try { url = new URL(defaultDatabaseUrl); } catch {}
    if (!url || !['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname ||
        !/^\/[^/]+$/.test(url.pathname) || url.hash) {
      throw Error('SUBGRAFT_DEFAULT_DATABASE_URL 须为包含数据库名的 PostgreSQL 连接地址');
    }
    if (!options.allowPostgresStorage) throw Error('此后端未启用 PostgreSQL 存储');
    options.defaultStorage = { type: 'postgres', databaseUrl: defaultDatabaseUrl, defaultStorage: true };
  }
  if (protectionRequested(env)) {
    if (typeof createProtection !== 'function') throw Error('已启用部署防护，但缺少私有防护模块');
    options.protection = createProtection(options, env);
  }
  return options;
}

function expired(row, options, now) {
  const lastUsed = Number(row.last_used);
  if (lastUsed > 0) return options.unusedMs > 0 && lastUsed <= now - options.unusedMs;
  return options.unbuiltMs > 0 && Number(row.created) <= now - options.unbuiltMs;
}

export function secretsEqual(a, b) {
  return Boolean(a && b) && timingSafeEqual(Buffer.from(digest(a)), Buffer.from(digest(b)));
}

export function createPublications(options, compileRequest) {
  const { protection } = options;
  const objects = options.objects || createObjectStorage(options);
  let resources;
  const open = () => (resources ??= (async () => {
    const vault = await openVault(options);
    const db = await options.openDatabase(options);
    try {
      await protection?.initialize?.(db);
    } catch (error) {
      await db.close();
      throw error;
    }
    return { vault, db };
  })().catch((error) => { resources = undefined; throw error; }));
  const active = new Map();
  const storedBytes = (value) => options.objectBytes?.(value) ?? Buffer.byteLength(value);

  const chargeApi = (ip, create) => protection?.chargeApi?.(open, ip, create);
  const verifyChallenge = (data, browser) => protection?.verifyChallenge?.(data, browser);

  async function verifyBrowser(data, ip, browser) {
    await chargeApi(ip);
    return { ok: true, verification: await verifyChallenge(data, browser) };
  }

  function normalizePublishedArtifact(client, rawArtifact, sourcesList) {
    if (rawArtifact === undefined || rawArtifact === null) return null;
    if (typeof rawArtifact !== "object" || Array.isArray(rawArtifact) || typeof rawArtifact.text !== "string") {
      throw serviceError(400, "发布的配置产物格式无效");
    }
    if (Buffer.byteLength(rawArtifact.text) > options.maxArtifactBytes) {
      throw serviceError(413, "配置产物超过大小限制");
    }
    let validated;
    try {
      validated = validatePublishedArtifact(client, rawArtifact.text, options.policy);
    } catch (error) {
      throw serviceError(400, error.message);
    }
    if (Buffer.byteLength(validated.text) > options.maxArtifactBytes) {
      throw serviceError(413, "配置产物超过大小限制");
    }
    const info = rawArtifact.info && typeof rawArtifact.info === "object"
      ? parseUserinfo(userinfoHeader(rawArtifact.info))
      : null;
    const validIds = new Set((sourcesList || []).map(({ id }) => id));
    const sourceStats = [];
    if (Array.isArray(rawArtifact.sourceStats)) {
      const seen = new Set();
      for (const entry of rawArtifact.sourceStats) {
        if (!entry || typeof entry !== "object" || !validIds.has(entry.id) || seen.has(entry.id)) continue;
        seen.add(entry.id);
        const statInfo = entry.info && typeof entry.info === "object"
          ? parseUserinfo(userinfoHeader(entry.info))
          : null;
        const updatedAt = Number.isFinite(Date.parse(entry.updatedAt))
          ? new Date(entry.updatedAt).toISOString()
          : undefined;
        const nodeCount = Number.isSafeInteger(entry.nodeCount) && entry.nodeCount >= 0
          ? entry.nodeCount
          : undefined;
        sourceStats.push({
          id: entry.id,
          info: statInfo,
          ...(updatedAt && { updatedAt }),
          ...(nodeCount !== undefined && { nodeCount }),
        });
      }
    }
    return {
      text: validated.text,
      extension: validated.extension,
      info,
      sourceStats,
    };
  }

  function buildValidatedArtifact(client, result) {
    if (result.errors?.length || !result.text) {
      throw serviceError(400, result.errors?.length ? result.errors.join('；') : '配置生成失败');
    }
    const rawText = result.extension === 'json' ? JSON.stringify(result.config, null, 2) + '\n' : result.text;
    if (Buffer.byteLength(rawText) > options.maxArtifactBytes) {
      throw serviceError(413, '配置产物超过大小限制');
    }
    let validated;
    try {
      validated = validatePublishedArtifact(client, rawText, options.policy);
    } catch (error) {
      throw serviceError(400, error.message);
    }
    if (Buffer.byteLength(validated.text) > options.maxArtifactBytes) {
      throw serviceError(413, '配置产物超过大小限制');
    }
    return {
      text: validated.text,
      extension: validated.extension,
      info: result.info ?? null,
      ...(result.updateInterval !== undefined && { updateInterval: result.updateInterval }),
      sourceStats: result.sourceStats || [],
    };
  }

  function validate(data, sourceOptions) {
    if (!Object.hasOwn(CLIENTS, data.client) || !data.config || typeof data.config !== 'object' || Array.isArray(data.config)) throw Error('缺少有效的客户端配置');
    if ((data.config.nodes?.length || 0) > 4000 || !Array.isArray(data.config.groups) || !Array.isArray(data.config.rules)) throw Error('客户端配置结构无效或节点过多');
    const input = { client: data.client, sources: normalizeSources(data.sources || [], options, sourceOptions), config: data.config };
    if (Buffer.byteLength(JSON.stringify(input)) > options.maxConfigBytes) throw serviceError(413, '发布配置超过大小限制');
    return input;
  }

  const publicationMetaColumns = (alias = '') => {
    const p = alias ? alias + '.' : '';
    return `${p}id, ${p}workspace_id, ${p}read_digest, ${p}manage_digest, ${p}owner, ${p}client, ${p}version, ${p}created, ${p}last_used, ${p}built, ${p}built_version, ${p}lease_until, ${p}lease, ${p}binding, ${p}bytes, ${p}source_count, ` +
      `CASE WHEN substr(${p}config, 1, 9) = 'subgraft/' THEN ${p}config ELSE '' END AS config_key, ` +
      `CASE WHEN substr(${p}artifact, 1, 9) = 'subgraft/' THEN ${p}artifact ELSE '' END AS artifact_key, ` +
      `CASE WHEN ${p}artifact <> '' THEN 1 ELSE 0 END AS has_artifact`;
  };
  const pullColumns = 'id, workspace_id, read_digest, manage_digest, owner, client, version, created, last_used, built, built_version, lease_until, lease, binding, artifact, bytes, source_count, source_versions';
  const hasArtifact = (row) => Boolean(row && (row.artifact !== undefined ? row.artifact : Number(row.has_artifact)));

  async function batchRead(runner, queries) {
    if (!queries.length) return [];
    if (typeof runner.batchRead === 'function') return runner.batchRead(queries);
    const results = [];
    for (const [sql, params = []] of queries) results.push(await runner.all(sql, ...params));
    return results;
  }

  async function assertCapacity(tx, { change = 0, added = false, owner = '', removedIds = [], prefetched = null }) {
    const uniqueRemoved = removedIds.length ? [...new Set(removedIds)] : [];
    const exclude = uniqueRemoved.length ? `id NOT IN (${uniqueRemoved.map(() => '?').join(', ')})` : '';
    const usePrefetched = Boolean(prefetched && !exclude);
    let usage = usePrefetched ? prefetched.usage : undefined;
    let snapshots = usePrefetched ? prefetched.snapshots : undefined;
    let current = usePrefetched ? prefetched.ownerCount : undefined;
    const queries = [];
    let usageIdx = -1;
    let snapIdx = -1;
    let ownerIdx = -1;
    if (!usage) {
      usageIdx = queries.length;
      queries.push(
        exclude
          ? [`SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS bytes FROM subgraft_publication WHERE ${exclude}`, uniqueRemoved]
          : ['SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS bytes FROM subgraft_publication', []],
      );
    }
    if (change > 0 && !snapshots) {
      snapIdx = queries.length;
      queries.push(['SELECT COALESCE(SUM(bytes), 0) AS bytes FROM subgraft_source_snapshot', []]);
    }
    if (added && !current) {
      ownerIdx = queries.length;
      queries.push(
        exclude
          ? [`SELECT COUNT(*) AS count FROM subgraft_publication WHERE owner = ? AND ${exclude}`, [owner, ...uniqueRemoved]]
          : ['SELECT COUNT(*) AS count FROM subgraft_publication WHERE owner = ?', [owner]],
      );
    }
    if (queries.length) {
      const rows = await batchRead(tx, queries);
      if (usageIdx >= 0) usage = rows[usageIdx]?.[0];
      if (snapIdx >= 0) snapshots = rows[snapIdx]?.[0];
      if (ownerIdx >= 0) current = rows[ownerIdx]?.[0];
    }
    if (added && Number(usage.count) >= options.maxPublications) {
      throw serviceError(503, '发布存储容量已达上限');
    }
    if (change > 0) {
      if (Number(usage.bytes) + Number(snapshots.bytes) + change > options.maxDbBytes) {
        throw serviceError(503, '发布存储容量已达上限');
      }
    }
    if (added) {
      if (Number(current.count) >= options.maxPerOwner) throw serviceError(429, '当前浏览器的发布数量已达上限');
    }
  }

  const snapshots = createSourceSnapshots(options, protection?.chargeUpstream, assertCapacity);

  function snapshotReader(db, vault, mode) {
    const pendingByUrl = new Map();
    return (source) => {
      if (!pendingByUrl.has(source.url)) {
        pendingByUrl.set(source.url, snapshots.get(source, { db, vault, ...mode }));
      }
      return pendingByUrl.get(source.url);
    };
  }

  async function snapshotNodes(snapshot, client) {
    try {
      return await parseUpstream(snapshot.text, client, options.loadUtilities);
    } catch (error) {
      return { nodes: [], warnings: [], error: error.message };
    }
  }

  function publicationBinding(row, vault) {
    const saved = vault.read(row.binding, row.id);
    return saved.storage ? saved : { storage: saved };
  }

  async function payload(row, kind, vault, db) {
    if (kind !== 'config' && kind !== 'artifact') throw Error('无效负载类型');
    let value = row[kind];
    if (value === undefined) {
      if (kind === 'artifact' && row.has_artifact !== undefined && !Number(row.has_artifact)) return null;
      const database = db || (await open()).db;
      const [found] = await database.all(`SELECT ${kind} FROM subgraft_publication WHERE id = ?`, row.id);
      value = found?.[kind] ?? '';
      row[kind] = value;
    }
    if (!value) return null;
    const { storage: binding } = publicationBinding(row, vault);
    const stored = binding.type === 'default' ? value : await objects.get(binding, value);
    return vault.read(stored, row.id + ':' + kind);
  }

  async function stageBatch(binding, bindingBlob, id, items, db, vault, { verifyRead = false, allowTxWrite = false } = {}) {
    const entries = items.map(({ kind, value }) => {
      const stored = vault.seal(value, id + ':' + kind);
      if (binding.type === 'default') {
        return { inline: true, result: { value: stored, bytes: Buffer.byteLength(stored) } };
      }
      const suffix = options.objectKeySuffix?.(binding, stored.length) || '';
      const key = 'subgraft/' + id + '/' + kind + '-' + token() + suffix;
      return { inline: false, key, stored, result: { value: key, bytes: storedBytes(key), staged: true } };
    });
    const remote = entries.filter((entry) => !entry.inline);
    if (!remote.length) return entries.map((entry) => entry.result);
    const totalBytes = remote.reduce((sum, entry) => sum + entry.stored.length, 0);
    if (allowTxWrite && !verifyRead && objects.canWriteInTransaction?.(binding, totalBytes)) {
      return entries.map((entry) => (
        entry.inline
          ? entry.result
          : {
              value: entry.key,
              bytes: entry.result.bytes,
              staged: false,
              txBlob: { binding, key: entry.key, payload: entry.stored },
            }
      ));
    }
    await db.transaction(async (tx) => {
      const [cleanup] = await tx.all('SELECT COUNT(*) AS count FROM subgraft_cleanup');
      if (Number(cleanup.count) + remote.length > options.maxPublications * 8) throw serviceError(503, '存储清理队列已达上限');
      const due = Date.now() + 3600000;
      for (const entry of remote) await enqueue(tx, bindingBlob, entry.key, due);
    });
    const settled = await Promise.allSettled(
      remote.map((entry) => objects.put(binding, entry.key, entry.stored)),
    );
    let firstError = null;
    for (let i = 0; i < settled.length; i++) {
      if (settled[i].status === 'rejected') {
        firstError ??= settled[i].reason;
        await db.all('DELETE FROM subgraft_cleanup WHERE id = ?', remote[i].key).catch(() => {});
      }
    }
    if (firstError) throw firstError;
    if (verifyRead) {
      const reads = await Promise.all(remote.map((entry) => objects.get(binding, entry.key)));
      if (reads.some((value, idx) => value !== remote[idx].stored)) {
        throw Error('无法读回存储中的发布配置');
      }
    }
    return entries.map((entry) => entry.result);
  }

  async function stage(binding, bindingBlob, id, kind, value, db, vault, opts) {
    const [result] = await stageBatch(binding, bindingBlob, id, [{ kind, value }], db, vault, opts);
    return result;
  }

  async function verifyRemoval(binding, bindingBlob, id, db, vault) {
    const probe = await stage(binding, bindingBlob, id, 'config', { probe: true }, db, vault, { verifyRead: true });
    await objects.remove(binding, probe.value);
    await db.all('DELETE FROM subgraft_cleanup WHERE id = ?', probe.value);
  }

  async function testStorage(data, ip, browser) {
    await chargeApi(ip);
    const verification = await verifyChallenge(data, browser);
    const binding = normalizeBinding(data.storage, options);
    const { db, vault } = await open();
    if (binding.type === 'default') {
      const [row] = await db.all('SELECT id FROM subgraft_lock WHERE id = 1');
      if (!row) throw serviceError(503, '发布数据库尚未初始化');
    } else {
      const id = token();
      await verifyRemoval(binding, vault.seal(binding, id), id, db, vault);
    }
    return { ok: true, verification };
  }

  async function enqueue(tx, binding, key, due = Date.now()) {
    if (key.startsWith('subgraft/')) {
      await tx.all('INSERT INTO subgraft_cleanup (id, binding, object_key, due, attempts) VALUES (?, ?, ?, ?, 0) ON CONFLICT (id) DO UPDATE SET due = EXCLUDED.due',
        key, binding, key, due);
    }
  }

  async function removeRow(tx, row) {
    const configKey = row.config !== undefined ? row.config : (row.config_key || '');
    const artifactKey = row.artifact !== undefined ? row.artifact : (row.artifact_key || '');
    await enqueue(tx, row.binding, configKey);
    await enqueue(tx, row.binding, artifactKey);
    await tx.all('DELETE FROM subgraft_publication WHERE id = ?', row.id);
  }

  async function findWorkspace(db, managementDigest) {
    return (await db.all('SELECT * FROM subgraft_workspace WHERE manage_digest = ?', managementDigest))[0];
  }

  async function workspacePublications(db, workspace) {
    return db.all(`SELECT ${publicationMetaColumns()} FROM subgraft_publication WHERE workspace_id = ? ORDER BY created, client`, workspace.id);
  }

  async function legacyPublication(db, managementDigest) {
    return (await db.all(`SELECT ${publicationMetaColumns()} FROM subgraft_publication WHERE manage_digest = ? AND workspace_id IS NULL`, managementDigest))[0];
  }

  async function attachPublication(tx, workspaceId, publicationId) {
    await tx.all('UPDATE subgraft_publication SET workspace_id = ? WHERE id = ?', workspaceId, publicationId);
  }

  function missingPublication() {
    return Object.assign(serviceError(404, '发布不存在或管理凭据无效'), { publicCode: 'PUBLICATION_NOT_FOUND' });
  }

  function accessReadQueries(managementDigest, { targetClient = null } = {}) {
    const cols = targetClient
      ? `${publicationMetaColumns()}, CASE WHEN client = ? THEN config ELSE '' END AS target_config`
      : publicationMetaColumns();
    return [
      ['SELECT * FROM subgraft_workspace WHERE manage_digest = ?', [managementDigest]],
      [
        `SELECT ${cols} FROM subgraft_publication WHERE workspace_id = (SELECT id FROM subgraft_workspace WHERE manage_digest = ?) ORDER BY created, client`,
        targetClient ? [targetClient, managementDigest] : [managementDigest],
      ],
      [
        `SELECT ${cols} FROM subgraft_publication WHERE manage_digest = ? AND workspace_id IS NULL`,
        targetClient ? [targetClient, managementDigest] : [managementDigest],
      ],
    ];
  }

  function hydrateAccessRow(row, targetClient) {
    if (!row || !Object.hasOwn(row, 'target_config')) return row;
    const { target_config: targetConfig, ...rest } = row;
    if (targetClient && rest.client === targetClient && targetConfig) {
      rest.config = targetConfig;
    }
    return rest;
  }

  function resolveAccessFromRows([wsRows, wsPubRows, legacyRows], now, { targetClient = null } = {}) {
    const workspace = wsRows?.[0];
    if (workspace) {
      return {
        id: workspace.id,
        workspace,
        rows: (wsPubRows || []).map((row) => hydrateAccessRow(row, targetClient)),
      };
    }
    const row = hydrateAccessRow(legacyRows?.[0], targetClient);
    if (row && !expired(row, options, now)) return { id: row.id, rows: [row] };
    throw missingPublication();
  }

  async function getAccess(db, management, now, opts = {}) {
    if (validToken(management)) {
      const rows = await batchRead(db, accessReadQueries(digest(management), opts));
      return resolveAccessFromRows(rows, now, opts);
    }
    throw missingPublication();
  }

  async function publish(data, { management, owner, ip, browser }) {
    const hasManagement = management !== undefined;
    const proposedToken = data.newManagementToken;
    if (proposedToken !== undefined && (hasManagement || !validToken(proposedToken))) {
      throw serviceError(400, '新管理令牌无效');
    }
    let verification;
    if (!hasManagement) {
      await chargeApi(ip, true);
      verification = await verifyChallenge(data, browser);
    }
    const { db, vault } = await open();
    const targetClient = Object.hasOwn(CLIENTS, data?.client) ? data.client : null;
    const access = hasManagement ? await authorizeManagement(db, management, ip, { targetClient }) : null;
    const input = validate(data, { keepNodes: true });
    const now = Date.now();
    const workspace = access?.workspace;
    const selected = access?.rows.find(({ client }) => client === input.client);
    const current = selected && !expired(selected, options, now) ? selected : undefined;
    if (access && !workspace && !current) throw Error('旧版令牌仅管理一个客户端，请先同步配置');
    const proposedDigest = proposedToken && digest(proposedToken);
    const workspaceId = workspace?.id || (proposedDigest && token());
    const publicationOwner = workspace?.owner || owner;

    function resolveProposedFromRows([wsRows, wsPubRows, legacyRows]) {
      const found = wsRows?.[0];
      const row = found
        ? (wsPubRows || []).find(({ client }) => client === input.client)
        : legacyRows?.[0];
      if (!found && !row) return;
      if (!row || row.owner !== owner || row.client !== input.client || expired(row, options, Date.now())) {
        throw serviceError(409, '管理令牌已关联配置，请先使用令牌同步');
      }
      return { row, workspace: Boolean(found) };
    }

    function reusePublication({ row, workspace }) {
      const { storage, readToken } = publicationBinding(row, vault);
      return { readToken, storage: storageMode(storage), version: Number(row.version), verification, reused: true, workspace };
    }

    const id = current?.id || token();
    const previous = current && publicationBinding(current, vault);
    const previousBinding = previous?.storage;
    const rawExplicitNullInfoIds = new Set(
      (Array.isArray(data.sources) ? data.sources : [])
        .filter((source) => source && typeof source === 'object' && Object.hasOwn(source, 'info') && source.info === null)
        .map((source) => String(source.id || '').trim()),
    );
    const initialMetaKeys = [...new Set(
      input.sources.filter((source) => !source.info || !source.updatedAt).map((source) => vault.sourceKey(source.url)),
    )];
    const preReadQueries = [];
    let preProposedIdx = -1;
    let configBlobIdx = -1;
    let initialSnapIdx = -1;
    let savedConfig = null;
    let externalConfigPromise = null;
    if (proposedDigest) {
      preProposedIdx = preReadQueries.length;
      preReadQueries.push(...accessReadQueries(proposedDigest));
    }
    if (current) {
      if (current.config !== undefined) {
        if (!current.config) {
          savedConfig = null;
        } else if (previousBinding.type === 'default') {
          savedConfig = vault.read(current.config, current.id + ':config');
        } else {
          const readQuery = objects.readQuery?.(previousBinding, current.config);
          if (readQuery) {
            configBlobIdx = preReadQueries.length;
            preReadQueries.push(readQuery);
          } else {
            externalConfigPromise = payload(current, 'config', vault, db);
          }
        }
      } else {
        externalConfigPromise = payload(current, 'config', vault, db);
      }
    }
    if (initialMetaKeys.length) {
      initialSnapIdx = preReadQueries.length;
      const placeholders = initialMetaKeys.map(() => '?').join(', ');
      preReadQueries.push([
        `SELECT id, version, updated, payload FROM subgraft_source_snapshot WHERE id IN (${placeholders})`,
        initialMetaKeys,
      ]);
    }
    const [preRows, externalConfig] = await Promise.all([
      preReadQueries.length ? batchRead(db, preReadQueries) : [],
      externalConfigPromise,
    ]);
    const existing = preProposedIdx >= 0
      ? resolveProposedFromRows(preRows.slice(preProposedIdx, preProposedIdx + 3))
      : undefined;
    if (existing) return reusePublication(existing);
    if (externalConfigPromise) {
      savedConfig = externalConfig;
    } else if (configBlobIdx >= 0) {
      const parts = preRows[configBlobIdx] || [];
      if (!parts.length) throw Error('D1 发布对象不存在');
      savedConfig = vault.read(parts.map(({ payload: chunk }) => chunk).join(''), current.id + ':config');
    }
    const snapRowByKey = new Map();
    if (initialSnapIdx >= 0) {
      for (const row of preRows[initialSnapIdx] || []) {
        snapRowByKey.set(row.id, row);
      }
    }
    if (current && savedConfig) {
      const previousById = new Map(savedConfig.sources.map((source) => [source.id, source]));
      for (const source of input.sources) {
        const saved = previousById.get(source.id);
        if (source.nodes === undefined && saved?.nodes !== undefined &&
            source.url === saved.url) source.nodes = saved.nodes;
        if (saved && source.url === saved.url) {
          if (source.updatedAt === undefined) {
            source.info ??= saved.info;
            source.updatedAt = saved.updatedAt;
          } else if (source.info == null && saved.info && source.updatedAt === saved.updatedAt) {
            source.info = saved.info;
          }
        }
        previousById.delete(source.id);
      }
      const retained = Array.isArray(data.sourceIds) ? new Set(data.sourceIds) : null;
      const savedSources = [...previousById.values()].filter(({ id }) => !retained || retained.has(id));
      input.sources = normalizeSources([...input.sources, ...savedSources], options, { keepNodes: true });
      if (!input.config.nodes?.length && savedConfig.config.nodes?.length && !retained) input.config = { ...input.config, nodes: savedConfig.config.nodes };
      if (Buffer.byteLength(JSON.stringify(input)) > options.maxConfigBytes) throw serviceError(413, '发布配置超过大小限制');
    }
    const needSnapshotMeta = input.sources.filter((source) => !source.info || !source.updatedAt);
    if (needSnapshotMeta.length) {
      const initialKeySet = new Set(initialMetaKeys);
      const missingKeys = [...new Set(
        needSnapshotMeta
          .map((source) => vault.sourceKey(source.url))
          .filter((sourceKey) => !initialKeySet.has(sourceKey)),
      )];
      if (missingKeys.length) {
        const placeholders = missingKeys.map(() => '?').join(', ');
        const extraRows = await db.all(
          `SELECT id, version, updated, payload FROM subgraft_source_snapshot WHERE id IN (${placeholders})`,
          ...missingKeys,
        );
        for (const row of extraRows) snapRowByKey.set(row.id, row);
      }
      const candidates = [];
      const blobKeys = [];
      for (const source of needSnapshotMeta) {
        const sourceKey = vault.sourceKey(source.url);
        const row = snapRowByKey.get(sourceKey);
        if (!row?.version || !row.payload) continue;
        const snapTs = Number(row.updated);
        const srcTs = Date.parse(source.updatedAt);
        const isNewer = !source.updatedAt || (Number.isFinite(snapTs) && (!Number.isFinite(srcTs) || snapTs > srcTs));
        const sameTsMayFillInfo =
          !isNewer &&
          source.info == null &&
          !rawExplicitNullInfoIds.has(source.id) &&
          Number.isFinite(snapTs) &&
          Number.isFinite(srcTs) &&
          snapTs === srcTs;
        if (!isNewer && !sameTsMayFillInfo) continue;
        candidates.push({ source, row });
        if (row.payload.startsWith('blob:')) {
          blobKeys.push(row.payload.slice(5));
        }
      }
      const blobByKey = new Map();
      if (blobKeys.length) {
        const uniqueBlobKeys = [...new Set(blobKeys)];
        const placeholders = uniqueBlobKeys.map(() => '?').join(', ');
        const blobRows = await db.all(
          `SELECT object_key, part, payload FROM subgraft_blob WHERE object_key IN (${placeholders}) ORDER BY object_key, part`,
          ...uniqueBlobKeys,
        );
        for (const item of blobRows) {
          let list = blobByKey.get(item.object_key);
          if (!list) {
            list = [];
            blobByKey.set(item.object_key, list);
          }
          list.push(item.payload);
        }
      }
      const decodedByKey = new Map();
      for (const { source, row } of candidates) {
        try {
          let snapshot = decodedByKey.get(row.id);
          if (snapshot === undefined) {
            const sealed = row.payload.startsWith('blob:')
              ? (blobByKey.get(row.payload.slice(5)) || []).join('')
              : row.payload;
            snapshot = sealed ? vault.read(sealed, 'source:' + row.id) : null;
            decodedByKey.set(row.id, snapshot);
          }
          if (!snapshot) continue;
          const snapTs = Date.parse(snapshot.updatedAt);
          const srcTs = Date.parse(source.updatedAt);
          if (!source.updatedAt || (Number.isFinite(snapTs) && (!Number.isFinite(srcTs) || snapTs > srcTs))) {
            source.info = snapshot.info ?? source.info;
            source.updatedAt = snapshot.updatedAt || source.updatedAt;
          } else if (source.info == null && snapshot.info && snapTs === srcTs) {
            source.info = snapshot.info;
          }
        } catch {}
      }
      if (Buffer.byteLength(JSON.stringify(input)) > options.maxConfigBytes) throw serviceError(413, '发布配置超过大小限制');
    }
    const checked = await compileRequest({ ...input, mode: "template", structuralOnly: true });
    if (checked.errors?.length) throw Error(checked.errors.join("；"));
    const isStatic = !embedsSubscriptionNodes(input.client, input.config) || input.sources.length === 0;
    let submittedArtifact;
    if (isStatic) {
      if (data.artifact !== undefined && data.artifact !== null) {
        normalizePublishedArtifact(input.client, data.artifact, input.sources);
      }
      const compiled = await compilePublished(input, options, compileRequest);
      submittedArtifact = buildValidatedArtifact(input.client, compiled);
    } else {
      submittedArtifact = normalizePublishedArtifact(input.client, data.artifact, input.sources);
    }
    const binding = data.storage || !current ? normalizeBinding(data.storage, options) : previousBinding;
    const changeStorage = current && JSON.stringify(binding) !== JSON.stringify(previousBinding);
    const readToken = current ? undefined : token();
    const bindingBlob = current && !changeStorage ? current.binding : vault.seal({ storage: binding, readToken: readToken || previous?.readToken }, id);
    if (binding.type !== "default" && binding.type !== options.embeddedStorageType && (!current || changeStorage)) {
      await verifyRemoval(binding, bindingBlob, id, db, vault);
    }
    const oldArtifact = !submittedArtifact && changeStorage && hasArtifact(current) ? await payload(current, "artifact", vault, db) : null;
    const artifactPayload = submittedArtifact || oldArtifact;
    const [config, artifact] = artifactPayload
      ? await stageBatch(binding, bindingBlob, id, [
          { kind: "config", value: input },
          { kind: "artifact", value: artifactPayload },
        ], db, vault, { allowTxWrite: true })
      : [await stage(binding, bindingBlob, id, "config", input, db, vault, { allowTxWrite: true }), null];
    const managementToken = !current && !workspaceId ? token() : undefined;
    const rowManagementDigest = !current && digest(managementToken || token());
    const hasSubmittedArtifact = Boolean(submittedArtifact);
    const uniqueSourceKeys = !isStatic && hasSubmittedArtifact
      ? [...new Set(input.sources.map((source) => vault.sourceKey(source.url)))]
      : [];
    const commitPrefetch = [];
    let proposedIdx = -1;
    let accessIdx = -1;
    let latestIdx = -1;
    let ownerExistingIdx = -1;
    let ownerCountIdx = -1;
    let sourceVerIdx = -1;
    if (proposedDigest) {
      proposedIdx = commitPrefetch.length;
      commitPrefetch.push(...accessReadQueries(proposedDigest));
    }
    if (hasManagement) {
      accessIdx = commitPrefetch.length;
      commitPrefetch.push(...accessReadQueries(digest(management)));
    }
    if (current) {
      latestIdx = commitPrefetch.length;
      commitPrefetch.push(['SELECT * FROM subgraft_publication WHERE id = ?', [id]]);
    } else if (!workspace && validToken(browser)) {
      ownerExistingIdx = commitPrefetch.length;
      commitPrefetch.push([`SELECT ${publicationMetaColumns()} FROM subgraft_publication WHERE owner = ? AND client = ?`, [owner, input.client]]);
    }
    const usageIdx = commitPrefetch.length;
    commitPrefetch.push(['SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS bytes FROM subgraft_publication', []]);
    const snapBytesIdx = commitPrefetch.length;
    commitPrefetch.push(['SELECT COALESCE(SUM(bytes), 0) AS bytes FROM subgraft_source_snapshot', []]);
    if (!current) {
      ownerCountIdx = commitPrefetch.length;
      commitPrefetch.push(['SELECT COUNT(*) AS count FROM subgraft_publication WHERE owner = ?', [publicationOwner]]);
    }
    if (uniqueSourceKeys.length) {
      sourceVerIdx = commitPrefetch.length;
      const placeholders = uniqueSourceKeys.map(() => '?').join(', ');
      commitPrefetch.push([`SELECT id, version FROM subgraft_source_snapshot WHERE id IN (${placeholders})`, uniqueSourceKeys]);
    }
    const reused = await db.transaction(async (tx, prefetched) => {
      const rows = prefetched ?? await batchRead(tx, commitPrefetch);
      const removedIds = [];
      const retry = proposedIdx >= 0
        ? resolveProposedFromRows(rows.slice(proposedIdx, proposedIdx + 3))
        : undefined;
      if (retry) return reusePublication(retry);
      if (hasManagement) {
        const checked = resolveAccessFromRows(rows.slice(accessIdx, accessIdx + 3), Date.now());
        const checkedRow = checked.rows.find(({ client }) => client === input.client);
        if (checked.workspace?.id !== workspace?.id || checkedRow?.id !== selected?.id) throw serviceError(409, '发布已变化，请重试');
        if (!current && checkedRow) {
          if (!expired(checkedRow, options, Date.now())) throw serviceError(409, '发布已变化，请重试');
          await removeRow(tx, checkedRow);
          removedIds.push(checkedRow.id);
        }
      }
      const latest = latestIdx >= 0 ? rows[latestIdx]?.[0] : undefined;
      const artifactChanged = Boolean(changeStorage && latest && (
        current.artifact !== undefined
          ? latest.artifact !== current.artifact
          : current.artifact_key
            ? latest.artifact !== current.artifact_key
            : Number(latest.built) !== Number(current.built) || Boolean(latest.artifact) !== hasArtifact(current)
      ));
      if (current && (!latest || latest.version !== current.version || latest.manage_digest !== current.manage_digest || latest.read_digest !== current.read_digest || latest.binding !== current.binding || artifactChanged)) {
        throw serviceError(409, '发布已变化，请重试');
      }
      if (!latest && !workspace && validToken(browser)) {
        const existing = ownerExistingIdx >= 0
          ? rows[ownerExistingIdx] || []
          : await tx.all(`SELECT ${publicationMetaColumns()} FROM subgraft_publication WHERE owner = ? AND client = ?`, owner, input.client);
        if (existing.some((row) => !expired(row, options, Date.now()))) {
          throw serviceError(409, '当前浏览器已有该客户端的发布，请使用已保存的管理令牌或另生成新链接');
        }
        if (existing.length) {
          for (const row of existing) {
            await removeRow(tx, row);
            removedIds.push(row.id);
          }
        }
      }
      const artifactValue = artifact ? artifact.value : latest?.artifact || '';
      const bytes = Buffer.byteLength(bindingBlob) + storedBytes(artifactValue) + config.bytes;
      const prefetchedCapacity = !removedIds.length
        ? {
            usage: rows[usageIdx]?.[0],
            snapshots: rows[snapBytesIdx]?.[0],
            ownerCount: ownerCountIdx >= 0 ? rows[ownerCountIdx]?.[0] : undefined,
          }
        : null;
      await assertCapacity(tx, { change: bytes - Number(latest?.bytes || 0), added: !latest, owner: publicationOwner, removedIds, prefetched: prefetchedCapacity });
      const nextSourceCount = isStatic ? 0 : input.sources.length;
      let nextSourceVersions = null;
      if (isStatic) {
        nextSourceVersions = "{}";
      } else if (hasSubmittedArtifact) {
        const versions = {};
        if (uniqueSourceKeys.length) {
          const snaps = rows[sourceVerIdx] || [];
          const snapById = new Map(snaps.map((snap) => [snap.id, snap.version]));
          for (const sourceKey of uniqueSourceKeys) {
            versions[sourceKey] = String(snapById.get(sourceKey) || "");
          }
        }
        nextSourceVersions = JSON.stringify(versions);
      }
      if (config.txBlob) {
        await objects.writeInTransaction(tx, config.txBlob.binding, config.txBlob.key, config.txBlob.payload);
      }
      if (artifact?.txBlob) {
        await objects.writeInTransaction(tx, artifact.txBlob.binding, artifact.txBlob.key, artifact.txBlob.payload);
      }
      if (latest) {
        const storedSourceVersions = nextSourceVersions ?? latest.source_versions ?? "{}";
        await enqueue(tx, latest.binding, latest.config);
        if (changeStorage || hasSubmittedArtifact) await enqueue(tx, latest.binding, latest.artifact);
        if (hasSubmittedArtifact) {
          await tx.all("UPDATE subgraft_publication SET version = version + 1, source_count = ?, source_versions = ?, binding = ?, config = ?, artifact = ?, built = ?, built_version = version + 1, bytes = ?, lease = ?, lease_until = 0 WHERE id = ?",
            nextSourceCount, storedSourceVersions, bindingBlob, config.value, artifactValue, now, bytes, "", id);
        } else {
          await tx.all("UPDATE subgraft_publication SET version = version + 1, source_count = ?, source_versions = ?, binding = ?, config = ?, artifact = ?, bytes = ?, lease = ?, lease_until = 0 WHERE id = ?",
            nextSourceCount, storedSourceVersions, bindingBlob, config.value, artifactValue, bytes, "", id);
        }
      } else {
        if (proposedDigest) await tx.all("INSERT INTO subgraft_workspace (id, manage_digest, owner, touched) VALUES (?, ?, ?, ?)", workspaceId, proposedDigest, publicationOwner, now);
        await tx.all("INSERT INTO subgraft_publication (id, workspace_id, read_digest, manage_digest, owner, client, version, created, last_used, built, built_version, lease_until, lease, binding, config, artifact, bytes, source_count, source_versions) VALUES (?, ?, ?, ?, ?, ?, 1, ?, 0, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)",
          id, workspaceId || null, digest(readToken), rowManagementDigest, publicationOwner, input.client, now, hasSubmittedArtifact ? now : 0, hasSubmittedArtifact ? 1 : 0, "", bindingBlob, config.value, hasSubmittedArtifact ? artifactValue : "", bytes, nextSourceCount, nextSourceVersions ?? "{}");
      }
      if (config.staged) await tx.all('DELETE FROM subgraft_cleanup WHERE id = ?', config.value);
      if (artifact?.staged) await tx.all('DELETE FROM subgraft_cleanup WHERE id = ?', artifact.value);
    }, { prefetch: commitPrefetch });
    return reused || { readToken, managementToken, storage: storageMode(binding), version: Number(current?.version || 0) + 1, verification, workspace: Boolean(workspaceId) };
  }

  async function authorizeManagement(db, management, ip, accessOptions = {}) {
    const now = Date.now();
    const lookup = (tx) => getAccess(tx, management, now, accessOptions);
    if (protection?.authorizeManagement) {
      if (!protection.chargesApiInAuthorize) await chargeApi(ip);
      const valid = validToken(management);
      const lookupPrefetch = valid ? accessReadQueries(digest(management), accessOptions) : null;
      const resolveLookup = valid ? (rows) => resolveAccessFromRows(rows, now, accessOptions) : null;
      return protection.authorizeManagement(db, ip, now, lookup, {
        includeApi: Boolean(protection.chargesApiInAuthorize),
        lookupPrefetch,
        resolveLookup,
      });
    }
    await chargeApi(ip);
    return lookup(db);
  }

  async function enrollReadToken(db, vault, management, row, saved, readToken) {
    let savedReadToken = saved.readToken;
    const matches = validToken(readToken) && secretsEqual(digest(readToken), row.read_digest);
    if (!savedReadToken && matches) {
      await db.transaction(async (tx) => {
        const current = selectPublication(await getAccess(tx, management, Date.now()), row.client, Date.now());
        if (current.read_digest !== row.read_digest || current.binding !== row.binding) throw serviceError(409, '发布已变化，请重试');
        await saveReadToken(tx, current, saved.storage, readToken, vault);
      });
      savedReadToken = readToken;
    }
    return { matches, savedReadToken };
  }

  async function loadWorkspaceDrafts(db, vault, management, activeRows, clients, { readTokens = null, knownVersions = null } = {}) {
    const drafts = {};
    const toLoad = [];
    for (const row of activeRows) {
      const saved = publicationBinding(row, vault);
      const storage = storageMode(saved.storage);
      const version = Number(row.version);
      const readToken = readTokens && Object.hasOwn(readTokens, row.client) ? readTokens[row.client] : undefined;
      const { matches, savedReadToken } = await enrollReadToken(db, vault, management, row, saved, readToken);
      const knownVersion = knownVersions && Object.hasOwn(knownVersions, row.client) ? knownVersions[row.client] : undefined;
      if (knownVersion !== undefined && Number(knownVersion) === version) {
        drafts[row.client] = {
          unchanged: true,
          client: row.client,
          version,
          matches,
          storage,
          readToken: savedReadToken,
          workspaceClients: clients,
        };
        continue;
      }
      toLoad.push({ row, version, matches, storage, savedReadToken });
    }
    const d1BlobsByKey = new Map();
    if (toLoad.length) {
      const missingPayloadIds = toLoad
        .filter(({ row, version }) => row.config === undefined || (hasArtifact(row) && Number(row.built_version) === version && row.artifact === undefined))
        .map(({ row }) => row.id);
      if (missingPayloadIds.length) {
        const placeholders = missingPayloadIds.map(() => '?').join(', ');
        const payloadRows = await db.all(
          `SELECT id, config, artifact FROM subgraft_publication WHERE id IN (${placeholders})`,
          ...missingPayloadIds,
        );
        const byId = new Map(payloadRows.map((entry) => [entry.id, entry]));
        for (const { row } of toLoad) {
          const found = byId.get(row.id);
          if (!found) continue;
          if (row.config === undefined) row.config = found.config ?? '';
          if (row.artifact === undefined) row.artifact = found.artifact ?? '';
        }
      }
      if (typeof objects.readQuery === 'function') {
        const d1Keys = [];
        for (const { row, version } of toLoad) {
          const { storage: binding } = publicationBinding(row, vault);
          if (row.config && objects.readQuery(binding, row.config)) d1Keys.push(row.config);
          if (hasArtifact(row) && Number(row.built_version) === version && row.artifact && objects.readQuery(binding, row.artifact)) {
            d1Keys.push(row.artifact);
          }
        }
        if (d1Keys.length) {
          const uniqueKeys = [...new Set(d1Keys)];
          const placeholders = uniqueKeys.map(() => '?').join(', ');
          const blobRows = await db.all(
            `SELECT object_key, part, payload FROM subgraft_blob WHERE object_key IN (${placeholders}) ORDER BY object_key, part`,
            ...uniqueKeys,
          );
          for (const item of blobRows) {
            let list = d1BlobsByKey.get(item.object_key);
            if (!list) {
              list = [];
              d1BlobsByKey.set(item.object_key, list);
            }
            list.push(item.payload);
          }
        }
      }
    }
    const readLoadedPayload = async (row, kind) => {
      const value = row[kind];
      if (value && d1BlobsByKey.has(value)) {
        return vault.read(d1BlobsByKey.get(value).join(''), row.id + ':' + kind);
      }
      return payload(row, kind, vault, db);
    };
    const pending = await Promise.all(
      toLoad.map(async (item) => {
        const { row, version } = item;
        const [draft, artifact] = await Promise.all([
          readLoadedPayload(row, 'config'),
          hasArtifact(row) && Number(row.built_version) === version
            ? readLoadedPayload(row, 'artifact').catch(() => undefined)
            : undefined,
        ]);
        const sources = draft.sources.map(({ remote, ...source }) => source);
        return { ...item, draft, artifact, sources };
      }),
    );
    const urlToClients = new Map();
    for (const item of pending) {
      for (const source of item.sources) {
        let clientSet = urlToClients.get(source.url);
        if (!clientSet) {
          clientSet = new Set();
          urlToClients.set(source.url, clientSet);
        }
        clientSet.add(item.draft.client);
      }
    }
    const convertedByUrl = new Map();
    const uniqueSources = [...urlToClients.keys()].map((url) => ({ url }));
    if (uniqueSources.length) {
      const getSnapshot = snapshotReader(db, vault, { cachedOnly: true });
      await mapSources(uniqueSources, options.concurrency, async (source) => {
        try {
          const snapshot = await getSnapshot(source);
          if (!snapshot) return;
          const needed = [...urlToClients.get(source.url)];
          if (needed.length === 1) {
            let converted = null;
            try {
              converted = await snapshotNodes(snapshot, needed[0]);
            } catch {}
            convertedByUrl.set(source.url, { snapshot, byClient: converted ? { [needed[0]]: converted } : {} });
          } else {
            let conversions;
            try {
              ({ conversions } = await parseUpstreamAll(snapshot.text, needed[0], options.loadUtilities, {
                throwOnPrimaryError: false,
              }));
            } catch {
              conversions = {};
            }
            convertedByUrl.set(source.url, { snapshot, byClient: conversions });
          }
        } catch {}
      });
    }
    for (const item of pending) {
      const { row, draft, artifact, sources, version, matches, storage, savedReadToken } = item;
      const { sourceStats, sourceNodes } = mergeSnapshotStats(
        artifact?.sourceStats,
        sources.map((source) => {
          const converted = convertedByUrl.get(source.url);
          if (!converted) return null;
          const entry = converted.byClient[draft.client];
          return {
            id: source.id,
            source,
            info: converted.snapshot.info,
            updatedAt: converted.snapshot.updatedAt,
            nodes: Array.isArray(entry?.nodes) ? entry.nodes : null,
          };
        }),
      );
      drafts[row.client] = {
        ...draft,
        version,
        sources,
        matches,
        storage,
        readToken: savedReadToken,
        workspaceClients: clients,
        sourceStats,
        sourceNodes,
      };
    }
    return drafts;
  }

  function mergeSnapshotStats(artifactSourceStats, entries) {
    const sourceStats = new Map((artifactSourceStats || []).map((entry) => [entry.id, entry]));
    const sourceNodes = new Map();
    for (const entry of entries) {
      if (!entry) continue;
      const { id, source, info, updatedAt, nodes } = entry;
      const existingStat = sourceStats.get(id);
      const snapTs = Date.parse(updatedAt);
      const existTs = Date.parse(existingStat?.updatedAt);
      const srcTs = Date.parse(source.updatedAt);
      const existingNewer = Number.isFinite(existTs) && Number.isFinite(snapTs) && existTs > snapTs;
      if (!existingNewer) {
        const fallbackInfo =
          (snapTs === existTs ? existingStat?.info : null) ??
          (snapTs === srcTs ? source.info : null) ??
          null;
        sourceStats.set(id, {
          id,
          info: info ?? fallbackInfo,
          updatedAt,
          ...(Array.isArray(nodes)
            ? { nodeCount: nodes.length }
            : existingStat?.nodeCount !== undefined
              ? { nodeCount: existingStat.nodeCount }
              : {}),
        });
      } else if (existingStat.info == null && info) {
        sourceStats.set(id, { ...existingStat, info });
      }
      if (Array.isArray(nodes)) sourceNodes.set(id, { id, nodes });
    }
    return {
      sourceStats: [...sourceStats.values()],
      sourceNodes: [...sourceNodes.values()],
    };
  }

  async function manageWorkspace(db, vault, management, data = {}) {
    const { legacyTokens = [], includeDrafts = false, readTokens, knownVersions } = data;
    if (!Array.isArray(legacyTokens) || legacyTokens.length > Object.keys(CLIENTS).length || !legacyTokens.every(validToken)) {
      throw serviceError(400, '旧版管理令牌无效');
    }
    const result = await db.transaction(async (tx) => {
      const now = Date.now();
      const { workspace, rows } = await getAccess(tx, management, now);
      const activeRows = [];
      const expiredByClient = new Map();
      for (const row of rows) {
        if (expired(row, options, now)) expiredByClient.set(row.client, row);
        else activeRows.push(row);
      }
      if (workspace && !legacyTokens.length) return { activeRows, clients: activeRows.map(({ client }) => client) };
      const workspaceId = workspace?.id || token();
      const occupied = new Set(activeRows.map(({ client }) => client));
      if (!workspace) {
        const [first] = activeRows;
        await tx.all('INSERT INTO subgraft_workspace (id, manage_digest, owner, touched) VALUES (?, ?, ?, ?)', workspaceId, digest(management), first.owner, now);
        await attachPublication(tx, workspaceId, first.id);
      }
      const imported = [];
      for (const [index, candidate] of legacyTokens.entries()) {
        const row = await legacyPublication(tx, digest(candidate));
        if (!row || occupied.has(row.client) || expired(row, options, now)) continue;
        const expiredRow = expiredByClient.get(row.client);
        if (expiredRow) {
          await removeRow(tx, expiredRow);
          expiredByClient.delete(row.client);
        }
        await attachPublication(tx, workspaceId, row.id);
        occupied.add(row.client);
        activeRows.push(row);
        imported.push(index);
      }
      return { activeRows, clients: activeRows.map(({ client }) => client), imported };
    });
    if (includeDrafts !== true) {
      return result.imported !== undefined
        ? { clients: result.clients, imported: result.imported }
        : { clients: result.clients };
    }
    const drafts = await loadWorkspaceDrafts(db, vault, management, result.activeRows, result.clients, {
      readTokens: readTokens && typeof readTokens === 'object' && !Array.isArray(readTokens) ? readTokens : null,
      knownVersions: knownVersions && typeof knownVersions === 'object' && !Array.isArray(knownVersions) ? knownVersions : null,
    });
    return {
      clients: result.clients,
      ...(result.imported !== undefined && { imported: result.imported }),
      drafts,
    };
  }

  function selectPublication({ rows }, client, now) {
    if (client !== undefined && !Object.hasOwn(CLIENTS, client)) throw serviceError(400, '未知客户端');
    const row = rows.find((row) => (!client || row.client === client) && !expired(row, options, now));
    if (!row) throw missingPublication();
    return row;
  }

  async function manage(action, management, ip, data = {}) {
    const { db, vault } = await open();
    const access = await authorizeManagement(db, management, ip);
    if (action === 'workspace') return manageWorkspace(db, vault, management, data);
    const { client, readToken, knownVersion } = data;
    if (action === 'status' || action === 'draft') {
      const row = selectPublication(access, client, Date.now());
      const saved = publicationBinding(row, vault);
      const storage = storageMode(saved.storage);
      const version = Number(row.version);
      if (action === 'status') {
        const matches = validToken(readToken) && secretsEqual(digest(readToken), row.read_digest);
        return { matches, client: row.client, storage, version };
      }
      const { matches, savedReadToken } = await enrollReadToken(db, vault, management, row, saved, readToken);
      const workspaceClients = access.workspace
        ? access.rows.filter((item) => !expired(item, options, Date.now())).map(({ client }) => client)
        : null;
      if (knownVersion !== undefined && Number(knownVersion) === version) {
        return {
          unchanged: true,
          client: row.client,
          version,
          matches,
          storage,
          readToken: savedReadToken,
          workspaceClients,
        };
      }
      const [draft, artifact] = await Promise.all([
        payload(row, 'config', vault, db),
        hasArtifact(row) && Number(row.built_version) === version
          ? payload(row, "artifact", vault, db).catch(() => undefined)
          : undefined,
      ]);
      const sources = draft.sources.map(({ remote, ...source }) => source);
      const getSnapshot = snapshotReader(db, vault, { cachedOnly: true });
      const current = await mapSources(sources, options.concurrency, async (source) => {
        try {
          const snapshot = await getSnapshot(source);
          if (!snapshot) return null;
          let nodes = null;
          try {
            ({ nodes } = await snapshotNodes(snapshot, draft.client));
          } catch {}
          return { id: source.id, source, info: snapshot.info, updatedAt: snapshot.updatedAt, nodes };
        } catch {
          return null;
        }
      });
      const { sourceStats, sourceNodes } = mergeSnapshotStats(artifact?.sourceStats, current);
      return { ...draft, version, sources, matches, storage, readToken: savedReadToken,
        workspaceClients, sourceStats, sourceNodes };
    }
    return db.transaction(async (tx) => {
      const now = Date.now();
      const access = await getAccess(tx, management, now);
      if (action === 'rotate-management') {
        const id = access.workspace?.id || access.rows[0].id;
        const current = client === undefined ? null : selectPublication(access, client, now);
        await protection?.chargeRotation?.(tx, id, now);
        const managementToken = token();
        const nextReadToken = current ? token() : undefined;
        if (current) await saveReadToken(tx, current, publicationBinding(current, vault).storage, nextReadToken, vault);
        if (access.workspace) await tx.all('UPDATE subgraft_workspace SET manage_digest = ?, touched = ? WHERE id = ?', digest(managementToken), now, id);
        else await tx.all('UPDATE subgraft_publication SET manage_digest = ? WHERE id = ?', digest(managementToken), id);
        return { managementToken, ...(nextReadToken && { readToken: nextReadToken }) };
      }
      const current = selectPublication(access, client, now);
      if (action === 'rotate') {
        const nextReadToken = token();
        await saveReadToken(tx, current, publicationBinding(current, vault).storage, nextReadToken, vault);
        return { readToken: nextReadToken };
      }
      await removeRow(tx, current);
      if (access.workspace) await tx.all('UPDATE subgraft_workspace SET touched = ? WHERE id = ?', now, access.workspace.id);
      return { revoked: true };
    });
  }

  async function saveReadToken(tx, row, storage, readToken, vault) {
    const binding = vault.seal({ storage, readToken }, row.id);
    const change = Buffer.byteLength(binding) - Buffer.byteLength(row.binding);
    await assertCapacity(tx, { change });
    await tx.all('UPDATE subgraft_publication SET read_digest = ?, binding = ?, bytes = bytes + ? WHERE id = ?',
      digest(readToken), binding, change, row.id);
  }

  async function finish(row, lease, db, vault) {
    const input = await payload(row, 'config', vault, db);
    const result = await compilePublished(input, options, compileRequest, snapshotReader(db, vault));
    const value = buildValidatedArtifact(input.client, result);
    const { storage: binding } = publicationBinding(row, vault);
    const artifact = await stage(binding, row.binding, row.id, 'artifact', value, db, vault, { allowTxWrite: true });
    const finishPrefetch = [
      ['SELECT * FROM subgraft_publication WHERE id = ?', [row.id]],
      ['SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS bytes FROM subgraft_publication', []],
      ['SELECT COALESCE(SUM(bytes), 0) AS bytes FROM subgraft_source_snapshot', []],
    ];
    return db.transaction(async (tx, prefetched) => {
      const rows = prefetched ?? await batchRead(tx, finishPrefetch);
      const latest = rows[0]?.[0];
      if (!latest || latest.version !== row.version || latest.lease !== lease) return null;
      const bytes = storedBytes(latest.config) + Buffer.byteLength(latest.binding) + artifact.bytes;
      await assertCapacity(tx, {
        change: bytes - Number(latest.bytes),
        prefetched: { usage: rows[1]?.[0], snapshots: rows[2]?.[0] },
      });
      if (artifact.txBlob) {
        await objects.writeInTransaction(tx, artifact.txBlob.binding, artifact.txBlob.key, artifact.txBlob.payload);
      }
      await enqueue(tx, latest.binding, latest.artifact);
      const sourceVersions = result.isStatic
        ? '{}'
        : JSON.stringify(Object.fromEntries([...result.sourceVersions].map(([url, version]) => [vault.sourceKey(url), version])));
      await tx.all('UPDATE subgraft_publication SET artifact = ?, bytes = ?, built = ?, built_version = version, source_count = ?, source_versions = ?, lease = ?, lease_until = 0 WHERE id = ?',
        artifact.value, bytes, Date.now(), result.isStatic ? 0 : latest.source_count, sourceVersions, '', row.id);
      if (artifact.staged) await tx.all('DELETE FROM subgraft_cleanup WHERE id = ?', artifact.value);
      return value;
    }, { prefetch: finishPrefetch });
  }

  async function pull(readToken, ip) {
    const { db, vault } = await open();
    const key = digest(readToken);
    await chargeApi(ip);
    const lookup = async (tx) => (await tx.all(`SELECT ${pullColumns} FROM subgraft_publication WHERE read_digest = ?`, key))[0];
    return refreshArtifact(db, vault, lookup, { pull: true });
  }

  async function isDynamicCacheFresh(tx, row, now, minAge) {
    const maxAge = Math.max(options.refreshMs, minAge);
    if (row.built_version !== row.version || maxAge <= 0 || now - Number(row.built) >= maxAge) {
      return false;
    }
    let tracked;
    try {
      tracked = JSON.parse(row.source_versions || '{}');
    } catch {
      return false;
    }
    if (!tracked || typeof tracked !== 'object' || Array.isArray(tracked)) return false;
    const entries = Object.entries(tracked);
    if (!entries.length || entries.some(([, version]) => typeof version !== 'string' || !version)) {
      return false;
    }
    const placeholders = entries.map(() => '?').join(', ');
    const snapshots = await tx.all(
      `SELECT id, version, updated FROM subgraft_source_snapshot WHERE id IN (${placeholders})`,
      ...entries.map(([id]) => id),
    );
    if (snapshots.length !== entries.length) return false;
    const currentById = new Map(snapshots.map((item) => [item.id, item]));
    return entries.every(([id, version]) => {
      const current = currentById.get(id);
      if (!current || !current.version || current.version !== version) return false;
      if (current.updated === null || current.updated === undefined) return false;
      const updated = Number(current.updated);
      return Number.isFinite(updated) && now - updated < maxAge;
    });
  }

  async function finalizePullResult(db, latest, result, vault, { pull, version, now }) {
    if (!latest || expired(latest, options, Date.now())) throw serviceError(404, '订阅链接不存在或已撤销');
    if (version !== undefined && latest.built_version !== version) return null;
    let resolved = result;
    if (!resolved) {
      try { resolved = await payload(latest, 'artifact', vault, db); } catch { resolved = null; }
    }
    if (!resolved) throw serviceError(503, '订阅暂不可用，请稍后重试');
    const lastUsed = Number(latest.last_used);
    const touchInterval = options.unusedMs > 0 ? Math.min(3600000, options.unusedMs / 4) : 3600000;
    if (pull && (lastUsed === 0 || now - lastUsed >= touchInterval)) {
      await db.all('UPDATE subgraft_publication SET last_used = ? WHERE id = ? AND last_used < ?', now, latest.id, now);
    }
    return resolved;
  }

  async function refreshArtifact(db, vault, lookup, { pull = false, version, minAge = 0 }) {
    const now = Date.now();
    if (!protection?.chargePull) {
      const fastRow = await lookup(db);
      if (!fastRow || expired(fastRow, options, now)) throw serviceError(404, '订阅链接不存在或已撤销');
      const staticHit = fastRow.built_version === fastRow.version && !Number(fastRow.source_count) && hasArtifact(fastRow);
      if (staticHit || await isDynamicCacheFresh(db, fastRow, now, minAge)) {
        return finalizePullResult(db, fastRow, null, vault, { pull, version, now });
      }
    }
    const slot = await db.transaction(async (tx) => {
      const row = await lookup(tx);
      if (!row || expired(row, options, now)) throw serviceError(404, '订阅链接不存在或已撤销');
      if (pull) await protection?.chargePull?.(tx, row.id, now);
      if (row.built_version === row.version && !Number(row.source_count) && hasArtifact(row)) {
        return { row };
      }
      if (await isDynamicCacheFresh(tx, row, now, minAge)) {
        return { row };
      }
      if (Number(row.lease_until) > now) return { row, waiting: true };
      const lease = token();
      await tx.all('UPDATE subgraft_publication SET lease = ?, lease_until = ? WHERE id = ?', lease, now + Math.max(45000, options.upstreamTimeout + 33000), row.id);
      return { row, lease };
    });
    const { row, lease } = slot;
    let result;
    if (lease) {
      let leaseCleared = false;
      const job = finish(row, lease, db, vault)
        .then((value) => {
          leaseCleared = true;
          return value;
        })
        .catch(() => null)
        .finally(async () => {
          active.delete(lease);
          if (!leaseCleared) {
            await db.transaction((tx) => tx.all('UPDATE subgraft_publication SET lease = ?, lease_until = 0 WHERE id = ? AND lease = ?', '', row.id, lease)).catch(() => {});
          }
        });
      active.set(lease, job);
      result = await job;
    } else if (slot.waiting) {
      const job = active.get(row.lease);
      if (job) result = await job;
      else {
        const waitUntil = Date.now() + (hasArtifact(row) ? 1000 : Math.min(30000, options.upstreamTimeout + 10000));
        while (Date.now() < waitUntil) {
          await new Promise((resolve) => setTimeout(resolve, options.leasePollInterval || 125));
          const [pollRow] = await db.all('SELECT version, lease FROM subgraft_publication WHERE id = ?', row.id);
          if (!pollRow || Number(pollRow.version) !== Number(row.version) || pollRow.lease !== row.lease) break;
        }
      }
    }
    const latest = !lease && !slot.waiting ? row : await lookup(db);
    return finalizePullResult(db, latest, latest && latest.version === row.version ? result : null, vault, { pull, version, now });
  }

  async function fetchSources(data, ip, browser) {
    await chargeApi(ip);
    const verification = await verifyChallenge(data, browser);
    const input = validate({ ...data, config: { groups: [], rules: [] } }, { allowInvalidUrls: true });
    const { db, vault } = await open();
    const force = data.force !== false;
    const getSnapshot = snapshotReader(db, vault, {
      force,
      ...(!force && { minAge: Math.max(options.refreshMs, day) }),
    });
    const compact = data.allClients === true && data.compact === true;
    // Fetch and persist all snapshots before CPU-heavy node conversion so an isolate
    // termination (e.g. Cloudflare Workers Error 1102 during conversion) cannot leave
    // sibling sources holding dangling snapshot leases in the database.
    const fetched = await mapSources(input.sources, options.concurrency, async (source) => {
      const { id } = source;
      if (source.error) return { id, error: source.error };
      try {
        return { id, snapshot: await getSnapshot(source) };
      } catch (error) {
        return { id, error: error.message, ...(error.status && { status: error.status }) };
      }
    });
    if (fetched.length && fetched.every(({ status }) => status === 429)) {
      throw serviceError(429, '今日刷新次数已达上限');
    }
    const entries = await mapSources(fetched, options.concurrency, async (item) => {
      if (!item.snapshot) return item;
      const { id, snapshot } = item;
      try {
        if (data.allClients === true) {
          let conversions;
          try {
            ({ conversions } = await parseUpstreamAll(snapshot.text, input.client, options.loadUtilities, {
              throwOnPrimaryError: false,
            }));
          } catch (error) {
            conversions = Object.fromEntries(
              Object.keys(CLIENTS).map((client) => [client, { nodes: [], warnings: [], error: error.message }]),
            );
          }
          if (compact) {
            return { id, info: snapshot.info, updatedAt: snapshot.updatedAt, conversions };
          }
          const primary = conversions[input.client] || { nodes: [], warnings: [] };
          return {
            id,
            info: snapshot.info,
            updatedAt: snapshot.updatedAt,
            nodes: primary.error ? [] : primary.nodes,
            warnings: primary.error ? [] : primary.warnings,
            ...(primary.error && { error: primary.error }),
            conversions,
          };
        }
        const converted = await snapshotNodes(snapshot, input.client);
        return { id, info: snapshot.info, updatedAt: snapshot.updatedAt, ...converted };
      } catch (error) {
        return { id, error: error.message, ...(error.status && { status: error.status }) };
      }
    });
    return { entries, verification };
  }

  async function cleanup() {
    const { db, vault } = await open();
    const now = Date.now();
    await db.transaction(async (tx) => {
      await protection?.cleanup?.(tx, now);
      await snapshots.cleanup(tx, now);
      const conditions = [];
      const params = [];
      if (options.unbuiltMs > 0) {
        conditions.push('(last_used = 0 AND created <= ?)');
        params.push(now - options.unbuiltMs);
      }
      if (options.unusedMs > 0) {
        conditions.push('(last_used > 0 AND last_used <= ?)');
        params.push(now - options.unusedMs);
      }
      if (conditions.length) {
        const rows = await tx.all(
          `SELECT ${publicationMetaColumns()} FROM subgraft_publication WHERE ${conditions.join(' OR ')} LIMIT 50`,
          ...params,
        );
        for (const row of rows) await removeRow(tx, row);
      }
      if (options.unusedMs > 0) {
        await tx.all(
          'DELETE FROM subgraft_workspace WHERE touched <= ? AND NOT EXISTS (SELECT 1 FROM subgraft_publication AS p WHERE p.workspace_id = subgraft_workspace.id)',
          now - options.unusedMs,
        );
      }
    });
    const batchSize = Math.max(1, Math.min(50, Number(options.cleanupBatchSize) || 50));
    const maxJobs = Math.max(batchSize, Number(options.cleanupMaxJobs) || 400);
    const maxRemoteJobs = Math.max(1, Number(options.cleanupMaxRemoteJobs) || maxJobs);
    const timeBudgetMs = Math.max(1000, Number(options.cleanupTimeBudgetMs) || 20000);
    const deadline = now + timeBudgetMs;
    let processed = 0;
    let remoteProcessed = 0;
    let failed = 0;

    while (processed < maxJobs && (processed === 0 || Date.now() < deadline)) {
      const remaining = maxJobs - processed;
      const limit = Math.min(batchSize, remaining);
      const jobs = await db.transaction(async (tx) => {
        const rows = await tx.all('SELECT * FROM subgraft_cleanup WHERE due <= ? ORDER BY due ASC LIMIT ?', now, limit);
        if (rows.length) {
          const placeholders = rows.map(() => '?').join(', ');
          await tx.all(
            `UPDATE subgraft_cleanup SET due = ? WHERE id IN (${placeholders})`,
            now + 3600000,
            ...rows.map((job) => job.id),
          );
        }
        return rows;
      });
      if (!jobs.length) break;

      const d1Jobs = [];
      const remoteJobs = [];
      const deferredIds = [];
      const deleteIds = [];
      const retryUpdates = [];
      const recordFailure = (job) => {
        failed++;
        const attempts = Number(job.attempts) + 1;
        if (attempts >= 12) {
          deleteIds.push(job.id);
        } else {
          retryUpdates.push({
            id: job.id,
            attempts,
            due: now + Math.min(day * 7, 3600000 * 2 ** Math.min(attempts, 8)),
          });
        }
      };

      for (const job of jobs) {
        try {
          const id = job.object_key.split('/')[1];
          const storage = publicationBinding({ binding: job.binding, id }, vault).storage;
          if (storage.type === 'd1' && typeof objects.removeBatch === 'function') {
            d1Jobs.push({ job, storage });
          } else if (remoteProcessed + remoteJobs.length < maxRemoteJobs) {
            remoteJobs.push({ job, storage });
          } else {
            deferredIds.push(job.id);
          }
        } catch {
          processed++;
          recordFailure(job);
        }
      }

      if (d1Jobs.length) {
        processed += d1Jobs.length;
        try {
          await objects.removeBatch(d1Jobs.map(({ job }) => job.object_key));
          for (const { job } of d1Jobs) deleteIds.push(job.id);
        } catch {
          for (const { job } of d1Jobs) recordFailure(job);
        }
      }

      if (remoteJobs.length) {
        processed += remoteJobs.length;
        remoteProcessed += remoteJobs.length;
        const results = await mapSources(remoteJobs, options.concurrency, async ({ job, storage }) => {
          try {
            await objects.remove(storage, job.object_key);
            return { job, ok: true };
          } catch {
            return { job, ok: false };
          }
        });
        for (const { job, ok } of results) {
          if (ok) deleteIds.push(job.id);
          else recordFailure(job);
        }
      }

      if (deleteIds.length || retryUpdates.length || deferredIds.length) {
        await db.transaction(async (tx) => {
          if (deleteIds.length) {
            const placeholders = deleteIds.map(() => '?').join(', ');
            await tx.all(`DELETE FROM subgraft_cleanup WHERE id IN (${placeholders})`, ...deleteIds);
          }
          for (const item of retryUpdates) {
            await tx.all('UPDATE subgraft_cleanup SET due = ?, attempts = ? WHERE id = ?', item.due, item.attempts, item.id);
          }
          if (deferredIds.length) {
            const placeholders = deferredIds.map(() => '?').join(', ');
            await tx.all(`UPDATE subgraft_cleanup SET due = ? WHERE id IN (${placeholders})`, now, ...deferredIds);
          }
        });
      }

      if (jobs.length < limit || deferredIds.length) break;
      if (remoteProcessed >= maxRemoteJobs && options.embeddedStorageType !== 'd1') break;
    }
    return { processed, failed };
  }

  return { publish, manage, pull, fetchSources, verifyBrowser, testStorage, cleanup, chargeApi, close: async () => {
    if (resources) await (await resources).db.close();
    await options.postgresRequest?.close?.();
  } };
}

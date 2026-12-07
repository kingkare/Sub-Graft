const readRevision = 'SELECT flag FROM subgraft_lock WHERE id = 1';
const advanceRevision = 'UPDATE subgraft_lock SET flag = flag + 1 WHERE id = 1';
const guardRevision = 'UPDATE subgraft_lock SET flag = CASE WHEN flag = ? THEN flag + 1 ELSE NULL END WHERE id = 1';
const isRead = (sql) => /^\s*SELECT\b/i.test(sql);

export const rlsStatements = Object.freeze([
  'ALTER TABLE subgraft_lock ENABLE ROW LEVEL SECURITY',
  'ALTER TABLE subgraft_workspace ENABLE ROW LEVEL SECURITY',
  'ALTER TABLE subgraft_publication ENABLE ROW LEVEL SECURITY',
  'ALTER TABLE subgraft_source_snapshot ENABLE ROW LEVEL SECURITY',
  'ALTER TABLE subgraft_cleanup ENABLE ROW LEVEL SECURITY',
]);

function busyError(status, message) {
  return Object.assign(new Error(message), { status });
}

export function toPostgresPlaceholders(sql) {
  let index = 0;
  return sql.replaceAll('?', () => '$' + ++index);
}

export function createOptimisticSqlDb({
  execute,
  executeBatch,
  executeReadBatch,
  ensureReady = async () => {},
  close = () => {},
  notReadyMessage = '发布数据库尚未初始化',
}) {
  async function all(sql, ...params) {
    await ensureReady();
    if (isRead(sql)) return execute(sql, params);
    const [, result] = await executeBatch([[advanceRevision, []], [sql, params]]);
    return result || [];
  }

  async function runReadBatch(queries) {
    if (!queries.length) return [];
    await ensureReady();
    if (queries.some(([sql]) => !isRead(sql))) {
      throw Error('批量读取仅支持 SELECT 查询');
    }
    if (queries.length === 1) {
      return [await execute(queries[0][0], queries[0][1] || [])];
    }
    if (typeof executeReadBatch === 'function') {
      return executeReadBatch(queries);
    }
    const results = [];
    for (const [sql, params = []] of queries) {
      results.push(await execute(sql, params));
    }
    return results;
  }

  async function revision() {
    await ensureReady();
    const rows = await execute(readRevision, []);
    const value = rows?.[0]?.flag;
    if (value === null || value === undefined) throw busyError(503, notReadyMessage);
    return Number(value);
  }

  return {
    all,
    batchRead: runReadBatch,
    async transaction(run, { prefetch } = {}) {
      await ensureReady();
      const prefetchQueries = Array.isArray(prefetch) && prefetch.length ? prefetch : null;
      if (prefetchQueries && prefetchQueries.some(([sql]) => !isRead(sql))) {
        throw Error('事务预读仅支持 SELECT 查询');
      }
      for (let attempt = 0; attempt < 8; attempt++) {
        if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 15 * attempt));
        let prior;
        let prefetched;
        if (prefetchQueries && typeof executeReadBatch === 'function') {
          const [revRows, ...rest] = await executeReadBatch([[readRevision, []], ...prefetchQueries]);
          const value = revRows?.[0]?.flag;
          if (value === null || value === undefined) throw busyError(503, notReadyMessage);
          prior = Number(value);
          prefetched = rest;
        } else {
          prior = await revision();
          if (prefetchQueries) {
            prefetched = await runReadBatch(prefetchQueries);
          }
        }
        const writes = [];
        let extraReads = 0;
        const result = await run({
          async all(sql, ...params) {
            if (isRead(sql)) {
              extraReads++;
              return all(sql, ...params);
            }
            writes.push([sql, params]);
            return [];
          },
          async batchRead(queries) {
            if (queries.length) extraReads++;
            return runReadBatch(queries);
          },
        }, prefetched);
        if (!writes.length) {
          if (prefetchQueries && typeof executeReadBatch === 'function' && extraReads === 0) {
            return result;
          }
          if (await revision() !== prior) continue;
          return result;
        }
        try {
          await executeBatch([[guardRevision, [prior]], ...writes]);
          return result;
        } catch (error) {
          if (await revision() === prior) throw error;
        }
      }
      throw busyError(503, '发布存储繁忙，请稍后重试');
    },
    close,
  };
}

export function parseLibsqlEndpoint(rawUrl, explicitToken = '') {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) throw Error('缺少 libSQL 数据库连接地址');
  const normalized = rawUrl.trim().replace(/^libsql:\/\//i, 'https://');
  let url;
  try {
    url = new URL(normalized);
  } catch {
    throw Error('libSQL 数据库连接地址无效');
  }
  if (!['https:', 'http:'].includes(url.protocol) || !url.hostname || url.hash) {
    throw Error('libSQL 数据库连接地址无效');
  }
  const token = String(explicitToken || url.searchParams.get('authToken') || '').trim();
  const basePath = url.pathname.replace(/\/+$/, '').replace(/\/v2\/pipeline$/, '');
  return {
    endpoint: `${url.origin}${basePath}/v2/pipeline`,
    authToken: token,
  };
}

function encodeLibsqlArg(value) {
  if (value === null || value === undefined) return { type: 'null' };
  if (typeof value === 'bigint') return { type: 'integer', value: value.toString() };
  if (typeof value === 'number') {
    return Number.isSafeInteger(value)
      ? { type: 'integer', value: String(value) }
      : { type: 'float', value };
  }
  if (typeof value === 'boolean') return { type: 'integer', value: value ? '1' : '0' };
  if (value instanceof Uint8Array) return { type: 'blob', base64: Buffer.from(value).toString('base64') };
  return { type: 'text', value: String(value) };
}

function decodeLibsqlCell(cell) {
  if (!cell || cell.type === 'null') return null;
  if (cell.type === 'integer' || cell.type === 'float') return Number(cell.value);
  if (cell.type === 'blob') return Buffer.from(cell.base64 || '', 'base64');
  return cell.value ?? '';
}

function decodeLibsqlRows(result) {
  const cols = result?.cols || [];
  const rows = result?.rows || [];
  return rows.map((row) => {
    const record = {};
    for (let i = 0; i < cols.length; i++) {
      record[cols[i].name] = decodeLibsqlCell(row[i]);
    }
    return record;
  });
}

function libsqlStmt(sql, params = []) {
  return params.length ? { sql, args: params.map(encodeLibsqlArg) } : { sql };
}

export function openLibsqlDatabase({ databaseUrl, authToken = '', schemaStatements = [], fetchImpl }) {
  const { endpoint, authToken: resolvedToken } = parseLibsqlEndpoint(databaseUrl, authToken);
  const runFetch = (...args) => (fetchImpl || globalThis.fetch)(...args);
  const headers = {
    'Content-Type': 'application/json',
    ...(resolvedToken && { Authorization: 'Bearer ' + resolvedToken }),
  };

  async function pipeline(requests) {
    const response = await runFetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({ requests }),
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      throw busyError(response.status >= 500 ? 503 : 500, 'libSQL 数据库请求失败');
    }
    const data = await response.json();
    if (!Array.isArray(data?.results)) {
      throw busyError(503, 'libSQL 数据库返回格式无效');
    }
    return data.results;
  }

  async function execute(sql, params = []) {
    const [first] = await pipeline([
      { type: 'execute', stmt: libsqlStmt(sql, params) },
      { type: 'close' },
    ]);
    if (first?.type !== 'ok') {
      throw Error(first?.error?.message || 'libSQL 查询执行失败');
    }
    return decodeLibsqlRows(first.response?.result);
  }

  async function runLibsqlBatch(queries, beginSql) {
    if (!queries.length) return [];
    const steps = [{ stmt: { sql: beginSql } }];
    for (let i = 0; i < queries.length; i++) {
      const [sql, params = []] = queries[i];
      steps.push({
        condition: { type: 'ok', step: i },
        stmt: libsqlStmt(sql, params),
      });
    }
    const commitStep = steps.length;
    steps.push({
      condition: { type: 'ok', step: commitStep - 1 },
      stmt: { sql: 'COMMIT' },
    });
    steps.push({
      condition: { type: 'not', cond: { type: 'ok', step: commitStep } },
      stmt: { sql: 'ROLLBACK' },
    });
    const [first] = await pipeline([
      { type: 'batch', batch: { steps } },
      { type: 'close' },
    ]);
    if (first?.type !== 'ok') {
      throw Error(first?.error?.message || 'libSQL 事务执行失败');
    }
    const batchResult = first.response?.result || {};
    const stepErrors = batchResult.step_errors || [];
    for (let i = 0; i <= commitStep; i++) {
      if (stepErrors[i]) {
        throw Error(stepErrors[i].message || 'libSQL 事务步骤执行失败');
      }
    }
    const stepResults = batchResult.step_results || [];
    return queries.map((_, idx) => decodeLibsqlRows(stepResults[idx + 1]));
  }

  const executeBatch = (queries) => runLibsqlBatch(queries, 'BEGIN IMMEDIATE');
  const executeReadBatch = (queries) => runLibsqlBatch(queries, 'BEGIN');

  let initPromise;
  async function ensureReady() {
    if (!Array.isArray(schemaStatements) || !schemaStatements.length) return;
    if (!initPromise) {
      initPromise = executeBatch(schemaStatements.map((sql) => [sql, []])).catch((error) => {
        initPromise = undefined;
        throw error;
      });
    }
    await initPromise;
  }

  return createOptimisticSqlDb({
    execute,
    executeBatch,
    executeReadBatch,
    ensureReady,
    notReadyMessage: 'libSQL 发布数据库尚未初始化',
  });
}

export function isNeonPostgresUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const url = new URL(rawUrl.trim());
    return ['postgres:', 'postgresql:'].includes(url.protocol)
      && /^[a-z0-9.-]+\.neon\.tech$/i.test(url.hostname)
      && !url.hash;
  } catch {
    return false;
  }
}

export function openNeonHttpDatabase({ databaseUrl, schemaStatements = [], fetchImpl }) {
  if (!isNeonPostgresUrl(databaseUrl)) throw Error('Neon PostgreSQL 连接地址无效');
  const trimmed = databaseUrl.trim();
  const parsed = new URL(trimmed);
  const endpoint = `https://${parsed.hostname}/sql`;
  const runFetch = (...args) => (fetchImpl || globalThis.fetch)(...args);
  const headers = {
    'Content-Type': 'application/json',
    'Neon-Connection-String': trimmed,
  };

  async function postJson(body) {
    const response = await runFetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
    });
    const text = await response.text();
    let data;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!response.ok) {
      throw Error(data?.message || 'Neon PostgreSQL 请求失败');
    }
    return data;
  }

  async function execute(sql, params = []) {
    const data = await postJson({ query: toPostgresPlaceholders(sql), params });
    return Array.isArray(data?.rows) ? data.rows : [];
  }

  async function executeBatch(queries) {
    if (!queries.length) return [];
    const data = await postJson({
      queries: queries.map(([sql, params = []]) => ({
        query: toPostgresPlaceholders(sql),
        params,
      })),
    });
    const results = Array.isArray(data?.results) ? data.results : [];
    return results.map((entry) => (Array.isArray(entry?.rows) ? entry.rows : []));
  }

  let initPromise;
  async function ensureReady() {
    if (!Array.isArray(schemaStatements) || !schemaStatements.length) return;
    if (!initPromise) {
      const statements = [
        ['SELECT pg_advisory_xact_lock(718782341)', []],
        ...schemaStatements.map((sql) => [sql, []]),
        ...rlsStatements.map((sql) => [sql, []]),
      ];
      initPromise = executeBatch(statements).catch((error) => {
        initPromise = undefined;
        throw error;
      });
    }
    await initPromise;
  }

  return createOptimisticSqlDb({
    execute,
    executeBatch,
    executeReadBatch: executeBatch,
    ensureReady,
    notReadyMessage: 'PostgreSQL 发布数据库尚未初始化',
  });
}
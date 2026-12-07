import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const minute = 60000;
const hour = 60 * minute;
const day = 24 * hour;
const verificationLifetime = 5 * minute;
export const challengeOrigin = 'https://challenges.cloudflare.com';
const digest = (value) => createHash('sha256').update(value).digest('hex');
const validToken = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{32}$/.test(value);
const secretsEqual = (a, b) => timingSafeEqual(Buffer.from(digest(a)), Buffer.from(digest(b)));

function serviceError(status, message) {
  return Object.assign(new Error(message), { status });
}

export const quotaSchema = [
  `CREATE TABLE IF NOT EXISTS subgraft_quota (
    id TEXT PRIMARY KEY,
    expires BIGINT NOT NULL,
    count INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS subgraft_quota_expiry ON subgraft_quota (expires)',
];

function integer(env, key, defaultValue, min = 1) {
  if (!env[key]) return defaultValue;
  const value = Number(env[key]);
  if (!Number.isSafeInteger(value) || value < min) throw Error(key + ' 设置无效');
  return value;
}

export function createProtection({ publicMode, publicUrl, allowedOrigins, driver }, env) {
  const rateLimit = env.SUBGRAFT_RATE_LIMIT || '';
  if (!['', '0', '1'].includes(rateLimit)) throw Error('SUBGRAFT_RATE_LIMIT 须为 0 或 1');
  const turnstile = env.SUBGRAFT_TURNSTILE ? env.SUBGRAFT_TURNSTILE === '1' : publicMode;
  if (env.SUBGRAFT_TURNSTILE && !['0', '1'].includes(env.SUBGRAFT_TURNSTILE)) throw Error('SUBGRAFT_TURNSTILE 须为 0 或 1');
  if (turnstile && (!env.TURNSTILE_SECRET_KEY || !env.TURNSTILE_SITE_KEY)) {
    throw Error('启用 Turnstile 需要配置站点密钥和服务端密钥');
  }
  if (turnstile && !publicUrl && !allowedOrigins.some((origin) => origin !== '*')) {
    throw Error('启用 Turnstile 需要配置公开站点地址或允许来源');
  }
  const options = {
    publicUrl, allowedOrigins,
    turnstileSecret: turnstile ? env.TURNSTILE_SECRET_KEY : '',
    createPerIp: integer(env, 'SUBGRAFT_CREATE_PER_IP_HOUR', 10),
    globalPerMinute: integer(env, 'SUBGRAFT_REQUESTS_GLOBAL_PER_MINUTE', 300),
    apiPerIp: integer(env, 'SUBGRAFT_REQUESTS_PER_IP_MINUTE', 50),
    managementPerIp: integer(env, 'SUBGRAFT_MANAGEMENT_PER_IP_MINUTE', 20),
    managementPerPublication: integer(env, 'SUBGRAFT_MANAGEMENT_PER_PUBLICATION_MINUTE', 10),
    managementRotations: integer(env, 'SUBGRAFT_MANAGEMENT_ROTATIONS_PER_HOUR', 4),
    readsPerLink: integer(env, 'SUBGRAFT_REQUESTS_PER_LINK_MINUTE', 30),
    refreshPerDay: integer(env, 'SUBGRAFT_UPSTREAM_REQUESTS_PER_DAY', 1500),
  };
  const requestLimits = rateLimit === '1' || rateLimit !== '0' && publicMode;

  async function budget(tx, key, interval, limit, cost, now) {
    const end = Math.floor(now / interval) * interval + interval;
    const id = key + ':' + end;
    const [row] = await tx.all('SELECT count FROM subgraft_quota WHERE id = ?', id);
    if (Number(row?.count || 0) + cost > limit) return false;
    await tx.all('INSERT INTO subgraft_quota (id, expires, count) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET count = subgraft_quota.count + EXCLUDED.count',
      id, end, cost);
    return true;
  }

  async function rate(tx, key, interval, limit, now) {
    if (!await budget(tx, key, interval, limit, 1, now)) throw serviceError(429, '请求过于频繁，请稍后重试');
  }

  function signVerification(browser, expires) {
    return createHmac('sha256', options.turnstileSecret)
      .update(`subgraft-turnstile:${options.publicUrl}:${browser}:${expires}`).digest('hex');
  }

  async function verifyChallenge({ challenge: proof, verification }, browser) {
    const canShare = validToken(browser) && options.turnstileSecret;
    if (canShare && typeof verification === 'string' && /^\d{13}\.[a-f0-9]{64}$/.test(verification)) {
      const [expires, signature] = verification.split('.');
      if (Number(expires) > Date.now() && secretsEqual(signature, signVerification(browser, expires))) return;
    }
    if (typeof proof !== 'string' || !proof || proof.length > 2048) throw serviceError(403, '请完成人机验证');
    try {
      const verify = async () => {
        const res = await fetch(challengeOrigin + '/turnstile/v0/siteverify', {
          method: 'POST', body: new URLSearchParams({ secret: options.turnstileSecret, response: proof }),
          redirect: 'manual', signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) return false;
        const result = await res.json();
        return result.success && options.allowedOrigins.concat(options.publicUrl || []).some((origin) => {
          if (!origin || origin === '*') return false;
          try {
            return new URL(origin).hostname === result.hostname;
          } catch {
            return false;
          }
        });
      };
      if (await verify(proof)) {
        if (!canShare) return;
        const expires = Date.now() + verificationLifetime;
        return { token: `${expires}.${signVerification(browser, expires)}`, expires };
      }
    } catch {}
    throw serviceError(403, '人机验证失败，请重试');
  }

  function prepareBatch(entries, now) {
    const resolved = entries.map((entry) => {
      const end = Math.floor(now / entry.interval) * entry.interval + entry.interval;
      return { ...entry, end, id: entry.key + ':' + end, cost: entry.cost ?? 1 };
    });
    const ids = [...new Set(resolved.map((entry) => entry.id))];
    const placeholders = ids.map(() => '?').join(', ');
    return {
      resolved,
      query: ids.length ? [`SELECT id, count FROM subgraft_quota WHERE id IN (${placeholders})`, ids] : null,
    };
  }

  async function applyBatch(tx, resolved, rows, now) {
    const counts = new Map((rows || []).map((row) => [row.id, Number(row.count || 0)]));
    if (resolved.some((entry) => entry.cleanupOnMissing && !counts.has(entry.id))) {
      await cleanup(tx, now);
    }
    for (const entry of resolved) {
      const next = (counts.get(entry.id) || 0) + entry.cost;
      if (next > entry.limit) throw serviceError(429, entry.message || '请求过于频繁，请稍后重试');
      counts.set(entry.id, next);
    }
    for (const entry of resolved) {
      await tx.all(
        'INSERT INTO subgraft_quota (id, expires, count) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET count = subgraft_quota.count + EXCLUDED.count',
        entry.id,
        entry.end,
        entry.cost,
      );
    }
  }

  async function chargeBatch(tx, entries, now, prefetchedRows = null) {
    if (!entries.length) return;
    const { resolved, query } = prepareBatch(entries, now);
    const rows = prefetchedRows ?? await tx.all(query[0], ...query[1]);
    await applyBatch(tx, resolved, rows, now);
  }

  async function chargeApi(open, ip, create = false) {
    const { db } = await open();
    const now = Date.now();
    const ipHash = digest(ip);
    const entries = [
      { key: 'all', interval: minute, limit: options.globalPerMinute, cleanupOnMissing: true },
      { key: 'ip:' + ipHash, interval: minute, limit: options.apiPerIp },
    ];
    if (create) entries.push({ key: 'new:' + ipHash, interval: hour, limit: options.createPerIp });
    const { resolved, query } = prepareBatch(entries, now);
    await db.transaction(async (tx, prefetched) => {
      const rows = prefetched ? prefetched[0] : await tx.all(query[0], ...query[1]);
      await applyBatch(tx, resolved, rows, now);
    }, { prefetch: query ? [query] : undefined });
  }

  async function initialize(db) {
    await db.transaction(async (tx) => {
      for (const statement of quotaSchema) await tx.all(statement);
      if (driver === 'postgres') await tx.all('ALTER TABLE subgraft_quota ENABLE ROW LEVEL SECURITY');
    });
  }

  async function authorizeManagement(db, ip, now, lookup, { includeApi = false, lookupPrefetch = null, resolveLookup = null } = {}) {
    const ipHash = digest(ip);
    const preEntries = [];
    if (includeApi && requestLimits) {
      preEntries.push(
        { key: 'all', interval: minute, limit: options.globalPerMinute, cleanupOnMissing: true },
        { key: 'ip:' + ipHash, interval: minute, limit: options.apiPerIp },
      );
    }
    preEntries.push({ key: 'manage-ip:' + ipHash, interval: minute, limit: options.managementPerIp });
    const { resolved, query } = prepareBatch(preEntries, now);
    const prefetch = [
      ...(query ? [query] : []),
      ...(Array.isArray(lookupPrefetch) ? lookupPrefetch : []),
    ];
    const outcome = await db.transaction(async (tx, prefetched) => {
      const quotaRows = prefetched && query ? prefetched[0] : null;
      await applyBatch(tx, resolved, quotaRows ?? (query ? await tx.all(query[0], ...query[1]) : []), now);
      let row;
      try {
        row = prefetched && resolveLookup && Array.isArray(lookupPrefetch)
          ? resolveLookup(prefetched.slice(query ? 1 : 0))
          : await lookup(tx);
      } catch (error) {
        if (error?.status) return { error };
        throw error;
      }
      if (!await budget(tx, 'manage-pub:' + row.id, minute, options.managementPerPublication, 1, now)) {
        return { error: serviceError(429, '请求过于频繁，请稍后重试') };
      }
      return { row };
    }, { prefetch: prefetch.length ? prefetch : undefined });
    if (outcome.error) throw outcome.error;
    return outcome.row;
  }

  async function chargeRotation(tx, id, now) {
    if (!await budget(tx, 'manage-rotate:' + id, hour, options.managementRotations, 1, now)) {
      throw serviceError(429, '管理令牌换发过于频繁，请稍后重试');
    }
  }

  async function chargeUpstream(tx, now) {
    if (!await budget(tx, 'upstream', day, options.refreshPerDay, 1, now)) {
      throw serviceError(429, '今日刷新次数已达上限');
    }
  }

  function chargePull(tx, id, now) {
    return rate(tx, 'read:' + id, minute, options.readsPerLink, now);
  }

  function cleanup(tx, now) {
    return tx.all('DELETE FROM subgraft_quota WHERE expires <= ?', now);
  }

  return {
    ...(turnstile && {
      turnstileSiteKey: env.TURNSTILE_SITE_KEY,
      verifyChallenge,
    }),
    ...(rateLimit !== '0' && {
      ...(driver !== 'd1' && { initialize }),
      authorizeManagement,
      chargesApiInAuthorize: true,
      chargeRotation,
      cleanup,
    }),
    ...(requestLimits && {
      chargeApi,
      chargePull,
      chargeUpstream,
      requestsPerLinkMinute: options.readsPerLink,
    }),
  };
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { createProtection } from './index.mjs';
import { createServer } from '../../src/server/server.mjs';
import { publicationOptions } from '../../src/server/publications.mjs';
import { createPreset } from '../../src/server/presets.mjs';

const fixtureEnv = {
  SUBGRAFT_PROTECTION: '1',
  SUBGRAFT_RATE_LIMIT: '1',
  SUBGRAFT_TURNSTILE: '0',
};
const protect = (overrides = {}) => publicationOptions({ ...fixtureEnv, ...overrides }, { createProtection }).protection;
const source = (id, name) => ({ id, name, url: 'https://nodes.example/first' });
const listen = (app) => new Promise((resolve) => app.listen(0, '127.0.0.1', () => resolve('http://127.0.0.1:' + app.address().port)));
const close = (app) => new Promise((resolve) => { app.closeAllConnections(); app.close(resolve); });
const post = (url, data, managementToken) => fetch(url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(managementToken && { 'X-SubGraft-Management': managementToken }) },
  body: JSON.stringify(data),
});
const good = () => ({ status: 200, text: 'ss://YWVzLTEyOC1nY206cGFzcw@proxy.example:443#One', headers: {} });

test('onboarding verifies without an upstream request and shares verification with refresh and first publish', async (t) => {
  const browser = 'a'.repeat(32);
  const checks = [];
  let upstreamRequests = 0;
  const originalFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) => {
    if (url !== 'https://challenges.cloudflare.com/turnstile/v0/siteverify') return originalFetch(url, options);
    const proof = options.body.get('response');
    checks.push(proof);
    return Response.json({ success: proof === 'fixture-proof', hostname: '127.0.0.1' });
  });
  const app = createServer({
    sqlitePath: ':memory:', protection: protect({ SUBGRAFT_TURNSTILE: '1', SUBGRAFT_RATE_LIMIT: '0',
      SUBGRAFT_ALLOWED_ORIGINS: 'http://127.0.0.1', TURNSTILE_SECRET_KEY: 'fixture-secret', TURNSTILE_SITE_KEY: 'fixture-site' }),
    request: async () => { upstreamRequests++; return good(); },
  });
  const url = await listen(app);
  const send = (route, data, id = browser) => fetch(url + '/api/' + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SubGraft-Browser': id }, body: JSON.stringify(data),
  });
  try {
    const input = { client: 'clash', config: createPreset('clash', 'simple'), sources: [source('one', 'First')] };
    assert.equal((await send('source', input)).status, 403);
    assert.equal((await send('verify', {})).status, 403);
    const onboarded = await send('verify', { challenge: 'fixture-proof' });
    assert.equal(onboarded.status, 200);
    assert.equal(upstreamRequests, 0);
    const { verification } = await onboarded.json();
    assert.ok(verification.expires > Date.now());
    const verified = { ...input, verification: verification.token };
    assert.equal((await send('source', verified)).status, 200);
    assert.equal((await send('publish', verified, 'b'.repeat(32))).status, 403);
    assert.equal((await send('publish', { ...verified, verification: verification.token.slice(0, -1) })).status, 403);
    const result = await send('publish', verified);
    assert.equal(result.status, 201);
    const { managementToken } = await result.json();
    assert.equal((await post(url + '/api/publish', input, managementToken)).status, 200);
    assert.deepEqual(checks, ['fixture-proof']);
  } finally { await close(app); }
});

test('management token rotation preserves the read link and is rate limited across token changes', async () => {
  const app = createServer({ sqlitePath: ':memory:', protection: protect({ SUBGRAFT_MANAGEMENT_ROTATIONS_PER_HOUR: '1', SUBGRAFT_MANAGEMENT_PER_PUBLICATION_MINUTE: '5' }) });
  const url = await listen(app);
  try {
    const body = { client: 'clash', config: createPreset('clash', 'simple') };
    const pub = await (await post(url + '/api/publish', body)).json();
    const manage = (action, token, data = {}) => post(url + '/api/publish/' + action, data, token);
    const rotated = await manage('rotate-management', pub.managementToken);
    assert.equal(rotated.status, 200);
    const { managementToken } = await rotated.json();
    assert.notEqual(managementToken, pub.managementToken);
    assert.equal((await manage('draft', pub.managementToken)).status, 404);
    const draft = await (await manage('draft', managementToken, { readToken: pub.readToken })).json();
    assert.ok(draft.matches);
    assert.equal(draft.config.templateId, 'simple');
    assert.equal((await fetch(pub.url)).status, 200);
    assert.equal((await manage('rotate-management', managementToken)).status, 429);
    assert.equal((await manage('status', managementToken)).status, 200);
    assert.equal((await manage('status', managementToken)).status, 200);
    assert.equal((await manage('status', managementToken)).status, 429);
  } finally { await close(app); }
});

test('invalid management attempts count toward the per-IP limit', async () => {
  const app = createServer({ sqlitePath: ':memory:', protection: protect({ SUBGRAFT_MANAGEMENT_PER_IP_MINUTE: '2' }) });
  const url = await listen(app);
  try {
    const body = { client: 'clash', config: createPreset('clash', 'simple') };
    const pub = await (await post(url + '/api/publish', body)).json();
    assert.equal((await post(url + '/api/publish/draft', {}, 'invalid')).status, 404);
    assert.equal((await post(url + '/api/publish', body, 'invalid')).status, 404);
    assert.equal((await post(url + '/api/publish/draft', {}, pub.managementToken)).status, 429);
  } finally { await close(app); }
});

test('the module enforces upstream, per-link and API budgets', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1795000000000 });
  const app = createServer({
    sqlitePath: ':memory:', request: async () => good(),
    protection: protect({
      SUBGRAFT_REQUESTS_PER_IP_MINUTE: '5',
      SUBGRAFT_REQUESTS_PER_LINK_MINUTE: '1',
      SUBGRAFT_UPSTREAM_REQUESTS_PER_DAY: '1',
    }),
  });
  const url = await listen(app);
  try {
    const health = await (await fetch(url + '/api/health')).json();
    assert.equal(health.requestsPerLinkMinute, 1);
    const body = {
      client: 'clash',
      config: createPreset('clash', 'simple'),
      sources: [source('one', 'First')],
    };
    assert.equal((await post(url + '/api/source', body)).status, 200);
    const secondRefresh = await post(url + '/api/source', body);
    assert.equal(secondRefresh.status, 429);
    assert.match((await secondRefresh.json()).error, /今日刷新次数/);
    const published = await post(url + '/api/publish', body);
    assert.equal(published.status, 201);
    const { url: pullUrl } = await published.json();
    assert.equal((await fetch(pullUrl)).status, 200);
    assert.equal((await fetch(pullUrl)).status, 429);
    const parsed = await post(url + '/api/parse-nodes', { client: 'clash', text: good().text });
    assert.equal(parsed.status, 429);
    assert.match((await parsed.json()).error, /请求过于频繁/);
  } finally { await close(app); }
});

test('the rate limit switch gates request, upstream and management quotas independently of publication capacity', async () => {
  assert.equal(protect({ SUBGRAFT_RATE_LIMIT: '1' }).requestsPerLinkMinute, 30);
  assert.throws(() => protect({ SUBGRAFT_RATE_LIMIT: 'true' }), /SUBGRAFT_RATE_LIMIT/);
  const app = createServer({
    sqlitePath: ':memory:', publicMode: true, maxPublications: 1,
    protection: protect({ SUBGRAFT_RATE_LIMIT: '0', SUBGRAFT_REQUESTS_PER_IP_MINUTE: '1',
      SUBGRAFT_UPSTREAM_REQUESTS_PER_DAY: '1', SUBGRAFT_MANAGEMENT_PER_IP_MINUTE: '1', SUBGRAFT_MANAGEMENT_ROTATIONS_PER_HOUR: '1' }),
    key: Buffer.alloc(32, 7).toString('base64'), request: async () => good(),
  });
  const url = await listen(app);
  try {
    const body = { client: 'clash', config: createPreset('clash', 'simple'), sources: [source('one', 'First')] };
    const created = await post(url + '/api/publish', body);
    assert.equal(created.status, 201);
    const pub = await created.json();
    assert.equal((await fetch(pub.url)).status, 200);
    assert.equal((await fetch(pub.url)).status, 200);
    const rotate = (token) => post(url + '/api/publish/rotate-management', {}, token);
    const rotated = await (await rotate(pub.managementToken)).json();
    assert.equal((await rotate(rotated.managementToken)).status, 200);
    assert.equal((await post(url + '/api/publish', body)).status, 503);
  } finally { await close(app); }
});

test('Turnstile verifyChallenge ignores wildcard SUBGRAFT_ALLOWED_ORIGINS=* and validates real hostnames', async (t) => {
  const originalFetch = globalThis.fetch;
  let hostname = 'subgraft.example';
  t.mock.method(globalThis, 'fetch', (url, options) => {
    if (url !== 'https://challenges.cloudflare.com/turnstile/v0/siteverify') return originalFetch(url, options);
    return Response.json({ success: true, hostname });
  });
  const app = createServer({
    sqlitePath: ':memory:',
    publicUrl: 'https://subgraft.example',
    allowedOrigins: ['*'],
    protection: protect({
      SUBGRAFT_TURNSTILE: '1',
      SUBGRAFT_RATE_LIMIT: '0',
      SUBGRAFT_PUBLIC_URL: 'https://subgraft.example',
      SUBGRAFT_ALLOWED_ORIGINS: '*',
      TURNSTILE_SECRET_KEY: 'fixture-secret',
      TURNSTILE_SITE_KEY: 'fixture-site',
    }),
  });
  const url = await listen(app);
  try {
    const okRes = await post(url + '/api/verify', { challenge: 'valid-proof' });
    assert.equal(okRes.status, 200);
    assert.equal((await okRes.json()).ok, true);

    hostname = 'evil.example';
    const badRes = await post(url + '/api/verify', { challenge: 'valid-proof' });
    assert.equal(badRes.status, 403);
  } finally {
    await close(app);
  }
});

test('batched quota checks execute chargeApi and authorizeManagement in a single transaction while keeping invalid attempt accounting', async () => {
  const { openDatabase } = await import('../../src/server/storage/database.mjs');
  const rawDb = await openDatabase({ driver: 'sqlite', sqlitePath: ':memory:' });
  let txCount = 0;
  const countedDb = {
    all: (...args) => rawDb.all(...args),
    transaction: (run) => {
      txCount++;
      return rawDb.transaction(run);
    },
    close: () => rawDb.close(),
  };
  const app = createServer({
    sqlitePath: ':memory:',
    openDatabase: async () => countedDb,
    protection: protect({ SUBGRAFT_MANAGEMENT_PER_IP_MINUTE: '3' }),
  });
  const url = await listen(app);
  try {
    const body = { client: 'clash', config: createPreset('clash', 'simple') };
    const pub = await (await post(url + '/api/publish', body)).json();

    // Normal API charge (global + ip) runs in 1 transaction
    txCount = 0;
    const parsed = await post(url + '/api/parse-nodes', { client: 'clash', text: good().text });
    assert.equal(parsed.status, 200);
    assert.equal(txCount, 1);

    // Valid management status check (global + ip + manage-ip + lookup + manage-pub) runs in 1 transaction
    txCount = 0;
    const statusOk = await post(url + '/api/publish/status', { readToken: pub.readToken }, pub.managementToken);
    assert.equal(statusOk.status, 200);
    assert.equal(txCount, 1);

    // Invalid management attempts run in 1 transaction and still commit manage-ip
    txCount = 0;
    assert.equal((await post(url + '/api/publish/status', {}, 'invalid')).status, 404);
    assert.equal(txCount, 1);
    assert.equal((await post(url + '/api/publish/status', {}, 'invalid')).status, 404);

    // 4th management request in the same minute hits manage-ip limit (3/min)
    assert.equal((await post(url + '/api/publish/status', {}, pub.managementToken)).status, 429);
  } finally {
    await close(app);
  }
});

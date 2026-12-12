import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import dns from 'node:dns/promises';
import YAML from 'yaml';
import { createServer } from '../src/server/server.mjs';
import { publicationOptions } from '../src/server/publications.mjs';
import { createPreset } from '../src/server/presets.mjs';
import { CLIENTS, isSingboxClient, newRule } from '../src/shared/model.js';
import { compile, mergeNodes, parseNodes } from '../src/shared/compiler.js';
import { fetchSource, parseUpstream, parseUserinfo, userinfoHeader } from '../src/server/subscriptions.mjs';
import { openDatabase } from '../src/server/storage/database.mjs';
import { openVault } from '../src/server/storage/objects.mjs';
import { publicAddress, publicAddresses, upstreamRequest } from '../src/server/upstream.mjs';

const addr = 'https://nodes.example/first';
const sample = (name, host = 'proxy.example') => 'ss://YWVzLTEyOC1nY206cGFzcw@' + host + ':443#' + name;
const source = (id, name, url = addr) => ({ id, name, url });
const listen = (app) => new Promise((resolve) => app.listen(0, '127.0.0.1', () => resolve('http://127.0.0.1:' + app.address().port)));
const close = (app) => new Promise((resolve) => { app.closeAllConnections(); app.close(resolve); });
const post = (url, data, managementToken, browser) => fetch(url, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    ...(managementToken && { 'X-SubGraft-Management': managementToken }),
    ...(browser && { 'X-SubGraft-Browser': browser }),
  },
  body: JSON.stringify(data),
});
const good = (text = sample('One'), info = 'upload=4; download=5; total=100; expire=1700000000') => ({
  status: 200, text, headers: { 'subscription-userinfo': info },
});

test('Sub-Store emits native nodes for all six targets', async () => {
  for (const client of Object.keys(CLIENTS)) {
    const { nodes: [node], warnings } = await parseUpstream(sample('One'), client);
    assert.equal(node.tag || node.name, 'One', client);
    assert.deepEqual(warnings, []);
  }
});

test('Base64 subscriptions decode before native parsing for all six targets', async () => {
  const raw = [sample('节点'), sample('Two')].join('\r\n');
  const padded = Buffer.from(raw + '\n').toString('base64');
  assert.match(padded, /=+$/);
  const wrapped = '\uFEFF' + padded.match(/.{1,24}/g).join('\r\n');
  const urlSafe = Buffer.from(raw).toString('base64url');
  for (const client of Object.keys(CLIENTS)) {
    for (const encoded of [wrapped, urlSafe]) {
      const { nodes, warnings } = await parseUpstream(encoded, client);
      assert.deepEqual(nodes.map((node) => node.tag || node.name), ['节点', 'Two'], client);
      assert.deepEqual(warnings, []);
    }
  }
  await assert.rejects(parseUpstream('abcd=', 'loon'), /Base64/);
});

test('mixed Base64 VLESS subscriptions retain compatible nodes through import, refresh and pull', async () => {
  const vless = 'vless://00000000-0000-4000-8000-000000000001@proxy.example:443'
    + '?security=reality&sni=example.com&pbk=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&sid=abcdef12&fp=chrome';
  const xhttp = vless + '&type=xhttp&mode=auto#Unsupported';
  const tcp = vless + '&type=tcp&flow=xtls-rprx-vision#Compatible';
  const text = Buffer.from([xhttp, tcp].join('\n')).toString('base64');
  const app = createServer({ sqlitePath: ':memory:', request: async () => good(text) });
  const url = await listen(app);
  try {
    for (const client of ['singbox', 'quantumultx']) {
      const config = createPreset(client, 'simple');
      const sources = [{ ...source('mixed', 'Mixed'), remote: false }];
      const imported = await post(url + '/api/parse-nodes', { client, text });
      assert.equal(imported.status, 200, client);
      const { nodes, warnings } = await imported.json();
      assert.deepEqual(nodes.map((node) => node.tag || node.name), ['Compatible'], client);
      assert.equal(warnings.length, 1, client);
      assert.match(warnings[0], /已跳过 1 个/);
      await assert.rejects(parseUpstream(xhttp, client), /无法解析订阅节点/);
      const refresh = await post(url + '/api/source', { client, sources });
      assert.equal(refresh.status, 200, client);
      const { entries: [entry] } = await refresh.json();
      assert.deepEqual(entry.nodes, nodes, client);
      assert.deepEqual(entry.warnings, warnings, client);
      const localCompiled = compile(
        { ...config, nodes: client === 'quantumultx' ? [] : entry.nodes, nodeWarnings: entry.warnings.map((w) => 'Mixed：' + w) },
        client,
        { mode: 'full', remoteSubscriptions: client === 'quantumultx' ? sources : [] },
      );
      assert.deepEqual(localCompiled.errors, [], client);
      if (client !== 'quantumultx') assert.ok(localCompiled.warnings.includes('Mixed：' + warnings[0]), client);
      const published = await post(url + '/api/publish', { client, config, sources });
      assert.equal(published.status, 201, client);
      const pull = await fetch((await published.json()).url);
      assert.equal(pull.status, 200, client);
      const output = await pull.text();
      if (client === 'quantumultx') {
        assert.ok(output.includes(addr));
        assert.doesNotMatch(output, /Compatible/);
      } else assert.match(output, /Compatible/);
      assert.doesNotMatch(output, /Unsupported/);
    }
    const full = await parseUpstream(text, 'clash');
    assert.deepEqual(full.nodes.map((node) => node.name), ['Unsupported', 'Compatible']);
    assert.deepEqual(full.warnings, []);
    const hysteriaWithObfs = 'hysteria2://test@proxy.example:443?obfs=salamander&obfs-password=demo#Hy2Salamander';
    const hysteriaWithPorts = 'hysteria2://test@proxy.example:443?mport=20000-30000&hop-interval=30s&upmbps=50&downmbps=300#Hy2Hop';
    const hysteriaUnsupportedObfs = 'hysteria2://test@proxy.example:443?obfs=gecko&obfs-password=demo#UnsupportedObfs';
    const xray = await parseUpstream([hysteriaWithObfs, hysteriaWithPorts, hysteriaUnsupportedObfs, sample('Compatible')].join('\n'), 'xray');
    assert.deepEqual(xray.nodes.map(({ tag }) => tag), ['Hy2Salamander', 'Hy2Hop', 'Compatible']);
    assert.equal(xray.nodes[0].streamSettings.finalmask.udp[0].type, 'salamander');
    assert.deepEqual(xray.nodes[1].streamSettings.finalmask.quicParams, {
      congestion: 'brutal',
      brutalUp: '50 mbps',
      brutalDown: '300 mbps',
      udpHop: { port: '20000-30000', interval: 30 },
    });
    assert.match(xray.warnings[0], /已跳过 1 个/);
    await assert.rejects(() => parseUpstream(hysteriaUnsupportedObfs, 'xray'), /Xray 暂不支持参数或协议 obfs/);
  } finally { await close(app); }
});

test('subscription snapshots are restored and updated with the original management token', async () => {
  const methods = [];
  const app = createServer({ sqlitePath: ':memory:', request: async (_url, { method }) => {
    methods.push(method);
    return good(Buffer.from(sample('Live')).toString('base64'));
  } });
  const url = await listen(app);
  try {
    const config = createPreset('loon', 'simple');
    const feed = source('one', 'First');
    const imported = await post(url + '/api/parse-nodes', {
      client: 'loon', text: Buffer.from(sample('Live')).toString('base64'),
    });
    assert.equal(imported.status, 200);
    const { entries: [{ nodes }] } = await (await post(url + '/api/source', { client: 'loon', sources: [feed] })).json();
    assert.equal(nodes[0].name, 'Live');
    assert.deepEqual((await imported.json()).nodes, nodes);
    const info = { upload: 4, download: 5, total: 100, expire: 1700000000 };
    const updatedAt = '2026-11-30T00:00:00.000Z';
    const input = { client: 'loon', config, sources: [{ ...feed, nodes, info, updatedAt }] };
    const publication = await post(url + '/api/publish', input);
    assert.equal(publication.status, 201);
    const { url: pullUrl, readToken, managementToken } = await publication.json();
    const getDraft = async () => (await post(url + '/api/publish/draft', {}, managementToken)).json();
    assert.deepEqual((await getDraft()).sources, input.sources);
    assert.equal((await getDraft()).url, pullUrl);
    assert.equal((await post(url + '/api/publish/draft', {}, readToken)).status, 404);
    const pull = await fetch(pullUrl);
    assert.equal(pull.status, 200);
    assert.ok((await pull.text()).includes(addr));
    const synced = await getDraft();
    assert.equal(synced.sourceStats[0].nodeCount, 1);
    assert.deepEqual(synced.sourceStats[0].info, info);
    assert.deepEqual(methods, ['GET']);

    const update = await post(url + '/api/publish', { ...input, sources: [feed] }, managementToken);
    assert.equal(update.status, 200);
    assert.deepEqual((await getDraft()).sources, input.sources);
    const replaced = { ...feed, url: 'https://nodes.example/replacement' };
    assert.equal((await post(url + '/api/publish', { ...input, sources: [replaced] }, managementToken)).status, 200);
    assert.deepEqual((await getDraft()).sources, [replaced]);
    assert.equal((await post(url + '/api/publish', { ...input, sources: [], sourceIds: [] }, managementToken)).status, 200);
    assert.deepEqual((await getDraft()).sources, []);
  } finally { await close(app); }
});

test('PostgreSQL timestamp strings allow updating and pulling the original publication before its first use', async () => {
  const db = await openDatabase({ driver: 'sqlite', sqlitePath: ':memory:' });
  const adapt = (connection) => ({
    async all(sql, ...params) {
      return (await connection.all(sql, ...params)).map((row) => Object.hasOwn(row, 'last_used')
        ? { ...row, created: String(row.created), last_used: String(row.last_used), built: String(row.built), lease_until: String(row.lease_until) }
        : row);
    },
  });
  const app = createServer({
    sqlitePath: ':memory:',
    openDatabase: () => ({ ...adapt(db), transaction: (run) => db.transaction((tx) => run(adapt(tx))), close: () => db.close() }),
    request: async () => good(),
  });
  const origin = await listen(app);
  try {
    const body = { client: 'clash', config: createPreset('clash', 'simple'), sources: [source('one', 'First')] };
    const created = await post(origin + '/api/publish', body);
    assert.equal(created.status, 201);
    const { url, readToken, managementToken } = await created.json();
    const status = await post(origin + '/api/publish/status', { readToken }, managementToken);
    assert.equal(status.status, 200);
    assert.equal((await status.json()).matches, true);
    const updated = await post(origin + '/api/publish', body, managementToken);
    assert.equal(updated.status, 200);
    const result = await updated.json();
    assert.equal(result.version, 2);
    assert.equal(result.url, undefined);
    assert.equal(result.managementToken, undefined);
    const pulled = await fetch(url);
    assert.equal(pulled.status, 200);
    assert.equal(YAML.parse(await pulled.text())['proxy-providers'].First.url, addr);
    const [row] = await db.all('SELECT last_used FROM subgraft_publication');
    assert.ok(row.last_used > 0);
  } finally { await close(app); }
});

test('a saved link upgrades a digest-only publication without changing the link', async () => {
  const key = Buffer.alloc(32, 3).toString('base64');
  const vault = await openVault({ key });
  const db = await openDatabase({ driver: 'sqlite', sqlitePath: ':memory:' });
  const app = createServer({ key, openDatabase: () => db, request: async () => good() });
  const origin = await listen(app);
  try {
    const body = { client: 'clash', config: createPreset('clash', 'simple'), sources: [source('one', 'First')] };
    const { managementToken, readToken, url } = await (await post(origin + '/api/publish', body)).json();
    const [row] = await db.all('SELECT id FROM subgraft_publication');
    await db.all('UPDATE subgraft_publication SET binding = ? WHERE id = ?', vault.seal({ type: 'default' }, row.id), row.id);
    const getDraft = async (data = {}) => (await post(origin + '/api/publish/draft', data, managementToken)).json();
    assert.equal((await getDraft()).url, undefined);
    assert.equal((await getDraft({ readToken: 'x'.repeat(32) })).url, undefined);
    assert.equal((await getDraft({ readToken })).url, url);
    assert.equal((await getDraft()).url, url);
    assert.equal((await fetch(url)).status, 200);
  } finally { await close(app); }
});

test('testing the selected database verifies write, read and removal without creating a publication', async () => {
  const db = await openDatabase({ driver: 'sqlite', sqlitePath: ':memory:' });
  const writes = new Map();
  const operations = [];
  const objects = {
    async put(binding, id, value) {
      operations.push('write');
      assert.equal(binding.database, 'subscriptions');
      assert.equal(binding.host, 'db.fixture.supabase.co');
      if (binding.password !== 'fixture-password') throw Error('PostgreSQL 发布存储操作失败');
      writes.set(id, value);
    },
    async get(_binding, id) { operations.push('read'); return writes.get(id); },
    async remove(_binding, id) { operations.push('remove'); writes.delete(id); },
  };
  const app = createServer({ sqlitePath: ':memory:', openDatabase: () => db, objects });
  const origin = await listen(app);
  try {
    const endpoint = origin + '/api/storage/test';
    const testDatabase = (password) => post(endpoint, {
      storage: { mode: 'postgres', databaseUrl: 'postgresql://fixture:' + password + '@db.fixture.supabase.co/subscriptions' },
    });
    const probe = await testDatabase('fixture-password');
    assert.equal(probe.status, 200);
    assert.deepEqual(await probe.json(), { ok: true });
    assert.deepEqual(operations, ['write', 'read', 'remove']);
    assert.equal(writes.size, 0);
    const invalid = await testDatabase('wrong-password');
    assert.equal(invalid.status, 400);
    assert.match((await invalid.json()).error, /PostgreSQL 发布存储操作失败/);
    assert.deepEqual(await db.all('SELECT id FROM subgraft_publication'), []);
  } finally { await close(app); }
});

test('synthetic DNS results use checked public addresses while private and literal IPs remain restricted', async (t) => {
  const addresses = {
    'fake.test': ['198.18.13.234'],
    'private.test': ['192.168.1.5'],
    'mixed.test': ['198.19.0.2', '192.168.1.5'],
    'fake-private.test': ['198.19.0.3'],
  };
  t.mock.method(dns, 'lookup', async (host) => addresses[host].map((address) => ({ address, family: 4 })));
  const doh = t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url.origin, 'https://1.1.1.1');
    const name = url.searchParams.get('name');
    const type = Number(url.searchParams.get('type'));
    return Response.json({ Status: 0, Answer: type === 1
      ? [{ type, data: name === 'fake.test' ? '1.1.1.1' : '192.168.1.5' }]
      : [] });
  });
  assert.deepEqual(await publicAddress('fake.test'), { address: '1.1.1.1', family: 4 });
  await assert.rejects(publicAddress('fake-private.test'), /受限网络/);
  await assert.rejects(publicAddress('private.test'), /受限网络/);
  await assert.rejects(publicAddress('mixed.test'), /受限网络/);
  await assert.rejects(publicAddress('198.18.13.234'), /受限网络/);
  assert.equal(doh.mock.callCount(), 4);
});

test('refresh keeps valid HTTPS sources when other addresses fail the public URL policy', async () => {
  const requests = [];
  const app = createServer({
    sqlitePath: ':memory:', publicMode: true, policy: { publicMode: true },
    key: Buffer.alloc(32, 7).toString('base64'),
    request: async (url) => { requests.push(url); return url.endsWith('/missing') ? { status: 404 } : good(); },
  });
  const url = await listen(app);
  try {
    const base = 'https://nodes.example/c/feed?token=fixture';
    const input = { client: 'clash', sources: [
      source('normal', '默认端口', base), source('fragment', '备注', base + '#备注'),
      source('http', 'HTTP', 'http://nodes.example/feed'), source('port', '自定义端口', 'https://nodes.example:8443/feed'),
      source('credentials', '带用户信息', 'https://user:pass@nodes.example/feed'),
      source('missing', '不存在的订阅', 'https://nodes.example/missing'),
    ] };
    const response = await post(url + '/api/source', input);
    assert.equal(response.status, 200);
    const { entries } = await response.json();
    assert.deepEqual(requests, [base, 'https://nodes.example/missing']);
    assert.ok(entries.slice(0, 2).every((entry) => entry.nodes[0].name === 'One'));
    assert.match(entries[2].error, /须使用 HTTPS/);
    assert.match(entries[3].error, /端口 443/);
    assert.match(entries[4].error, /用户名或密码/);
    assert.match(entries[5].error, /HTTP 404/);
    const publication = await post(url + '/api/publish', { ...input, config: createPreset('clash', 'simple') });
    assert.equal(publication.status, 400);
    assert.match((await publication.json()).error, /订阅「HTTP」/);
  } finally { await close(app); }
});

test('public deployment starts without protection and explicit enablement requires the private module', () => {
  const env = { VERCEL: '1', SUBGRAFT_DB_DRIVER: 'postgres', SUBGRAFT_PUBLIC_URL: 'https://subgraft.example', SUBGRAFT_STORAGE_KEY: 'fixture' };
  assert.equal(publicationOptions(env).publicMode, true);
  assert.equal(publicationOptions(env).protection, undefined);
  for (const setting of [{ SUBGRAFT_PROTECTION: '1' }, { SUBGRAFT_RATE_LIMIT: '1' }, { TURNSTILE_SITE_KEY: 'fixture' }]) {
    assert.throws(() => publicationOptions({ ...env, ...setting }), /缺少私有防护模块/);
  }
  assert.throws(() => publicationOptions({ SUBGRAFT_DB_DRIVER: 'd1' }), /sqlite、postgres 或 libsql/);
});

test('fixed links update, preserve source stats on failure, rotate and revoke with a separate token', async () => {
  let broken = false;
  const app = createServer({ sqlitePath: ':memory:', request: async () => broken ? { status: 500 } : good() });
  const url = await listen(app);
  try {
    const body = { client: 'singbox', config: createPreset('singbox', 'simple'), sources: [source('one', 'First')] };
    const created = await post(url + '/api/publish', body);
    assert.equal(created.status, 201);
    const pub = await created.json();
    assert.notEqual(pub.readToken, pub.managementToken);
    assert.equal(new URL(pub.url).pathname, '/s/' + pub.readToken);
    const first = await fetch(pub.url);
    assert.match(first.headers.get('content-type'), /json/);
    assert.equal(first.headers.get('cache-control'), 'no-store');
    assert.equal(first.headers.get('subscription-userinfo'), 'upload=4; download=5; total=100; expire=1700000000');
    const previous = await first.text();
    assert.match(previous, /One/);
    assert.equal((await post(url + '/api/publish/revoke', {}, pub.readToken)).status, 404);
    body.config.rules.push({ ...newRule(), type: 'domain', values: 'updated.example', policy: 'DIRECT' });
    body.sources[0].url = 'https://nodes.example/replacement';
    const updated = await post(url + '/api/publish', body, pub.managementToken);
    assert.equal(updated.status, 200);
    const update = await updated.json();
    assert.equal(update.version, 2);
    assert.equal(update.readToken, undefined);
    broken = true;
    const stale = await fetch(pub.url);
    assert.equal(await stale.text(), previous);
    assert.equal(stale.headers.get('subscription-userinfo'), first.headers.get('subscription-userinfo'));
    const fresh = await (await post(url + '/api/publish', body)).json();
    assert.equal((await fetch(fresh.url)).status, 503);
    broken = false;
    assert.match(await (await fetch(pub.url)).text(), /updated\.example/);
    const rotated = await (await post(url + '/api/publish/rotate', {}, pub.managementToken)).json();
    assert.equal((await (await post(url + '/api/publish/draft', {}, pub.managementToken)).json()).url, rotated.url);
    assert.equal((await fetch(pub.url)).status, 404);
    assert.equal((await fetch(rotated.url)).status, 200);
    assert.equal((await post(url + '/api/publish/revoke', {}, pub.managementToken)).status, 200);
    assert.equal((await fetch(rotated.url)).status, 404);
  } finally { await close(app); }
});

test('two server instances share a refresh lease and preserve multi-source memberships', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'subgraft-lease-'));
  const sqlitePath = path.join(dir, 'sqlite.db');
  const hits = [];
  const request = async (url) => {
    hits.push(url);
    await new Promise((resolve) => setTimeout(resolve, 80));
    return good(sample('Shared', url.includes('second') ? 'other.example' : 'proxy.example'));
  };
  const a = createServer({ sqlitePath, request });
  const b = createServer({ sqlitePath, request });
  const [urlA, urlB] = await Promise.all([listen(a), listen(b)]);
  try {
    const config = createPreset('singbox', 'simple');
    const select = config.groups.find(({ name }) => name === '🔵 SELECT');
    select.includeSubscriptions = ['first'];
    const response = await post(urlA + '/api/publish', {
      client: 'singbox', config, sources: [source('first', 'Alpha'), source('second', 'Beta', 'https://nodes.example/second')],
    });
    assert.equal(response.status, 201);
    const { readToken } = await response.json();
    const [first, second] = await Promise.all([fetch(urlA + '/s/' + readToken), fetch(urlB + '/s/' + readToken)]);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(first.headers.get('subscription-userinfo'), null);
    const output = await first.json();
    assert.deepEqual(output, await second.json());
    assert.equal(hits.length, 2);
    assert.ok(output.outbounds.some((node) => node.tag === 'Shared Beta'));
    const group = output.outbounds.find((node) => node.tag === select.name);
    assert.ok(group.outbounds.includes('Shared Alpha'));
    assert.ok(!group.outbounds.includes('Shared Beta'));
  } finally {
    await Promise.all([close(a), close(b)]);
    await new Promise((resolve) => setTimeout(resolve, 25));
    await rm(dir, { recursive: true, force: true });
  }
});

test('different client publications share one encrypted upstream snapshot across server instances', async () => {
  const db = await openDatabase({ driver: 'sqlite', sqlitePath: ':memory:' });
  const key = Buffer.alloc(32, 7).toString('base64');
  const usage = 'upload=4; download=5; total=100; expire=1700000000';
  let requests = 0;
  let nodeName = 'Original';
  const options = {
    sqlitePath: ':memory:', key, refreshMs: 60000, openDatabase: async () => ({ ...db, close: async () => {} }),
    request: async (_url, { method, headers }) => {
      assert.equal(method, 'GET');
      requests++;
      await new Promise((resolve) => setTimeout(resolve, 40));
      // This provider only reports usage for a Clash-compatible User-Agent.
      const response = good(sample(nodeName), usage);
      if (!/^clash\.meta\//i.test(headers['User-Agent'])) response.headers = {};
      return response;
    },
  };
  const a = createServer(options);
  const b = createServer(options);
  const [urlA, urlB] = await Promise.all([listen(a), listen(b)]);
  try {
    const sources = [source('one', 'First')];
    const publish = async (url, client, extra = {}) => {
      const response = await post(url + '/api/publish', { client, config: { ...createPreset(client, 'simple'), ...extra }, sources });
      assert.equal(response.status, 201);
      return response.json();
    };
    const [clashStatic, clashInline, singbox] = await Promise.all([
      publish(urlA, 'clash'),
      publish(urlA, 'clash', { inlineNodes: true }),
      publish(urlB, 'singbox'),
    ]);
    const [firstStatic, firstInline, firstSingBox] = await Promise.all([
      fetch(clashStatic.url),
      fetch(clashInline.url),
      fetch(singbox.url),
    ]);
    const firstYaml = await firstStatic.text();
    assert.equal(YAML.parse(firstYaml)['proxy-providers'].First.url, addr);
    assert.doesNotMatch(firstYaml, /Original/);
    assert.equal(firstStatic.headers.get('subscription-userinfo'), null);
    assert.match(await firstInline.text(), /Original/);
    assert.match(await firstSingBox.text(), /Original/);
    assert.equal(requests, 1);

    nodeName = 'Refreshed';
    const refreshed = await post(urlA + '/api/source', { client: 'clash', allClients: true, sources });
    assert.equal(refreshed.status, 200);
    const { entries: [{ conversions, info }] } = await refreshed.json();
    assert.deepEqual(info, { upload: 4, download: 5, total: 100, expire: 1700000000 });
    assert.deepEqual(Object.keys(conversions), Object.keys(CLIENTS));
    for (const { nodes: [node] } of Object.values(conversions)) assert.equal(node.tag || node.name, nodeName);
    const updated = await Promise.all([fetch(clashStatic.url), fetch(clashInline.url), fetch(singbox.url)]);
    assert.equal(updated[0].headers.get('subscription-userinfo'), null);
    assert.equal(await updated[0].text(), firstYaml);
    assert.equal(updated[1].headers.get('subscription-userinfo'), usage);
    assert.equal(updated[2].headers.get('subscription-userinfo'), usage);
    assert.match(await updated[1].text(), /Refreshed/);
    assert.match(await updated[2].text(), /Refreshed/);
    assert.equal(requests, 2);

    const snapshots = await db.all('SELECT id, bytes, payload FROM subgraft_source_snapshot');
    assert.equal(snapshots.length, 1);
    const vault = await openVault({ key });
    assert.equal(snapshots[0].id, vault.sourceKey(addr));
    const sealed = snapshots[0].payload;
    assert.equal(sealed.length, snapshots[0].bytes);
    assert.doesNotMatch(sealed, /Refreshed|proxy\.example/);
    assert.equal(vault.read(sealed, 'source:' + snapshots[0].id).text, sample(nodeName));
    const { sourceNodes } = await (await post(urlB + '/api/publish/draft', {}, singbox.managementToken)).json();
    assert.equal(sourceNodes[0].nodes[0].tag, nodeName);
    assert.equal(requests, 2);
  } finally {
    await Promise.all([close(a), close(b)]);
    await db.close();
  }
});

test('native remote subscriptions preserve direct URLs when upstream usage is unavailable', async () => {
  const methods = [];
  const name = '我的订阅 (A+B.1)';
  const app = createServer({ sqlitePath: ':memory:', request: async (_url, { method }) => {
    methods.push(method);
    return { status: 405, headers: {} };
  } });
  const url = await listen(app);
  try {
    for (const client of ['clash', 'loon', 'quantumultx']) {
      const body = {
        client, config: createPreset(client, 'simple'),
        sources: [{ ...source('one', name), remote: false }],
      };
      const response = await post(url + '/api/publish', body);
      assert.equal(response.status, 201);
      const pull = await fetch((await response.json()).url);
      assert.equal(pull.status, 200, client);
      assert.equal(pull.headers.get('subscription-userinfo'), null);
      const text = await pull.text();
      if (client === 'clash') {
        const config = YAML.parse(text);
        assert.equal(config['proxy-providers'][name].url, addr);
        assert.deepEqual(config['proxy-groups'].find((group) => group.name === '🔵 SELECT').use, [name]);
        assert.deepEqual(config.proxies, []);
      } else if (client === 'quantumultx') {
        assert.ok(text.includes(`[server_remote]\n${addr}, tag=${name}, enabled=true`));
        const pattern = text.match(/resource-tag-regex=([^,\n]+)/)?.[1];
        assert.ok(pattern);
        assert.match(name, new RegExp(pattern));
        assert.doesNotMatch('我的订阅 AAABx1', new RegExp(pattern));
      } else {
        assert.ok(text.includes(`[Remote Proxy]\n${name} = ${addr}, enabled=true`), client);
        assert.ok(text.includes(`🟣 Default = select, ${name}, PROXY`), client);
      }
    }
    assert.deepEqual(methods, []);
  } finally { await close(app); }
});

test('Shadowrocket preview and publish resolve source-scoped regex to local group members', async () => {
  const app = createServer({
    sqlitePath: ':memory:',
    request: async (url) => good(url.endsWith('/first')
      ? [sample('HK-01'), sample('HK-Expire', 'expired.example')].join('\n')
      : sample('HK-Other', 'other.example')),
  });
  const origin = await listen(app);
  try {
    const client = 'shadowrocket';
    const config = createPreset(client, 'simple');
    config.excludeSubscriptionNodes = false;
    Object.assign(config.groups[0], {
      includeSubscriptions: ['asia'], filter: '^HK', excludeFilter: 'Expire',
    });
    const data = {
      client, config,
      sources: [source('asia', 'Asia'), source('other', 'Other', 'https://nodes.example/other')],
    };
    const fetched = await (await post(origin + '/api/source', { client, sources: data.sources })).json();
    const mergedNodes = mergeNodes(
      client,
      data.sources.map((src) => ({
        ...src,
        nodes: fetched.entries.find((e) => e.id === src.id).nodes,
      })),
      ['DIRECT', 'REJECT', ...config.groups.map(({ name }) => name)],
    );
    const preview = compile({ ...config, nodes: mergedNodes }, client, { mode: 'full' });
    assert.deepEqual(preview.errors, []);
    assert.match(preview.text, /^🟣 Default = select, HK-01, PROXY, /m);
    assert.doesNotMatch(preview.text, /https:\/\/nodes\.example/);
    const publication = await post(origin + '/api/publish', data);
    assert.equal(publication.status, 201);
    const pull = await fetch((await publication.json()).url);
    assert.equal(pull.status, 200);
    assert.equal(await pull.text(), preview.text);
  } finally { await close(app); }
});

test('managed publication drafts read cached snapshots with zero upstream fetches even if legacy refresh is passed', async () => {
  let requests = 0;
  const app = createServer({
    sqlitePath: ':memory:', refreshMs: 60000, request: async () => { requests++; return good(); },
  });
  const url = await listen(app);
  try {
    const body = { client: 'clash', config: createPreset('clash', 'simple'), sources: [source('one', 'First')] };
    const pub = await (await post(url + '/api/publish', body)).json();
    const getDraft = (token, extra = {}) => post(url + '/api/publish/draft', extra, token);
    assert.equal((await getDraft(pub.readToken)).status, 404);
    // Draft read before any source fetch makes 0 upstream hits (even if older frontend sends refresh: true)
    const coldDraft = await (await getDraft(pub.managementToken, { refresh: true })).json();
    assert.equal(requests, 0);
    assert.deepEqual(coldDraft.sourceNodes, []);
    // Explicit /api/source populates the encrypted snapshot once
    assert.equal((await post(url + '/api/source', { client: 'clash', sources: body.sources })).status, 200);
    assert.equal(requests, 1);
    // Draft read now returns cached stats & nodes with 0 additional upstream hits, and knownVersion short-circuits
    const draft = await (await getDraft(pub.managementToken)).json();
    assert.equal(draft.sourceStats[0].info.download, 5);
    assert.equal(draft.sourceNodes[0].nodes[0].name, 'One');
    const unchanged = await (await getDraft(pub.managementToken, { knownVersion: draft.version, refresh: true })).json();
    assert.equal(unchanged.unchanged, true);
    assert.equal((await fetch(pub.url)).status, 200);
    assert.equal(requests, 1);
  } finally { await close(app); }
});

test('simultaneous publish requests reserve one link per browser and client', async () => {
  const app = createServer({ sqlitePath: ':memory:' });
  const url = await listen(app);
  try {
    const browser = 'a'.repeat(32);
    const clash = { client: 'clash', config: createPreset('clash', 'simple') };
    const loon = { client: 'loon', config: createPreset('loon', 'simple') };
    const create = (data, owner = browser) => post(url + '/api/publish', data, undefined, owner);
    const responses = await Promise.all([create(clash), create(clash)]);
    assert.deepEqual(responses.map(({ status }) => status).sort(), [201, 409]);
    const pub = await responses.find(({ status }) => status === 201).json();
    const other = await (await create(loon)).json();
    assert.equal((await create(clash, 'b'.repeat(32))).status, 201);
    const rotated = await (await post(url + '/api/publish/rotate', {}, pub.managementToken)).json();
    assert.equal((await fetch(pub.url)).status, 404);
    assert.equal((await fetch(rotated.url)).status, 200);
    assert.equal((await fetch(other.url)).status, 200);
  } finally { await close(app); }
});

test('a browser-generated management token registers once and safely recovers the original link', async () => {
  const app = createServer({ sqlitePath: ':memory:' });
  const url = await listen(app);
  try {
    const browser = 'b'.repeat(32);
    const managementToken = 'm'.repeat(32);
    const input = { client: 'clash', config: createPreset('clash', 'simple') };
    const publish = (data, token, owner = browser) => post(url + '/api/publish', data, token, owner);
    assert.equal((await publish({ ...input, newManagementToken: 'invalid' })).status, 400);

    const first = { ...input, newManagementToken: managementToken };
    const responses = await Promise.all([publish(first), publish(first)]);
    assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 201]);
    const created = await responses.find(({ status }) => status === 201).json();
    const recovered = await responses.find(({ status }) => status === 200).json();
    assert.equal(created.managementToken, undefined);
    assert.notEqual(created.readToken, managementToken);
    assert.equal(recovered.reused, true);
    assert.equal(recovered.url, created.url);
    assert.equal(recovered.version, 1);

    assert.equal((await publish(first, undefined, 'c'.repeat(32))).status, 409);
    assert.equal((await publish({ ...first, client: 'loon', config: createPreset('loon', 'simple') })).status, 409);
    assert.equal((await publish(first, managementToken)).status, 400);
    const status = await post(url + '/api/publish/status', { readToken: created.readToken }, managementToken);
    assert.equal(status.status, 200);
    assert.equal((await status.json()).matches, true);
    const updated = await publish(input, managementToken);
    assert.equal(updated.status, 200);
    assert.equal((await updated.json()).version, 2);
  } finally { await close(app); }
});

test('one workspace token manages all six clients and rotates with the selected link', async () => {
  const app = createServer({ sqlitePath: ':memory:', request: async () => good(sample('Workspace')) });
  const url = await listen(app);
  try {
    const firstBrowser = 'a'.repeat(32);
    const secondBrowser = 'b'.repeat(32);
    const oldToken = 'm'.repeat(32);
    const endpoints = Object.keys(CLIENTS);
    const publications = new Map();
    for (const [index, client] of endpoints.entries()) {
      const input = { client, config: createPreset(client, 'simple') };
      if (isSingboxClient(client)) input.sources = [source('one', 'Workspace')];
      const created = index === 0
        ? await post(url + '/api/publish', { ...input, newManagementToken: oldToken }, undefined, firstBrowser)
        : await post(url + '/api/publish', input, oldToken, secondBrowser);
      assert.equal(created.status, 201, client);
      publications.set(client, await created.json());
    }
    const manage = (action, data, management = oldToken) => post(url + '/api/publish/' + action, data, management, secondBrowser);
    const workspace = await (await manage('workspace', {})).json();
    assert.deepEqual(new Set(workspace.clients), new Set(endpoints));
    const originalDrafts = new Map();
    for (const client of endpoints) {
      const draft = await (await manage('draft', { client })).json();
      assert.equal(draft.url, publications.get(client).url);
      assert.equal(draft.client, client);
      originalDrafts.set(client, draft.config);
    }

    const { url: newLink } = await (await manage('rotate', { client: 'loon' })).json();
    assert.equal((await fetch(publications.get('loon').url)).status, 404);
    assert.equal((await fetch(newLink)).status, 200);
    const { managementToken, url: refreshedLink } = await (await manage('rotate-management', { client: 'loon' })).json();
    assert.ok(managementToken);
    assert.notEqual(managementToken, oldToken);
    assert.ok(refreshedLink);
    assert.notEqual(refreshedLink, newLink);
    assert.equal((await fetch(newLink)).status, 404);
    assert.equal((await manage('workspace', {})).status, 404);
    for (const client of endpoints) {
      const currentLink = client === 'loon' ? refreshedLink : publications.get(client).url;
      assert.equal((await manage('draft', { client })).status, 404);
      const draft = await (await manage('draft', { client }, managementToken)).json();
      assert.equal(draft.url, currentLink);
      assert.deepEqual(draft.config, originalDrafts.get(client));
      assert.equal((await fetch(currentLink)).status, 200);
    }
  } finally { await close(app); }
});

test('legacy publications are attached only with their existing tokens and keep their links', async () => {
  const app = createServer({ sqlitePath: ':memory:' });
  const url = await listen(app);
  try {
    const browser = 'b'.repeat(32);
    const publish = async (client) => (await post(url + '/api/publish', { client, config: createPreset(client, 'simple') }, undefined, browser)).json();
    const primary = await publish('clash');
    const secondary = await publish('loon');
    const unrelated = await publish('xray');
    const workspace = await post(url + '/api/publish/workspace', { legacyTokens: [secondary.managementToken] }, primary.managementToken);
    assert.deepEqual(await workspace.json(), { clients: ['clash', 'loon'], imported: [0] });
    const draft = (client, management) => post(url + '/api/publish/draft', { client }, management);
    assert.equal((await draft('loon', secondary.managementToken)).status, 404);
    assert.equal((await draft('xray', primary.managementToken)).status, 404);
    assert.equal((await draft('xray', unrelated.managementToken)).status, 200);
    assert.equal((await (await draft('loon', primary.managementToken)).json()).url, secondary.url);
    assert.equal((await fetch(primary.url)).status, 200);
    assert.equal((await fetch(secondary.url)).status, 200);
  } finally { await close(app); }
});

test('publication capacity and idle cleanup work without the private module', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'subgraft-quota-'));
  const sqlitePath = path.join(dir, 'sqlite.db');
  const app = createServer({
    sqlitePath, publicMode: true, maxPublications: 1, maxPerOwner: 1, unbuiltMs: 10000,
    key: Buffer.alloc(32, 7).toString('base64'),
    request: async () => good(),
  });
  const url = await listen(app);
  let db;
  try {
    const input = { client: 'clash', config: createPreset('clash', 'simple'), sources: [source('one', 'First')] };
    const health = await (await fetch(url + '/api/health')).json();
    assert.equal(health.turnstileSiteKey, '');
    assert.equal(health.requestsPerLinkMinute, null);
    assert.equal((await post(url + '/api/verify', {})).status, 404);
    const response = await post(url + '/api/publish', input);
    assert.equal(response.status, 201);
    const { url: pullUrl } = await response.json();
    assert.equal((await post(url + '/api/publish', input)).status, 503);
    db = await openDatabase({ driver: 'sqlite', sqlitePath });
    assert.deepEqual(await db.all("SELECT name FROM sqlite_master WHERE name = 'subgraft_quota'"), []);
    const [row] = await db.all('SELECT * FROM subgraft_publication');
    assert.equal(row.config.includes(addr), false);
    assert.equal(pullUrl.includes(row.read_digest), false);
    await db.all('UPDATE subgraft_publication SET created = ?', Date.now() - 20000);
    assert.equal((await fetch(pullUrl)).status, 404);
    await app.cleanup();
    assert.deepEqual(await db.all('SELECT id FROM subgraft_publication'), []);
    assert.equal((await post(url + '/api/publish', input)).status, 201);
  } finally {
    if (db) await db.close();
    await close(app);
    await new Promise((resolve) => setTimeout(resolve, 25));
    await rm(dir, { recursive: true, force: true });
  }
});

test('moving a publication to user storage preserves its link and removes obsolete objects', async () => {
  const stored = new Map();
  const objects = {
    async put(_binding, key, value) { stored.set(key, value); },
    async get(_binding, key) { assert.ok(stored.has(key)); return stored.get(key); },
    async remove(_binding, key) { stored.delete(key); },
  };
  let offline = false;
  const app = createServer({ sqlitePath: ':memory:', allowUserStorage: true, objects,
    request: async () => offline ? { status: 500 } : good(),
  });
  const url = await listen(app);
  try {
    const data = { client: 'singbox', config: createPreset('singbox', 'simple'), sources: [source('one', 'First')] };
    const initial = await (await post(url + '/api/publish', data)).json();
    const first = await (await fetch(initial.url)).text();
    offline = true;
    const moved = await post(url + '/api/publish', {
      ...data, sources: [source('one', 'First', 'https://nodes.example/replacement')],
      storage: { mode: 'user', type: 's3', endpoint: 'https://storage.example', bucket: 'private-bucket',
        accessKeyId: 'test-id', secretAccessKey: 'test-secret' },
    }, initial.managementToken);
    assert.equal(moved.status, 200);
    assert.equal(await (await fetch(initial.url)).text(), first);
    assert.equal(stored.size, 2);
    assert.ok([...stored.values()].every((value) => !value.includes(addr) && !value.includes('test-secret')));
    assert.equal((await post(url + '/api/publish/revoke', {}, initial.managementToken)).status, 200);
    assert.equal((await fetch(initial.url)).status, 404);
    assert.equal((await app.cleanup()).failed, 0);
    assert.equal(stored.size, 0);
  } finally { await close(app); }
});

test('storage follows the deployment default and accepts an explicit PostgreSQL database name', async () => {
  const objectsByKey = new Map();
  const objects = {
    async put(binding, key, value) { objectsByKey.set(key, { binding, value }); },
    async get(_binding, key) { return objectsByKey.get(key)?.value; },
    async remove(_binding, key) { objectsByKey.delete(key); },
  };
  const options = publicationOptions({
    SUBGRAFT_DEFAULT_STORAGE: 's3', SUBGRAFT_ALLOW_USER_STORAGE: '1', SUBGRAFT_S3_ENDPOINT: 'https://objects.example',
    SUBGRAFT_S3_BUCKET: 'deployment-bucket', SUBGRAFT_S3_ACCESS_KEY: 'fixture', SUBGRAFT_S3_SECRET_KEY: 'fixture',
    SUBGRAFT_POSTGRES_STORAGE_HOSTS: 'pg.example.org',
  });
  const app = createServer({ ...options, sqlitePath: ':memory:', objects });
  const url = await listen(app);
  try {
    const health = await (await fetch(url + '/api/health')).json();
    assert.equal(health.defaultStorage, 's3');
    assert.deepEqual(health.storage, ['default', 's3', 'postgres']);
    const input = { client: 'clash', config: createPreset('clash', 'simple') };
    const pub = await (await post(url + '/api/publish', { ...input, storage: { mode: 'default' } })).json();
    assert.equal(pub.storage, 'default');
    assert.ok([...objectsByKey.values()].some(({ binding }) => binding.bucket === 'deployment-bucket'));
    const update = (databaseUrl) => post(url + '/api/publish', { ...input, storage: { mode: 'postgres', databaseUrl } }, pub.managementToken);
    assert.equal((await update('postgresql://app:fixture@pg.example.org')).status, 400);
    assert.equal((await update('postgresql://app:fixture@unapproved.example.org/custom_db')).status, 400);
    const bound = await update('postgresql://app:fixture%40password@pg.example.org:6543/custom_db?sslmode=require');
    assert.equal(bound.status, 200);
    assert.equal((await bound.json()).storage, 'postgres');
    assert.ok([...objectsByKey.values()].some(({ binding }) =>
      binding.database === 'custom_db' && binding.port === 6543 && binding.password === 'fixture@password'));
    const draft = await (await post(url + '/api/publish/draft', { readToken: pub.readToken }, pub.managementToken)).json();
    assert.equal(draft.storage, 'postgres');
    assert.equal(draft.matches, true);
    assert.equal(draft.binding, undefined);
    assert.ok(!JSON.stringify(draft).includes('fixture@password'));
  } finally { await close(app); }
});

test('the default publication database uses its own URL and exposes only the storage type', async () => {
  const databaseUrl = 'postgresql://subgraft:fixture@postgres.example.org:5432/releases?sslmode=verify-full';
  const options = publicationOptions({ SUBGRAFT_DEFAULT_DATABASE_URL: databaseUrl, SUBGRAFT_ALLOW_USER_STORAGE: '0' });
  assert.equal(options.driver, 'sqlite');
  assert.equal(options.allowUserStorage, false);
  assert.equal(publicationOptions({}).defaultStorage.type, 'default');
  assert.equal(publicationOptions({ SUBGRAFT_DATABASE_URL: databaseUrl }).driver, 'postgres');
  assert.equal(publicationOptions({}).allowUserStorage, true);
  assert.throws(() => publicationOptions({ SUBGRAFT_DEFAULT_DATABASE_URL: 'postgresql://postgres.example.org' }),
    /SUBGRAFT_DEFAULT_DATABASE_URL/);

  const stored = new Map();
  const objects = {
    async put(binding, key, value) {
      assert.equal(binding.databaseUrl, databaseUrl);
      assert.equal(binding.type, 'postgres');
      stored.set(key, value);
    },
    async get(_binding, key) { return stored.get(key); },
    async remove(_binding, key) { stored.delete(key); },
  };
  const app = createServer({ ...options, sqlitePath: ':memory:', objects });
  const url = await listen(app);
  try {
    const health = await (await fetch(url + '/api/health')).json();
    assert.equal(health.database, 'sqlite');
    assert.equal(health.defaultStorage, 'postgres');
    assert.equal(health.separateDefaultDatabase, true);
    assert.deepEqual(health.storage, ['default']);
    assert.ok(!JSON.stringify(health).includes(databaseUrl));

    const result = await post(url + '/api/publish', { client: 'clash', config: createPreset('clash', 'simple') });
    assert.equal(result.status, 201);
    const publication = await result.json();
    assert.equal(publication.storage, 'default');
    assert.equal(stored.size, 2);
    assert.equal((await fetch(publication.url)).status, 200);
    assert.equal(stored.size, 2);
    assert.equal((await post(url + '/api/publish/revoke', {}, publication.managementToken)).status, 200);
    await app.cleanup();
    assert.equal(stored.size, 0);
  } finally { await close(app); }
});

test('management token rotation preserves the read link across token changes', async () => {
  const app = createServer({ sqlitePath: ':memory:' });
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
    assert.equal((await manage('status', managementToken)).status, 200);
    assert.equal((await manage('rotate-management', managementToken)).status, 200);
  } finally { await close(app); }
});

test('publish with management header authorizes and charges before validating payload', async () => {
  let managedAttempts = 0;
  const app = createServer({
    sqlitePath: ':memory:',
    protection: {
      async chargeApi() {},
      async authorizeManagement(_db, _ip, _now, lookup) {
        managedAttempts++;
        return lookup(await { all: async () => [] });
      },
    },
  });
  const url = await listen(app);
  try {
    const res = await post(url + '/api/publish', { client: 'toString', config: null }, 'invalid-token');
    assert.equal(res.status, 404);
    assert.equal(managedAttempts, 1);
  } finally { await close(app); }
});

test('inline-node publications refresh upstream on every pull when refreshMs is 0 while static remote publications make zero upstream hits', async () => {
  let version = 0;
  let hits = 0;
  const app = createServer({
    sqlitePath: ':memory:',
    refreshMs: 0,
    request: async () => {
      hits++;
      version++;
      return good(sample('Node-v' + version));
    },
  });
  const url = await listen(app);
  try {
    const src = [source('one', 'First')];

    // 1. Static remote-link Clash: 0 upstream fetches across publish & repeated pulls
    const mhConfig = createPreset('clash', 'simple');
    const mhRes = await post(url + '/api/publish', { client: 'clash', config: mhConfig, sources: src });
    assert.equal(mhRes.status, 201);
    const mhPub = await mhRes.json();
    assert.equal(hits, 0);
    const mhPull1 = await (await fetch(mhPub.url)).text();
    const mhPull2 = await (await fetch(mhPub.url)).text();
    assert.equal(mhPull1, mhPull2);
    assert.equal(YAML.parse(mhPull1)['proxy-providers'].First.url, addr);
    assert.equal(hits, 0);

    // 2. Flip same Clash publication to inlineNodes: true -> dynamically fetches & refreshes on every pull
    const mhInlineRes = await post(
      url + '/api/publish',
      { client: 'clash', config: { ...mhConfig, inlineNodes: true }, sources: src },
      mhPub.managementToken,
    );
    assert.equal(mhInlineRes.status, 200);
    assert.equal(hits, 0);
    const inlinePull1 = await fetch(mhPub.url);
    assert.equal(inlinePull1.status, 200);
    assert.equal(inlinePull1.headers.get('subscription-userinfo'), 'upload=4; download=5; total=100; expire=1700000000');
    const inlineText1 = await inlinePull1.text();
    assert.match(inlineText1, /Node-v1/);
    assert.equal(YAML.parse(inlineText1)['proxy-providers'], undefined);
    const inlineText2 = await (await fetch(mhPub.url)).text();
    assert.match(inlineText2, /Node-v2/);
    assert.equal(hits, 2);

    // 3. Flip back to remote links (inlineNodes: false) -> immediately back to pure static distribution
    const mhBackRes = await post(
      url + '/api/publish',
      { client: 'clash', config: mhConfig, sources: src },
      mhPub.managementToken,
    );
    assert.equal(mhBackRes.status, 200);
    const backText = await (await fetch(mhPub.url)).text();
    assert.equal(YAML.parse(backText)['proxy-providers'].First.url, addr);
    assert.equal(hits, 2);

    // 4. sing-box (always inline): every pull fetches the newest upstream subscription
    const sbRes = await post(url + '/api/publish', { client: 'singbox', config: createPreset('singbox', 'simple'), sources: src });
    assert.equal(sbRes.status, 201);
    const sbPub = await sbRes.json();
    assert.match(await (await fetch(sbPub.url)).text(), /Node-v3/);
    assert.match(await (await fetch(sbPub.url)).text(), /Node-v4/);
    assert.equal(hits, 4);
  } finally {
    await close(app);
  }
});

test('public mode anti-abuse enforces minimum refresh floor, source force-refresh cooldown, and validates client-supplied artifacts', async () => {
  const envBase = {
    SUBGRAFT_PUBLIC: '1',
    SUBGRAFT_PUBLIC_URL: 'https://subgraft.example',
    SUBGRAFT_STORAGE_KEY: Buffer.alloc(32, 3).toString('base64'),
  };
  assert.throws(() => publicationOptions({ ...envBase, SUBGRAFT_REFRESH_SECONDS: '0' }), /SUBGRAFT_REFRESH_SECONDS/);
  assert.throws(() => publicationOptions({ ...envBase, SUBGRAFT_REFRESH_SECONDS: '14' }), /SUBGRAFT_REFRESH_SECONDS/);
  assert.equal(publicationOptions({ ...envBase, SUBGRAFT_REFRESH_SECONDS: '15' }).refreshMs, 15000);
  assert.equal(publicationOptions(envBase).refreshMs, 60000);

  let upstreamHits = 0;
  const app = createServer({
    sqlitePath: ':memory:',
    publicMode: true,
    publicUrl: 'https://subgraft.example',
    key: Buffer.alloc(32, 4).toString('base64'),
    refreshMs: 60000,
    policy: { publicMode: true },
    request: async () => {
      upstreamHits++;
      return good(sample('PublicNode-' + upstreamHits));
    },
  });
  const url = await listen(app);
  try {
    // Rapid forced /api/source calls in public mode are throttled by the per-source cooldown
    const feed = [source('pub', 'PubFeed')];
    const first = await (await post(url + '/api/source', { client: 'singbox', sources: feed, force: true })).json();
    const second = await (await post(url + '/api/source', { client: 'singbox', sources: feed, force: true })).json();
    assert.equal(upstreamHits, 1);
    assert.equal(first.entries[0].nodes[0].tag, 'PublicNode-1');
    assert.equal(second.entries[0].nodes[0].tag, 'PublicNode-1');

    // Malicious raw HTML artifact text is strictly rejected with 400
    const badRes = await post(url + '/api/publish', {
      client: 'clash',
      config: createPreset('clash', 'simple'),
      sources: feed,
      artifact: { text: '<html>phishing</html>', extension: 'html' },
    });
    assert.equal(badRes.status, 400);

    // Private/restricted ruleset URLs inside artifact are strictly rejected with 400 in publicMode
    const badRuleRes = await post(url + '/api/publish', {
      client: 'clash',
      config: createPreset('clash', 'simple'),
      sources: feed,
      artifact: {
        text: YAML.stringify({ mode: 'rule', 'rule-providers': { evil: { type: 'http', url: 'https://127.0.0.1/r.mrs' } } }),
        extension: 'yaml',
      },
    });
    assert.equal(badRuleRes.status, 400);

    // Valid frontend-compiled YAML artifact with forged extension=html always serves as application/yaml + sandbox CSP
    const mhCfg = createPreset('clash', 'simple');
    const { compile } = await import('../src/shared/compiler.js');
    const localCompiled = compile(mhCfg, 'clash', { mode: 'full', remoteSubscriptions: feed });
    const res = await post(url + '/api/publish', {
      client: 'clash',
      config: mhCfg,
      sources: feed,
      artifact: { text: localCompiled.text, extension: 'html' },
    });
    assert.equal(res.status, 201);
    const pub = await res.json();
    const pulled = await fetch(url + '/s/' + pub.readToken);
    assert.equal(pulled.status, 200);
    assert.match(pulled.headers.get('content-type'), /yaml/);
    assert.equal(pulled.headers.get('content-security-policy'), "default-src 'none'; sandbox");
    const text = await pulled.text();
    assert.equal(YAML.parse(text)['proxy-providers'].PubFeed.url, addr);
  } finally {
    await close(app);
  }
});

test('Clash YAML subscriptions with = characters convert all nodes for Loon and Shadowrocket and parse-nodes supports allClients', async () => {
  const clashYaml = [
    'port: 7890',
    'proxies:',
    '  - name: SS-HK',
    '    type: ss',
    '    server: 198.51.100.1',
    '    port: 443',
    '    cipher: aes-128-gcm',
    '    password: pw',
    '  - name: Trojan-WS',
    '    type: trojan',
    '    server: 198.51.100.2',
    '    port: 443',
    '    password: tpw',
    '    network: ws',
    '    ws-opts:',
    '      path: /?ed=2048',
    '      headers:',
    '        Host: ws.example',
    '  - name: VMess-JP',
    '    type: vmess',
    '    server: 198.51.100.3',
    '    port: 443',
    '    uuid: 11111111-1111-4111-8111-111111111111',
    '    alterId: 0',
    '    cipher: auto',
    '    tls: true',
  ].join('\n');

  // Strict INI parseNodes must never mistake Clash YAML or JSON for native Loon/Shadowrocket lines
  assert.throws(() => parseNodes(clashYaml, 'loon'), /节点格式无效|没有解析到节点/);
  assert.throws(() => parseNodes(clashYaml, 'shadowrocket'), /节点格式无效|没有解析到节点/);
  assert.throws(() => parseNodes('{"outbounds":[{"tag":"A","path":"/?ed=2048"}]}', 'loon'), /没有解析到节点/);

  for (const client of Object.keys(CLIENTS)) {
    const { nodes, warnings } = await parseUpstream(clashYaml, client);
    assert.deepEqual(nodes.map((n) => n.tag || n.name), ['SS-HK', 'Trojan-WS', 'VMess-JP'], client);
    assert.deepEqual(warnings, [], client);
  }

  // Cross-client INI conversion converts Loon syntax into Surge/Shadowrocket syntax properly
  const loonNative = 'HK = shadowsocks,198.51.100.1,443,aes-128-gcm,"pw",udp=true';
  const asSr = await parseUpstream(loonNative, 'shadowrocket');
  assert.equal(asSr.nodes.length, 1);
  assert.match(asSr.nodes[0]._native, /^HK=ss,198\.51\.100\.1,443,.*encrypt-method=aes-128-gcm/);

  const app = createServer({ sqlitePath: ':memory:', request: async () => good(clashYaml) });
  const url = await listen(app);
  try {
    // /api/source allClients returns all 3 nodes for Loon and Shadowrocket too
    const refreshed = await (await post(url + '/api/source', {
      client: 'loon',
      allClients: true,
      sources: [source('yaml', 'YamlSub')],
    })).json();
    for (const client of Object.keys(CLIENTS)) {
      assert.equal(refreshed.entries[0].conversions[client].nodes.length, 3, client);
    }

    // /api/parse-nodes allClients converts URI to every client format
    const multi = await (await post(url + '/api/parse-nodes', {
      client: 'clash',
      text: sample('ManualOne'),
      allClients: true,
    })).json();
    assert.equal(multi.convertible, true);
    assert.equal(multi.nodes[0].name, 'ManualOne');
    for (const client of Object.keys(CLIENTS)) {
      assert.equal(multi.conversions[client].nodes.length, 1, client);
      assert.equal(multi.conversions[client].nodes[0].tag || multi.conversions[client].nodes[0].name, 'ManualOne', client);
    }

    // Native sing-box JSON, Xray JSON, and bare Clash YAML arrays convert across all 6 clients
    const sbJson = JSON.stringify({
      outbounds: [{ type: 'shadowsocks', tag: 'SB-Native', server: '198.51.100.9', server_port: 443, method: 'aes-128-gcm', password: 'pw' }],
    });
    const sbRes = await (await post(url + '/api/parse-nodes', {
      client: 'singbox',
      text: sbJson,
      allClients: true,
    })).json();
    assert.equal(sbRes.convertible, true);
    assert.equal(sbRes.nodes[0].tag, 'SB-Native');
    for (const client of Object.keys(CLIENTS)) {
      assert.equal(sbRes.conversions[client].nodes.length, 1, 'singbox->' + client);
      assert.equal(sbRes.conversions[client].nodes[0].tag || sbRes.conversions[client].nodes[0].name, 'SB-Native', 'singbox->' + client);
    }

    const xrayJson = JSON.stringify({
      outbounds: [{
        tag: 'XR-Native',
        protocol: 'vless',
        settings: { vnext: [{ address: '198.51.100.10', port: 443, users: [{ id: '11111111-1111-4111-8111-111111111111', encryption: 'none' }] }] },
        streamSettings: { network: 'tcp', security: 'tls', tlsSettings: { serverName: 'example.com' } },
      }],
    });
    const xrRes = await (await post(url + '/api/parse-nodes', {
      client: 'xray',
      text: xrayJson,
      allClients: true,
    })).json();
    assert.equal(xrRes.convertible, true);
    for (const client of Object.keys(CLIENTS)) {
      assert.equal(xrRes.conversions[client].nodes.length, 1, 'xray->' + client);
      assert.equal(xrRes.conversions[client].nodes[0].tag || xrRes.conversions[client].nodes[0].name, 'XR-Native', 'xray->' + client);
    }

    const bareClash = '- name: Bare-SS\n  type: ss\n  server: 198.51.100.11\n  port: 443\n  cipher: aes-128-gcm\n  password: pw\n';
    const bareRes = await (await post(url + '/api/parse-nodes', {
      client: 'clash',
      text: bareClash,
      allClients: true,
    })).json();
    assert.equal(bareRes.convertible, true);
    for (const client of Object.keys(CLIENTS)) {
      assert.equal(bareRes.conversions[client].nodes.length, 1, 'bareClash->' + client);
      assert.equal(bareRes.conversions[client].nodes[0].tag || bareRes.conversions[client].nodes[0].name, 'Bare-SS', 'bareClash->' + client);
    }

    // Truly unconvertible sing-box-only outbound stays convertible: false and succeeds for singbox
    const sbExclusive = JSON.stringify({
      outbounds: [{ type: 'wireguard', tag: 'SB-WG', server: '198.51.100.12', server_port: 51820, private_key: 'k', peer_public_key: 'p' }],
    });
    const wgRes = await (await post(url + '/api/parse-nodes', {
      client: 'singbox',
      text: sbExclusive,
      allClients: true,
    })).json();
    assert.equal(wgRes.convertible, false);
    assert.equal(wgRes.nodes[0].tag, 'SB-WG');
    assert.ok(wgRes.conversions.clash.error);
  } finally {
    await close(app);
  }
});

test('VLESS WS ECH nodes convert cleanly for Xray and Shadowrocket across dynamic DNS and Base64 ECH', async () => {
  const { parseUpstreamAll } = await import('../src/server/subscriptions.mjs');
  const dnsEch = 'vless://11111111-1111-4111-8111-111111111111@198.51.100.20:443'
    + '?encryption=none&security=tls&sni=example.com&fp=chrome&alpn=http%2F1.1'
    + '&type=ws&host=example.com&path=%2F%3Fed%3D2560'
    + '&ech=cloudflare-ech.com%2Bhttps%3A%2F%2Fdns.alidns.com%2Fdns-query#VLESS-WS-ECH-DNS';
  const b64Ech = 'vless://11111111-1111-4111-8111-111111111111@198.51.100.21:443'
    + '?encryption=none&security=tls&sni=example.com&type=ws&host=example.com&path=%2Fws'
    + '&ech=AEX%2BDQBB5QAgACBl1234567890%3D%3D#VLESS-WS-ECH-B64';

  const dnsRes = await parseUpstreamAll(dnsEch, 'clash');
  for (const client of Object.keys(CLIENTS)) {
    assert.equal(dnsRes.conversions[client].error, undefined, 'dnsEch->' + client);
    assert.equal(dnsRes.conversions[client].nodes.length, 1, 'dnsEch->' + client);
  }
  assert.equal(
    dnsRes.conversions.xray.nodes[0].streamSettings.tlsSettings.echConfigList,
    'cloudflare-ech.com+https://dns.alidns.com/dns-query',
  );
  assert.equal(dnsRes.conversions.xray.nodes[0].streamSettings.wsSettings.path, '/?ed=2560');
  assert.match(dnsRes.conversions.shadowrocket.nodes[0]._native, /^VLESS-WS-ECH-DNS=vless,/);
  assert.match(dnsRes.conversions.shadowrocket.warnings[0], /动态 DNS ECH/);

  const b64Res = await parseUpstreamAll(b64Ech, 'clash');
  for (const client of Object.keys(CLIENTS)) {
    assert.equal(b64Res.conversions[client].error, undefined, 'b64Ech->' + client);
    assert.equal(b64Res.conversions[client].nodes.length, 1, 'b64Ech->' + client);
  }
  assert.equal(
    b64Res.conversions.xray.nodes[0].streamSettings.tlsSettings.echConfigList,
    'AEX+DQBB5QAgACBl1234567890==',
  );
  assert.match(b64Res.conversions.shadowrocket.nodes[0]._native, /ech-config=AEX\+DQBB5QAgACBl1234567890==/);
  assert.deepEqual(b64Res.conversions.shadowrocket.warnings, []);

  // Round-tripping native Xray JSON with echConfigList preserves ECH on Clash and sing-box
  const xrayJson = JSON.stringify({ outbounds: dnsRes.conversions.xray.nodes });
  const roundTripped = await parseUpstreamAll(xrayJson, 'xray');
  assert.equal(roundTripped.conversions.clash.nodes[0]['ech-opts']?.enable, true);
  assert.equal(roundTripped.conversions.clash.nodes[0]['ech-opts']?.['query-server-name'], 'cloudflare-ech.com');
  assert.equal(roundTripped.conversions.singbox.nodes[0].tls.ech.enabled, true);
  assert.equal(roundTripped.conversions.singbox.nodes[0].tls.ech.query_server_name, 'cloudflare-ech.com');
});


test("frontend-compiled publish skips backend compilation on publish/draft and compiles inline remote feeds only on pull", async () => {
  const { compile } = await import("../src/shared/compiler.js");
  let version = 0;
  let broken = false;
  let hits = 0;
  const selfHosted = createServer({
    sqlitePath: ":memory:",
    refreshMs: 0,
    request: async () => {
      hits++;
      if (broken) return { status: 500 };
      version++;
      return good(sample("ServerNode-v" + version));
    },
  });
  const selfUrl = await listen(selfHosted);
  try {
    const feed = [source("one", "First")];
    const sbConfig = createPreset("singbox", "simple");
    const manualNode = {
      tag: "FrontendCompiled-1",
      type: "shadowsocks",
      server: "198.51.100.88",
      server_port: 443,
      method: "aes-128-gcm",
      password: "pw",
    };
    const localCompiled = compile(
      { ...sbConfig, nodes: [manualNode] },
      "singbox",
      { mode: "full" },
    );
    const localJson = JSON.stringify(localCompiled.config, null, 2) + "\n";

    // 1. Pure manual sing-box (sources: []) published with frontend artifact -> 0 upstream hits & static serving
    const pureRes = await post(selfUrl + "/api/publish", {
      client: "singbox",
      config: { ...sbConfig, nodes: [manualNode] },
      sources: [],
      artifact: { text: localJson },
    });
    assert.equal(pureRes.status, 201);
    const purePub = await pureRes.json();
    const purePull = await (await fetch(purePub.url)).text();
    assert.match(purePull, /FrontendCompiled-1/);
    assert.equal(hits, 0);

    // 2. Inline sing-box with remote feed in self-hosted mode (refreshMs: 0):
    //    - publish stores frontend artifact as immediate fallback with 0 upstream hits
    //    - draft refresh refreshes snapshot only without compiling
    //    - first pull when upstream is broken falls back to frontend artifact (200, not 503!)
    //    - subsequent pull when upstream recovers compiles fresh server nodes
    broken = true;
    const dynRes = await post(selfUrl + "/api/publish", {
      client: "singbox",
      config: sbConfig,
      sources: feed,
      artifact: { text: localJson, info: { upload: 1, download: 2, total: 100, expire: 1700000000 } },
    });
    assert.equal(dynRes.status, 201);
    const dynPub = await dynRes.json();
    assert.equal(hits, 0);

    const fallbackPull = await fetch(dynPub.url);
    assert.equal(fallbackPull.status, 200);
    assert.match(await fallbackPull.text(), /FrontendCompiled-1/);
    assert.equal(hits, 1);

    broken = false;
    const freshPull = await fetch(dynPub.url);
    assert.equal(freshPull.status, 200);
    assert.match(await freshPull.text(), /ServerNode-v1/);
    assert.equal(hits, 2);

    // Opening draft reads cached snapshot with zero extra upstream hits
    const draftRes = await post(selfUrl + "/api/publish/draft", {}, dynPub.managementToken);
    assert.equal(draftRes.status, 200);
    const draft = await draftRes.json();
    assert.equal(draft.sourceNodes[0].nodes[0].tag, "ServerNode-v1");
    assert.equal(hits, 2);
  } finally {
    await close(selfHosted);
  }

  // 3. Public mode (refreshMs: 60000): immediate pull within cooldown reuses frontend-compiled artifact with 0 extra upstream hits
  let pubHits = 0;
  const publicApp = createServer({
    sqlitePath: ":memory:",
    refreshMs: 60000,
    request: async () => {
      pubHits++;
      return good(sample("PubUpstream-v" + pubHits));
    },
  });
  const pubUrl = await listen(publicApp);
  try {
    const feed = [source("pub", "PubFeed")];
    // Simulate frontend fetching nodes via /api/source, compiling locally, and publishing artifact
    const srcRes = await (await post(pubUrl + "/api/source", { client: "singbox", sources: feed, allClients: true })).json();
    assert.equal(pubHits, 1);
    const sbConfig = createPreset("singbox", "simple");
    const compiled = compile({ ...sbConfig, nodes: srcRes.entries[0].nodes }, "singbox", { mode: "full" });
    const artifactText = JSON.stringify(compiled.config, null, 2) + "\n";

    const pubRes = await post(pubUrl + "/api/publish", {
      client: "singbox",
      config: sbConfig,
      sources: feed,
      artifact: { text: artifactText, info: srcRes.entries[0].info },
    });
    assert.equal(pubRes.status, 201);
    const pub = await pubRes.json();
    // Immediate pull within 60s reuses frontend-compiled artifact directly (still pubHits === 1)
    const pull1 = await fetch(pub.url);
    assert.equal(pull1.status, 200);
    assert.match(await pull1.text(), /PubUpstream-v1/);
    assert.equal(pubHits, 1);

    // Forced snapshot refresh changes snapshot version -> next pull triggers backend compile with v2!
    await post(pubUrl + "/api/source", { client: "singbox", sources: feed, force: true });
    assert.equal(pubHits, 2);
    const pull2 = await fetch(pub.url);
    assert.equal(pull2.status, 200);
    assert.match(await pull2.text(), /PubUpstream-v2/);
    assert.equal(pubHits, 2);
  } finally {
    await close(publicApp);
  }
});

test("/api/parse-nodes honors explicit inputFormat (uri, base64, clients) and succeeds across compatible clients even if active client lacks protocol", async () => {
  const app = createServer({ sqlitePath: ":memory:" });
  const url = await listen(app);
  try {
    const ssUri = "ss://YWVzLTEyOC1nY206cHc=@198.51.100.10:443#SS-Import";
    const tuicUri = "tuic://11111111-1111-4111-8111-111111111111:secret@198.51.100.55:443?sni=example.com#TUIC-Import";

    // 1. Strict base64 rejects plain URI text, accepts real Base64
    const badB64 = await post(url + "/api/parse-nodes", {
      client: "clash",
      text: ssUri,
      allClients: true,
      inputFormat: "base64",
    });
    assert.equal(badB64.status, 400);

    const goodB64 = await post(url + "/api/parse-nodes", {
      client: "clash",
      text: Buffer.from(ssUri).toString("base64"),
      allClients: true,
      inputFormat: "base64",
    });
    assert.equal(goodB64.status, 200);
    const b64Body = await goodB64.json();
    assert.equal(b64Body.importedCount, 1);
    for (const c of Object.keys(CLIENTS)) {
      assert.equal(b64Body.conversions[c].nodes.length, 1, "base64->" + c);
    }

    // 2. Strict uri rejects Clash YAML, accepts tuic:// even when active client is xray (which lacks TUIC)
    const badUri = await post(url + "/api/parse-nodes", {
      client: "clash",
      text: "proxies:\n  - name: A\n    type: ss\n    server: 1.1.1.1\n    port: 443\n    cipher: aes-128-gcm\n    password: pw",
      allClients: true,
      inputFormat: "uri",
    });
    assert.equal(badUri.status, 400);

    const tuicOnXray = await post(url + "/api/parse-nodes", {
      client: "xray",
      text: tuicUri,
      allClients: true,
      inputFormat: "uri",
    });
    assert.equal(tuicOnXray.status, 200);
    const tuicBody = await tuicOnXray.json();
    assert.equal(tuicBody.importedCount, 1);
    assert.equal(tuicBody.conversions.clash.nodes.length, 1);
    assert.equal(tuicBody.conversions.singbox.nodes.length, 1);
    assert.ok(tuicBody.conversions.xray.error);

    // 3. Specific client format (singbox JSON) parses strictly as singbox and syncs to Clash/Loon/etc.
    const sbJson = JSON.stringify({
      outbounds: [{ type: "shadowsocks", tag: "SB-Native", server: "198.51.100.12", server_port: 443, method: "aes-128-gcm", password: "pw" }],
    });
    const fromSb = await post(url + "/api/parse-nodes", {
      client: "loon",
      text: sbJson,
      allClients: true,
      inputFormat: "singbox",
    });
    assert.equal(fromSb.status, 200);
    const sbBody = await fromSb.json();
    assert.equal(sbBody.conversions.singbox.nodes[0].tag, "SB-Native");
    assert.equal(sbBody.conversions.clash.nodes[0].name, "SB-Native");
    assert.equal(sbBody.conversions.loon.nodes[0].name, "SB-Native");

    // Unknown inputFormat is rejected
    const badFmt = await post(url + "/api/parse-nodes", {
      client: "clash",
      text: ssUri,
      allClients: true,
      inputFormat: "__proto__",
    });
    assert.equal(badFmt.status, 400);
  } finally {
    await close(app);
  }
});

test("Shadowrocket excludeSubscriptionNodes publishes statically with zero upstream fetches and embeds only manual nodes", async () => {
  let requests = 0;
  const app = createServer({
    sqlitePath: ":memory:",
    request: async () => {
      requests++;
      return good(sample("Sub-HK"));
    },
  });
  const origin = await listen(app);
  try {
    const config = createPreset("shadowrocket", "routing");
    assert.equal(config.excludeSubscriptionNodes, true);
    config.nodes = [
      {
        name: "Manual-VPS",
        _subIds: ["__manual__"],
        _native: "Manual-VPS = ss, 198.51.100.9, 443, encrypt-method=aes-128-gcm, password=pw",
      },
      {
        name: "Sub-HK",
        _subIds: ["asia"],
        _native: "Sub-HK = ss, 198.51.100.10, 443, encrypt-method=aes-128-gcm, password=pw",
      },
    ];
    const pubRes = await post(origin + "/api/publish", {
      client: "shadowrocket",
      config,
      sources: [source("asia", "Asia")],
    });
    assert.equal(pubRes.status, 201);
    const pub = await pubRes.json();
    const pull1 = await fetch(pub.url);
    assert.equal(pull1.status, 200);
    const text1 = await pull1.text();
    assert.equal(requests, 0);
    assert.match(text1, /Manual-VPS = ss,/);
    assert.doesNotMatch(text1, /Sub-HK/);
    assert.match(text1, /policy-regex-filter=/);
    const pull2 = await fetch(pub.url);
    assert.equal(pull2.status, 200);
    assert.equal(await pull2.text(), text1);
    assert.equal(requests, 0);
  } finally {
    await close(app);
  }
});

test("Clash static publication respects customized remoteProviders parameters", async () => {
  let requests = 0;
  const app = createServer({
    sqlitePath: ":memory:",
    request: async () => {
      requests++;
      return good();
    },
  });
  const origin = await listen(app);
  try {
    const config = createPreset("clash", "simple");
    config.remoteProviders = {
      asia: {
        interval: 1800,
        proxy: "DIRECT",
        overrideUdp: "true",
        healthCheckEnable: false,
      },
    };
    const pubRes = await post(origin + "/api/publish", {
      client: "clash",
      config,
      sources: [source("asia", "Asia")],
    });
    assert.equal(pubRes.status, 201);
    const pub = await pubRes.json();
    const pull = await fetch(pub.url);
    assert.equal(pull.status, 200);
    const text = await pull.text();
    assert.equal(requests, 0);
    assert.match(text, /interval: 1800/);
    assert.match(text, /proxy: DIRECT/);
    assert.match(text, /udp: true/);
    assert.match(text, /enable: false/);
  } finally {
    await close(app);
  }
});

test('[H-2] stage removes cleanup record on objects.put error and cleanup evicts jobs at attempts >= 12', async () => {
  const db = await openDatabase({ driver: 'sqlite', sqlitePath: ':memory:' });
  let failPut = true;
  let removeCalls = 0;
  const objects = {
    async put() {
      if (failPut) throw Error('S3 put unavailable');
    },
    async get() { return ''; },
    async remove() {
      removeCalls++;
      throw Error('S3 permanently unreachable');
    },
  };
  const testKey = Buffer.alloc(32, 5).toString('base64');
  const app = createServer({ sqlitePath: ':memory:', key: testKey, openDatabase: () => db, objects });
  const origin = await listen(app);
  try {
    const failed = await post(origin + '/api/storage/test', {
      storage: {
        mode: 'user',
        type: 's3',
        endpoint: 'https://storage.example',
        bucket: 'private-bucket',
        accessKeyId: 'ak',
        secretAccessKey: 'sk',
      },
    });
    assert.equal(failed.status, 400);
    // Pre-inserted cleanup record must be deleted immediately when put() throws
    assert.deepEqual(await db.all('SELECT id FROM subgraft_cleanup'), []);

    // Seed a failing cleanup job at attempts = 11 -> next failure reaches 12 and is evicted
    const vault = await openVault({ driver: 'sqlite', sqlitePath: ':memory:', key: testKey, publicMode: false });
    const fakeId = 'a'.repeat(32);
    const fakeKey = 'subgraft/' + fakeId + '/config-' + 'b'.repeat(32);
    await db.all(
      'INSERT INTO subgraft_cleanup (id, binding, object_key, due, attempts) VALUES (?, ?, ?, ?, ?)',
      fakeKey,
      vault.seal({ storage: { type: 's3', endpoint: 'https://storage.example', bucket: 'b', region: 'auto', accessKeyId: 'k', secretAccessKey: 's' } }, fakeId),
      fakeKey,
      Date.now() - 1000,
      11,
    );
    const res = await app.cleanup();
    assert.equal(res.processed, 1);
    assert.equal(res.failed, 1);
    assert.deepEqual(await db.all('SELECT id FROM subgraft_cleanup'), []);
    assert.equal(removeCalls, 1);
  } finally {
    await close(app);
  }
});

test('[H-3] dynamic finish() re-validates compiled artifact and blocks unsafe ruleset URL bypass via nativeExtensionEntries', async () => {
  const db = await openDatabase({ driver: 'sqlite', sqlitePath: ':memory:' });
  const app = createServer({
    sqlitePath: ':memory:',
    openDatabase: () => db,
    request: async () => good(),
  });
  const origin = await listen(app);
  try {
    const config = createPreset('clash', 'simple');
    config.inlineNodes = true;
    config.nativeExtensionEntries = {
      rules: [
        {
          id: 'ext-evil',
          name: 'evil-ruleset',
          values: 'rule-providers:\n  evil:\n    type: http\n    behavior: classical\n    url: file:///etc/passwd\n    path: ./rules/evil.yaml\n',
        },
      ],
    };
    const pubRes = await post(origin + '/api/publish', {
      client: 'clash',
      config,
      sources: [source('one', 'First')],
    });
    assert.equal(pubRes.status, 201);
    const pub = await pubRes.json();

    // Pull triggers dynamic finish() -> validatePublishedArtifact rejects evil rule-provider URL -> 503
    const pullRes = await fetch(pub.url);
    assert.equal(pullRes.status, 503);
    const [row] = await db.all('SELECT artifact, built_version FROM subgraft_publication');
    assert.equal(row.artifact, '');
    assert.equal(Number(row.built_version), 0);
  } finally {
    await close(app);
  }
});

test('[H-4 & L-1] S3 storage rejects protocol-relative // and .. paths and aligns cloud publicMode policy', async () => {
  const { normalizeBinding, createObjectStorage } = await import('../src/server/storage/objects.mjs');
  const cloudSelfHosted = publicationOptions(
    { SUBGRAFT_STORAGE_KEY: 'a'.repeat(32), SUBGRAFT_PUBLIC: '0' },
    { openDatabase: () => ({}) },
  );
  assert.equal(cloudSelfHosted.publicMode, false);
  assert.equal(cloudSelfHosted.policy.publicMode, true);

  // Cloud SUBGRAFT_PUBLIC=0 consistently enforces HTTPS in normalizeBinding via options.policy.publicMode
  assert.throws(
    () => normalizeBinding({
      mode: 's3',
      endpoint: 'http://s3.example.com',
      bucket: 'my-bucket',
      accessKeyId: 'ak',
      secretAccessKey: 'sk',
    }, cloudSelfHosted),
    /HTTPS/,
  );

  // Rejects // and .. in endpoint pathname, and strips multiple trailing slashes
  for (const badEndpoint of [
    'https://allowed.s3.example//evil.internal',
    'https://allowed.s3.example/prefix//sub',
    'https://allowed.s3.example/prefix/..',
  ]) {
    assert.throws(
      () => normalizeBinding({
        mode: 's3',
        endpoint: badEndpoint,
        bucket: 'my-bucket',
        accessKeyId: 'ak',
        secretAccessKey: 'sk',
      }, cloudSelfHosted),
      /存储端点/,
      badEndpoint,
    );
  }

  const normalized = normalizeBinding({
    mode: 's3',
    endpoint: 'https://allowed.s3.example/prefix/',
    bucket: 'my-bucket',
    accessKeyId: 'ak',
    secretAccessKey: 'sk',
  }, cloudSelfHosted);
  assert.equal(normalized.endpoint, 'https://allowed.s3.example/prefix');

  // Defense-in-depth inside createObjectStorage: rejects tampered stored binding with // path
  const seenTargets = [];
  const storage = createObjectStorage({
    maxArtifactBytes: 1024 * 1024,
    policy: { publicMode: true },
    request: async (target) => {
      seenTargets.push(target.href);
      return { status: 200, text: 'ok' };
    },
  });
  await assert.rejects(
    () => storage.put({ ...normalized, endpoint: 'https://allowed.s3.example//evil.internal' }, 'subgraft/x/config-y', 'data'),
    /路径无效/,
  );
  await storage.put(normalized, 'subgraft/x/config-y', 'data');
  assert.equal(seenTargets.length, 1);
  assert.equal(new URL(seenTargets[0]).origin, 'https://allowed.s3.example');
  assert.equal(new URL(seenTargets[0]).pathname, '/prefix/my-bucket/subgraft/x/config-y');
});

test('[M-3] dynamic cache invalidates when tracked source snapshot is missing (NULL) or deleted', async () => {
  const db = await openDatabase({ driver: 'sqlite', sqlitePath: ':memory:' });
  let hits = 0;
  const app = createServer({
    sqlitePath: ':memory:',
    openDatabase: () => db,
    refreshMs: 60000,
    request: async () => {
      hits++;
      return good(sample('Fresh-v' + hits));
    },
  });
  const origin = await listen(app);
  try {
    const sbConfig = createPreset('singbox', 'simple');
    const localCompiled = compile(
      { ...sbConfig, nodes: [{ tag: 'StaleLocal', type: 'shadowsocks', server: '198.51.100.2', server_port: 443, method: 'aes-128-gcm', password: 'pw' }] },
      'singbox',
      { mode: 'full' },
    );
    const localJson = JSON.stringify(localCompiled.config, null, 2) + '\n';

    // Publish with frontend artifact BEFORE any snapshot exists -> publication_source.version = '' and snapshot IS NULL
    const pubRes = await post(origin + '/api/publish', {
      client: 'singbox',
      config: sbConfig,
      sources: [source('s1', 'Sub1')],
      artifact: { text: localJson },
    });
    assert.equal(pubRes.status, 201);
    const pub = await pubRes.json();
    assert.equal(hits, 0);

    // Must NOT falsely hit cache due to SQL NULL <> '' returning UNKNOWN; must fetch Fresh-v1
    const pull1 = await fetch(pub.url);
    assert.equal(pull1.status, 200);
    assert.match(await pull1.text(), /Fresh-v1/);
    assert.equal(hits, 1);

    // Second pull within 60s with valid matching snapshot hits cache (still hits === 1)
    const pull2 = await fetch(pub.url);
    assert.equal(pull2.status, 200);
    assert.match(await pull2.text(), /Fresh-v1/);
    assert.equal(hits, 1);

    // Evicting the snapshot row makes LEFT JOIN return NULL -> must refresh Fresh-v2!
    await db.all('DELETE FROM subgraft_source_snapshot');
    const pull3 = await fetch(pub.url);
    assert.equal(pull3.status, 200);
    assert.match(await pull3.text(), /Fresh-v2/);
    assert.equal(hits, 2);
  } finally {
    await close(app);
  }
});

test('SSRF defense rejects trailing-dot localhost and RFC 8215 / IPv4-compatible IPv6 ranges', async (t) => {
  const { upstreamUrl } = await import('../src/server/upstream.mjs');
  for (const bad of [
    'https://localhost./sub',
    'https://api.localhost./sub',
    'https://[64:ff9b:1::1]/sub',
    'https://[64:ff9b:1::7f00:1]/sub',
    'https://[::7f00:1]/sub',
    'https://[::c0a8:101]/sub',
  ]) {
    assert.throws(() => upstreamUrl(bad, { publicMode: true }), /受限网络/, bad);
  }

  t.mock.method(dns, 'lookup', async (host) => {
    if (host === 'rfc8215.test') return [{ address: '64:ff9b:1::1', family: 6 }];
    if (host === 'v4compat.test') return [{ address: '::c0a8:101', family: 6 }];
    return [{ address: '2606:4700:4700::1111', family: 6 }];
  });
  await assert.rejects(publicAddress('rfc8215.test'), /受限网络/);
  await assert.rejects(publicAddress('v4compat.test'), /受限网络/);
  assert.deepEqual(await publicAddress('public6.test'), { address: '2606:4700:4700::1111', family: 6 });
});

test('/api/source parses once for allClients and supports compact mode, while workspace includeDrafts and draft knownVersion reduce roundtrips', async () => {
  let upstreamHits = 0;
  let parseCalls = 0;
  let produceCalls = 0;
  const app = createServer({
    sqlitePath: ':memory:',
    refreshMs: 60000,
    request: async () => {
      upstreamHits++;
      return good(sample('SharedNode'));
    },
    loadUtilities: async () => ({
      parse: () => {
        parseCalls++;
        return [{ name: 'SharedNode', type: 'ss', server: 'proxy.example', port: 443, cipher: 'aes-128-gcm', password: 'pass' }];
      },
      produce: (_items, target) => {
        produceCalls++;
        if (target === 'ClashMeta') return 'proxies:\n  - {name: SharedNode, type: ss, server: proxy.example, port: 443, cipher: aes-128-gcm, password: pass}\n';
        if (target === 'sing-box') return JSON.stringify({ outbounds: [{ tag: 'SharedNode', type: 'shadowsocks', server: 'proxy.example', server_port: 443, method: 'aes-128-gcm', password: 'pass' }] });
        if (target === 'QX') return 'shadowsocks=proxy.example:443, method=aes-128-gcm, password=pass, tag=SharedNode';
        return 'SharedNode = shadowsocks, proxy.example, 443, aes-128-gcm, pass';
      },
    }),
  });
  const origin = await listen(app);
  try {
    // 1. /api/source allClients + compact: parses subscription ONCE (not 6x) and omits top-level duplicates
    const srcCompact = await post(origin + '/api/source', {
      client: 'clash',
      sources: [source('s1', 'Sub1')],
      allClients: true,
      compact: true,
    });
    assert.equal(srcCompact.status, 200);
    const compactBody = await srcCompact.json();
    assert.equal(upstreamHits, 1);
    assert.equal(parseCalls, 1);
    // 5 produce targets (ClashMeta reused for xray, sing-box, Loon, QX, Surge)
    assert.equal(produceCalls, 5);
    const entry = compactBody.entries[0];
    assert.equal('nodes' in entry, false);
    assert.equal('warnings' in entry, false);
    assert.equal(entry.conversions.clash.nodes.length, 1);
    assert.equal(entry.conversions.xray.nodes.length, 1);

    // 2. Without compact, backwards-compatible top-level nodes/warnings remain present
    const srcLegacy = await post(origin + '/api/source', {
      client: 'clash',
      sources: [source('s1', 'Sub1')],
      allClients: true,
      force: false,
    });
    assert.equal(srcLegacy.status, 200);
    const legacyEntry = (await srcLegacy.json()).entries[0];
    assert.equal(legacyEntry.nodes.length, 1);
    assert.deepEqual(legacyEntry.warnings, []);
    assert.equal(legacyEntry.conversions.singbox.nodes.length, 1);

    // 3. Workspace includeDrafts fetches all clients in 1 request and converts shared snapshot ONCE
    const browser = 'd'.repeat(32);
    const mgmt = 'm'.repeat(32);
    const p1 = await (await post(origin + '/api/publish', {
      client: 'clash',
      config: createPreset('clash', 'simple'),
      sources: [source('s1', 'Sub1')],
      newManagementToken: mgmt,
    }, undefined, browser)).json();
    const p2 = await (await post(origin + '/api/publish', {
      client: 'singbox',
      config: createPreset('singbox', 'simple'),
      sources: [source('s1', 'Sub1')],
    }, mgmt, browser)).json();
    assert.equal(p1.workspace, true);
    assert.equal(p2.version, 1);

    parseCalls = 0;
    const wsRes = await post(origin + '/api/publish/workspace', { includeDrafts: true }, mgmt);
    assert.equal(wsRes.status, 200);
    const wsBody = await wsRes.json();
    assert.deepEqual(wsBody.clients, ['clash', 'singbox']);
    assert.equal(parseCalls, 1);
    assert.equal(wsBody.drafts.clash.url, p1.url);
    assert.equal(wsBody.drafts.singbox.url, p2.url);
    assert.equal(wsBody.drafts.clash.version, 1);
    assert.equal(wsBody.drafts.clash.sourceNodes[0].nodes[0].name, 'SharedNode');
    assert.equal(wsBody.drafts.singbox.sourceNodes[0].nodes[0].tag, 'SharedNode');

    // 4. /api/publish/draft with matching knownVersion returns lightweight unchanged response
    const unchanged = await post(origin + '/api/publish/draft', { client: 'clash', knownVersion: 1 }, mgmt);
    assert.equal(unchanged.status, 200);
    const unchangedBody = await unchanged.json();
    assert.equal(unchangedBody.unchanged, true);
    assert.equal(unchangedBody.version, 1);
    assert.equal(unchangedBody.config, undefined);
    assert.equal(unchangedBody.url, p1.url);

    // Mismatched knownVersion or refresh: true returns full draft
    const stale = await post(origin + '/api/publish/draft', { client: 'clash', knownVersion: 0 }, mgmt);
    const staleBody = await stale.json();
    assert.equal(staleBody.unchanged, undefined);
    assert.equal(staleBody.version, 1);
    assert.ok(staleBody.config);
  } finally {
    await close(app);
  }
});

test('external storage updates skip redundant config readback and default PG storage reuses pool while user bindings stay isolated', async () => {
  const writes = new Map();
  let getCalls = 0;
  const objects = {
    async put(_binding, key, value) { writes.set(key, value); },
    async get(_binding, key) { getCalls++; return writes.get(key); },
    async remove(_binding, key) { writes.delete(key); },
  };
  const s3Storage = {
    mode: 'user',
    type: 's3',
    endpoint: 'https://storage.example',
    bucket: 'private-bucket',
    accessKeyId: 'ak',
    secretAccessKey: 'sk',
  };
  const app = createServer({ sqlitePath: ':memory:', objects });
  const origin = await listen(app);
  try {
    const config = createPreset('clash', 'simple');
    const first = await (await post(origin + '/api/publish', { client: 'clash', config, storage: s3Storage })).json();
    // Initial publish runs verifyRemoval probe (1 get) + stage config (0 gets!)
    assert.equal(getCalls, 1);

    // Updating on the same external storage does 1 get to read previous config for merging, and 0 readback gets after stage('config')
    getCalls = 0;
    const second = await post(origin + '/api/publish', { client: 'clash', config }, first.managementToken);
    assert.equal(second.status, 200);
    assert.equal(getCalls, 1);
  } finally {
    await close(app);
  }

  // Test createPostgresObjectRequest pooling for defaultStorage vs short-lived connections for user bindings
  const { createPostgresObjectRequest } = await import('../src/server/storage/postgres-objects.mjs');
  const created = [];
  const ended = [];
  const store = new Map();
  const fakeFactory = (target, opts) => {
    const id = created.length + 1;
    created.push({ id, target, opts });
    const tagFn = async (strings, ...values) => {
      const q = strings.join('?');
      if (q.startsWith('INSERT')) {
        store.set(values[0], values[1]);
        return [];
      }
      if (q.startsWith('DELETE')) {
        store.delete(values[0]);
        return [];
      }
      const val = store.get(values[0]);
      return val === undefined ? [] : [{ payload: val }];
    };
    tagFn.end = async () => { ended.push(id); };
    return tagFn;
  };
  const reqPg = createPostgresObjectRequest({
    maxConfigBytes: 512 * 1024,
    maxArtifactBytes: 1024 * 1024,
    postgresFactory: fakeFactory,
  });
  const defaultBinding = { type: 'postgres', databaseUrl: 'postgresql://u:p@db.example/app', defaultStorage: true };
  await reqPg(defaultBinding, 'PUT', 'k1', 'v1');
  assert.equal(await reqPg(defaultBinding, 'GET', 'k1'), 'v1');
  assert.equal(created.length, 1);
  assert.equal(created[0].opts.idle_timeout, 20);
  assert.equal(ended.length, 0);

  const userBinding = { type: 'postgres', databaseUrl: 'postgresql://u:p@db.user.supabase.co/postgres' };
  await reqPg(userBinding, 'PUT', 'k2', 'v2');
  assert.equal(created.length, 2);
  assert.deepEqual(ended, [2]);

  await reqPg.close();
  assert.deepEqual(ended, [2, 1]);
});

test('[M-5] Workers D1 deferred-write publish deducts expired rows, cancels oversized streams, and caches handler per DB', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const { D1_SCHEMA_STATEMENTS } = await import('../.runtime/worker/d1-schema.mjs');
  const { handleWorkerApiRequest } = await import('../src/server/worker-core.mjs');
  const rawDb = new DatabaseSync(':memory:');
  rawDb.exec('PRAGMA foreign_keys = ON;');
  const makeStmt = (sql, params = []) => ({
    sql,
    params,
    bind(...next) { return makeStmt(sql, next); },
    async all() {
      const stmt = rawDb.prepare(sql);
      return { results: /^\s*SELECT\b/i.test(sql) ? stmt.all(...params) : (stmt.run(...params), []) };
    },
    async first(col) {
      const row = rawDb.prepare(sql).get(...params);
      return !row ? null : col ? row[col] : row;
    },
    async run() { rawDb.prepare(sql).run(...params); return { success: true }; },
  });
  const fakeD1 = {
    prepare: (sql) => makeStmt(sql),
    async batch(stmts) {
      rawDb.exec('BEGIN');
      try {
        const out = [];
        for (const item of stmts) {
          const stmt = rawDb.prepare(item.sql);
          out.push(/^\s*SELECT\b/i.test(item.sql) ? { results: stmt.all(...item.params) } : (stmt.run(...item.params), { results: [] }));
        }
        rawDb.exec('COMMIT');
        return out;
      } catch (err) {
        rawDb.exec('ROLLBACK');
        throw err;
      }
    },
  };
  let protectionBuilds = 0;
  const runtime = {
    initializeUtilities: () => ({ parse: () => [], produce: () => '' }),
    createProtection: () => {
      protectionBuilds++;
      return {};
    },
    schemaStatements: D1_SCHEMA_STATEMENTS,
    allowPostgresStorage: false,
  };
  const env = {
    DB: fakeD1,
    SUBGRAFT_PUBLIC: '0',
    SUBGRAFT_PROTECTION: '1',
    SUBGRAFT_STORAGE_KEY: 'worker-deferred-capacity-test-key-32chars',
    SUBGRAFT_MAX_PUBLICATIONS: '1',
    SUBGRAFT_MAX_PER_BROWSER: '1',
    SUBGRAFT_NEVER_PULLED_DAYS: '1',
    SUBGRAFT_MAX_UPSTREAM_BYTES: '16',
  };
  const browser = 'f'.repeat(32);
  try {
    // 1. Publish 1st item filling maxPublications=1 & maxPerOwner=1
    const first = await handleWorkerApiRequest(new Request('https://api.workers.dev/api/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-SubGraft-Browser': browser },
      body: JSON.stringify({ client: 'clash', config: createPreset('clash', 'simple') }),
    }), env, runtime);
    assert.equal(first.status, 201);

    // Expire the first row so deferred removeRow() runs inside the next D1 transaction
    rawDb.prepare('UPDATE subgraft_publication SET created = ?').run(Date.now() - 2 * 86400000);

    // 2. Republish with same browser -> must succeed (201) despite D1 deferred batch writes
    const second = await handleWorkerApiRequest(new Request('https://api.workers.dev/api/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-SubGraft-Browser': browser },
      body: JSON.stringify({ client: 'clash', config: createPreset('clash', 'simple') }),
    }), env, runtime);
    assert.equal(second.status, 201);

    // 3. Oversized streaming response cancels ReadableStream cleanly without locking error
    let cancelled = false;
    t.mock.method(globalThis, 'fetch', async (input) => {
      const target = new URL(input);
      if (target.hostname === '1.1.1.1') {
        const type = Number(target.searchParams.get('type'));
        return Response.json({ Status: 0, Answer: type === 1 ? [{ type: 1, data: '1.1.1.1' }] : [] });
      }
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(10));
          controller.enqueue(new Uint8Array(20));
        },
        cancel() {
          cancelled = true;
        },
      });
      return new Response(stream, { status: 200 });
    });
    const overRes = await handleWorkerApiRequest(new Request('https://api.workers.dev/api/source', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: 'clash', sources: [source('big', 'Big', 'https://nodes.example/big')] }),
    }), env, runtime);
    assert.equal(overRes.status, 200);
    const overBody = await overRes.json();
    assert.match(overBody.entries[0].error, /拉取失败/);
    assert.equal(cancelled, true);

    // 4. Handler cache reuses the same handler instance per DB & env fingerprint across repeated requests
    const h1 = await handleWorkerApiRequest(new Request('https://api.workers.dev/api/health'), env, runtime);
    const h2 = await handleWorkerApiRequest(new Request('https://api.workers.dev/api/health'), { ...env }, runtime);
    assert.equal(h1.status, 200);
    assert.equal(h2.status, 200);
    assert.equal(protectionBuilds, 1);

    // Changing env config invalidates fingerprint and builds a fresh handler
    const h3 = await handleWorkerApiRequest(new Request('https://api.workers.dev/api/health'), { ...env, SUBGRAFT_MAX_SOURCES: '4' }, runtime);
    assert.equal(h3.status, 200);
    assert.equal((await h3.json()).maxSources, 4);
    assert.equal(protectionBuilds, 2);
  } finally {
    rawDb.close();
  }
});

test("publish stages config and artifact in parallel and workspace drafts load concurrently without upstream fetches", async () => {
  const store = new Map();
  let inFlightPuts = 0;
  let maxConcurrentPuts = 0;
  let inFlightGets = 0;
  let maxConcurrentGets = 0;
  const objects = {
    async put(_binding, key, value) {
      inFlightPuts++;
      maxConcurrentPuts = Math.max(maxConcurrentPuts, inFlightPuts);
      await new Promise((r) => setTimeout(r, 15));
      store.set(key, value);
      inFlightPuts--;
    },
    async get(_binding, key) {
      inFlightGets++;
      maxConcurrentGets = Math.max(maxConcurrentGets, inFlightGets);
      await new Promise((r) => setTimeout(r, 15));
      inFlightGets--;
      if (!store.has(key)) throw Error("missing");
      return store.get(key);
    },
    async remove(_binding, key) {
      store.delete(key);
    },
  };
  let upstreamHits = 0;
  const app = createServer({
    sqlitePath: ":memory:",
    objects,
    defaultStorage: { type: "s3", endpoint: "https://storage.example", bucket: "b", region: "auto", accessKeyId: "k", secretAccessKey: "s", defaultStorage: true },
    embeddedStorageType: "s3",
    request: async () => { upstreamHits++; return good(); },
  });
  const origin = await listen(app);
  try {
    const token = "w".repeat(32);
    const clashCfg = createPreset("clash", "simple");
    const loonCfg = createPreset("loon", "simple");
    const clashText = compile(clashCfg, "clash", { mode: "full" }).text;
    const loonText = compile(loonCfg, "loon", { mode: "full" }).text;
    const r1 = await post(origin + "/api/publish", {
      client: "clash",
      config: clashCfg,
      sources: [source("s1", "One")],
      artifact: { text: clashText },
      newManagementToken: token,
    });
    assert.equal(r1.status, 201);
    // Config + artifact put ran concurrently in stageBatch
    assert.ok(maxConcurrentPuts >= 2, "expected config and artifact puts to run in parallel");

    const r2 = await post(origin + "/api/publish", {
      client: "loon",
      config: loonCfg,
      sources: [source("s1", "One")],
      artifact: { text: loonText },
    }, token);
    assert.equal(r2.status, 201);

    inFlightGets = 0;
    maxConcurrentGets = 0;
    const wsRes = await post(origin + "/api/publish/workspace", {
      includeDrafts: true,
      refresh: true, // ignored by server
    }, token);
    assert.equal(wsRes.status, 200);
    const ws = await wsRes.json();
    assert.deepEqual(ws.clients.sort(), ["clash", "loon"]);
    assert.ok(maxConcurrentGets >= 2, "expected workspace drafts to read objects concurrently");
    assert.equal(upstreamHits, 0);

    // Passing matching knownVersions short-circuits all drafts even if legacy refresh: true is present
    const unchangedRes = await post(origin + "/api/publish/workspace", {
      includeDrafts: true,
      refresh: true,
      knownVersions: { clash: ws.drafts.clash.version, loon: ws.drafts.loon.version },
    }, token);
    const unchanged = await unchangedRes.json();
    assert.equal(unchanged.drafts.clash.unchanged, true);
    assert.equal(unchanged.drafts.loon.unchanged, true);
  } finally {
    await close(app);
  }
});

test('publish caches traffic info and expiry from source snapshots and preserves saved info on re-publish', async () => {
  const usage = 'upload=12345; download=67890; total=111464090777419776; expire=4102415999';
  let hits = 0;
  const app = createServer({
    sqlitePath: ':memory:',
    refreshMs: 60000,
    request: async () => {
      hits++;
      return good(sample('EdgeNode'), usage);
    },
  });
  const origin = await listen(app);
  try {
    const src = source('edge', 'EdgeTunnel');
    // 1. Populate source snapshot via /api/source
    const fetched = await post(origin + '/api/source', { client: 'clash', allClients: true, sources: [src] });
    assert.equal(fetched.status, 200);
    const { entries: [entry] } = await fetched.json();
    assert.equal(entry.info.upload, 12345);
    assert.equal(entry.info.expire, 4102415999);
    assert.ok(entry.info.total > Number.MAX_SAFE_INTEGER);
    assert.equal(hits, 1);

    // 2. Publish Clash WITHOUT sending source.info or updatedAt -> server backfills from cached snapshot (0 fetches)
    const pub = await post(origin + '/api/publish', {
      client: 'clash',
      config: createPreset('clash', 'simple'),
      sources: [src],
    });
    assert.equal(pub.status, 201);
    const { managementToken } = await pub.json();
    assert.equal(hits, 1);

    // 3. Workspace draft returns both cached nodes and cached PB traffic/expiry info
    const ws1 = await (await post(origin + '/api/publish/workspace', { includeDrafts: true }, managementToken)).json();
    assert.equal(ws1.drafts.clash.sources[0].info.expire, 4102415999);
    assert.ok(ws1.drafts.clash.sources[0].info.total > Number.MAX_SAFE_INTEGER);
    assert.equal(ws1.drafts.clash.sourceStats[0].info.expire, 4102415999);
    assert.equal(ws1.drafts.clash.sourceNodes[0].nodes[0].name, 'EdgeNode');

    // 4. Re-publish with same updatedAt but stripped info (simulating localStorage reload before sync) -> saved info preserved
    const repub = await post(origin + '/api/publish', {
      client: 'clash',
      config: createPreset('clash', 'simple'),
      sources: [{ ...src, updatedAt: ws1.drafts.clash.sources[0].updatedAt }],
    }, managementToken);
    assert.equal(repub.status, 200);
    const draft = await (await post(origin + '/api/publish/draft', { client: 'clash' }, managementToken)).json();
    assert.equal(draft.sources[0].info.expire, 4102415999);
    assert.equal(draft.sources[0].info.upload, 12345);
    assert.equal(hits, 1);
  } finally {
    await close(app);
  }
});

test('parseUserinfo and fetchSource handle edgetunnel PB quotas, floats, ms/ISO expire, and STATUS fallback', async () => {
  const pbRaw = 'upload=12345.6; download=67890.4; total=111464090777419776; expire=4102415999';
  const pb = parseUserinfo(pbRaw);
  assert.equal(pb.upload, 12346);
  assert.equal(pb.download, 67890);
  assert.ok(pb.total >= 99 * 1024 ** 5 - 100 && pb.total <= 99 * 1024 ** 5 + 100);
  assert.equal(pb.expire, 4102415999);
  const serialized = userinfoHeader(pb);
  assert.doesNotMatch(serialized, /e\+/i);
  assert.deepEqual(parseUserinfo(serialized), pb);

  assert.deepEqual(
    parseUserinfo('upload=0, download=1.5e+9, total=1.073741824e+14, expire=4102415999000'),
    { upload: 0, download: 1500000000, total: 107374182400000, expire: 4102415999 },
  );
  assert.equal(
    parseUserinfo('upload=0; expire=2099-12-31T00:00:00Z').expire,
    Math.floor(Date.parse('2099-12-31T00:00:00Z') / 1000),
  );
  assert.equal(parseUserinfo('upload=1; upload=2'), null);
  assert.deepEqual(parseUserinfo(['invalid', 'upload=10; total=100']), { upload: 10, total: 100 });

  const mixed = await fetchSource('https://edge.example/sub?token=abc&clash', {
    upstreamBytes: 1024 * 1024,
    upstreamTimeout: 5000,
    policy: { publicMode: false },
    request: async () => ({
      status: 200,
      headers: { 'Subscription-Userinfo': 'upload=100; download=200; total=111464090777419776; expire=4102415999' },
      text: 'proxies: []',
    }),
  });
  assert.equal(mixed.info.upload, 100);
  assert.equal(mixed.info.expire, 4102415999);
  assert.ok(mixed.info.total > Number.MAX_SAFE_INTEGER);

  const statusBody = Buffer.from(
    'STATUS=🚀↑:0.5GB,↓:1.5GB,TOT:100GB💡Expires:2027-06-01\nss://YWVzLTEyOC1nY206cHc=@1.1.1.1:443#Node',
    'utf8',
  ).toString('base64');
  const fromStatus = await fetchSource('https://edge.example/sub?token=abc', {
    upstreamBytes: 1024 * 1024,
    upstreamTimeout: 5000,
    policy: { publicMode: false },
    request: async () => ({ status: 200, headers: {}, text: statusBody }),
  });
  assert.equal(fromStatus.info.upload, Math.round(0.5 * 1024 ** 3));
  assert.equal(fromStatus.info.download, Math.round(1.5 * 1024 ** 3));
  assert.equal(fromStatus.info.total, 100 * 1024 ** 3);
  assert.equal(fromStatus.info.expire, Math.floor(Date.parse('2027-06-01') / 1000));
});



test('simplified schema creates 5 SQLite tables and 6 D1 tables without quota and chunks large D1 snapshots in subgraft_blob', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const { D1_SCHEMA_STATEMENTS } = await import('../.runtime/worker/d1-schema.mjs');
  const { handleWorkerApiRequest, handleWorkerScheduled } = await import('../src/server/worker-core.mjs');

  // 1. Fresh SQLite database has exactly 5 tables and no quota table
  const freshSqlite = await openDatabase({ driver: 'sqlite', sqlitePath: ':memory:' });
  try {
    const sqliteTables = (await freshSqlite.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'subgraft_%' ORDER BY name")).map((r) => r.name);
    assert.deepEqual(sqliteTables, [
      'subgraft_cleanup',
      'subgraft_lock',
      'subgraft_publication',
      'subgraft_source_snapshot',
      'subgraft_workspace',
    ]);
  } finally {
    await freshSqlite.close();
  }

  // 2. Fresh D1 database has 6 tables (5 core + subgraft_blob), chunks >256KB snapshots, cleans up on shrink and expiry
  const rawDb = new DatabaseSync(':memory:');
  rawDb.exec('PRAGMA foreign_keys = ON;');
  const makeStmt = (sql, params = []) => ({
    sql,
    params,
    bind(...next) { return makeStmt(sql, next); },
    async all() {
      const stmt = rawDb.prepare(sql);
      return { results: /^\s*SELECT\b/i.test(sql) ? stmt.all(...params) : (stmt.run(...params), []) };
    },
    async first(col) {
      const row = rawDb.prepare(sql).get(...params);
      return !row ? null : col ? row[col] : row;
    },
    async run() { rawDb.prepare(sql).run(...params); return { success: true }; },
  });
  const fakeD1 = {
    prepare: (sql) => makeStmt(sql),
    async batch(stmts) {
      rawDb.exec('BEGIN');
      try {
        const out = [];
        for (const item of stmts) {
          const stmt = rawDb.prepare(item.sql);
          out.push(/^\s*SELECT\b/i.test(item.sql) ? { results: stmt.all(...item.params) } : (stmt.run(...item.params), { results: [] }));
        }
        rawDb.exec('COMMIT');
        return out;
      } catch (err) {
        rawDb.exec('ROLLBACK');
        throw err;
      }
    },
  };
  let payloadBody = 'ss://YWVzLTEyOC1nY206cGFzcw@proxy.example:443#Big\n'.repeat(7000);
  assert.ok(payloadBody.length > 300 * 1024);
  t.mock.method(globalThis, 'fetch', async (input) => {
    const target = new URL(input);
    if (target.hostname === '1.1.1.1') {
      const type = Number(target.searchParams.get('type'));
      return Response.json({ Status: 0, Answer: type === 1 ? [{ type: 1, data: '1.1.1.1' }] : [] });
    }
    return new Response(payloadBody, { status: 200 });
  });
  const runtime = {
    initializeUtilities: () => ({
      parse: () => [{ name: 'Big', type: 'ss' }],
      produce: () => 'proxies: [{name: Big, type: ss, server: 1.1.1.1, port: 443, cipher: aes-128-gcm, password: pass}]',
    }),
    schemaStatements: D1_SCHEMA_STATEMENTS,
    allowPostgresStorage: false,
  };
  const env = {
    DB: fakeD1,
    SUBGRAFT_PUBLIC: '0',
    SUBGRAFT_STORAGE_KEY: 'worker-simplified-schema-and-blob-key-32',
    SUBGRAFT_MAX_UPSTREAM_BYTES: String(1024 * 1024),
  };
  try {
    const bigRes = await handleWorkerApiRequest(new Request('https://api.workers.dev/api/source', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: 'clash', sources: [source('big', 'Big')] }),
    }), env, runtime);
    assert.equal(bigRes.status, 200);
    const bigBody = await bigRes.json();
    assert.equal(bigBody.entries[0].error, undefined);

    const d1Tables = rawDb
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'subgraft_%' ORDER BY name")
      .all()
      .map((r) => r.name);
    assert.deepEqual(d1Tables, [
      'subgraft_blob',
      'subgraft_cleanup',
      'subgraft_lock',
      'subgraft_publication',
      'subgraft_source_snapshot',
      'subgraft_workspace',
    ]);

    const [bigSnap] = rawDb.prepare('SELECT id, payload FROM subgraft_source_snapshot').all();
    assert.match(bigSnap.payload, /^blob:snapshot:/);
    assert.ok(rawDb.prepare('SELECT part FROM subgraft_blob WHERE object_key = ? ORDER BY part').all('snapshot:' + bigSnap.id).length >= 2);

    // Expiring a chunked snapshot cleans up both snapshot row and subgraft_blob chunks
    rawDb.prepare('UPDATE subgraft_source_snapshot SET updated = ?').run(Date.now() - 3 * 86400000);
    await handleWorkerScheduled(env, runtime);
    assert.deepEqual(rawDb.prepare('SELECT id FROM subgraft_source_snapshot').all(), []);
    assert.deepEqual(rawDb.prepare('SELECT part FROM subgraft_blob WHERE object_key = ?').all('snapshot:' + bigSnap.id), []);

    // Re-fetch large then shrink to small -> old blob chunks are deleted when transitioning to inline
    await handleWorkerApiRequest(new Request('https://api.workers.dev/api/source', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: 'clash', sources: [source('big', 'Big')] }),
    }), env, runtime);
    assert.ok(rawDb.prepare('SELECT part FROM subgraft_blob WHERE object_key = ?').all('snapshot:' + bigSnap.id).length >= 2);

    payloadBody = sample('TinyNow');
    const smallRes = await handleWorkerApiRequest(new Request('https://api.workers.dev/api/source', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: 'clash', sources: [source('big', 'Big')], force: true }),
    }), env, runtime);
    assert.equal(smallRes.status, 200);
    const [smallSnap] = rawDb.prepare('SELECT payload FROM subgraft_source_snapshot WHERE id = ?').all(bigSnap.id);
    assert.doesNotMatch(smallSnap.payload, /^blob:/);
    assert.deepEqual(rawDb.prepare('SELECT part FROM subgraft_blob WHERE object_key = ?').all('snapshot:' + bigSnap.id), []);
  } finally {
    rawDb.close();
  }
});

test('sing-box and Xray Hysteria2 JSON round-trip across all clients', async () => {
  const { parseUpstreamAll } = await import('../src/server/subscriptions.mjs');

  // sing-box JSON with server_ports only (no server_port), hop_interval, and tls.certificate converts cleanly
  const sbOnlyPorts = JSON.stringify({
    outbounds: [{
      tag: 'SB-Hy2-Hop',
      type: 'hysteria2',
      server: '198.51.100.50',
      server_ports: ['50000:51000'],
      hop_interval: '20s',
      up_mbps: 40,
      down_mbps: 200,
      password: 'sb-pass',
      obfs: { type: 'salamander', password: 'sb-obfs' },
      tls: { enabled: true, server_name: 'hy2.example.com' },
    }],
  });
  const fromSb = await parseUpstreamAll(sbOnlyPorts, 'singbox', undefined, { inputFormat: 'singbox' });
  assert.equal(fromSb.conversions.clash.nodes[0].ports, '50000-51000');
  assert.equal(fromSb.conversions.clash.nodes[0]['hop-interval'], 20);
  assert.equal(fromSb.conversions.xray.nodes[0].settings.port, 50000);
  assert.equal(fromSb.conversions.xray.nodes[0].streamSettings.finalmask.udp[0].type, 'salamander');
  assert.deepEqual(fromSb.conversions.xray.nodes[0].streamSettings.finalmask.quicParams, {
    congestion: 'brutal',
    brutalUp: '40 mbps',
    brutalDown: '200 mbps',
    udpHop: { port: '50000-51000', interval: 20 },
  });

  // Xray JSON with salamander + quicParams + pinnedPeerCertSha256 converts cleanly to sing-box and Clash
  const xrJson = JSON.stringify({
    outbounds: [{
      tag: 'XR-Hy2-Full',
      protocol: 'hysteria',
      settings: { address: '198.51.100.51', port: 8443, version: 2 },
      streamSettings: {
        network: 'hysteria',
        security: 'tls',
        tlsSettings: {
          serverName: 'xr.example.com',
          pinnedPeerCertSha256: 'a'.repeat(64),
        },
        hysteriaSettings: { version: 2, auth: 'xr-pass' },
        finalmask: {
          udp: [{ type: 'salamander', settings: { password: 'xr-obfs' } }],
          quicParams: {
            congestion: 'brutal',
            brutalUp: '60 mbps',
            brutalDown: '250 mbps',
            udpHop: { port: '30000-31000', interval: 25 },
          },
        },
      },
    }],
  });
  const fromXr = await parseUpstreamAll(xrJson, 'xray', undefined, { inputFormat: 'xray' });
  const toSb = fromXr.conversions.singbox.nodes[0];
  assert.equal(toSb.type, 'hysteria2');
  assert.deepEqual(toSb.server_ports, ['30000:31000']);
  assert.equal(toSb.hop_interval, '25s');
  assert.equal(toSb.up_mbps, 60);
  assert.equal(toSb.down_mbps, 250);
  assert.deepEqual(toSb.obfs, { type: 'salamander', password: 'xr-obfs' });
  assert.equal(fromXr.conversions.clash.nodes[0].fingerprint, 'a'.repeat(64));
});


test('self-hosted mode disables idle publication expiry by default while keeping internal GC active', async () => {
  const day = 86400000;
  const key = Buffer.alloc(32, 9).toString('base64');

  // 1. publicationOptions defaults & explicit overrides
  const localDefault = publicationOptions({});
  assert.equal(localDefault.publicMode, false);
  assert.equal(localDefault.unusedMs, 0);
  assert.equal(localDefault.unbuiltMs, 0);

  const cloudSelfHosted = publicationOptions({
    SUBGRAFT_PUBLIC: '0',
    SUBGRAFT_STORAGE_KEY: key,
  }, { driver: 'd1' });
  assert.equal(cloudSelfHosted.publicMode, false);
  assert.equal(cloudSelfHosted.unusedMs, 0);
  assert.equal(cloudSelfHosted.unbuiltMs, 0);

  const publicDefault = publicationOptions({
    SUBGRAFT_PUBLIC: '1',
    SUBGRAFT_PUBLIC_URL: 'https://subgraft.example',
    SUBGRAFT_STORAGE_KEY: key,
  });
  assert.equal(publicDefault.publicMode, true);
  assert.equal(publicDefault.unusedMs, 30 * day);
  assert.equal(publicDefault.unbuiltMs, 7 * day);

  // Explicit 0 disables expiry in public mode; explicit positive enables it in self-hosted mode
  const publicDisabled = publicationOptions({
    SUBGRAFT_PUBLIC: '1',
    SUBGRAFT_PUBLIC_URL: 'https://subgraft.example',
    SUBGRAFT_STORAGE_KEY: key,
    SUBGRAFT_UNUSED_DAYS: '0',
    SUBGRAFT_NEVER_PULLED_DAYS: '0',
  });
  assert.equal(publicDisabled.unusedMs, 0);
  assert.equal(publicDisabled.unbuiltMs, 0);

  const selfHostedCustom = publicationOptions({
    SUBGRAFT_PUBLIC: '0',
    SUBGRAFT_UNUSED_DAYS: '14',
    SUBGRAFT_NEVER_PULLED_DAYS: '3',
  });
  assert.equal(selfHostedCustom.unusedMs, 14 * day);
  assert.equal(selfHostedCustom.unbuiltMs, 3 * day);

  // Whitespace falls back to mode default; negative / non-integer values throw
  const publicWhitespace = publicationOptions({
    SUBGRAFT_PUBLIC: '1',
    SUBGRAFT_PUBLIC_URL: 'https://subgraft.example',
    SUBGRAFT_STORAGE_KEY: key,
    SUBGRAFT_UNUSED_DAYS: '   ',
  });
  assert.equal(publicWhitespace.unusedMs, 30 * day);
  assert.throws(() => publicationOptions({ SUBGRAFT_UNUSED_DAYS: '-1' }), /SUBGRAFT_UNUSED_DAYS/);
  assert.throws(() => publicationOptions({ SUBGRAFT_NEVER_PULLED_DAYS: '-1' }), /SUBGRAFT_NEVER_PULLED_DAYS/);

  // 2. Self-hosted runtime: never expires publications/workspaces, still cleans snapshots & deferred objects
  const dir = await mkdtemp(path.join(os.tmpdir(), 'subgraft-no-expiry-'));
  const sqlitePath = path.join(dir, 'sqlite.db');
  const stored = new Map();
  const objects = {
    async put(_binding, objKey, value) { stored.set(objKey, value); },
    async get(_binding, objKey) { return stored.get(objKey); },
    async remove(_binding, objKey) { stored.delete(objKey); },
  };
  const app = createServer({
    sqlitePath,
    publicMode: false,
    allowUserStorage: true,
    objects,
    unusedMs: 0,
    unbuiltMs: 0,
    request: async () => good(),
  });
  const url = await listen(app);
  let db;
  try {
    const health = await (await fetch(url + '/api/health')).json();
    assert.equal(health.unusedDays, 0);
    assert.equal(health.neverPulledDays, 0);

    const s3Storage = {
      mode: 's3',
      endpoint: 'https://s3.example.com',
      bucket: 'subgraft-test',
      region: 'auto',
      accessKeyId: 'ak',
      secretAccessKey: 'sk',
    };
    const wsToken = 'w'.repeat(32);
    const pub1Res = await post(url + '/api/publish', {
      client: 'clash',
      config: createPreset('clash', 'simple'),
      sources: [source('one', 'First')],
      storage: s3Storage,
      newManagementToken: wsToken,
    });
    assert.equal(pub1Res.status, 201);
    const pub1 = await pub1Res.json();

    // Update pub1 so an obsolete S3 object is enqueued into subgraft_cleanup
    const pub1Upd = await post(url + '/api/publish', {
      client: 'clash',
      config: createPreset('clash', 'simple'),
      sources: [source('one', 'First')],
      storage: s3Storage,
    }, wsToken);
    assert.equal(pub1Upd.status, 200);

    // Publish a 2nd dynamic client (singbox) under the same workspace and pull it once
    const pub2Res = await post(url + '/api/publish', {
      client: 'singbox',
      config: createPreset('singbox', 'simple'),
      sources: [source('one', 'First')],
    }, wsToken);
    assert.equal(pub2Res.status, 201);
    const pub2 = await pub2Res.json();
    assert.equal((await fetch(pub2.url)).status, 200);

    db = await openDatabase({ driver: 'sqlite', sqlitePath });
    // Verify rapid second pull throttles last_used updates even when unusedMs === 0
    const [{ last_used: firstTouch }] = await db.all(
      'SELECT last_used FROM subgraft_publication WHERE client = ?',
      'singbox',
    );
    assert.ok(Number(firstTouch) > 0);
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal((await fetch(pub2.url)).status, 200);
    const [{ last_used: secondTouch }] = await db.all(
      'SELECT last_used FROM subgraft_publication WHERE client = ?',
      'singbox',
    );
    assert.equal(Number(secondTouch), Number(firstTouch));

    // Backdate everything by 100 days (never-pulled pub1, pulled pub2, empty extra workspace, and source snapshot)
    const oldTs = Date.now() - 100 * day;
    await db.all('UPDATE subgraft_publication SET created = ? WHERE client = ?', oldTs, 'clash');
    await db.all('UPDATE subgraft_publication SET created = ?, last_used = ? WHERE client = ?', oldTs, oldTs, 'singbox');
    await db.all(
      'INSERT INTO subgraft_workspace (id, manage_digest, owner, touched) VALUES (?, ?, ?, ?)',
      'empty-ws',
      'empty-digest',
      'owner-empty',
      oldTs,
    );
    await db.all('UPDATE subgraft_source_snapshot SET updated = ?', oldTs);
    await db.all('UPDATE subgraft_cleanup SET due = ?', oldTs);
    const pendingJobsBefore = await db.all('SELECT id FROM subgraft_cleanup');
    assert.ok(pendingJobsBefore.length > 0);
    const snapshotsBefore = await db.all('SELECT id FROM subgraft_source_snapshot');
    assert.ok(snapshotsBefore.length > 0);

    // Run cleanup: obsolete objects and old snapshots MUST be cleaned, publications & workspaces MUST survive
    const cleaned = await app.cleanup();
    assert.equal(cleaned.failed, 0);
    assert.ok(cleaned.processed > 0);
    assert.deepEqual(await db.all('SELECT id FROM subgraft_cleanup'), []);
    assert.deepEqual(await db.all('SELECT id FROM subgraft_source_snapshot'), []);
    assert.equal((await db.all('SELECT id FROM subgraft_publication')).length, 2);
    assert.equal((await db.all('SELECT id FROM subgraft_workspace WHERE id = ?', 'empty-ws')).length, 1);
    assert.equal((await fetch(pub1.url)).status, 200);
    assert.equal((await fetch(pub2.url)).status, 200);
  } finally {
    if (db) await db.close();
    await close(app);
    await new Promise((resolve) => setTimeout(resolve, 25));
    await rm(dir, { recursive: true, force: true });
  }

  // 3. Independent expiry thresholds: unusedMs=0 with unbuiltMs>0 expires only never-pulled rows
  const dir2 = await mkdtemp(path.join(os.tmpdir(), 'subgraft-partial-expiry-'));
  const sqlitePath2 = path.join(dir2, 'sqlite.db');
  const app2 = createServer({
    sqlitePath: sqlitePath2,
    publicMode: false,
    unusedMs: 0,
    unbuiltMs: 10000,
    request: async () => good(),
  });
  const url2 = await listen(app2);
  let db2;
  try {
    const wsToken2 = 'p'.repeat(32);
    const neverPulled = await (await post(url2 + '/api/publish', {
      client: 'clash',
      config: createPreset('clash', 'simple'),
      newManagementToken: wsToken2,
    })).json();
    const pulled = await (await post(url2 + '/api/publish', {
      client: 'singbox',
      config: createPreset('singbox', 'simple'),
      sources: [source('one', 'First')],
    }, wsToken2)).json();
    assert.equal((await fetch(pulled.url)).status, 200);

    db2 = await openDatabase({ driver: 'sqlite', sqlitePath: sqlitePath2 });
    const oldTs = Date.now() - 100 * day;
    await db2.all('UPDATE subgraft_publication SET created = ? WHERE client = ?', oldTs, 'clash');
    await db2.all('UPDATE subgraft_publication SET created = ?, last_used = ? WHERE client = ?', oldTs, oldTs, 'singbox');

    assert.equal((await fetch(neverPulled.url)).status, 404);
    assert.equal((await fetch(pulled.url)).status, 200);
    await app2.cleanup();
    const remaining = await db2.all('SELECT client FROM subgraft_publication');
    assert.deepEqual(remaining.map((r) => r.client), ['singbox']);
  } finally {
    if (db2) await db2.close();
    await close(app2);
    await new Promise((resolve) => setTimeout(resolve, 25));
    await rm(dir2, { recursive: true, force: true });
  }
});

test('cleanup drains more than 12 queued jobs in bounded batches and respects cleanupMaxJobs', async () => {
  const db = await openDatabase({ driver: 'sqlite', sqlitePath: ':memory:' });
  const key = Buffer.alloc(32, 11).toString('base64');
  const vault = await openVault({ driver: 'sqlite', sqlitePath: ':memory:', key, publicMode: false });
  const removed = [];
  const objects = {
    async put() {},
    async get() { return ''; },
    async remove(_storage, objectKey) { removed.push(objectKey); },
  };
  const app = createServer({
    sqlitePath: ':memory:',
    key,
    openDatabase: () => db,
    objects,
    cleanupBatchSize: 20,
    cleanupMaxJobs: 65,
  });
  try {
    const oldDue = Date.now() - 10000;
    for (let i = 0; i < 80; i++) {
      const id = String(i).padStart(32, 'a');
      const objKey = 'subgraft/' + id + '/artifact-' + String(i).padStart(32, 'b');
      const binding = vault.seal(
        { storage: { type: 's3', endpoint: 'https://storage.example', bucket: 'b', region: 'auto', accessKeyId: 'k', secretAccessKey: 's' } },
        id,
      );
      await db.all(
        'INSERT INTO subgraft_cleanup (id, binding, object_key, due, attempts) VALUES (?, ?, ?, ?, 0)',
        objKey, binding, objKey, oldDue + i,
      );
    }

    const first = await app.cleanup();
    assert.equal(first.processed, 65);
    assert.equal(first.failed, 0);
    assert.equal(removed.length, 65);
    assert.equal((await db.all('SELECT id FROM subgraft_cleanup')).length, 15);

    const second = await app.cleanup();
    assert.equal(second.processed, 15);
    assert.equal(second.failed, 0);
    assert.equal(removed.length, 80);
    assert.deepEqual(await db.all('SELECT id FROM subgraft_cleanup'), []);
  } finally {
    await close(app);
  }
});

test('first-fetch failure removes 0-byte snapshot placeholder while existing snapshots stay intact and cleanup purges orphaned placeholders', async () => {
  const db = await openDatabase({ driver: 'sqlite', sqlitePath: ':memory:' });
  let failUpstream = true;
  const app = createServer({
    sqlitePath: ':memory:',
    openDatabase: () => db,
    refreshMs: 0,
    request: async () => (failUpstream ? { status: 500, headers: {}, text: '' } : good(sample('ValidNode'))),
  });
  const origin = await listen(app);
  try {
    // 1. First fetch fails -> no 0-byte zombie placeholder left behind
    const failedRes = await post(origin + '/api/source', {
      client: 'clash',
      sources: [source('bad', 'BadFeed', 'https://fail-first.example/sub')],
    });
    assert.equal(failedRes.status, 200);
    assert.ok((await failedRes.json()).entries[0].error);
    assert.deepEqual(await db.all('SELECT id FROM subgraft_source_snapshot'), []);

    // 2. Subsequent successful fetch stores valid snapshot
    failUpstream = false;
    const okRes = await post(origin + '/api/source', {
      client: 'clash',
      sources: [source('good', 'GoodFeed')],
    });
    assert.equal(okRes.status, 200);
    const [saved] = await db.all('SELECT id, version, bytes, lease, lease_until FROM subgraft_source_snapshot');
    assert.ok(saved && saved.version && Number(saved.bytes) > 0);

    // 3. Refresh failure on an existing snapshot preserves valid data and clears lease
    failUpstream = true;
    const retryRes = await post(origin + '/api/source', {
      client: 'clash',
      sources: [source('good', 'GoodFeed')],
      force: true,
    });
    assert.equal(retryRes.status, 200);
    assert.ok((await retryRes.json()).entries[0].error);
    const [afterFail] = await db.all('SELECT id, version, bytes, lease, lease_until FROM subgraft_source_snapshot');
    assert.equal(afterFail.id, saved.id);
    assert.equal(afterFail.version, saved.version);
    assert.equal(afterFail.lease, '');
    assert.equal(Number(afterFail.lease_until), 0);

    // 4. Crash-orphaned placeholder row (version='', expired lease) is purged by cleanup even with recent updated timestamp
    const now = Date.now();
    await db.all(
      "INSERT INTO subgraft_source_snapshot (id, version, updated, lease, lease_until, bytes, payload) VALUES (?, '', ?, 'dead-lease', ?, 0, '')",
      'orphaned-placeholder', now, now - 1000,
    );
    await app.cleanup();
    const rows = await db.all('SELECT id FROM subgraft_source_snapshot');
    assert.deepEqual(rows.map((r) => r.id), [saved.id]);
  } finally {
    await close(app);
  }
});

test('upstreamRequest preserves multiple DNS addresses for Happy Eyeballs failover while still blocking mixed private IPs', async (t) => {
  const http = await import('node:http');
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('failover-ok');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  t.mock.method(dns, 'lookup', async (hostname) => {
    if (hostname === 'dualstack.test') {
      return [
        { address: '::1', family: 6 },
        { address: '127.0.0.1', family: 4 },
      ];
    }
    if (hostname === 'mixed-multi.test') {
      return [
        { address: '1.1.1.1', family: 4 },
        { address: '10.0.0.5', family: 4 },
      ];
    }
    if (hostname === 'public-multi.test') {
      return [
        { address: '2606:4700:4700::1111', family: 6 },
        { address: '1.1.1.1', family: 4 },
      ];
    }
    throw Object.assign(new Error('ENOTFOUND ' + hostname), { code: 'ENOTFOUND' });
  });

  try {
    assert.deepEqual(await publicAddresses('public-multi.test'), [
      { address: '2606:4700:4700::1111', family: 6 },
      { address: '1.1.1.1', family: 4 },
    ]);
    await assert.rejects(() => publicAddresses('mixed-multi.test'), /受限网络/);
    await assert.rejects(() => upstreamRequest('https://mixed-multi.test/sub'), /受限网络/);

    const res = await upstreamRequest('http://dualstack.test:' + port + '/sub', {
      policy: { publicMode: false, allowHosts: ['dualstack.test'] },
    });
    assert.equal(res.status, 200);
    assert.equal(res.text, 'failover-ok');
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('isDynamicCacheFresh validates source snapshot updated timestamp after re-publish with frontend artifact', async () => {
  const db = await openDatabase({ driver: 'sqlite', sqlitePath: ':memory:' });
  let hits = 0;
  let broken = false;
  const app = createServer({
    sqlitePath: ':memory:',
    openDatabase: () => db,
    refreshMs: 60000,
    request: async () => {
      hits++;
      if (broken) return { status: 500, headers: {}, text: '' };
      return good(sample('SnapshotNode-v' + hits));
    },
  });
  const origin = await listen(app);
  try {
    const feed = [source('s1', 'Feed1')];
    const sbConfig = createPreset('singbox', 'simple');

    // Fetch v1 into subgraft_source_snapshot
    const srcRes = await (await post(origin + '/api/source', { client: 'singbox', sources: feed })).json();
    assert.equal(hits, 1);
    const compiledV1 = compile({ ...sbConfig, nodes: srcRes.entries[0].nodes }, 'singbox', { mode: 'full' });
    const artifactV1 = JSON.stringify(compiledV1.config, null, 2) + '\n';

    // Backdate source snapshot updated timestamp to 3 hours ago
    const staleTs = Date.now() - 3 * 3600 * 1000;
    await db.all('UPDATE subgraft_source_snapshot SET updated = ?', staleTs);

    // Publish with frontend artifact (sets built = now and binds stale snapshot version)
    const pubRes = await post(origin + '/api/publish', {
      client: 'singbox',
      config: sbConfig,
      sources: feed,
      artifact: { text: artifactV1 },
    });
    assert.equal(pubRes.status, 201);
    const pub = await pubRes.json();

    // Pull must NOT treat the 3-hour-old snapshot as fresh; must refresh to SnapshotNode-v2
    const pull1 = await fetch(pub.url);
    assert.equal(pull1.status, 200);
    assert.match(await pull1.text(), /SnapshotNode-v2/);
    assert.equal(hits, 2);

    // Second pull within 60s reuses fresh cache
    const pull2 = await fetch(pub.url);
    assert.equal(pull2.status, 200);
    assert.match(await pull2.text(), /SnapshotNode-v2/);
    assert.equal(hits, 2);

    // Backdate snapshot again and republish while upstream is down -> gracefully falls back to submitted artifact (200)
    await db.all('UPDATE subgraft_source_snapshot SET updated = ?', staleTs);
    const repubRes = await post(origin + '/api/publish', {
      client: 'singbox',
      config: sbConfig,
      sources: feed,
      artifact: { text: artifactV1 },
    }, pub.managementToken);
    assert.equal(repubRes.status, 200);

    broken = true;
    const fallback = await fetch(pub.url);
    assert.equal(fallback.status, 200);
    assert.match(await fallback.text(), /SnapshotNode-v1/);
    assert.equal(hits, 3);
  } finally {
    await close(app);
  }
});

test('schema.sql creates composite (owner, client) and workspace (touched) indexes and idempotently upgrades legacy owner index', async () => {
  const { readFile } = await import('node:fs/promises');
  const { DatabaseSync } = await import('node:sqlite');
  const ddl = await readFile(new URL('../src/server/storage/schema.sql', import.meta.url), 'utf8');

  // 1. Fresh DB has new indexes and not legacy single-column owner index
  const fresh = await openDatabase({ driver: 'sqlite', sqlitePath: ':memory:' });
  try {
    const indexes = (await fresh.all("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'subgraft_%' ORDER BY name")).map((r) => r.name);
    assert.ok(indexes.includes('subgraft_publication_owner_client'));
    assert.ok(indexes.includes('subgraft_workspace_touched'));
    assert.ok(!indexes.includes('subgraft_publication_owner'));
  } finally {
    await fresh.close();
  }

  // 2. Existing legacy DB with single-column subgraft_publication_owner migrates cleanly
  const legacy = new DatabaseSync(':memory:');
  try {
    const legacyDdl = ddl
      .replace(/DROP INDEX IF EXISTS subgraft_publication_owner;\r?\nCREATE INDEX IF NOT EXISTS subgraft_publication_owner_client ON subgraft_publication \(owner, client\);/, 'CREATE INDEX IF NOT EXISTS subgraft_publication_owner ON subgraft_publication (owner);')
      .replace(/CREATE INDEX IF NOT EXISTS subgraft_workspace_touched ON subgraft_workspace \(touched\);/, '');
    legacy.exec(legacyDdl);
    assert.equal(legacy.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'subgraft_publication_owner'").all().length, 1);

    legacy.exec(ddl);
    const upgraded = legacy.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'subgraft_%' ORDER BY name").all().map((r) => r.name);
    assert.ok(upgraded.includes('subgraft_publication_owner_client'));
    assert.ok(upgraded.includes('subgraft_workspace_touched'));
    assert.ok(!upgraded.includes('subgraft_publication_owner'));
  } finally {
    legacy.close();
  }
});

test('sing-box-lx publishes independently from vanilla sing-box and parses VLESS+XHTTP, VLESS encryption, and AmneziaWG nodes', async () => {
  const vlessXhttp = 'vless://00000000-0000-4000-8000-000000000001@xhttp.example:443'
    + '?security=reality&sni=example.com&pbk=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&sid=abcdef12&fp=chrome'
    + '&type=xhttp&mode=packet-up&host=cdn.example.com&path=%2Fxhttp&encryption=mlkem768x25519plus.native.0rtt.pub#LX-XHTTP';
  const vlessTcp = 'vless://00000000-0000-4000-8000-000000000002@tcp.example:443'
    + '?security=reality&sni=example.com&pbk=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&sid=abcdef12&fp=chrome&type=tcp#Common-TCP';
  const subText = Buffer.from([vlessXhttp, vlessTcp].join('\n')).toString('base64');

  // 1. Vanilla singbox skips XHTTP node, while singbox-lx retains BOTH nodes with xhttp transport & encryption!
  const sbParsed = await parseUpstream(subText, 'singbox');
  assert.deepEqual(sbParsed.nodes.map((n) => n.tag), ['Common-TCP']);
  assert.equal(sbParsed.warnings.length, 1);

  const lxParsed = await parseUpstream(subText, 'singbox-lx');
  assert.deepEqual(lxParsed.nodes.map((n) => n.tag), ['LX-XHTTP', 'Common-TCP']);
  assert.deepEqual(lxParsed.warnings, []);
  const xhttpNode = lxParsed.nodes.find((n) => n.tag === 'LX-XHTTP');
  assert.equal(xhttpNode.type, 'vless');
  assert.equal(xhttpNode.encryption, 'mlkem768x25519plus.native.0rtt.pub');
  assert.equal(xhttpNode.transport?.type, 'xhttp');
  assert.equal(xhttpNode.transport?.mode, 'packet-up');
  assert.equal(xhttpNode.transport?.path, '/xhttp');

  // 2. Clash YAML with AmneziaWG (amnezia-wg-option) preserves AWG parameters on singbox-lx
  const awgClashYaml = YAML.stringify({
    proxies: [
      {
        name: 'AWG-Feed',
        type: 'wireguard',
        server: '198.51.100.33',
        port: 51820,
        ip: '10.66.0.2',
        'private-key': 'wg-priv-feed',
        'public-key': 'wg-pub-feed',
        'pre-shared-key': 'wg-psk-feed',
        mtu: 1280,
        'amnezia-wg-option': {
          jc: 4,
          jmin: 40,
          jmax: 70,
          s1: 15,
          s2: 20,
          h1: 1001,
          h2: 2002,
          h3: 3003,
          h4: 4004,
          i1: '<r 16>',
        },
      },
    ],
  });
  const awgParsed = await parseUpstream(awgClashYaml, 'singbox-lx');
  assert.equal(awgParsed.nodes.length, 1);
  assert.equal(awgParsed.nodes[0].tag, 'AWG-Feed');
  assert.equal(awgParsed.nodes[0].jc, 4);
  assert.equal(awgParsed.nodes[0].s1, 15);
  assert.equal(awgParsed.nodes[0].h1, 1001);
  assert.equal(awgParsed.nodes[0].i1, '<r 16>');

  // 3. Independent publications for singbox and singbox-lx in the same workspace get separate /s/<token> links
  const app = createServer({ sqlitePath: ':memory:', request: async () => good(subText) });
  const origin = await listen(app);
  try {
    const feed = [source('lx-feed', 'LXFeed')];
    const sbConfig = createPreset('singbox', 'simple');
    const lxConfig = createPreset('singbox-lx', 'simple');
    lxConfig.lx.detourMode = 'custom';
    lxConfig.lx.detourMtuAlign = 'clamp';

    const wsToken = 'w'.repeat(32);
    const pubSbRes = await post(origin + '/api/publish', { client: 'singbox', config: sbConfig, sources: feed, newManagementToken: wsToken });
    assert.equal(pubSbRes.status, 201);
    const pubSb = await pubSbRes.json();

    const pubLxRes = await post(
      origin + '/api/publish',
      { client: 'singbox-lx', config: lxConfig, sources: feed },
      wsToken,
    );
    assert.equal(pubLxRes.status, 201);
    const pubLx = await pubLxRes.json();
    assert.notEqual(pubSb.url, pubLx.url);

    const sbPull = JSON.parse(await (await fetch(pubSb.url)).text());
    const lxPull = JSON.parse(await (await fetch(pubLx.url)).text());
    assert.equal('lx' in sbPull, false);
    assert.deepEqual(sbPull.outbounds.filter((o) => o.type === 'vless').map((o) => o.tag), ['Common-TCP']);

    assert.deepEqual(lxPull.lx, { detour: { mtu_align: 'clamp' } });
    assert.deepEqual(lxPull.outbounds.filter((o) => o.type === 'vless').map((o) => o.tag), ['LX-XHTTP', 'Common-TCP']);
  } finally {
    await close(app);
  }
});

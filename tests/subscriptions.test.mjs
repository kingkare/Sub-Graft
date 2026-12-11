import test from 'node:test';
import assert from 'node:assert/strict';
import { buildImportUrl, sourceStats, sourceDates } from '../src/utils/subscriptions.js';
import { newBuiltinBackend, newProject, stripSecrets, validateProject } from '../src/shared/model.js';

test('a published link can be imported by supported clients', () => {
  const link = 'https://subgraft.example/s/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  assert.ok(buildImportUrl(link, 'loon').startsWith('loon://'));
  assert.equal(buildImportUrl(link, 'shadowrocket'), `shadowrocket://config/add/${link}`);
  assert.equal(buildImportUrl(link, 'quantumultx'), '');
  assert.equal(buildImportUrl(link, 'xray'), '');
});

test('subscription stats distinguish missing metadata, remaining traffic, and expired plans', () => {
  assert.equal(sourceStats({}).traffic, '—');
  const now = Date.now(), total = 10 * 1024 ** 3;
  const stats = sourceStats({info:{total,upload:1024**3,download:1024**3,expire:(now+2*86400000)/1000}},now);
  assert.equal(stats.traffic,'8.0 GB / 10.0 GB');
  assert.equal(stats.percent,80);
  assert.equal(stats.upload,'1.0 GB');
  assert.equal(stats.download,'1.0 GB');
  assert.equal(sourceStats({info:{upload:0,download:512}}).download,'512 B');
  assert.equal(stats.expiry,'2 天后到期');
  assert.equal(sourceStats({info:{expire:(now-1000)/1000}},now).expiry,'已到期');
});

test('preferences survive reload and ordinary backups remove per-source nodes', () => {
  const project=newProject();
  project.preferences={defaultClient:'loon',defaultBackend:'https://backend.example',theme:'dark',backends:[newBuiltinBackend(),{id:'test',name:'Private',url:'https://backend.example',storage:'default'}]};
  project.subscriptions=[{url:'https://secret.example',nodes:[{password:'secret-snapshot'}],nodesByClient:{clash:[{password:'secret-node'}]}}];
  const backup=stripSecrets(project);
  assert.equal(backup.subscriptions[0].url,'');
  assert.equal(backup.subscriptions[0].nodes,undefined);
  assert.deepEqual(backup.subscriptions[0].nodesByClient,{});
  assert.deepEqual(validateProject(backup).preferences,project.preferences);

  for (const theme of ['auto', 'one-dark', 'solarized-light', 'one-monokai']) {
    project.preferences.editorTheme=theme;
    assert.equal(validateProject(stripSecrets(project)).preferences.editorTheme,theme);
  }
  project.preferences.editorTheme='github-light';
  assert.equal(validateProject(stripSecrets(project)).preferences.editorTheme,undefined);
  project.preferences.editorTheme='invalid-theme';
  assert.equal(validateProject(project).preferences.editorTheme,undefined);
  project.preferences.surfaceStyle='tray';
  assert.equal(validateProject(project).preferences.surfaceStyle,undefined);
});

test('restoring backend preferences locks the built-in identity and keeps selected storage', () => {
  const project = newProject();
  const url = 'https://backend.example';
  project.preferences = {
    defaultBackend: url,
    backends: [
      { ...newBuiltinBackend(), name: '旧名称', storage: 's3' },
      { id: 'local', name: '个人后端', url, storage: 'postgres' },
    ],
  };
  const restored = validateProject(project).preferences;
  assert.deepEqual(restored.backends[0], { ...newBuiltinBackend(), storage: 's3' });
  const [custom] = restored.backends.slice(1);
  assert.ok(custom.id && custom.id !== 'local');
  assert.equal(custom.url, url);
  assert.equal(custom.storage, 'postgres');
  assert.equal(restored.defaultBackend, url);
});

test('subscription dates preserve distinct updated and expiry timestamps', () => {
  assert.deepEqual(sourceDates({ updatedAt: 'invalid', info: { expire: 0 } }), { updated: '尚未更新', expires: '未提供' });
  const dates = sourceDates({ updatedAt: '2026-11-19T12:00:00Z', info: { expire: Date.parse('2027-01-15T12:00:00Z') / 1000 } });
  assert.match(dates.updated, /2026\/11\/19/);
  assert.match(dates.expires, /2027\/01\/15/);
});

test('buildImportUrl encodes UTF-8 and non-ASCII URLs safely without unescape()', () => {
  const link = 'https://subgraft.example/s/令牌?name=中文配置&emoji=🚀';
  const sr = buildImportUrl(link, 'shadowrocket');
  assert.equal(sr, `shadowrocket://config/add/${encodeURI(link)}`);
  assert.equal(decodeURI(sr.slice('shadowrocket://config/add/'.length)), link);
  assert.equal(buildImportUrl(link, 'quantumultx'), '');

  const clash = buildImportUrl(link, 'clash', '中文模板');
  assert.ok(clash.includes(encodeURIComponent(link)));
  assert.ok(clash.includes('name=' + encodeURIComponent('中文模板')));

  const singbox = buildImportUrl(link, 'singbox', '香港节点');
  assert.equal(singbox, `sing-box://import-remote-profile?url=${encodeURIComponent(link)}#${encodeURIComponent('香港节点')}`);
  const singboxLx = buildImportUrl(link, 'singbox-lx', 'LX 节点');
  assert.equal(singboxLx, `sing-box://import-remote-profile?url=${encodeURIComponent(link)}#${encodeURIComponent('LX 节点')}`);
});


test('sourceStats and sourceDates format PB quotas and normalize millisecond expire timestamps', () => {
  const pbStats = sourceStats(
    { info: { upload: 0, download: 0, total: 99 * 1024 ** 5, expire: 4102415999000 } },
    Date.parse('2026-12-04T00:00:00Z'),
  );
  assert.equal(pbStats.traffic, '99.0 PB / 99.0 PB');
  assert.match(pbStats.expiry, /天后到期/);
  assert.match(sourceDates({ info: { expire: 4102415999000 } }).expires, /2099\/12\/31/);
});

test('sourceStats guards non-finite/negative traffic fields and aligns oversized expire with sourceDates', () => {
  const now = Date.parse('2026-12-06T00:00:00Z');
  // Non-finite and negative upload/download do not corrupt remaining or percent
  const weird = sourceStats(
    { info: { total: 1024, upload: Infinity, download: -50, expire: 1e16 } },
    now,
  );
  assert.equal(weird.traffic, '1.0 KB / 1.0 KB');
  assert.equal(weird.upload, null);
  assert.equal(weird.download, null);
  assert.equal(weird.percent, 100);
  assert.equal(weird.expiry, '—');
  assert.equal(weird.expired, false);

  const nanTraffic = sourceStats(
    { info: { total: 2048, upload: NaN, download: 'invalid' } },
    now,
  );
  assert.equal(nanTraffic.traffic, '2.0 KB / 2.0 KB');
  assert.equal(nanTraffic.percent, 100);

  // Negative total is rejected instead of emitting negative quotas
  const negTotal = sourceStats({ info: { total: -1024, upload: 100, download: 200 } }, now);
  assert.equal(negTotal.traffic, '—');
  assert.equal(negTotal.percent, null);
  assert.equal(negTotal.upload, '100 B');
  assert.equal(negTotal.download, '200 B');

  // Zero total stays well-defined with null percent
  const zeroTotal = sourceStats({ info: { total: 0, upload: 0, download: 0 } }, now);
  assert.equal(zeroTotal.traffic, '0 B / 0 B');
  assert.equal(zeroTotal.percent, null);

  // Oversized expire (> Date max 8.64e15 ms) behaves identically in sourceStats and sourceDates
  const overMax = { info: { expire: 8.64e15 + 1 } };
  assert.equal(sourceStats(overMax, now).expiry, '—');
  assert.equal(sourceStats(overMax, now).expired, false);
  assert.equal(sourceDates(overMax).expires, '未提供');
});

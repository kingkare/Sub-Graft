import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { createApiServer } from '../src/server/api-server.mjs';
import { publicationOptions } from '../src/server/publications.mjs';
import { deriveStorageKey, openVault } from '../src/server/storage/objects.mjs';
import { handleWorkerApiRequest, handleWorkerScheduled } from '../src/server/worker-core.mjs';
import { createPreset } from '../src/server/presets.mjs';

const listen = (server) => new Promise((resolve) =>
  server.listen(0, '127.0.0.1', () => resolve('http://127.0.0.1:' + server.address().port)));
const close = async (...servers) => {
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
};

function createFakeD1() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  function makeStatement(sql, params = []) {
    return {
      sql,
      params,
      bind(...nextParams) {
        return makeStatement(sql, nextParams);
      },
      async all() {
        const stmt = db.prepare(sql);
        const results = /^\s*SELECT\b/i.test(sql) ? stmt.all(...params) : (stmt.run(...params), []);
        return { results };
      },
      async first(column) {
        const row = db.prepare(sql).get(...params);
        if (!row) return null;
        return column ? row[column] : row;
      },
      async run() {
        db.prepare(sql).run(...params);
        return { success: true };
      },
    };
  }
  return {
    prepare(sql) {
      return makeStatement(sql);
    },
    async batch(statements) {
      db.exec('BEGIN');
      try {
        const outputs = [];
        for (const item of statements) {
          const stmt = db.prepare(item.sql);
          if (/^\s*SELECT\b/i.test(item.sql)) {
            outputs.push({ results: stmt.all(...item.params) });
          } else {
            stmt.run(...item.params);
            outputs.push({ results: [] });
          }
        }
        db.exec('COMMIT');
        return outputs;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    close() {
      db.close();
    },
  };
}

test('storage key parser supports 32-byte base64, 64-char hex, and >=32-char HKDF passphrases while rejecting weak keys', async () => {
  const rawBytes = Buffer.alloc(32, 7);
  const b64 = rawBytes.toString('base64');
  assert.deepEqual(deriveStorageKey(b64), rawBytes);

  const hex = rawBytes.toString('hex');
  assert.deepEqual(deriveStorageKey(hex), rawBytes);

  const phrase = 'subgraft-super-secret-deployment-passphrase-2026';
  const derivedA = deriveStorageKey(phrase);
  const derivedB = deriveStorageKey(phrase);
  assert.equal(derivedA.length, 32);
  assert.deepEqual(derivedA, derivedB);

  const vault = await openVault({ key: phrase, driver: 'postgres', publicMode: true });
  const sealed = vault.seal({ ok: true }, 'ctx');
  assert.deepEqual(vault.read(sealed, 'ctx'), { ok: true });

  assert.equal(deriveStorageKey('too-short'), null);
  await assert.rejects(
    () => openVault({ key: 'too-short', driver: 'sqlite', sqlitePath: ':memory:', publicMode: false }),
    /SUBGRAFT_STORAGE_KEY/,
  );
});

test('publicationOptions auto-detects Vercel and Railway platform env vars, unlocks self-hosted mode, and normalizes CORS origins', () => {
  const key = Buffer.alloc(32, 9).toString('base64');

  const vercelAuto = publicationOptions({
    VERCEL: '1',
    POSTGRES_URL: 'postgresql://user:pw@ep-demo.neon.tech/neondb?sslmode=require',
    VERCEL_PROJECT_PRODUCTION_URL: 'subgraft-api.vercel.app',
    SUBGRAFT_STORAGE_KEY: key,
    SUBGRAFT_PUBLIC: '0',
    SUBGRAFT_ALLOWED_ORIGINS: 'https://web.example.com/, https://web.example.com, *',
  });
  assert.equal(vercelAuto.driver, 'postgres');
  assert.equal(vercelAuto.databaseUrl, 'postgresql://user:pw@ep-demo.neon.tech/neondb?sslmode=require');
  assert.equal(vercelAuto.publicUrl, 'https://subgraft-api.vercel.app');
  assert.equal(vercelAuto.publicMode, false);
  assert.equal(vercelAuto.policy.publicMode, true);
  assert.equal(vercelAuto.refreshMs, 0);
  assert.deepEqual(vercelAuto.allowedOrigins, ['https://web.example.com', '*']);

  const railwayAuto = publicationOptions({
    RAILWAY_PUBLIC_DOMAIN: 'subgraft-prod.up.railway.app',
    DATABASE_URL: 'postgresql://postgres:pw@db.railway.internal:5432/railway',
    SUBGRAFT_STORAGE_KEY: key,
  });
  assert.equal(railwayAuto.driver, 'postgres');
  assert.equal(railwayAuto.publicUrl, 'https://subgraft-prod.up.railway.app');

  const workerAuto = publicationOptions(
    { SUBGRAFT_STORAGE_KEY: key, SUBGRAFT_PUBLIC: '0' },
    { openDatabase: () => ({}), allowPostgresStorage: false },
  );
  assert.equal(workerAuto.driver, 'd1');
  assert.equal(workerAuto.publicUrl, '');
  assert.equal(workerAuto.publicMode, false);
  assert.equal(workerAuto.policy.publicMode, true);
  assert.equal(workerAuto.allowPostgresStorage, false);

  assert.throws(
    () => publicationOptions({ SUBGRAFT_ALLOWED_ORIGINS: 'not-a-valid-origin' }),
    /SUBGRAFT_ALLOWED_ORIGINS/,
  );
});

test('pure backend api-server serves JSON status on /, exposes backend mode, and supports wildcard and normalized CORS', async () => {
  const app = createApiServer({
    sqlitePath: ':memory:',
    allowedOrigins: ['*'],
    allowPostgresStorage: false,
  });
  const url = await listen(app);
  try {
    const rootRes = await fetch(url + '/');
    assert.equal(rootRes.status, 200);
    assert.match(rootRes.headers.get('content-type'), /application\/json/);
    const rootJson = await rootRes.json();
    assert.equal(rootJson.ok, true);
    assert.equal(rootJson.mode, 'backend');

    const preflight = await fetch(url + '/api/publish', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://frontend.pages.dev',
        'Sec-Fetch-Site': 'cross-site',
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
    assert.equal(preflight.headers.get('access-control-allow-credentials'), null);

    const healthRes = await fetch(url + '/api/health', {
      headers: {
        Origin: 'https://frontend.pages.dev',
        'Sec-Fetch-Site': 'cross-site',
      },
    });
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('access-control-allow-origin'), '*');
    const health = await healthRes.json();
    assert.equal(health.mode, 'backend');
    assert.deepEqual(health.storage, ['default', 's3']);

    // Cross-site request without Origin header remains blocked
    const noOriginCrossSite = await fetch(url + '/api/health', {
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    });
    assert.equal(noOriginCrossSite.status, 403);
  } finally {
    await close(app);
  }
});

test('Workers backend auto-initializes an empty D1 database, derives publicUrl from request origin, and excludes postgres storage', async () => {
  const { D1_SCHEMA_STATEMENTS } = await import('../.runtime/worker/d1-schema.mjs');
  const d1 = createFakeD1();
  const runtime = {
    initializeUtilities: () => ({ parse: () => [], produce: () => '' }),
    schemaStatements: D1_SCHEMA_STATEMENTS,
    allowPostgresStorage: false,
  };
  const env = {
    DB: d1,
    SUBGRAFT_PUBLIC: '0',
    SUBGRAFT_ALLOWED_ORIGINS: '*',
    SUBGRAFT_STORAGE_KEY: 'worker-auto-init-random-secret-key-at-least-32-chars',
  };
  try {
    // Missing D1 binding / key report clear Chinese 503 messages
    const noDb = await handleWorkerApiRequest(new Request('https://api.workers.dev/api/health'), {}, runtime);
    assert.equal(noDb.status, 503);
    assert.match((await noDb.json()).error, /D1/);

    const noKey = await handleWorkerApiRequest(new Request('https://api.workers.dev/api/health'), { DB: d1 }, runtime);
    assert.equal(noKey.status, 503);
    assert.match((await noKey.json()).error, /SUBGRAFT_STORAGE_KEY/);

    // Root JSON status works on empty D1
    const rootRes = await handleWorkerApiRequest(new Request('https://api.workers.dev/'), env, runtime);
    assert.equal(rootRes.status, 200);
    assert.equal((await rootRes.json()).mode, 'backend');

    // Health reports backend mode, d1 database, and no postgres storage
    const healthRes = await handleWorkerApiRequest(
      new Request('https://api.workers.dev/api/health', { headers: { Origin: 'https://web.pages.dev' } }),
      env,
      runtime,
    );
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('access-control-allow-origin'), '*');
    const health = await healthRes.json();
    assert.equal(health.mode, 'backend');
    assert.equal(health.database, 'd1');
    assert.equal(health.publicUrl, 'https://api.workers.dev');
    assert.deepEqual(health.storage, ['default', 's3']);

    // Publishing directly to an uninitialized empty D1 auto-creates tables and returns a live pull URL
    const config = createPreset('clash', 'simple');
    const pubRes = await handleWorkerApiRequest(
      new Request('https://api.workers.dev/api/publish', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://web.pages.dev',
        },
        body: JSON.stringify({
          client: 'clash',
          config,
          sources: [{ id: 's1', name: 'Demo', url: 'https://sub.example.com/feed' }],
        }),
      }),
      env,
      runtime,
    );
    assert.equal(pubRes.status, 201);
    const pub = await pubRes.json();
    assert.ok(pub.url.startsWith('https://api.workers.dev/s/'));

    const pullRes = await handleWorkerApiRequest(new Request(pub.url), env, runtime);
    assert.equal(pullRes.status, 200);
    const yamlText = await pullRes.text();
    assert.match(yamlText, /proxy-providers:/);

    // Rejects user postgres storage on slim Workers backend
    const pgTestRes = await handleWorkerApiRequest(
      new Request('https://api.workers.dev/api/storage/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          storage: { mode: 'postgres', databaseUrl: 'postgresql://u:p@db.demo.supabase.co/postgres' },
        }),
      }),
      env,
      runtime,
    );
    assert.equal(pgTestRes.status, 400);
    assert.match((await pgTestRes.json()).error, /PostgreSQL/);

    // Scheduled cleanup also succeeds
    await handleWorkerScheduled(env, runtime);

    // Verify workers.backend.js never references postgres or ASSETS
    const workerBackendSource = await readFile(new URL('../workers.backend.js', import.meta.url), 'utf8');
    assert.doesNotMatch(workerBackendSource, /postgres|ASSETS|workerCsp/);
  } finally {
    d1.close();
  }
});

test('stageDeployTargets builds slim, isolated, self-contained trees for all 5 deploy branches without private-protection', async () => {
  const { mkdtemp, rm, access, readdir } = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);
  const { DEPLOY_TARGETS, stageDeployTargets } = await import('../src/scripts/stage-deploy-targets.mjs');

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'subgraft-stage-'));
  const exists = (p) => access(p).then(() => true, () => false);
  async function walk(dir, base = dir) {
    const out = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(base, full).replace(/\\/g, '/');
      out.push(rel);
      if (entry.isDirectory()) out.push(...await walk(full, base));
    }
    return out;
  }

  try {
    const staged = await stageDeployTargets({ outDir: tmp });
    assert.deepEqual(staged.targets.map((t) => t.name), [...DEPLOY_TARGETS]);

    // Every staged target must exclude private-protection, .env, and tests
    for (const { name, dir } of staged.targets) {
      const files = await walk(dir);
      assert.ok(!files.some((f) => f.includes('private-protection')), name + ' leaked private-protection');
      assert.ok(!files.some((f) => /(^|\/)\.env(\.|$)/.test(f)), name + ' leaked .env');
      assert.ok(!files.some((f) => /(^|\/)\.dev\.vars($|\.(?!example$))/.test(f)), name + ' leaked .dev.vars');
      assert.ok(!files.some((f) => f === 'tests' || f.startsWith('tests/')), name + ' leaked tests/');
      assert.ok(files.includes('LICENSE'), name + ' missing LICENSE');
    }

    // 1. deploy-workers-backend: zero frontend, zero postgres, zero schemas/section-sync, D1 auto-provision
    const wb = path.join(tmp, 'deploy-workers-backend');
    const wbPkg = JSON.parse(await readFile(path.join(wb, 'package.json'), 'utf8'));
    assert.deepEqual(Object.keys(wbPkg.dependencies).sort(), ['yaml']);
    assert.equal(wbPkg.devDependencies, undefined);
    assert.equal(wbPkg.scripts?.deploy, undefined);
    assert.ok(wbPkg.cloudflare?.bindings?.SUBGRAFT_STORAGE_KEY?.description);
    assert.ok(wbPkg.cloudflare?.bindings?.SUBGRAFT_ALLOWED_ORIGINS?.description);
    assert.ok(wbPkg.cloudflare?.bindings?.SUBGRAFT_PUBLIC?.description);
    const wbDevVars = await readFile(path.join(wb, '.dev.vars.example'), 'utf8');
    assert.match(wbDevVars, /^SUBGRAFT_STORAGE_KEY=$/m);
    const wbGitignore = await readFile(path.join(wb, '.gitignore'), 'utf8');
    assert.match(wbGitignore, /^!\.dev\.vars\.example$/m);
    const wbWrangler = await readFile(path.join(wb, 'wrangler.toml'), 'utf8');
    assert.doesNotMatch(wbWrangler, /\[assets\]|00000000-0000-0000-0000-000000000000/);
    assert.match(wbWrangler, /SUBGRAFT_ALLOWED_ORIGINS = "\*"/);
    assert.match(wbWrangler, /crons = \["0 \* \* \* \*"\]/);
    assert.equal(await exists(path.join(wb, 'src/shared/schemas')), false);
    assert.equal(await exists(path.join(wb, 'src/shared/section-sync')), false);
    assert.equal(await exists(path.join(wb, 'src/server/storage/http-sql.mjs')), true);
    assert.equal(await exists(path.join(wb, 'src/server/storage/postgres-db.mjs')), false);
    assert.equal(await exists(path.join(wb, 'src/server/storage/postgres-objects.mjs')), false);
    assert.equal(await exists(path.join(wb, 'src/server/storage/database.mjs')), false);
    assert.equal(await exists(path.join(wb, 'public')), false);
    await execFileAsync(process.execPath, [path.join(wb, 'src/scripts/prepare-worker.mjs')], { cwd: wb });
    const wbProtection = await readFile(path.join(wb, '.runtime/worker/protection.mjs'), 'utf8');
    assert.match(wbProtection, /createProtection = undefined/);
    assert.equal(await exists(path.join(wb, '.runtime/worker/d1-schema.mjs')), true);

    // 2. deploy-workers-full: builds frontend + worker, auto-provisioned D1
    const wf = path.join(tmp, 'deploy-workers-full');
    const wfPkg = JSON.parse(await readFile(path.join(wf, 'package.json'), 'utf8'));
    assert.equal(wfPkg.scripts?.deploy, undefined);
    assert.ok(wfPkg.cloudflare?.bindings?.SUBGRAFT_STORAGE_KEY?.description);
    assert.ok(wfPkg.cloudflare?.bindings?.SUBGRAFT_PUBLIC?.description);
    const wfDevVars = await readFile(path.join(wf, '.dev.vars.example'), 'utf8');
    assert.match(wfDevVars, /^SUBGRAFT_STORAGE_KEY=$/m);
    const wfGitignore = await readFile(path.join(wf, '.gitignore'), 'utf8');
    assert.match(wfGitignore, /^!\.dev\.vars\.example$/m);
    const wfWrangler = await readFile(path.join(wf, 'wrangler.toml'), 'utf8');
    assert.match(wfWrangler, /pnpm build && node src\/scripts\/prepare-worker\.mjs/);
    assert.match(wfWrangler, /\[assets\]/);
    assert.match(wfWrangler, /crons = \["0 \* \* \* \*"\]/);
    assert.doesNotMatch(wfWrangler, /00000000-0000-0000-0000-000000000000/);

    // 3. deploy-vercel-backend: pure API Function, zero Vite/dist/frontend/schemas
    const vb = path.join(tmp, 'deploy-vercel-backend');
    const vbPkg = JSON.parse(await readFile(path.join(vb, 'package.json'), 'utf8'));
    assert.deepEqual(Object.keys(vbPkg.dependencies).sort(), ['postgres', 'yaml']);
    assert.equal(vbPkg.devDependencies, undefined);
    const vbVercel = JSON.parse(await readFile(path.join(vb, 'vercel.json'), 'utf8'));
    assert.equal(vbVercel.framework, undefined);
    assert.equal(vbVercel.outputDirectory, undefined);
    assert.ok(vbVercel.rewrites.some((r) => r.source === '/' && r.destination.includes('__subgraft_root=1')));
    assert.equal(await exists(path.join(vb, 'src/shared/schemas')), false);
    assert.equal(await exists(path.join(vb, 'src/server/server.mjs')), false);
    assert.equal(await exists(path.join(vb, 'api/subgraft.mjs')), true);
    assert.deepEqual(vbVercel.crons, [{ path: '/api/cleanup', schedule: '0 3 * * *' }]);
    const vbEntry = await readFile(path.join(vb, 'api/subgraft.mjs'), 'utf8');
    assert.match(vbEntry, /try \{[\s\S]*?new URL\(req\.url/);

    // 4. deploy-frontend: pure static frontend, zero src/server and zero api/
    const fe = path.join(tmp, 'deploy-frontend');
    const fePkg = JSON.parse(await readFile(path.join(fe, 'package.json'), 'utf8'));
    assert.equal(fePkg.scripts?.deploy, undefined);
    assert.equal(await exists(path.join(fe, '.dev.vars.example')), false);
    assert.equal(await exists(path.join(fe, 'src/server')), false);
    assert.equal(await exists(path.join(fe, 'api')), false);
    assert.equal(await exists(path.join(fe, 'public/_headers')), true);
    const feVite = await readFile(path.join(fe, 'vite.config.js'), 'utf8');
    assert.doesNotMatch(feVite, /src\/server/);
    assert.match(feVite, /__SUBGRAFT_VERSION__/);
    const feWrangler = await readFile(path.join(fe, 'wrangler.toml'), 'utf8');
    assert.match(feWrangler, /\[assets\]/);
    assert.doesNotMatch(feWrangler, /^main\s*=/m);
    const feVercel = JSON.parse(await readFile(path.join(fe, 'vercel.json'), 'utf8'));
    assert.equal(feVercel.framework, 'vite');
    assert.equal(feVercel.functions, undefined);

    // 5. deploy-docker-backend: slim Dockerfile + railway.json + backend only
    const db = path.join(tmp, 'deploy-docker-backend');
    const dbPkg = JSON.parse(await readFile(path.join(db, 'package.json'), 'utf8'));
    assert.deepEqual(Object.keys(dbPkg.dependencies).sort(), ['postgres', 'yaml']);
    const dbRailway = JSON.parse(await readFile(path.join(db, 'railway.json'), 'utf8'));
    assert.equal(dbRailway.deploy.healthcheckPath, '/api/health');
    assert.equal(await exists(path.join(db, 'src/shared/schemas')), false);
    assert.equal(await exists(path.join(db, 'public')), false);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('Dockerfile, package.json, railway.json, compose files, workflows, and frontend URL helpers remain consistent', async () => {
  const { parse: parseYaml } = await import('yaml');
  const { parseBackendQueryParam } = await import('../src/utils/api.js');
  const { presetUrl } = await import('../src/utils/presets.js');

  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.license, 'AGPL-3.0-or-later');
  assert.equal(pkg.scripts?.deploy, undefined);
  assert.ok(pkg.cloudflare?.bindings?.SUBGRAFT_STORAGE_KEY?.description);
  assert.ok(pkg.cloudflare?.bindings?.SUBGRAFT_PUBLIC?.description);
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), ['postgres', 'yaml']);
  assert.ok(pkg.devDependencies.vue && pkg.devDependencies['qrcode-generator']);
  const rootDevVars = await readFile(new URL('../.dev.vars.example', import.meta.url), 'utf8');
  assert.match(rootDevVars, /^SUBGRAFT_STORAGE_KEY=$/m);
  const rootGitignore = await readFile(new URL('../.gitignore', import.meta.url), 'utf8');
  assert.match(rootGitignore, /^!\.dev\.vars\.example$/m);

  const dockerfile = await readFile(new URL('../Dockerfile', import.meta.url), 'utf8');
  assert.match(dockerfile, /AS backend/);
  assert.match(dockerfile, /SUBGRAFT_ALLOWED_ORIGINS=\*/);
  assert.match(dockerfile, /CMD \["node", "src\/server\/api-server\.mjs"\]/);
  assert.match(dockerfile, /FROM backend AS full/);
  assert.match(dockerfile, /ENV SUBGRAFT_ALLOWED_ORIGINS=\r?\nCMD \["node", "src\/server\/server\.mjs"\]/);

  const railway = JSON.parse(await readFile(new URL('../railway.json', import.meta.url), 'utf8'));
  assert.equal(railway.build.builder, 'DOCKERFILE');
  assert.equal(railway.deploy.healthcheckPath, '/api/health');

  for (const yamlPath of [
    '../docker-compose.yml',
    '../docker-compose.backend.yml',
    '../.github/workflows/docker.yml',
    '../.github/workflows/deploy-branches.yml',
    '../.github/workflows/pages.yml',
  ]) {
    const parsed = parseYaml(await readFile(new URL(yamlPath, import.meta.url), 'utf8'));
    assert.ok(parsed && typeof parsed === 'object', yamlPath);
  }

  assert.equal(parseBackendQueryParam('?backend=https://api.example.com/'), 'https://api.example.com');
  assert.equal(parseBackendQueryParam('?backend=https://api.example.com/extra/path'), '');
  assert.equal(parseBackendQueryParam('?backend=javascript:alert(1)'), '');
  assert.equal(presetUrl('clash', 'simple'), '/presets/clash-simple.json');
});


function createHranaFetchMock(sqliteDb, { onRequest } = {}) {
  const decodeArg = (arg) => {
    if (!arg || arg.type === 'null') return null;
    if (arg.type === 'integer') return Number(arg.value);
    if (arg.type === 'float') return Number(arg.value);
    if (arg.type === 'blob') return Buffer.from(arg.base64, 'base64');
    return String(arg.value ?? '');
  };
  const encodeCell = (val) => {
    if (val === null || val === undefined) return { type: 'null' };
    if (typeof val === 'number') return Number.isSafeInteger(val) ? { type: 'integer', value: String(val) } : { type: 'float', value: val };
    if (val instanceof Uint8Array) return { type: 'blob', base64: Buffer.from(val).toString('base64') };
    return { type: 'text', value: String(val) };
  };
  const runStmt = (stmt) => {
    const sql = stmt.sql;
    const args = (stmt.args || []).map(decodeArg);
    const prepared = sqliteDb.prepare(sql);
    if (/^\s*SELECT\b/i.test(sql)) {
      const rows = prepared.all(...args);
      const colNames = rows.length ? Object.keys(rows[0]) : [];
      return {
        cols: colNames.map((name) => ({ name })),
        rows: rows.map((row) => colNames.map((name) => encodeCell(row[name]))),
      };
    }
    prepared.run(...args);
    return { cols: [], rows: [] };
  };
  const evalCond = (cond, okSteps) => {
    if (!cond) return true;
    if (cond.type === 'ok') return Boolean(okSteps[cond.step]);
    if (cond.type === 'not') return !evalCond(cond.cond, okSteps);
    return true;
  };
  return async (url, init) => {
    onRequest?.(url, init);
    const payload = JSON.parse(init.body);
    const results = [];
    for (const req of payload.requests) {
      if (req.type === 'close') {
        results.push({ type: 'ok', response: { type: 'close' } });
      } else if (req.type === 'execute') {
        try {
          results.push({ type: 'ok', response: { type: 'execute', result: runStmt(req.stmt) } });
        } catch (err) {
          results.push({ type: 'error', error: { message: err.message } });
        }
      } else if (req.type === 'batch') {
        const steps = req.batch.steps;
        const step_results = [];
        const step_errors = [];
        const okSteps = [];
        for (let i = 0; i < steps.length; i++) {
          if (!evalCond(steps[i].condition, okSteps)) {
            step_results.push(null);
            step_errors.push(null);
            okSteps.push(false);
            continue;
          }
          try {
            step_results.push(runStmt(steps[i].stmt));
            step_errors.push(null);
            okSteps.push(true);
          } catch (err) {
            step_results.push(null);
            step_errors.push({ message: err.message });
            okSteps.push(false);
          }
        }
        results.push({ type: 'ok', response: { type: 'batch', result: { step_results, step_errors } } });
      }
    }
    return Response.json({ baton: null, base_url: null, results });
  };
}

test('Workers supports optional SQL databases: Turso libSQL, Neon HTTP PostgreSQL, and Hyperdrive/PostgreSQL without requiring D1', async (t) => {
  const { D1_SCHEMA_STATEMENTS, MAIN_SCHEMA_STATEMENTS } = await import('../.runtime/worker/d1-schema.mjs');
  const { parseLibsqlEndpoint, isNeonPostgresUrl } = await import('../src/server/storage/http-sql.mjs');

  // URL & options helpers
  assert.deepEqual(
    parseLibsqlEndpoint('libsql://subgraft-demo.turso.io/?authToken=query-tok'),
    { endpoint: 'https://subgraft-demo.turso.io/v2/pipeline', authToken: 'query-tok' },
  );
  assert.equal(isNeonPostgresUrl('postgresql://u:p@ep-cool-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require'), true);
  assert.equal(isNeonPostgresUrl('postgresql://u:p@db.demo.supabase.co:5432/postgres'), false);

  const vercelLibsql = publicationOptions({
    VERCEL: '1',
    TURSO_DATABASE_URL: 'libsql://demo.turso.io',
    TURSO_AUTH_TOKEN: 'turso-secret',
    SUBGRAFT_STORAGE_KEY: 'vercel-libsql-storage-key-at-least-32-chars',
  });
  assert.equal(vercelLibsql.driver, 'libsql');
  assert.equal(vercelLibsql.databaseAuthToken, 'turso-secret');

  const slimRuntime = {
    initializeUtilities: () => ({ parse: () => [], produce: () => '' }),
    schemaStatements: D1_SCHEMA_STATEMENTS,
    mainSchemaStatements: MAIN_SCHEMA_STATEMENTS,
    allowPostgresStorage: false,
  };

  // 1. Turso / libSQL on slim Workers backend (NO env.DB binding, 0 postgres deps)
  const tursoDb = new DatabaseSync(':memory:');
  tursoDb.exec('PRAGMA foreign_keys = ON;');
  const seenAuth = [];
  let injectRaceOnce = true;
  const hranaMock = createHranaFetchMock(tursoDb, {
    onRequest: (_url, init) => {
      seenAuth.push(init.headers?.Authorization);
      if (injectRaceOnce && init.body.includes('CASE WHEN flag = ?')) {
        injectRaceOnce = false;
        tursoDb.prepare('UPDATE subgraft_lock SET flag = flag + 1 WHERE id = 1').run();
      }
    },
  });

  // 2. Neon HTTP PostgreSQL mock (NO env.DB binding, NO postgres package)
  const neonDb = new DatabaseSync(':memory:');
  neonDb.exec('PRAGMA foreign_keys = ON;');
  let neonRequests = 0;
  const runPgOnSqlite = (sql, params = []) => {
    if (/ENABLE ROW LEVEL SECURITY|pg_advisory_xact_lock/i.test(sql)) return [];
    const sqliteSql = sql.replace(/\$\d+/g, '?');
    const stmt = neonDb.prepare(sqliteSql);
    return /^\s*SELECT\b/i.test(sqliteSql) ? stmt.all(...params) : (stmt.run(...params), []);
  };

  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const href = String(url);
    if (href === 'https://subgraft-demo.turso.io/v2/pipeline') {
      return hranaMock(url, init);
    }
    if (href === 'https://ep-demo.us-east-2.aws.neon.tech/sql') {
      neonRequests++;
      assert.match(init.headers['Neon-Connection-String'], /ep-demo\.us-east-2\.aws\.neon\.tech/);
      const body = JSON.parse(init.body);
      if (Array.isArray(body.queries)) {
        neonDb.exec('BEGIN IMMEDIATE');
        try {
          const results = body.queries.map((q) => ({ rows: runPgOnSqlite(q.query, q.params) }));
          neonDb.exec('COMMIT');
          return Response.json({ results });
        } catch (err) {
          neonDb.exec('ROLLBACK');
          return Response.json({ message: err.message }, { status: 400 });
        }
      }
      return Response.json({ rows: runPgOnSqlite(body.query, body.params) });
    }
    throw Error('Unexpected fetch: ' + href);
  });

  try {
    const tursoEnv = {
      TURSO_DATABASE_URL: 'libsql://subgraft-demo.turso.io',
      TURSO_AUTH_TOKEN: 'my-turso-token',
      SUBGRAFT_PUBLIC: '0',
      SUBGRAFT_ALLOWED_ORIGINS: '*',
      SUBGRAFT_STORAGE_KEY: 'workers-turso-storage-key-at-least-32-chars',
    };
    const tursoHealth = await (await handleWorkerApiRequest(new Request('https://api.workers.dev/api/health'), tursoEnv, slimRuntime)).json();
    assert.equal(tursoHealth.database, 'libsql');
    assert.equal(tursoHealth.defaultStorage, 'libsql');
    assert.equal(tursoHealth.mode, 'backend');

    const tursoPubRes = await handleWorkerApiRequest(
      new Request('https://api.workers.dev/api/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client: 'clash',
          config: createPreset('clash', 'simple'),
          sources: [{ id: 's1', name: 'Demo', url: 'https://sub.example.com/feed' }],
        }),
      }),
      tursoEnv,
      slimRuntime,
    );
    assert.equal(tursoPubRes.status, 201);
    const tursoPub = await tursoPubRes.json();
    assert.equal(injectRaceOnce, false);
    assert.ok(seenAuth.every((header) => header === 'Bearer my-turso-token'));

    const tursoPull = await handleWorkerApiRequest(new Request(tursoPub.url), tursoEnv, slimRuntime);
    assert.equal(tursoPull.status, 200);
    assert.match(await tursoPull.text(), /proxy-providers:/);

    // Turso schema has only the 5 core tables (no subgraft_blob)
    const tursoTables = tursoDb
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'subgraft_%' ORDER BY name")
      .all()
      .map((r) => r.name);
    assert.deepEqual(tursoTables, [
      'subgraft_cleanup',
      'subgraft_lock',
      'subgraft_publication',
      'subgraft_source_snapshot',
      'subgraft_workspace',
    ]);
    await handleWorkerScheduled(tursoEnv, slimRuntime);

    // Precedence: external SQL URL overrides D1 binding unless SUBGRAFT_DB_DRIVER=d1 is explicit
    const d1 = createFakeD1();
    try {
      const bothEnv = { ...tursoEnv, DB: d1 };
      const preferExternal = await (await handleWorkerApiRequest(new Request('https://api.workers.dev/api/health'), bothEnv, slimRuntime)).json();
      assert.equal(preferExternal.database, 'libsql');

      const forceD1 = await (await handleWorkerApiRequest(
        new Request('https://api.workers.dev/api/health'),
        { ...bothEnv, SUBGRAFT_DB_DRIVER: 'd1' },
        slimRuntime,
      )).json();
      assert.equal(forceD1.database, 'd1');
      assert.equal(forceD1.defaultStorage, 'd1');
    } finally {
      d1.close();
    }

    // 2. Neon HTTP PostgreSQL on slim Workers backend (NO env.DB, NO postgres npm driver)
    const neonEnv = {
      SUBGRAFT_DATABASE_URL: 'postgresql://user:pass@ep-demo.us-east-2.aws.neon.tech/neondb?sslmode=require',
      SUBGRAFT_PUBLIC: '0',
      SUBGRAFT_ALLOWED_ORIGINS: '*',
      SUBGRAFT_STORAGE_KEY: 'workers-neon-storage-key-at-least-32-chars',
    };
    const neonHealth = await (await handleWorkerApiRequest(new Request('https://api.workers.dev/api/health'), neonEnv, slimRuntime)).json();
    assert.equal(neonHealth.database, 'postgres');
    assert.equal(neonHealth.defaultStorage, 'postgres');

    const neonPubRes = await handleWorkerApiRequest(
      new Request('https://api.workers.dev/api/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client: 'clash',
          config: createPreset('clash', 'simple'),
          sources: [{ id: 's1', name: 'Demo', url: 'https://sub.example.com/feed' }],
        }),
      }),
      neonEnv,
      slimRuntime,
    );
    assert.equal(neonPubRes.status, 201);
    const neonPub = await neonPubRes.json();
    const neonPull = await handleWorkerApiRequest(new Request(neonPub.url), neonEnv, slimRuntime);
    assert.equal(neonPull.status, 200);
    assert.match(await neonPull.text(), /proxy-providers:/);
    assert.ok(neonRequests > 0);

    // 3. Slim Workers backend rejects non-Neon TCP PG URL & invalid driver with clear 503 messages
    const nonNeonRes = await handleWorkerApiRequest(
      new Request('https://api.workers.dev/api/health'),
      {
        SUBGRAFT_DATABASE_URL: 'postgresql://u:p@db.demo.supabase.co:5432/postgres',
        SUBGRAFT_STORAGE_KEY: 'workers-non-neon-key-at-least-32-characters',
      },
      slimRuntime,
    );
    assert.equal(nonNeonRes.status, 503);
    assert.match((await nonNeonRes.json()).error, /PostgreSQL TCP/);

    const badDriverRes = await handleWorkerApiRequest(
      new Request('https://api.workers.dev/api/health'),
      {
        SUBGRAFT_DB_DRIVER: 'sqlite',
        SUBGRAFT_STORAGE_KEY: 'workers-bad-driver-key-at-least-32-characters',
      },
      slimRuntime,
    );
    assert.equal(badDriverRes.status, 503);
    assert.match((await badDriverRes.json()).error, /d1、libsql 或 postgres/);

    // 4. Full Workers runtime supports Cloudflare Hyperdrive / arbitrary PostgreSQL via stateless openPostgresDatabase
    const pgSqlite = new DatabaseSync(':memory:');
    pgSqlite.exec('PRAGMA foreign_keys = ON;');
    let capturedPgOptions = null;
    const fullRuntime = {
      ...slimRuntime,
      allowPostgresStorage: true,
      openPostgresDatabase: async (opts) => {
        capturedPgOptions = opts;
        for (const sql of opts.schemaStatements) pgSqlite.exec(sql);
        const exec = (sql, params = []) => {
          const stmt = pgSqlite.prepare(sql);
          return /^\s*SELECT\b/i.test(sql) ? stmt.all(...params) : (stmt.run(...params), []);
        };
        return {
          all: async (sql, ...params) => exec(sql, params),
          transaction: async (run) => {
            pgSqlite.exec('BEGIN IMMEDIATE');
            try {
              const out = await run({ all: async (sql, ...params) => exec(sql, params) });
              pgSqlite.exec('COMMIT');
              return out;
            } catch (err) {
              pgSqlite.exec('ROLLBACK');
              throw err;
            }
          },
          close() {},
        };
      },
    };
    const hyperdriveEnv = {
      HYPERDRIVE: { connectionString: 'postgresql://u:p@hyperdrive.internal:5432/subgraft' },
      SUBGRAFT_PUBLIC: '0',
      SUBGRAFT_STORAGE_KEY: 'workers-hyperdrive-key-at-least-32-characters',
    };
    const hdHealth = await (await handleWorkerApiRequest(new Request('https://api.workers.dev/api/health'), hyperdriveEnv, fullRuntime)).json();
    assert.equal(hdHealth.database, 'postgres');
    const hdPubRes = await handleWorkerApiRequest(
      new Request('https://api.workers.dev/api/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client: 'clash',
          config: createPreset('clash', 'simple'),
          sources: [{ id: 's1', name: 'Demo', url: 'https://sub.example.com/feed' }],
        }),
      }),
      hyperdriveEnv,
      fullRuntime,
    );
    assert.equal(hdPubRes.status, 201);
    assert.equal(capturedPgOptions.stateless, true);
    assert.equal(capturedPgOptions.databaseUrl, hyperdriveEnv.HYPERDRIVE.connectionString);
    pgSqlite.close();
  } finally {
    tursoDb.close();
    neonDb.close();
  }
});


test('openPostgresDatabase stateless mode initializes schema + RLS once and closes per-call connections cleanly', async () => {
  const { openPostgresDatabase } = await import('../src/server/storage/postgres-db.mjs');
  const { MAIN_SCHEMA_STATEMENTS } = await import('../.runtime/worker/d1-schema.mjs');
  let created = 0;
  let ended = 0;
  const executed = [];
  const fakeFactory = (_url, opts) => {
    created++;
    assert.equal(opts.max, 1);
    const conn = {
      async unsafe(sql, params = []) {
        executed.push({ sql, params });
        return [{ ok: 1 }];
      },
      async begin(fn) {
        return fn(conn);
      },
      async end() {
        ended++;
      },
    };
    return conn;
  };
  const db = await openPostgresDatabase({
    databaseUrl: 'postgresql://u:p@db.example:5432/subgraft',
    schemaStatements: MAIN_SCHEMA_STATEMENTS,
    stateless: true,
    postgresFactory: fakeFactory,
  });
  assert.equal(created, 0);
  const rows = await db.all('SELECT * FROM subgraft_lock WHERE id = ?', 1);
  assert.deepEqual(rows, [{ ok: 1 }]);
  assert.equal(created, 2);
  assert.equal(ended, 2);
  assert.ok(executed.some((e) => e.sql.includes('pg_advisory_xact_lock')));
  assert.ok(executed.some((e) => e.sql === 'ALTER TABLE subgraft_publication ENABLE ROW LEVEL SECURITY'));
  assert.ok(executed.some((e) => e.sql === 'SELECT * FROM subgraft_lock WHERE id = $1' && e.params[0] === 1));

  // Second operation reuses cached init state without re-running DDL, and transaction locks subgraft_lock FOR UPDATE
  await db.transaction((tx) => tx.all('UPDATE subgraft_lock SET flag = ? WHERE id = ?', 2, 1));
  assert.equal(created, 3);
  assert.equal(ended, 3);
  assert.ok(executed.some((e) => e.sql === 'SELECT id FROM subgraft_lock WHERE id = 1 FOR UPDATE'));
  assert.ok(executed.some((e) => e.sql === 'UPDATE subgraft_lock SET flag = $1 WHERE id = $2'));
});

test('Dockerfile.backend copies i18n.js and ip-policy.js matching Dockerfile', async () => {
  const [fullDocker, backendDocker] = await Promise.all([
    readFile(new URL('../Dockerfile', import.meta.url), 'utf8'),
    readFile(new URL('../deploy/docker/Dockerfile.backend', import.meta.url), 'utf8'),
  ]);
  for (const file of ['src/shared/i18n.js', 'src/shared/ip-policy.js']) {
    assert.ok(fullDocker.includes(file), 'Dockerfile missing ' + file);
    assert.ok(backendDocker.includes(file), 'Dockerfile.backend missing ' + file);
  }
});

test('Workers, Vercel, and Node backend handlers return uncompressed /s/<token> payloads (> 1 KB) even with Accept-Encoding: br, gzip', async () => {
  const http = await import('node:http');
  const { createApiHandler } = await import('../src/server/api-handler.mjs');
  const { createNodeHttpServer } = await import('../src/server/node-server.mjs');
  const { D1_SCHEMA_STATEMENTS } = await import('../.runtime/worker/d1-schema.mjs');

  const config = createPreset('clash', 'routing');
  const sources = [{ id: 's1', name: 'Demo', url: 'https://sub.example.com/feed' }];

  // 1. Cloudflare Workers runtime must leave /s/<token> uncompressed so the edge does not double-compress
  const d1 = createFakeD1();
  const runtime = {
    initializeUtilities: () => ({ parse: () => [], produce: () => '' }),
    schemaStatements: D1_SCHEMA_STATEMENTS,
    allowPostgresStorage: false,
  };
  const env = {
    DB: d1,
    SUBGRAFT_PUBLIC: '0',
    SUBGRAFT_ALLOWED_ORIGINS: '*',
    SUBGRAFT_STORAGE_KEY: 'worker-no-compress-regression-key-at-least-32-chars',
  };
  try {
    const pubRes = await handleWorkerApiRequest(
      new Request('https://api.workers.dev/api/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://web.pages.dev' },
        body: JSON.stringify({ client: 'clash', config, sources }),
      }),
      env,
      runtime,
    );
    assert.equal(pubRes.status, 201);
    const { url } = await pubRes.json();

    for (const acceptEncoding of ['br, gzip', 'br', 'gzip']) {
      const pullRes = await handleWorkerApiRequest(
        new Request(url, { headers: { 'Accept-Encoding': acceptEncoding } }),
        env,
        runtime,
      );
      assert.equal(pullRes.status, 200);
      assert.equal(pullRes.headers.get('content-encoding'), null);
      assert.equal(pullRes.headers.get('vary'), null);
      const raw = new Uint8Array(await pullRes.arrayBuffer());
      assert.ok(raw.byteLength > 1024, 'expected routing config > 1 KB');
      assert.notEqual(raw[0], 0x1b, 'response must not start with raw Brotli byte 0x1B');
      assert.ok(!(raw[0] === 0x1f && raw[1] === 0x8b), 'response must not be gzip-compressed');
      const yamlText = new TextDecoder().decode(raw);
      assert.match(yamlText, /proxy-providers:/);
      assert.match(yamlText, /rules:/);
    }

    const headRes = await handleWorkerApiRequest(
      new Request(url, { method: 'HEAD', headers: { 'Accept-Encoding': 'br, gzip' } }),
      env,
      runtime,
    );
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers.get('content-encoding'), null);
    assert.equal((await headRes.arrayBuffer()).byteLength, 0);
  } finally {
    d1.close();
  }

  // 2. Vercel serverless entrypoint (api/subgraft.mjs -> createApiHandler) must also omit app-level compression
  const vercelEntry = await readFile(new URL('../api/subgraft.mjs', import.meta.url), 'utf8');
  assert.match(vercelEntry, /createApiHandler/);
  assert.doesNotMatch(vercelEntry, /server\.mjs|compressBuffer|\bcompress\s*:/);

  const vercelServer = createNodeHttpServer(createApiHandler({
    ...publicationOptions({}),
    sqlitePath: ':memory:',
    runtimeMode: 'full',
  }));
  const baseUrl = await listen(vercelServer);
  const rawReq = (pathname, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
    const req = http.request(baseUrl + pathname, { method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
  try {
    const pubRes = await fetch(baseUrl + '/api/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: 'clash', config, sources }),
    });
    assert.equal(pubRes.status, 201);
    const { readToken } = await pubRes.json();

    for (const acceptEncoding of ['br, gzip', 'br', 'gzip']) {
      const pullRes = await rawReq('/s/' + readToken, { 'Accept-Encoding': acceptEncoding });
      assert.equal(pullRes.status, 200);
      assert.equal(pullRes.headers['content-encoding'], undefined);
      assert.equal(pullRes.headers['vary'], undefined);
      assert.ok(pullRes.body.length > 1024, 'expected routing config > 1 KB');
      assert.notEqual(pullRes.body[0], 0x1b, 'response must not start with raw Brotli byte 0x1B');
      assert.ok(!(pullRes.body[0] === 0x1f && pullRes.body[1] === 0x8b), 'response must not be gzip-compressed');
      const yamlText = pullRes.body.toString('utf8');
      assert.match(yamlText, /proxy-providers:/);
      assert.match(yamlText, /rules:/);
    }

    const headRes = await rawReq('/s/' + readToken, { 'Accept-Encoding': 'br, gzip' }, 'HEAD');
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers['content-encoding'], undefined);
    assert.equal(headRes.body.length, 0);
  } finally {
    await close(vercelServer);
  }

  // 3. Pure Node backend (api-server.mjs -> createApiServer) also omits app-level compression on /s/<token>
  const apiServer = createApiServer({ sqlitePath: ':memory:' });
  const apiBaseUrl = await listen(apiServer);
  const rawApiReq = (pathname, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request(apiBaseUrl + pathname, { method: 'GET', headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
  try {
    const pubRes = await fetch(apiBaseUrl + '/api/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: 'clash', config, sources }),
    });
    assert.equal(pubRes.status, 201);
    const { readToken } = await pubRes.json();

    const pullRes = await rawApiReq('/s/' + readToken, { 'Accept-Encoding': 'br, gzip' });
    assert.equal(pullRes.status, 200);
    assert.equal(pullRes.headers['content-encoding'], undefined);
    assert.equal(pullRes.headers['vary'], undefined);
    assert.ok(pullRes.body.length > 1024);
    assert.notEqual(pullRes.body[0], 0x1b);
    assert.match(pullRes.body.toString('utf8'), /proxy-providers:/);
  } finally {
    await close(apiServer);
  }
});

test('createOptimisticSqlDb does not retry deterministic 404/429 errors under concurrent writes while still retrying commit conflicts', async () => {
  const { createOptimisticSqlDb } = await import('../src/server/storage/http-sql.mjs');
  let flag = 1;
  const db = createOptimisticSqlDb({
    execute: async (sql) => (sql.includes('FROM subgraft_lock') ? [{ flag }] : []),
    executeBatch: async (queries) => {
      const [firstSql, firstParams] = queries[0];
      if (firstSql.includes('CASE WHEN flag = ?')) {
        if (firstParams[0] !== flag) throw new Error('NOT NULL constraint failed: subgraft_lock.flag');
        flag++;
        return queries.map(() => []);
      }
      flag++;
      return queries.map(() => []);
    },
  });

  // Deterministic 404 inside run() fails immediately on attempt 1 even when concurrent writers advance flag
  let attempts404 = 0;
  await assert.rejects(
    () => db.transaction(async () => {
      attempts404++;
      flag++;
      throw Object.assign(new Error('发布不存在或管理凭据无效'), { status: 404 });
    }),
    (err) => err.status === 404,
  );
  assert.equal(attempts404, 1);

  // Deterministic 429 inside run() fails immediately on attempt 1 instead of turning into 503
  let attempts429 = 0;
  await assert.rejects(
    () => db.transaction(async () => {
      attempts429++;
      flag++;
      throw Object.assign(new Error('请求过于频繁，请稍后重试'), { status: 429 });
    }),
    (err) => err.status === 429,
  );
  assert.equal(attempts429, 1);

  // Optimistic write-commit conflict still retries and succeeds
  let writeAttempts = 0;
  const ok = await db.transaction(async (tx) => {
    writeAttempts++;
    await tx.all('INSERT INTO demo VALUES (?)', 1);
    if (writeAttempts === 1) flag++;
    return 'committed';
  });
  assert.equal(ok, 'committed');
  assert.equal(writeAttempts, 2);
});

test('handleWorkerScheduled drains more than 12 D1 cleanup jobs via batched subgraft_blob deletion', async () => {
  const { D1_SCHEMA_STATEMENTS } = await import('../.runtime/worker/d1-schema.mjs');
  const rawDb = new DatabaseSync(':memory:');
  rawDb.exec('PRAGMA foreign_keys = ON;');
  let deleteBlobQueries = 0;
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
    async run() {
      if (sql.includes('DELETE FROM subgraft_blob')) deleteBlobQueries++;
      rawDb.prepare(sql).run(...params);
      return { success: true };
    },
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
  const storageKey = 'worker-d1-cleanup-batch-regression-key-32';
  const env = { DB: fakeD1, SUBGRAFT_PUBLIC: '0', SUBGRAFT_STORAGE_KEY: storageKey };
  const runtime = { schemaStatements: D1_SCHEMA_STATEMENTS, allowPostgresStorage: false };
  try {
    await handleWorkerScheduled(env, runtime);
    const vault = await openVault({ key: storageKey, driver: 'd1', publicMode: false });
    const oldDue = Date.now() - 10000;
    for (let i = 0; i < 55; i++) {
      const id = String(i).padStart(32, 'c');
      const objKey = 'subgraft/' + id + '/artifact-' + String(i).padStart(32, 'd') + ':100';
      const binding = vault.seal({ storage: { type: 'd1', defaultStorage: true } }, id);
      rawDb.prepare('INSERT INTO subgraft_blob (object_key, part, payload) VALUES (?, 0, ?)').run(objKey, 'sealed');
      rawDb.prepare('INSERT INTO subgraft_cleanup (id, binding, object_key, due, attempts) VALUES (?, ?, ?, ?, 0)').run(objKey, binding, objKey, oldDue + i);
    }

    await handleWorkerScheduled(env, runtime);
    assert.equal(rawDb.prepare('SELECT COUNT(*) AS c FROM subgraft_cleanup').get().c, 0);
    assert.equal(rawDb.prepare('SELECT COUNT(*) AS c FROM subgraft_blob').get().c, 0);
    assert.equal(deleteBlobQueries, 2);
  } finally {
    rawDb.close();
  }
});

test('prepared Worker proxy-utils initializes safely at startup under strict global-scope rules and Worker CORS headers survive preflight/runtime errors', async () => {
  const vm = await import('node:vm');
  const { D1_SCHEMA_STATEMENTS } = await import('../.runtime/worker/d1-schema.mjs');
  const proxyCode = (await readFile(new URL('../.runtime/worker/proxy-utils.mjs', import.meta.url), 'utf8'))
    .replace('export function initializeUtilities()', 'function initializeUtilities()') + '\n({ first: initializeUtilities(), second: initializeUtilities() });';

  let inGlobalScope = true;
  const sandbox = {
    ...globalThis,
    Math: new Proxy(Math, {
      get(target, prop) {
        if (prop === 'random' && inGlobalScope) {
          return () => { throw new Error('Disallowed Math.random in global scope'); };
        }
        return Reflect.get(target, prop);
      },
    }),
    setTimeout: () => { if (inGlobalScope) throw new Error('Disallowed setTimeout in global scope'); },
    setInterval: () => { if (inGlobalScope) throw new Error('Disallowed setInterval in global scope'); },
    fetch: () => { if (inGlobalScope) throw new Error('Disallowed fetch in global scope'); },
    crypto: new Proxy(globalThis.crypto, {
      get(target, prop) {
        if (inGlobalScope && (prop === 'getRandomValues' || prop === 'randomUUID')) {
          throw new Error('Disallowed crypto.' + prop + ' in global scope');
        }
        const val = Reflect.get(target, prop);
        return typeof val === 'function' ? val.bind(target) : val;
      },
    }),
    URL, URLSearchParams, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, DataView,
    Buffer, atob, btoa, structuredClone, Headers, Request, Response,
    Promise, Object, Array, Map, Set, WeakMap, WeakSet, RegExp, Error, TypeError, RangeError, SyntaxError,
    JSON, Number, String, Boolean, Symbol, BigInt, Proxy, Reflect, Intl,
    parseInt, parseFloat, isNaN, isFinite, encodeURI, decodeURI, encodeURIComponent, decodeURIComponent,
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  const { first, second } = vm.runInNewContext(proxyCode, sandbox);
  inGlobalScope = false;
  assert.equal(first, second, 'initializeUtilities() must return the startup-cached instance');
  assert.equal(typeof first.parse, 'function');
  assert.equal(typeof first.produce, 'function');
  const parsed = first.parse('proxies:\n  - { name: "HK 01", type: trojan, server: hk.example.com, port: 443, password: pw }');
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].name, 'HK 01');

  // Verify Worker OPTIONS preflight includes Access-Control-Max-Age and CORS headers survive unexpected errors
  const d1 = createFakeD1();
  const runtime = {
    initializeUtilities: () => first,
    schemaStatements: D1_SCHEMA_STATEMENTS,
    allowPostgresStorage: false,
  };
  const env = {
    DB: d1,
    SUBGRAFT_PUBLIC: '0',
    SUBGRAFT_ALLOWED_ORIGINS: 'https://sub.example.top',
    SUBGRAFT_STORAGE_KEY: 'worker-cors-resilience-secret-key-at-least-32-chars',
  };
  try {
    const preflight = await handleWorkerApiRequest(
      new Request('https://api.workers.dev/api/source', {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://sub.example.top',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'content-type, accept-language, x-subgraft-browser',
        },
      }),
      env,
      runtime,
    );
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://sub.example.top');
    assert.equal(preflight.headers.get('access-control-max-age'), '600');
    assert.equal(preflight.headers.get('vary'), 'Origin');

    // Non-Error crash during request handling must still return JSON with CORS headers
    const throwingBodyRequest = new Request('https://api.workers.dev/api/source', {
      method: 'POST',
      headers: {
        Origin: 'https://sub.example.top',
        'Content-Type': 'application/json',
      },
      body: new ReadableStream({
        start(controller) {
          controller.error('non-error-string-failure');
        },
      }),
      duplex: 'half',
    });
    const crashed = await handleWorkerApiRequest(throwingBodyRequest, env, runtime);
    assert.ok(crashed.status >= 400);
    assert.equal(crashed.headers.get('access-control-allow-origin'), 'https://sub.example.top');
  } finally {
    d1.close?.();
  }
});

test('Workers D1 publish/update batches reads, writes blobs atomically inside commit batch, reuses snapshots on non-forced /api/source, and enables Smart Placement', async (t) => {
  const { D1_SCHEMA_STATEMENTS } = await import('../.runtime/worker/d1-schema.mjs');
  const { createPreset } = await import('../src/server/presets.mjs');
  const { compile } = await import('../src/shared/compiler.js');

  // Verify Smart Placement is configured in both Worker manifests
  for (const manifest of ['../wrangler.toml', '../wrangler.backend.toml']) {
    const toml = await readFile(new URL(manifest, import.meta.url), 'utf8');
    assert.match(toml, /\[placement\]\s*\r?\nmode\s*=\s*"smart"/, manifest + ' must enable Smart Placement');
  }

  const rawDb = new DatabaseSync(':memory:');
  rawDb.exec('PRAGMA foreign_keys = ON;');
  let rpcCount = 0;
  let injectCommitConflictOnce = false;
  const makeStmt = (sql, params = []) => ({
    sql,
    params,
    bind(...next) { return makeStmt(sql, next); },
    async all() {
      rpcCount++;
      const stmt = rawDb.prepare(sql);
      return { results: /^\s*SELECT\b/i.test(sql) ? stmt.all(...params) : (stmt.run(...params), []) };
    },
    async first(col) {
      rpcCount++;
      const row = rawDb.prepare(sql).get(...params);
      return !row ? null : col ? row[col] : row;
    },
    async run() {
      rpcCount++;
      rawDb.prepare(sql).run(...params);
      return { success: true };
    },
  });
  const countedD1 = {
    prepare: (sql) => makeStmt(sql),
    async batch(stmts) {
      rpcCount++;
      if (injectCommitConflictOnce && stmts[0]?.sql?.includes('CASE WHEN flag = ?')) {
        injectCommitConflictOnce = false;
        rawDb.prepare('UPDATE subgraft_lock SET flag = flag + 1 WHERE id = 1').run();
      }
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

  let upstreamHits = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    const href = String(url);
    if (href.startsWith('https://1.1.1.1/dns-query')) {
      const q = new URL(href).searchParams;
      const type = Number(q.get('type'));
      return Response.json({ Status: 0, Answer: type === 1 ? [{ type: 1, data: '93.184.216.34' }] : [] });
    }
    if (href === 'https://nodes.example/d1-perf') {
      upstreamHits++;
      return new Response(
        `proxies:\n  - { name: "D1Node-${upstreamHits}", type: ss, server: 198.51.100.10, port: 443, cipher: aes-128-gcm, password: pw }\n`,
        { status: 200, headers: { 'Content-Type': 'text/plain' } },
      );
    }
    throw Error('Unexpected fetch: ' + href);
  });

  const { initializeUtilities } = await import('../.runtime/worker/proxy-utils.mjs');
  const runtime = {
    initializeUtilities,
    schemaStatements: D1_SCHEMA_STATEMENTS,
    allowPostgresStorage: false,
  };
  const env = {
    DB: countedD1,
    SUBGRAFT_PUBLIC: '0',
    SUBGRAFT_ALLOWED_ORIGINS: '*',
    SUBGRAFT_STORAGE_KEY: 'worker-d1-perf-secret-key-at-least-32-chars',
  };

  try {
    // 1. Cold /api/source (force: true) populates D1 snapshot once; subsequent force: false reuses cached D1 snapshot even with SUBGRAFT_PUBLIC=0 (refreshMs=0)
    const feed = [{ id: 's1', name: 'Feed1', url: 'https://nodes.example/d1-perf' }];
    const src1 = await handleWorkerApiRequest(new Request('https://api.workers.dev/api/source', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: 'singbox', sources: feed, force: true }),
    }), env, runtime);
    assert.equal(src1.status, 200);
    const src1Body = await src1.json();
    assert.equal(upstreamHits, 1);
    assert.equal(src1Body.entries[0].nodes[0].tag, 'D1Node-1');

    // Non-forced /api/source (used by publish/preview hydration & Workers fallback) hits cached D1 snapshot in 1 D1 RPC with 0 upstream fetches
    rpcCount = 0;
    const src2 = await handleWorkerApiRequest(new Request('https://api.workers.dev/api/source', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client: 'singbox', sources: feed, force: false }),
    }), env, runtime);
    assert.equal(src2.status, 200);
    const src2Body = await src2.json();
    assert.equal(upstreamHits, 1, 'non-forced /api/source must reuse cached D1 snapshot');
    assert.equal(src2Body.entries[0].nodes[0].tag, 'D1Node-1');
    assert.ok(rpcCount <= 2, 'cached /api/source should take <= 2 D1 RPCs, got ' + rpcCount);

    // 2. First publish on warm D1 uses atomic in-tx subgraft_blob writes (<= 3 D1 RPCs, 0 staged cleanup rows)
    const sbConfig = createPreset('singbox', 'simple');
    const compiled1 = compile({ ...sbConfig, nodes: src2Body.entries[0].nodes }, 'singbox', { mode: 'full' });
    const artifact1 = JSON.stringify(compiled1.config, null, 2) + '\n';
    const mgmt = 'm'.repeat(32);
    const browser = 'b'.repeat(32);

    rpcCount = 0;
    const pub1 = await handleWorkerApiRequest(new Request('https://api.workers.dev/api/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-SubGraft-Browser': browser },
      body: JSON.stringify({
        client: 'singbox',
        config: sbConfig,
        sources: [{ ...feed[0], info: null, updatedAt: src2Body.entries[0].updatedAt }],
        artifact: { text: artifact1, info: null },
        sourceIds: ['s1'],
        newManagementToken: mgmt,
      }),
    }), env, runtime);
    assert.equal(pub1.status, 201);
    const pub1Body = await pub1.json();
    assert.ok(rpcCount <= 3, 'first D1 publish should take <= 3 D1 RPCs, got ' + rpcCount);
    assert.equal(rawDb.prepare('SELECT COUNT(*) AS c FROM subgraft_cleanup').get().c, 0);

    // 3. Updating existing publication on warm D1 takes <= 4 D1 RPCs (down from 14-20+!)
    const updatedConfig = { ...sbConfig, logLevel: 'debug' };
    const compiled2 = compile({ ...updatedConfig, nodes: src2Body.entries[0].nodes }, 'singbox', { mode: 'full' });
    const artifact2 = JSON.stringify(compiled2.config, null, 2) + '\n';

    rpcCount = 0;
    const pub2 = await handleWorkerApiRequest(new Request('https://api.workers.dev/api/publish', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-SubGraft-Browser': browser,
        'X-SubGraft-Management': mgmt,
      },
      body: JSON.stringify({
        client: 'singbox',
        config: updatedConfig,
        sources: [{ ...feed[0], info: null, updatedAt: src2Body.entries[0].updatedAt }],
        artifact: { text: artifact2, info: null },
        sourceIds: ['s1'],
      }),
    }), env, runtime);
    assert.equal(pub2.status, 200);
    const pub2Body = await pub2.json();
    assert.equal(pub2Body.version, 2);
    assert.ok(rpcCount <= 4, 'D1 update publish should take <= 4 D1 RPCs, got ' + rpcCount);

    // 4. Optimistic lock conflict during commit rolls back atomic D1 blob writes cleanly with zero orphan blobs
    const blobsBeforeConflict = rawDb.prepare('SELECT COUNT(*) AS c FROM subgraft_blob').get().c;
    injectCommitConflictOnce = true;
    const pub3 = await handleWorkerApiRequest(new Request('https://api.workers.dev/api/publish', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-SubGraft-Browser': browser,
        'X-SubGraft-Management': mgmt,
      },
      body: JSON.stringify({
        client: 'singbox',
        config: { ...updatedConfig, logLevel: 'error' },
        sources: [{ ...feed[0], info: null, updatedAt: src2Body.entries[0].updatedAt }],
        artifact: { text: artifact2, info: null },
        sourceIds: ['s1'],
      }),
    }), env, runtime);
    assert.equal(pub3.status, 200);
    assert.equal((await pub3.json()).version, 3);
    // Only 2 new blobs added for version 3 (config + artifact); none leaked from rolled-back attempt 1
    assert.equal(rawDb.prepare('SELECT COUNT(*) AS c FROM subgraft_blob').get().c, blobsBeforeConflict + 2);

    // 5. Pull still respects refreshMs = 0 in self-hosted mode (fetches fresh D1Node-2)
    const pulled = await handleWorkerApiRequest(new Request(pub1Body.url, { method: 'GET' }), env, runtime);
    assert.equal(pulled.status, 200);
    assert.match(await pulled.text(), /D1Node-2/);
    assert.equal(upstreamHits, 2);

    // 6. Workspace draft restore batches D1 blob reads cleanly
    const ws = await handleWorkerApiRequest(new Request('https://api.workers.dev/api/publish/workspace', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-SubGraft-Management': mgmt },
      body: JSON.stringify({ includeDrafts: true }),
    }), env, runtime);
    assert.equal(ws.status, 200);
    const wsBody = await ws.json();
    assert.equal(wsBody.drafts.singbox.config.logLevel, 'error');
  } finally {
    rawDb.close();
  }
});

test('Workers /api/source fetches and releases all snapshot leases before starting CPU-heavy node conversion', async (t) => {
  const { D1_SCHEMA_STATEMENTS } = await import('../.runtime/worker/d1-schema.mjs');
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
    async run() {
      rawDb.prepare(sql).run(...params);
      return { success: true };
    },
  });
  const db = {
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

  const timeline = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const href = String(url);
    if (href.startsWith('https://1.1.1.1/dns-query')) {
      const type = Number(new URL(href).searchParams.get('type'));
      return Response.json({ Status: 0, Answer: type === 1 ? [{ type: 1, data: '93.184.216.34' }] : [] });
    }
    if (href === 'https://nodes.example/fast') {
      timeline.push('fetch:fast');
      return new Response(
        'proxies:\n  - { name: "Fast", type: ss, server: 198.51.100.1, port: 443, cipher: aes-128-gcm, password: pw }\n',
        { status: 200, headers: { 'subscription-userinfo': 'upload=1; download=2; total=100; expire=1800000000' } },
      );
    }
    if (href === 'https://nodes.example/slow') {
      await new Promise((resolve) => setTimeout(resolve, 35));
      timeline.push('fetch:slow');
      return new Response(
        'proxies:\n  - { name: "Slow", type: ss, server: 198.51.100.2, port: 443, cipher: aes-128-gcm, password: pw }\n',
        { status: 200, headers: { 'subscription-userinfo': 'upload=3; download=4; total=200; expire=1800000000' } },
      );
    }
    throw Error('Unexpected fetch: ' + href);
  });

  const realUtils = await (await import('../.runtime/worker/proxy-utils.mjs')).initializeUtilities();
  let leasesAtParseStart = null;
  const runtime = {
    initializeUtilities: () => ({
      parse(text) {
        if (leasesAtParseStart === null) {
          timeline.push('parse:start');
          leasesAtParseStart = rawDb.prepare("SELECT COUNT(*) AS c FROM subgraft_source_snapshot WHERE lease <> '' OR lease_until > 0").get().c;
        }
        return realUtils.parse(text);
      },
      produce: realUtils.produce,
    }),
    schemaStatements: D1_SCHEMA_STATEMENTS,
    allowPostgresStorage: false,
  };
  const env = {
    DB: db,
    SUBGRAFT_PUBLIC: '0',
    SUBGRAFT_ALLOWED_ORIGINS: '*',
    SUBGRAFT_STORAGE_KEY: 'worker-two-phase-secret-key-at-least-32-chars',
  };

  try {
    const res = await handleWorkerApiRequest(new Request('https://api.workers.dev/api/source', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client: 'clash',
        allClients: true,
        compact: true,
        force: true,
        sources: [
          { id: 'fast', name: 'Fast', url: 'https://nodes.example/fast' },
          { id: 'slow', name: 'Slow', url: 'https://nodes.example/slow' },
        ],
      }),
    }), env, runtime);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.entries.length, 2);
    assert.equal(body.entries[0].info.upload, 1);
    assert.equal(body.entries[1].info.upload, 3);
    assert.deepEqual(timeline, ['fetch:fast', 'fetch:slow', 'parse:start']);
    assert.equal(leasesAtParseStart, 0, 'all snapshot leases must be cleared before conversion starts');
  } finally {
    rawDb.close();
  }
});

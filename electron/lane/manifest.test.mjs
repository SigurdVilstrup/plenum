import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadManifest, resolvePorts, resolveUrls, resolveUrlKinds, resolvePortSpecs, renderTemplate, sharedConfig, dumpManifest, normalizeManifestInput, getManifest } from './manifest.mjs';
import { writeManifest } from './doctor.mjs';
import { writeManifestDir } from '../paths.mjs';

test('loadManifest reads version, commands, ports', async () => {
  const m = await loadManifest('fixtures/lane/minimal.lane.yaml');
  assert.equal(m.version, 1);
  assert.equal(m.run, 'npm start');
  assert.equal(m.ports.offset, 100);
  const ports = resolvePorts(m, 1); // lane index 1 → offset 100
  assert.equal(ports.web, 5101);
});

test('loadManifest missing file returns null', async () => {
  assert.equal(await loadManifest('fixtures/lane/does-not-exist.lane.yaml'), null);
});

test('loadManifest unsupported version throws', async () => {
  const file = path.join(os.tmpdir(), `plenum-lane-${Date.now()}.yaml`);
  fs.writeFileSync(file, 'version: 2\nrun: echo hi\n');
  try {
    await assert.rejects(() => loadManifest(file), /unsupported lane manifest version/);
  } finally {
    fs.unlinkSync(file);
  }
});

test('loadManifest keeps services.*.snapshot and teardown', async () => {
  const file = path.join(os.tmpdir(), `plenum-lane-snap-${Date.now()}.yaml`);
  fs.writeFileSync(
    file,
    [
      'version: 1',
      'run: npm start',
      'services:',
      '  db:',
      '    mode: snapshot',
      '    snapshot: echo seed',
      '    teardown: echo drop',
      'data:',
      '  snapshot: echo default-seed',
      '',
    ].join('\n'),
  );
  try {
    const m = await loadManifest(file);
    assert.equal(m.services.db.mode, 'snapshot');
    assert.equal(m.services.db.snapshot, 'echo seed');
    assert.equal(m.services.db.teardown, 'echo drop');
    assert.equal(m.data.snapshot, 'echo default-seed');
  } finally {
    fs.unlinkSync(file);
  }
});

test('dumpManifest round-trips services and data', async () => {
  const file = path.join(os.tmpdir(), `plenum-lane-dump-${Date.now()}.yaml`);
  const yaml = dumpManifest({
    version: 1,
    run: 'npm start',
    services: { db: { mode: 'snapshot', snapshot: 'echo seed', teardown: 'echo drop' } },
    data: { migrations: 'db/mig', snapshot: 'echo default' },
    env: { copy: [], set: {} },
    ports: { offset: 100, expose: { web: 5001 } },
  });
  fs.writeFileSync(file, yaml);
  try {
    const m = await loadManifest(file);
    assert.equal(m.services.db.mode, 'snapshot');
    assert.equal(m.services.db.snapshot, 'echo seed');
    assert.equal(m.data.migrations, 'db/mig');
    assert.equal(m.data.snapshot, 'echo default');
    assert.equal(m.ports.expose.web, 5001);
  } finally {
    fs.unlinkSync(file);
  }
});

test('dumpManifest omits empty services and data', () => {
  const yaml = dumpManifest({
    version: 1,
    run: 'npm start',
    env: { copy: [], set: {} },
    ports: { offset: 100, expose: {} },
    services: {},
    data: {},
  });
  assert.ok(!yaml.includes('services:'));
  assert.ok(!yaml.includes('data:'));
});

test('getManifest soft-fails with raw text on bad version', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-get-manifest-'));
  try {
    fs.mkdirSync(path.join(root, '.plenum'));
    fs.writeFileSync(path.join(root, '.plenum', 'lane.yaml'), 'version: 2\nrun: echo hi\n');
    const res = await getManifest(root);
    assert.equal(res.hasManifest, true);
    assert.equal(res.manifest, null);
    assert.match(res.error || '', /unsupported/);
    assert.match(res.text, /version: 2/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('writeManifest rejects empty run and snapshot without seed', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-write-manifest-'));
  try {
    await assert.rejects(() => writeManifest(root, { run: '' }), /run command/);
    await assert.rejects(
      () => writeManifest(root, normalizeManifestInput({
        run: 'npm start',
        services: { db: { mode: 'snapshot' } },
      })),
      /snapshot/,
    );
    await writeManifest(root, {
      run: 'npm start',
      services: { db: { mode: 'snapshot', snapshot: 'echo seed' } },
    });
    const m = await loadManifest(path.join(writeManifestDir(root), 'lane.yaml'));
    assert.equal(m.services.db.snapshot, 'echo seed');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('dumpManifest omits an empty env block', () => {
  const out = dumpManifest({ version: 1, run: 'npm run dev', env: { copy: [], set: {} }, ports: { offset: 100, expose: {} } });
  assert.ok(!out.includes('env:'), out);
});

test('manifest round-trips shared command through normalize, dump, and load', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-shared-manifest-'));
  try {
    const input = normalizeManifestInput({
      setup: 'npm install',
      shared: 'docker compose up -d',
      run: 'npm run dev',
    });
    assert.equal(input.shared, 'docker compose up -d');
    await writeManifest(root, input);
    const loaded = await loadManifest(path.join(writeManifestDir(root), 'lane.yaml'));
    assert.equal(loaded.shared, 'docker compose up -d');
    assert.equal(loaded.run, 'npm run dev');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('manifest round-trips object shared, ready, port schemes, link:false, and data hooks', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-rich-manifest-'));
  try {
    const file = path.join(writeManifestDir(root), 'lane.yaml');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      [
        'version: 1',
        'shared:',
        '  run: "pnpm nx run aspire-apphost:start --profile=db"',
        '  ready: [1338, 1433, "http://127.0.0.1:10000/health,v1"]',
        '  stop: docker compose down',
        '  timeout: 45000',
        '  env:',
        '    DB_HOST: localhost',
        'run: dotnet run',
        'ready: [5001, "https://127.0.0.1:{port.dash}"]',
        'ports:',
        '  offset: 100',
        '  expose:',
        '    web:',
        '      port: 5001',
        '    dash:',
        '      port: 18888',
        '      scheme: https',
        '    otlp:',
        '      port: 18889',
        '      link: false',
        'data:',
        '  pending: dotnet ef migrations list --pending',
        '  apply: dotnet ef database update',
        '',
      ].join('\n'),
    );
    const loaded = await loadManifest(file);
    const cfg = sharedConfig(loaded);
    assert.equal(cfg.run, 'pnpm nx run aspire-apphost:start --profile=db');
    assert.deepEqual(cfg.ready, [1338, 1433, 'http://127.0.0.1:10000/health,v1']);
    assert.equal(cfg.timeoutMs, 45000);
    assert.equal(cfg.stop, 'docker compose down');
    assert.deepEqual(cfg.env, { DB_HOST: 'localhost' });
    assert.deepEqual(loaded.ready, [5001, 'https://127.0.0.1:{port.dash}']);
    assert.deepEqual(resolvePorts(loaded, 2), { web: 5201, dash: 19088, otlp: 19089 });
    assert.deepEqual(resolveUrls(loaded, 2), {
      web: 'http://localhost:5201',
      dash: 'https://localhost:19088',
    });
    assert.equal(resolvePortSpecs(loaded, 2).otlp.link, false);
    assert.equal(loaded.data.pending, 'dotnet ef migrations list --pending');
    assert.equal(loaded.data.apply, 'dotnet ef database update');
    assert.equal(renderTemplate('slot={slot},lane={lane},otlp={port.otlp}', { slot: 2, lane: 2, port: { otlp: 19089 } }), 'slot=2,lane=2,otlp=19089');

    const dumped = dumpManifest(loaded);
    fs.writeFileSync(file, dumped);
    const reloaded = await loadManifest(file);
    assert.deepEqual(reloaded, loaded);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('expose host, kind, and file order drive the services URLs', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-expose-'));
  try {
    const file = path.join(root, 'lane.yaml');
    fs.writeFileSync(file, [
      'version: 1',
      'run: npm start',
      'ports:',
      '  offset: 100',
      '  expose:',
      '    web:',
      '      port: 5173',
      '      host: web.localhost',
      '      kind: frontend',
      '    api:',
      '      port: 3001',
      '      kind: backend',
      '    plain:',
      '      port: 3003',
      '    jobs:',
      '      port: 3002',
      '      kind: hidden',
      '    db: 5432',
      '    odd:',
      '      port: 4000',
      '      host: "evil.com/x"',
      '      kind: sideways',
      '',
    ].join('\n'));
    const m = await loadManifest(file);
    // File order; bare numbers and kind: hidden are not links.
    assert.deepEqual(Object.keys(resolveUrls(m, 1)), ['web', 'api', 'plain', 'odd']);
    assert.equal(resolveUrls(m, 1).web, 'http://web.localhost:5273');
    assert.equal(resolveUrls(m, 1).api, 'http://localhost:3101'); // default host
    assert.equal(resolveUrls(m, 1).odd, 'http://localhost:4100'); // bad host and kind fall back
    assert.deepEqual(resolveUrlKinds(m, 1), { web: 'frontend', api: 'backend' });
    assert.equal(m.ports.expose.db, 5432); // a bare number stays bare
    assert.equal(m.ports.expose.jobs, 3002); // hidden with defaults collapses to the bare form
    assert.equal(resolvePortSpecs(m, 1).db.link, false);
    assert.equal(resolvePortSpecs(m, 1).db.kind, 'hidden');
    assert.equal(resolvePortSpecs(m, 1).plain.link, true);
    assert.equal(resolvePorts(m, 1).db, 5532); // hidden ports still get their lane port

    const dumped = dumpManifest(m);
    assert.match(dumped, /jobs: 3002/);
    assert.doesNotMatch(dumped, /link: false/);
    assert.deepEqual(Object.keys(m.ports.expose), ['web', 'api', 'plain', 'jobs', 'db', 'odd']);
    fs.writeFileSync(file, dumped);
    assert.deepEqual(await loadManifest(file), m);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a default host or hidden kind with defaults keeps the bare-number form', () => {
  const norm = (entry) => normalizeManifestInput({ run: 'x', ports: { offset: 100, expose: { p: entry } } }).ports.expose.p;
  assert.equal(norm({ port: 5173, kind: 'hidden', host: 'localhost' }), 5173);
  assert.equal(norm(5173), 5173);
  assert.deepEqual(norm({ port: 5173 }), { port: 5173, scheme: 'http', link: true }); // visible, so object form
  assert.equal(norm({ port: 5173, kind: 'hidden', host: '127.0.0.1' }).host, '127.0.0.1'); // explicit non-default host
});

test('a hidden port round-trips from the form payload without a scheme line', () => {
  const m = normalizeManifestInput({ run: 'x', ports: { offset: 100, expose: { jobs: { port: 8002, scheme: 'http', link: false, kind: 'hidden' } } } });
  assert.doesNotMatch(dumpManifest(m), /scheme/);
});

import { buildLaneEnv, manifestReference } from './manifest.mjs';
import { patchManifestYaml } from './manifest-patch.mjs';

test('buildLaneEnv exports PLENUM_PORT_*, PLENUM_URL_*, PLENUM_SLOTS and strips stale inherited lane vars', () => {
  const m = normalizeManifestInput({
    run: 'node app.js',
    ports: {
      offset: 100,
      host: 'dev.localhost',
      slots: 4,
      expose: {
        'web-app': { port: 5000, kind: 'frontend' },
        otlp: { port: 4317, scheme: 'none', link: false },
      },
    },
    env: {
      set: {
        CUSTOM_URL: '{url.web-app}',
        ALL_PORTS: '{ports.web-app.all}',
        ALL_URLS: '{urls.web-app.all}',
      },
    },
  });
  const { env } = buildLaneEnv(m, 2, {
    PLENUM_HOME: '/keep/me',
    PLENUM_PORT_STALE: '9999',
    PLENUM_URL_STALE: 'http://stale:9999',
  });
  assert.equal(env.PLENUM_HOME, '/keep/me');
  assert.equal(env.PLENUM_PORT_STALE, undefined);
  assert.equal(env.PLENUM_URL_STALE, undefined);
  assert.equal(env.PLENUM_LANE, '2');
  assert.equal(env.PLENUM_OFFSET, '200');
  assert.equal(env.PLENUM_SLOTS, '4');
  assert.equal(env.PLENUM_PORT_WEB_APP, '5200');
  assert.equal(env.PLENUM_URL_WEB_APP, 'http://dev.localhost:5200');
  assert.equal(env.PLENUM_PORT_OTLP, '4517');
  assert.equal(env.PLENUM_URL_OTLP, undefined);
  assert.equal(env.CUSTOM_URL, 'http://dev.localhost:5200');
  assert.equal(env.ALL_PORTS, '5000,5100,5200,5300');
  assert.equal(env.ALL_URLS, 'http://dev.localhost:5000,http://dev.localhost:5100,http://dev.localhost:5200,http://dev.localhost:5300');
});

test('patchManifestYaml preserves comments, 4-space indent, CRLF, and expose reordering', async () => {
  const existing = [
    '# Top comment',
    'version: 1',
    'prereq: "node -v"',
    'setup: "npm install"',
    'run: "npm run dev" # start command',
    'ports:',
    '    offset: 100',
    '    host: app.localhost',
    '    slots: 5',
    '    expose:',
    '        # Web UI',
    '        web:',
    '            port: 5001',
    '            kind: frontend',
    '        # API server',
    '        api:',
    '            port: 5002',
    '            kind: backend',
    '',
  ].join('\r\n');

  const next = normalizeManifestInput({
    prereq: 'node -v',
    setup: 'pnpm install',
    run: 'pnpm dev',
    ports: {
      offset: 100,
      host: 'app.localhost',
      slots: 6,
      expose: {
        api: { port: 5002, kind: 'backend' },
        web: { port: 5001, kind: 'frontend' },
      },
    },
  });

  const patched = patchManifestYaml(existing, next);
  assert.ok(patched.includes('\r\n'));
  assert.match(patched, /# Top comment/);
  assert.match(patched, /# start command/);
  assert.match(patched, /# Web UI/);
  assert.match(patched, /# API server/);
  assert.match(patched, /    slots: 6/);
  assert.ok(patched.indexOf('api:') < patched.indexOf('web:'), 'reordered keys kept new order');

  const tmp = path.join(os.tmpdir(), `plenum-patch-${Date.now()}.yaml`);
  fs.writeFileSync(tmp, patched);
  try {
    const reloaded = await loadManifest(tmp);
    assert.deepEqual(Object.keys(reloaded.ports.expose), ['api', 'web']);
    assert.equal(reloaded.ports.slots, 6);
    assert.equal(reloaded.ports.host, 'app.localhost');
    assert.equal(reloaded.prereq, 'node -v');
    assert.equal(reloaded.setup, 'pnpm install');
  } finally {
    fs.unlinkSync(tmp);
  }
});

test('manifestReference describes schema keys, autoEnv, and templates', () => {
  const ref = manifestReference();
  assert.equal(ref.version, 1);
  assert.ok(ref.keys.prereq);
  assert.ok(ref.keys['ports.slots']);
  assert.ok(ref.autoEnv['PLENUM_PORT_<NAME>']);
  assert.ok(ref.templates.includes('{ports.<name>.all}'));
});

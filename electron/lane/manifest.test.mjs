import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadManifest, resolvePorts, resolveUrls, resolveUrlKinds, resolvePortSpecs, renderTemplate, sharedConfig, dumpManifest, normalizeManifestInput, getManifest, normalizeResources, normalizeProtectedMode, validateResources, resourceSummary } from './manifest.mjs';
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

import { buildLaneEnv, manifestReference, buildManifestFromRaw, parseYaml, buildInstanceEnv, envSignature } from './manifest.mjs';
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

test('manifestReference tells agents how to start a partial stack', () => {
  const { resources, protected: prot } = manifestReference().keys;
  for (const word of ['needs', 'shared', '--with', 'resources']) assert.ok(resources.includes(word), `resources key misses ${word}`);
  assert.match(resources, /exposed by only one resource/);
  assert.match(prot, /shared/);
});

const RESOURCES_RUN = 'orch --profile=web --label "a:b" # x';

test('loadManifest reads resources and protected', async () => {
  const m = await loadManifest('fixtures/lane/resources.lane.yaml');
  assert.deepEqual(m.resources.backend.needs, ['infra']);
  assert.deepEqual(m.resources.web.ready, [5001]);
  assert.equal(m.resources.web.icon, 'browser');
  assert.equal(m.resources.web.run, RESOURCES_RUN);
  assert.equal(m.resources.infra.shared, true);
  assert.equal(m.protected, 'shared');
});

test('manifest without resources or protected has neither key', async () => {
  const m = await loadManifest('fixtures/lane/minimal.lane.yaml');
  assert.equal('resources' in m, false);
  assert.equal('protected' in m, false);
});

test('dumpManifest round-trips resources and protected', async () => {
  const m = await loadManifest('fixtures/lane/resources.lane.yaml');
  const file = path.join(os.tmpdir(), `plenum-lane-res-${Date.now()}.yaml`);
  fs.writeFileSync(file, dumpManifest(m));
  try {
    assert.deepEqual(await loadManifest(file), m);
  } finally {
    fs.unlinkSync(file);
  }
});

test('normalizeManifestInput normalizes resources', () => {
  const m = normalizeManifestInput({ version: 1, run: 'x', resources: { web: { run: 'w', needs: 'api, db', icon: 'Bad Icon!' } } });
  assert.deepEqual(m.resources.web.needs, ['api', 'db']);
  assert.equal('icon' in m.resources.web, false);
});

test('normalizeProtectedMode only accepts shared', () => {
  assert.equal(normalizeProtectedMode('Shared '), 'shared');
  assert.equal(normalizeProtectedMode('isolated'), undefined);
  assert.equal(normalizeProtectedMode(undefined), undefined);
  assert.equal(normalizeProtectedMode(true), undefined);
});

test('normalizeResources drops __proto__ and non-maps, dedupes, orders fields', () => {
  const r = normalizeResources(JSON.parse('{"__proto__":{"run":"x"},"ok":{"run":"y"},"bad":"str"}'));
  assert.deepEqual(Object.keys(r), ['ok']);
  assert.equal(Object.getPrototypeOf(r), Object.prototype);
  assert.equal(r.run, undefined);
  assert.equal(normalizeResources({ a: 'x' }), undefined);
  const d = normalizeResources({ a: { icon: 'x', shared: true, expose: ['p', 'p'], needs: [], stop: 's', ready: 80, run: 'r', paths: ['apps/web'] } });
  assert.deepEqual(Object.keys(d.a), ['run', 'ready', 'stop', 'expose', 'paths', 'shared', 'icon']);
  assert.deepEqual(d.a.expose, ['p']);
});

test('resource stop round-trips and shared: false is dropped', () => {
  const m = normalizeManifestInput({ version: 1, run: 'x', resources: { a: { run: 'r', stop: 'halt now', shared: false } } });
  assert.equal(m.resources.a.stop, 'halt now');
  assert.equal('shared' in m.resources.a, false);
  const file = path.join(os.tmpdir(), `plenum-lane-stop-${Date.now()}.yaml`);
  fs.writeFileSync(file, dumpManifest(m));
  return loadManifest(file).then((back) => {
    assert.equal(back.resources.a.stop, 'halt now');
  }).finally(() => fs.unlinkSync(file));
});

const PATCH_RES_TEXT = [
  'version: 1',
  'run: npm start',
  'ports:',
  '  offset: 100',
  '  expose:',
  '    api: 5055',
  'resources:',
  '  # infra comment',
  '  db:',
  '    run: docker compose up db # default',
  '    shared: true',
  '  api:',
  '    run: npm run api',
  '    needs: [db]',
  '    expose: [api]',
  '',
].join('\n');

test('patchManifestYaml keeps comments inside resources and writes new ones', () => {
  const next = normalizeManifestInput({
    version: 1,
    run: 'npm start',
    ports: { offset: 100, expose: { api: 5055 } },
    protected: 'shared',
    resources: {
      db: { run: 'docker compose up db', shared: true },
      api: { run: 'npm run api', needs: ['db', 'cache'], expose: ['api'], stop: 'halt api' },
      cache: { run: 'redis-server', ready: [6379], icon: 'plugs-connected' },
    },
  });
  const out = patchManifestYaml(PATCH_RES_TEXT, next);
  assert.match(out, /# infra comment/);
  assert.match(out, /run: docker compose up db # default/);
  assert.match(out, /  cache:\n    run: redis-server\n    ready: \[6379\]/);
  assert.match(out, /protected: shared/);
  assert.equal(JSON.stringify(buildManifestFromRaw(parseYaml(out))), JSON.stringify(next));
});

test('patchManifestYaml drops resources when the last one is removed', () => {
  const next = normalizeManifestInput({ version: 1, run: 'npm start', ports: { offset: 100, expose: { api: 5055 } } });
  const text = PATCH_RES_TEXT.replace('run: npm start\n', 'run: npm start\n# keep me\n');
  const out = patchManifestYaml(text, next);
  assert.equal(/resources:/.test(out), false);
  assert.match(out, /^# keep me$/m);
  assert.equal(JSON.stringify(buildManifestFromRaw(parseYaml(out))), JSON.stringify(next));
});

test('patchManifestYaml leaves a manifest without resources byte-identical', async () => {
  const file = 'fixtures/lane/minimal.lane.yaml';
  assert.equal(patchManifestYaml(fs.readFileSync(file, 'utf8'), await loadManifest(file)), fs.readFileSync(file, 'utf8'));
});

test('patchManifestYaml round-trips resources in CRLF, 4-space text', async () => {
  const text = fs.readFileSync('fixtures/lane/resources.lane.yaml', 'utf8')
    .replace(/^( +)/gm, (s) => s.replace(/  /g, '    ')).replace(/\n/g, '\r\n');
  const file = path.join(os.tmpdir(), `plenum-patch-res-${Date.now()}.yaml`);
  fs.writeFileSync(file, text);
  try {
    const m = await loadManifest(file);
    m.resources.web.needs = ['backend', 'infra'];
    const out = patchManifestYaml(text, m);
    assert.ok(out.includes('\r\n') && !/[^\r]\n/.test(out));
    assert.match(out, /^ {8}needs: \[backend, infra\]\r$/m);
    assert.ok(out.includes('run: "orch --profile=web --label \\"a:b\\" # x"\r\n'));
    assert.equal(JSON.stringify(buildManifestFromRaw(parseYaml(out))), JSON.stringify(m));
  } finally {
    fs.unlinkSync(file);
  }
});

test('patchManifestYaml removes protected: shared when it is no longer set', () => {
  const text = 'version: 1\nrun: npm start\nprotected: shared\nports:\n  offset: 100\n  expose: {}\n';
  const next = normalizeManifestInput({ version: 1, run: 'npm start', ports: { offset: 100, expose: {} } });
  const out = patchManifestYaml(text, next);
  assert.equal(/protected/.test(out), false);
  assert.equal('protected' in buildManifestFromRaw(parseYaml(out)), false);
});

test('patchManifestYaml keeps an unchanged scalar quoting and rewrites a changed one', () => {
  const text = 'version: 1\nrun: "npm start"\ntest: "npm test"\nports:\n  offset: 100\n  expose: {}\n';
  const next = normalizeManifestInput({ version: 1, run: 'npm start', test: 'npm run t', ports: { offset: 100, expose: {} } });
  const out = patchManifestYaml(text, next);
  assert.match(out, /^run: "npm start"$/m);
  assert.match(out, /^test: "npm run t"$/m);
});

const OK_RES = {
  version: 1, run: 'x',
  ports: { offset: 10, expose: { api: 5001 } },
  resources: {
    infra: { run: 'db', shared: true },
    api: { run: 'api', needs: ['infra'], expose: ['api'] },
  },
};

test('validateResources is empty for valid and for no resources', async () => {
  assert.deepEqual(validateResources(await loadManifest('fixtures/lane/resources.lane.yaml')), []);
  assert.deepEqual(validateResources(await loadManifest('fixtures/lane/minimal.lane.yaml')), []);
  assert.deepEqual(validateResources({}), []);
});

test('validateResources reports each problem with its exact message', () => {
  const v = (resources, ports = { expose: {} }) => validateResources({ resources, ports });
  assert.deepEqual(v({ '1web': { run: 'x' } }), ['resource "1web": invalid name (letters, digits, - and _; must start with a letter)']);
  assert.deepEqual(v({ 'a: b': { run: 'x' } }).slice(0, 1), ['resource "a: b": invalid name (letters, digits, - and _; must start with a letter)']);
  assert.deepEqual(v({ a: { run: '' } }), ['resource "a": needs a run command']);
  assert.deepEqual(v({ a: { run: 'x', needs: ['a'] } }), ['resource "a": cannot need itself']);
  assert.deepEqual(v({ a: { run: 'x', needs: ['zzz'] } }), ['resource "a": needs unknown resource "zzz"']);
  assert.deepEqual(
    v({ a: { run: 'x', shared: true, needs: ['b'] }, b: { run: 'y' } }),
    ['resource "a": shared resource cannot need non-shared resource "b"'],
  );
  assert.deepEqual(v({ a: { run: 'x', expose: ['nope'] } }), ['resource "a": expose "nope" is not in ports.expose']);
  assert.deepEqual(
    v({ a: { run: 'x', expose: ['p'] }, b: { run: 'y', expose: ['p'] }, c: { run: 'z', expose: ['p'] } }, { expose: { p: 1 } }),
    ['resource "b": expose "p" is already exposed by resource "a"', 'resource "c": expose "p" is already exposed by resource "a"'],
  );
  assert.deepEqual(validateResources({ resources: { a: { run: 'x', expose: ['p'] } } }), ['resource "a": expose "p" is not in ports.expose']);
  assert.deepEqual(validateResources(OK_RES), []);
});

test('validateResources reports each dependency cycle once, in cycle order', () => {
  const cyc = validateResources({ resources: { a: { run: 'x', needs: ['b'] }, b: { run: 'y', needs: ['a'] } } });
  assert.deepEqual(cyc, ['resources: dependency cycle a \u2192 b \u2192 a']);
  const two = validateResources({
    resources: {
      a: { run: 'x', needs: ['b'] }, b: { run: 'y', needs: ['a'] },
      c: { run: 'x', needs: ['d'] }, d: { run: 'y', needs: ['c'] },
      e: { run: 'x', needs: ['a'] },
    },
  });
  assert.deepEqual(two, ['resources: dependency cycle a \u2192 b \u2192 a', 'resources: dependency cycle c \u2192 d \u2192 c']);
});

test('validateResources orders messages per resource then graph', () => {
  const out = validateResources({
    resources: { a: { run: '', needs: ['b', 'zzz'] }, b: { run: 'y', needs: ['a'] } },
  });
  assert.deepEqual(out, [
    'resource "a": needs a run command',
    'resource "a": needs unknown resource "zzz"',
    'resources: dependency cycle a \u2192 b \u2192 a',
  ]);
});

test('resourceSummary lists names in file order and the protected mode', async () => {
  assert.deepEqual(resourceSummary(await loadManifest('fixtures/lane/resources.lane.yaml')), {
    resources: ['infra', 'backend', 'web'], protected: 'shared',
    resourceIcons: { infra: 'plugs-connected', backend: 'hard-drives', web: 'browser' }, resourcesValid: true,
  });
  assert.deepEqual(resourceSummary(await loadManifest('fixtures/lane/minimal.lane.yaml')), { resources: [], protected: 'isolated' });
  const cycle = resourceSummary({ resources: { a: { run: 'x', needs: ['b'] }, b: { run: 'y', needs: ['a'] } } });
  assert.equal(cycle.resourcesValid, false, 'an invalid block is flagged so the app keeps the legacy Start');
});

const BAD_GRAPH = 'version: 1\nrun: npm start\nresources:\n  a:\n    run: x\n    needs: [b]\n  b:\n    needs: [a]\n';

test('loadManifest still loads a manifest with a cycle and a missing resource run', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-bad-graph-'));
  try {
    const file = path.join(root, 'lane.yaml');
    fs.writeFileSync(file, BAD_GRAPH);
    const m = await loadManifest(file);
    assert.equal(m.run, 'npm start');
    assert.deepEqual(Object.keys(m.resources), ['a', 'b']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('getManifest reports problems for a cycle and none otherwise', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-problems-'));
  try {
    assert.deepEqual((await getManifest(root)).problems, []);
    fs.mkdirSync(path.join(root, '.plenum'));
    const file = path.join(root, '.plenum', 'lane.yaml');
    fs.writeFileSync(file, BAD_GRAPH.replace('  b:\n    needs', '  b:\n    run: y\n    needs'));
    const res = await getManifest(root);
    assert.equal(res.problems.length, 1);
    assert.match(res.problems[0], /dependency cycle/);
    fs.writeFileSync(file, 'version: 2\nrun: x\n');
    assert.deepEqual((await getManifest(root)).problems, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('writeManifest refuses an invalid resource graph and writes nothing', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-write-bad-'));
  try {
    await assert.rejects(
      () => writeManifest(root, { version: 1, run: 'x', resources: { a: { run: 'a', needs: ['zzz'] } } }),
      /unknown resource "zzz"/,
    );
    for (const name of ['a: b', 'a\nb: x']) {
      await assert.rejects(
        () => writeManifest(root, { version: 1, run: 'x', resources: { [name]: { run: 'a' } } }),
        /invalid name/,
      );
    }
    assert.equal(fs.existsSync(path.join(root, '.plenum', 'lane.yaml')), false);
    await writeManifest(root, { version: 1, run: 'x', resources: { a: { run: 'a' } } });
    assert.match(fs.readFileSync(path.join(root, '.plenum', 'lane.yaml'), 'utf8'), /^resources:\n {2}a:/m);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const instanceManifest = () => normalizeManifestInput({
  version: 1,
  run: 'x',
  ports: { offset: 10, expose: { api: { port: 5000, kind: 'backend' }, web: { port: 6000, kind: 'frontend' } } },
  env: { set: { API_BASE: '{url.api}/v1' } },
  resources: {
    backend: { run: 'api --port {port.api}', expose: ['api'] },
    web: { run: 'web', needs: ['backend'], expose: ['web'] },
  },
});

test('buildInstanceEnv serves exposed names from the bound instance slot', () => {
  const m = instanceManifest();
  const { env, ctx, envSig } = buildInstanceEnv(m, { ownerSlot: 2, bindings: { backend: { key: 'base', slot: 7 } } }, {});
  assert.equal(env.PLENUM_PORT_API, '5070');
  assert.equal(env.PLENUM_URL_API, 'http://localhost:5070');
  assert.equal(env.PLENUM_PORT_WEB, '6020');
  assert.equal(env.PLENUM_LANE, '2');
  assert.equal(env.API_BASE, 'http://localhost:5070/v1');
  assert.equal(ctx.port.api, 5070);
  assert.equal(ctx.url.api, 'http://localhost:5070');
  assert.equal(renderTemplate('{resource.backend.url}', ctx), 'http://localhost:5070');
  assert.equal(renderTemplate('{resource.backend.port} {resource.web.port} [{resource.nope.url}]', ctx), '5070 6020 []');
  assert.deepEqual(ctx.resource.backend.ports, { api: 5070 });
  assert.deepEqual(ctx.resource.web.urls, { web: 'http://localhost:6020' });
  assert.equal(renderTemplate('{port.api}', ctx), '5070');
  assert.equal(envSig, envSignature({ backend: { key: 'base', slot: 7 } }));
});

test('buildInstanceEnv with no bindings matches buildLaneEnv env', () => {
  const m = instanceManifest();
  assert.deepEqual(buildInstanceEnv(m, { ownerSlot: 3 }, { HOME: '/h' }).env, buildLaneEnv(m, 3, { HOME: '/h' }).env);
});

test('buildInstanceEnv is identical to buildLaneEnv for manifests without resources', async () => {
  for (const file of ['fixtures/lane/minimal.lane.yaml', 'fixtures/stack-demo/legacy.lane.yaml']) {
    const m = await loadManifest(file);
    for (const slot of [0, 2]) {
      const a = buildInstanceEnv(m, { ownerSlot: slot }, { HOME: '/h', PLENUM_PORT_OLD: '1' });
      const b = buildLaneEnv(m, slot, { HOME: '/h', PLENUM_PORT_OLD: '1' });
      assert.deepEqual(a.env, b.env, file);
      assert.deepEqual(a.ctx, b.ctx, file);
      assert.deepEqual(a.ports, b.ports, file);
      assert.equal(a.offset, b.offset);
      assert.equal(JSON.stringify(a.env), JSON.stringify(b.env));
    }
  }
});

test('buildInstanceEnv: names exposed by a shared resource resolve to slot 0 unless bound', async () => {
  const m = await loadManifest('fixtures/stack-demo/resources.lane.yaml');
  const { env, ctx } = buildInstanceEnv(m, { ownerSlot: 2, bindings: { backend: { slot: 5 } } }, {});
  assert.equal(env.PLENUM_PORT_DB, '4600');
  assert.equal(env.PLENUM_PORT_API, '4651');
  assert.equal(env.PLENUM_PORT_WEB, '4622');
  assert.equal(renderTemplate('{resource.infra.port}|{resource.infra.url}', ctx), '4600|');
  const bound = buildInstanceEnv(m, { ownerSlot: 2, bindings: { infra: { slot: 3 } } }, {});
  assert.equal(bound.env.PLENUM_PORT_DB, '4630');
});

test('buildInstanceEnv: a name exposed by several resources (invalid) keeps the owner slot', () => {
  const m = normalizeManifestInput({
    version: 1,
    run: 'x',
    ports: { offset: 10, expose: { api: 5000 } },
    resources: { a: { run: 'a', expose: ['api'] }, b: { run: 'b', expose: ['api'] } },
  });
  assert.deepEqual(validateResources(m), ['resource "b": expose "api" is already exposed by resource "a"']);
  const { env } = buildInstanceEnv(m, { ownerSlot: 2, bindings: { a: { slot: 7 } } }, {});
  assert.equal(env.PLENUM_PORT_API, '5020');
});

test('buildInstanceEnv: a binding without a numeric slot counts as unbound', async () => {
  const m = await loadManifest('fixtures/stack-demo/resources.lane.yaml');
  const { env } = buildInstanceEnv(m, { ownerSlot: 2, bindings: { backend: { key: 'k' }, infra: { key: 'k', slot: 'x' } } }, {});
  assert.equal(env.PLENUM_PORT_API, '4621');
  assert.equal(env.PLENUM_PORT_DB, '4600');
});

test('buildInstanceEnv handles a null manifest and undefined bindings', async () => {
  const a = buildInstanceEnv(null, { ownerSlot: 1 }, { HOME: '/h' });
  const b = buildLaneEnv(null, 1, { HOME: '/h' });
  assert.deepEqual(a.env, b.env);
  assert.deepEqual(a.ctx, b.ctx);
  assert.equal(a.envSig, envSignature(undefined));
  const m = await loadManifest('fixtures/stack-demo/resources.lane.yaml');
  const r = buildInstanceEnv(m, { ownerSlot: 2 }, {});
  assert.equal(r.env.PLENUM_PORT_DB, '4600');
  assert.equal(r.env.PLENUM_PORT_API, '4621');
  assert.equal(r.ctx.resource.backend.url, 'http://localhost:4621');
  assert.equal(r.envSig, envSignature({}));
  assert.equal(typeof buildInstanceEnv(m).envSig, 'string');
});

test('envSignature is stable and changes with any binding slot or key', () => {
  const a = envSignature({ web: { key: 'l1', slot: 1 }, backend: { key: 'base', slot: 7 } });
  assert.equal(a, envSignature({ backend: { key: 'base', slot: 7 }, web: { key: 'l1', slot: 1 } }));
  assert.notEqual(a, envSignature({ web: { key: 'l1', slot: 1 }, backend: { key: 'base', slot: 8 } }));
  assert.notEqual(a, envSignature({ web: { key: 'l1', slot: 1 }, backend: { key: 'prot', slot: 7 } }));
  assert.equal(typeof envSignature(undefined), 'string');
  assert.equal(envSignature({ a: null, b: { key: 'k', slot: 1 } }), envSignature({ b: { key: 'k', slot: 1 } }));
  assert.notEqual(envSignature({ b: { slot: 0 } }), envSignature({ b: { key: '', slot: 0 } }));
  assert.notEqual(envSignature({ b: { key: 'k' } }), envSignature({ b: { key: 'k', slot: 0 } }));
});

test('stack-demo and lane fixture resource recipes validate clean', async () => {
  for (const f of ['fixtures/stack-demo/resources.lane.yaml', 'fixtures/lane/resources.lane.yaml']) {
    assert.deepEqual(validateResources(await loadManifest(f)), [], f);
  }
});

test('manifestReference lists resource templates', () => {
  const ref = manifestReference();
  assert.ok(ref.templates.includes('{resource.<name>.port}'));
  assert.ok(ref.templates.includes('{resource.<name>.url}'));
});

test('patchManifestYaml keeps comments when env.set has a number and the form sends it as a string', () => {
  const text = '# top comment\nversion: 1\nrun: node all.mjs\nenv:\n  set:\n    # db port\n    PORT_DB: 4600\nports:\n  offset: 10\n  expose: {}\n';
  const next = normalizeManifestInput({ version: 1, run: 'node all.mjs', env: { set: { PORT_DB: '4600' } }, ports: { offset: 10, expose: {} }, protected: 'shared' });
  const out = patchManifestYaml(text, next);
  assert.match(out, /^# top comment\n/);
  assert.match(out, /# db port\n {4}PORT_DB: 4600\n/);
  assert.match(out, /protected: shared/);
  assert.equal(normalizeManifestInput({ version: 1, run: 'x', env: { set: { A: 1, B: null } } }).env.set.A, '1');
});

test('env.from parses, dumps, and patches while preserving comments and formatting as list', () => {
  const raw = parseYaml('version: 1\nrun: npm dev\nenv:\n  from: [DATABASE_URL, STRIPE_KEY, DATABASE_URL]\n');
  const m = buildManifestFromRaw(raw);
  assert.deepEqual(m.env.from, ['DATABASE_URL', 'STRIPE_KEY']);

  const dumped = dumpManifest(m);
  assert.match(dumped, /env:\n {2}from:\n {4}- DATABASE_URL\n {4}- STRIPE_KEY\n/);
  assert.deepEqual(buildManifestFromRaw(parseYaml(dumped)), m);

  const existing = '# keep me\nversion: 1\nrun: npm dev\nenv:\n  # secret keys\n  from:\n    - DATABASE_URL\n  set:\n    FOO: bar\nports:\n  offset: 100\n  expose: {}\n';
  const next = normalizeManifestInput({
    version: 1,
    run: 'npm dev',
    env: { from: ['DATABASE_URL', 'DEMO_PASSWORD'], set: { FOO: 'bar' } },
    ports: { offset: 100, expose: {} },
  });
  const patched = patchManifestYaml(existing, next);
  assert.match(patched, /^# keep me\n/);
  assert.match(patched, /# secret keys\n {2}from:\n {4}- DATABASE_URL\n {4}- DEMO_PASSWORD\n/);
  assert.deepEqual(buildManifestFromRaw(parseYaml(patched)), next);
});

test('buildLaneEnv and buildInstanceEnv inject env.from secrets with correct precedence and ignore undeclared keys', () => {
  const m = buildManifestFromRaw(parseYaml([
    'version: 1',
    'run: node app.js',
    'env:',
    '  from:',
    '    - DATABASE_URL',
    '    - PLENUM_LANE',
    '    - OVERRIDE_ME',
    '  set:',
    '    OVERRIDE_ME: from-set',
    'ports:',
    '  offset: 100',
    '  expose:',
    '    web: 3000',
    '',
  ].join('\n')));

  const secrets = {
    DATABASE_URL: 'postgres://secret',
    PLENUM_LANE: 'hijacked-lane',
    OVERRIDE_ME: 'from-secret',
    UNDECLARED_SECRET: 'must-not-leak',
  };

  const { env } = buildLaneEnv(
    m,
    2,
    { HOME: '/h', DATABASE_URL: 'stale-base', UNDECLARED_SECRET: 'base-only' },
    { secrets },
  );
  assert.equal(env.DATABASE_URL, 'postgres://secret');
  assert.equal(env.PLENUM_LANE, '2'); // PLENUM_* beats env.from
  assert.equal(env.OVERRIDE_ME, 'from-set'); // env.set beats env.from
  assert.equal(env.UNDECLARED_SECRET, 'base-only'); // undeclared stored secret not injected

  const inst = buildInstanceEnv(m, { ownerSlot: 2, secrets }, { HOME: '/h' });
  assert.equal(inst.env.DATABASE_URL, 'postgres://secret');
  assert.equal('UNDECLARED_SECRET' in inst.env, false);

  assert.ok('env.from' in manifestReference().keys);
});

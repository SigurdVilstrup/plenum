import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { doctor, acceptManifest, appendEnvFromKey, renameEnvFromKey, legacyResourcesMigration, migrateResources } from './doctor.mjs';
import { loadManifest, validateResources } from './manifest.mjs';

function sh(args, cwd) {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
}

function fixtureRepo({
  scripts = { dev: 'vite --port 5173', start: 'node server.js --port 3000', test: 'node --test' },
  compose = true,
  makefile = true,
  apphost = true,
  envFile = '.env',
} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-doctor-'));
  sh(['init', '-b', 'main', root]);
  sh(['config', 'user.email', 't@e.com'], root);
  sh(['config', 'user.name', 'T'], root);
  sh(['config', 'commit.gpgsign', 'false'], root);

  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'fixture', scripts }, null, 2) + '\n',
  );
  if (compose) {
    fs.writeFileSync(
      path.join(root, 'docker-compose.yml'),
      'services:\n  db:\n    image: postgres\n    ports:\n      - "5432:5432"\n',
    );
  }
  if (makefile) fs.writeFileSync(path.join(root, 'Makefile'), 'run:\n\techo hi\n');
  if (apphost) {
    fs.mkdirSync(path.join(root, 'tools', 'aspire'), { recursive: true });
    fs.writeFileSync(path.join(root, 'tools', 'aspire', 'apphost.mts'), 'export {};\n');
  }
  fs.writeFileSync(path.join(root, 'README'), 'x\n');
  sh(['add', 'README', 'package.json'], root);
  if (compose) sh(['add', 'docker-compose.yml'], root);
  if (makefile) sh(['add', 'Makefile'], root);
  if (apphost) sh(['add', 'tools'], root);
  sh(['commit', '-m', 'init'], root);

  if (envFile) fs.writeFileSync(path.join(root, envFile), 'SECRET=1\n');
  return root;
}

test('doctor proposes run/test from package.json and lists stack files', async () => {
  const root = fixtureRepo();
  try {
    const { findings, proposedYaml, proposed, canAccept } = await doctor(root);
    assert.equal(canAccept, true);
    assert.ok(findings.some((f) => /package\.json/i.test(f) && /dev/i.test(f)));
    assert.ok(findings.some((f) => /docker-compose/i.test(f)));
    assert.ok(findings.some((f) => /Makefile/i.test(f)));
    assert.ok(findings.some((f) => /apphost\.mts/i.test(f)));
    assert.ok(findings.some((f) => /\.env/i.test(f)));
    assert.equal(proposed.run, 'npm run dev');
    assert.equal(proposed.test, 'npm test');
    assert.deepEqual(proposed.env.copy, ['.env']);
    assert.equal(proposed.ports.offset, 100);
    assert.equal(proposed.ports.expose.web.port, 5173);
    assert.equal(proposed.ports.expose.web.kind, 'frontend');
    assert.equal(proposed.ports.expose.api, undefined);
    const m = await loadManifest(
      (() => {
        const p = path.join(root, '.plenum', 'probe.yaml');
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, proposedYaml);
        return p;
      })(),
    );
    assert.equal(m.version, 1);
    assert.equal(m.run, 'npm run dev');
    assert.equal(m.ports.expose.web.port, 5173);
    assert.equal(m.ports.expose.web.kind, 'frontend');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('doctor prefers run/test ports; falls back to other scripts.* when empty', async () => {
  const root = fixtureRepo({
    scripts: { dev: 'vite', start: 'node server.js --port 3000', test: 'node --test' },
    compose: false,
    makefile: false,
    apphost: false,
  });
  try {
    const { findings, proposed } = await doctor(root);
    // run body has no --port; start does → fallback expose
    assert.equal(proposed.ports.expose.web.port, 3000);
    assert.ok(findings.some((f) => /other scripts/i.test(f)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('doctor exposes ports from nested scripts and open hits (compose-style)', async () => {
  const root = fixtureRepo({
    scripts: {
      dev: 'concurrently "npm:fe:a" "npm:api:a"',
      'fe:a': 'vite --port 5100',
      'api:a': 'node api.js --port 6100',
      test: 'node --test',
    },
    compose: true,
    makefile: false,
    apphost: false,
  });
  try {
    fs.writeFileSync(path.join(root, 'web.ts'), 'fetch("http://localhost:5100");\n');
    const { proposed, findings, agentPrompt, hits } = await doctor(root);
    assert.equal(proposed.ports.expose.web.port, 5100);
    assert.equal(proposed.ports.expose.api.port, 6100);
    assert.equal(proposed.ports.expose.api.kind, 'backend');
    assert.ok(findings.some((f) => /other scripts|obvious ports/i.test(f)));
    assert.ok(findings.some((f) => /docker-compose/i.test(f)));
    assert.ok(hits.length >= 1);
    assert.match(agentPrompt, /Aspire and\/or compose|docker-compose/i);
    assert.match(agentPrompt, /multi-frontend|Superset|shared DBs/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('doctor canAccept false when no run script', async () => {
  const root = fixtureRepo({
    scripts: { lint: 'eslint .' },
    compose: false,
    makefile: false,
    apphost: false,
    envFile: null,
  });
  try {
    const { proposed, canAccept, findings } = await doctor(root);
    assert.equal(proposed.run, undefined);
    assert.equal(canAccept, false);
    assert.ok(findings.some((f) => /no run command yet/i.test(f)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('doctor proposes make run when Makefile has run: and no package script', async () => {
  const root = fixtureRepo({
    scripts: { lint: 'eslint .' },
    compose: false,
    makefile: true,
    apphost: false,
    envFile: null,
  });
  try {
    const { proposed, canAccept, findings } = await doctor(root);
    assert.equal(proposed.run, 'make run');
    assert.equal(canAccept, true);
    assert.ok(findings.some((f) => /Makefile run/i.test(f)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('doctor explains aspire apphost without inventing a run command', async () => {
  const root = fixtureRepo({
    scripts: { lint: 'eslint .' },
    compose: false,
    makefile: false,
    apphost: true,
    envFile: null,
  });
  try {
    const { proposed, canAccept, findings } = await doctor(root);
    assert.equal(proposed.run, undefined);
    assert.equal(canAccept, false);
    assert.ok(findings.some((f) => /apphost\.mts/i.test(f) && /add a run:/i.test(f)));
    assert.ok(findings.some((f) => /resources:/.test(f) && /multi-app/i.test(f)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('doctor agentPrompt lists hits and dual-use wiring rules', async () => {
  const root = fixtureRepo({
    scripts: { dev: 'vite --port 5173', test: 'node --test' },
    compose: false,
    makefile: false,
    apphost: false,
  });
  try {
    fs.writeFileSync(
      path.join(root, 'app.js'),
      'const url = "http://localhost:5173";\n',
    );
    const { agentPrompt, hits, canAccept } = await doctor(root);
    assert.equal(canAccept, true);
    assert.ok(typeof agentPrompt === 'string' && agentPrompt.length > 80);
    assert.match(agentPrompt, /without Plenum/);
    assert.match(agentPrompt, /env\.set/);
    assert.ok(hits.some((h) => h.path === 'app.js'));
    assert.match(agentPrompt, /app\.js:\d+/);
    assert.match(agentPrompt, /localhost:5173/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('doctor writes nothing; acceptManifest writes .plenum/lane.yaml and updates .gitignore', async () => {
  const root = fixtureRepo({ compose: false, makefile: false, apphost: false });
  try {
    const before = fs.readdirSync(root);
    const { proposedYaml, findings, agentPrompt } = await doctor(root);
    assert.ok(!fs.existsSync(path.join(root, '.plenum')));
    assert.deepEqual(fs.readdirSync(root).sort(), before.sort());
    assert.ok(findings.some((f) => /missing from \.gitignore.*\.plenum\/prepared.*\.plenum\/applied-migrations/.test(f)));
    assert.match(agentPrompt, /Missing from `\.gitignore`.*\.plenum\/prepared/);

    const dest = await acceptManifest(root, proposedYaml);
    assert.equal(dest, path.join(root, '.plenum', 'lane.yaml'));
    const m = await loadManifest(dest);
    assert.equal(m.version, 1);
    assert.equal(m.run, 'npm run dev');
    const gi = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
    assert.equal(gi, '.plenum/prepared\n.plenum/applied-migrations\n');

    const after = await doctor(root);
    assert.ok(!after.findings.some((f) => /missing from \.gitignore/.test(f)));
    assert.doesNotMatch(after.agentPrompt, /Missing from `\.gitignore`/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('acceptManifest rejects missing run and invalid yaml', async () => {
  const root = fixtureRepo({ compose: false, makefile: false, apphost: false, envFile: null });
  try {
    await assert.rejects(() => acceptManifest(root, null), /yaml/i);
    await assert.rejects(() => acceptManifest(root, ''), /yaml/i);
    await assert.rejects(
      () => acceptManifest(root, 'version: 1\nsetup: npm install\n'),
      /run/i,
    );
    await assert.rejects(
      () => acceptManifest(root, 'version: 2\nrun: echo hi\n'),
      /invalid|unsupported|version/i,
    );
    assert.ok(!fs.existsSync(path.join(root, '.plenum', 'lane.yaml')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('dumpManifest quotes env.copy paths that need it', async () => {
  // Windows paths cannot contain `:`.
  if (process.platform === 'win32') return;
  const root = fixtureRepo({
    scripts: { start: 'node server.js --port 3000' },
    compose: false,
    makefile: false,
    apphost: false,
    envFile: null,
  });
  try {
    fs.mkdirSync(path.join(root, 'tools', 'with:colon'), { recursive: true });
    fs.writeFileSync(path.join(root, 'tools', 'with:colon', '.env'), 'X=1\n');
    const { proposedYaml, proposed } = await doctor(root);
    assert.ok(proposed.env.copy.some((p) => p.includes('with:colon')));
    assert.match(proposedYaml, /- "tools\/with:colon\/\.env"/);
    const m = await loadManifest(
      (() => {
        const p = path.join(root, 'probe.yaml');
        fs.writeFileSync(p, proposedYaml);
        return p;
      })(),
    );
    assert.ok(m.env.copy.includes('tools/with:colon/.env'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const OK_YAML = 'version: 1\nrun: echo hi\n';
const EXISTS_MSG = /already has lane setup/;
const SYMLINK_MSG = /must not be a symlink/;

function bareRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-create-only-'));
}

test('acceptManifest createOnly writes when no lane.yaml exists', async () => {
  const root = bareRoot();
  try {
    const dest = await acceptManifest(root, OK_YAML, { createOnly: true });
    assert.equal(fs.readFileSync(dest, 'utf8'), OK_YAML);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('acceptManifest createOnly refuses to replace an existing lane.yaml', async () => {
  const root = bareRoot();
  try {
    fs.mkdirSync(path.join(root, '.plenum'));
    const dest = path.join(root, '.plenum', 'lane.yaml');
    fs.writeFileSync(dest, 'version: 1\nrun: original\n');
    await assert.rejects(() => acceptManifest(root, OK_YAML, { createOnly: true }), EXISTS_MSG);
    assert.equal(fs.readFileSync(dest, 'utf8'), 'version: 1\nrun: original\n');
    assert.ok(!fs.existsSync(path.join(root, '.gitignore')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('acceptManifest createOnly refuses a symlinked .plenum', async () => {
  const root = bareRoot();
  const outside = bareRoot();
  try {
    fs.symlinkSync(outside, path.join(root, '.plenum'));
    await assert.rejects(() => acceptManifest(root, OK_YAML, { createOnly: true }), SYMLINK_MSG);
    assert.deepEqual(fs.readdirSync(outside), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('acceptManifest createOnly refuses a dangling lane.yaml symlink', async () => {
  const root = bareRoot();
  const outside = bareRoot();
  try {
    const target = path.join(outside, 'target.yaml');
    fs.mkdirSync(path.join(root, '.plenum'));
    fs.symlinkSync(target, path.join(root, '.plenum', 'lane.yaml'));
    await assert.rejects(() => acceptManifest(root, OK_YAML, { createOnly: true }), SYMLINK_MSG);
    assert.ok(!fs.existsSync(target));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('acceptManifest without createOnly still replaces an existing lane.yaml', async () => {
  const root = bareRoot();
  try {
    fs.mkdirSync(path.join(root, '.plenum'));
    const dest = path.join(root, '.plenum', 'lane.yaml');
    fs.writeFileSync(dest, 'version: 1\nrun: original\n');
    await acceptManifest(root, OK_YAML);
    assert.equal(fs.readFileSync(dest, 'utf8'), OK_YAML);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('doctor only proposes VITE_API_URL when Vite is detected', async () => {
  const nonVite = fixtureRepo({
    scripts: { dev: 'node web.js --port 3000 & node api.js --port 4000', test: 'node --test' },
    compose: false,
    makefile: false,
    apphost: false,
    envFile: null,
  });
  const vite = fixtureRepo({
    scripts: { dev: 'concurrently "vite --port 5173" "node api.js --port 4000"', test: 'node --test' },
    compose: false,
    makefile: false,
    apphost: false,
    envFile: null,
  });
  try {
    const resNonVite = await doctor(nonVite);
    assert.equal(resNonVite.proposed.ports.expose.api.port, 4000);
    assert.equal(resNonVite.proposed.env.set.VITE_API_URL, undefined);
    assert.ok(!resNonVite.agentPrompt.includes('VITE_API_URL'));

    const resVite = await doctor(vite);
    assert.equal(resVite.proposed.ports.expose.api.port, 4000);
    assert.equal(resVite.proposed.env.set.VITE_API_URL, 'http://localhost:{port.api}');
    assert.ok(resVite.agentPrompt.includes('VITE_API_URL'));
  } finally {
    fs.rmSync(nonVite, { recursive: true, force: true });
    fs.rmSync(vite, { recursive: true, force: true });
  }
});

test('acceptManifest appends only missing .gitignore entries and stays idempotent', async () => {
  const root = bareRoot();
  try {
    fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules/\n.plenum/prepared');
    await acceptManifest(root, OK_YAML);
    assert.equal(
      fs.readFileSync(path.join(root, '.gitignore'), 'utf8'),
      'node_modules/\n.plenum/prepared\n.plenum/applied-migrations\n',
    );
    await acceptManifest(root, OK_YAML);
    assert.equal(
      fs.readFileSync(path.join(root, '.gitignore'), 'utf8'),
      'node_modules/\n.plenum/prepared\n.plenum/applied-migrations\n',
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

import { writeManifest } from './doctor.mjs';

test('doctor detects Nx start target, static frontends, origins, and diff against existing manifest', async () => {
  const root = fixtureRepo({
    scripts: { lint: 'eslint .' },
    compose: false,
    makefile: false,
    apphost: false,
    envFile: null,
  });
  try {
    fs.writeFileSync(path.join(root, 'nx.json'), '{}\n');
    fs.writeFileSync(path.join(root, 'angular.json'), '{}\n');
    fs.mkdirSync(path.join(root, 'apps', 'api'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'apps', 'api', 'project.json'),
      JSON.stringify({ name: 'api', targets: { start: { executor: 'nx:run-commands' }, test: {} } }),
    );
    fs.writeFileSync(path.join(root, 'cors.ts'), 'const opts = { allowedOrigins: ["http://localhost:4200"] };\n');
    fs.mkdirSync(path.join(root, '.plenum'), { recursive: true });
    fs.writeFileSync(path.join(root, '.plenum', 'lane.yaml'), 'version: 1\nrun: npm start\nports:\n  offset: 100\n  expose:\n    web:\n      port: 3000\n');

    const res = await doctor(root);
    assert.equal(res.proposed.run, 'npx nx run api:start');
    assert.ok(res.frontends.includes('angular'));
    assert.ok(res.findings.some((f) => /resources:/.test(f) && /multi-app/i.test(f)));
    assert.ok(res.origins.some((o) => o.path === 'cors.ts'));
    assert.ok(res.diff && res.diff.summary.length > 0);
    assert.match(res.agentPrompt, /Static bundle frontends/);
    assert.match(res.agentPrompt, /Origin allowlists/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('writeManifest preserves comments on existing lane.yaml', async () => {
  const root = bareRoot();
  try {
    fs.mkdirSync(path.join(root, '.plenum'), { recursive: true });
    const file = path.join(root, '.plenum', 'lane.yaml');
    fs.writeFileSync(
      file,
      '# Keep this comment\nversion: 1\nrun: npm start # inline note\nports:\n  offset: 100\n  expose:\n    web:\n      port: 5001\n',
    );
    await writeManifest(root, {
      run: 'pnpm dev',
      ports: { offset: 100, expose: { web: { port: 5001, kind: 'frontend' } } },
    });
    const text = fs.readFileSync(file, 'utf8');
    assert.match(text, /# Keep this comment/);
    assert.match(text, /# inline note/);
    assert.match(text, /run: "pnpm dev" # inline note/);
    assert.match(text, /kind: frontend/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('doctor warns when .gitignore ignores .plenum/lane.yaml and accepts .plenum/* negation', async () => {
  const root = fixtureRepo({ compose: false, makefile: false, apphost: false, envFile: null });
  try {
    fs.writeFileSync(path.join(root, '.gitignore'), '.plenum/\n!.plenum/lane.yaml\n');
    const bad = await doctor(root);
    assert.ok(bad.findings.some((f) => /\.gitignore ignores \.plenum\/lane\.yaml/.test(f)));
    assert.match(bad.agentPrompt, /`\.gitignore` currently ignores `\.plenum\/lane\.yaml`/);

    fs.writeFileSync(path.join(root, '.gitignore'), '.plenum/*\n!.plenum/lane.yaml\n');
    const good = await doctor(root);
    assert.ok(!good.findings.some((f) => /\.gitignore ignores \.plenum\/lane\.yaml/.test(f)));
    assert.ok(!good.findings.some((f) => /missing from \.gitignore/.test(f)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('acceptManifest refuses a symlinked .gitignore', async () => {
  const root = bareRoot();
  const outside = bareRoot();
  try {
    const target = path.join(outside, 'outside-ignore');
    fs.writeFileSync(target, 'keep\n');
    fs.symlinkSync(target, path.join(root, '.gitignore'));
    await assert.rejects(() => acceptManifest(root, OK_YAML), SYMLINK_MSG);
    assert.equal(fs.readFileSync(target, 'utf8'), 'keep\n');
    assert.ok(!fs.existsSync(path.join(root, '.plenum', 'lane.yaml')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('doctor warns (without making the recipe invalid) when a resource ready check points outside its own ports', async () => {
  const root = fixtureRepo({ compose: false, makefile: false, apphost: false });
  try {
    fs.mkdirSync(path.join(root, '.plenum'));
    fs.writeFileSync(path.join(root, '.plenum', 'lane.yaml'), [
      'version: 1', 'run: npm run dev', 'ports:', '  offset: 10', '  expose:', '    db: 4600', '    api: 4601', '    web: 4602',
      'resources:',
      '  infra:', '    run: node db.js', '    shared: true', '    ready: ["http://127.0.0.1:{port.db}/"]', '    expose: [db]',
      '  backend:', '    run: node api.js', '    needs: [infra]', '    ready: ["http://127.0.0.1:{port.web}/health"]', '    expose: [api]',
      '  web:', '    run: node web.js', '    needs: [backend]', '    ready: [3000]', '    expose: [web]',
      '  worker:', '    run: node w.js', '    ready: ["curl -sf http://localhost:8080/ok"]', '    expose: []',
      '',
    ].join('\n'));
    const { findings } = await doctor(root);
    const warn = findings.filter((f) => f.startsWith('warning: resource'));
    assert.deepEqual(warn, [
      'warning: resource "backend": ready checks {port.web}, which is not one of its own expose ports. If something already answers there, Plenum uses it instead of starting backend. Point ready at backend\'s own ports.',
      'warning: resource "web": ready checks the fixed port 3000. If something already answers there (another lane\'s web), Plenum uses it instead of starting this one. Use {port.<name>} with one of web\'s expose ports.',
      'warning: resource "worker": ready checks the fixed port 8080. If something already answers there (another lane\'s worker), Plenum uses it instead of starting this one. Use {port.<name>} with one of worker\'s expose ports.',
    ]);
    // Shared resources are never checked, and the recipe stays valid.
    assert.equal(findings.some((f) => /resource "infra"/.test(f)), false);
    const { validateResources } = await import('./manifest.mjs');
    assert.deepEqual(validateResources(await loadManifest(path.join(root, '.plenum', 'lane.yaml'))), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('doctor reports missing env.from secret names only and never reads .env contents or exposes values', async () => {
  const { setDefaultKeyProviderForTests, set: setSecret } = await import('./secrets.mjs');
  let masterKey = Buffer.alloc(32, 3);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-doc-secrets-'));
  const prevHome = process.env.HOME;
  process.env.HOME = home;
  setDefaultKeyProviderForTests({
    async readMasterKey() { return masterKey; },
    async createMasterKey(k) { masterKey = Buffer.from(k); return { created: true }; },
  });

  const root = fixtureRepo({ compose: false, makefile: false, apphost: false });
  try {
    fs.writeFileSync(path.join(root, '.env'), 'SECRET_FROM_DOTENV=do-not-propose-or-read\n');
    fs.mkdirSync(path.join(root, '.plenum'));
    fs.writeFileSync(path.join(root, '.plenum', 'lane.yaml'), [
      'version: 1',
      'run: npm run dev',
      'env:',
      '  from:',
      '    - DB_PASS',
      '    - STRIPE_KEY',
      'ports:',
      '  offset: 100',
      '  expose: {}',
      '',
    ].join('\n'));
    await setSecret(root, 'DB_PASS', 'super-secret-value');

    const res = await doctor(root);
    assert.deepEqual(res.missingSecrets, ['STRIPE_KEY']);
    assert.ok(res.findings.some((f) => f.includes('STRIPE_KEY') && !f.includes('DB_PASS')));
    assert.match(res.agentPrompt, /Settings → Secrets/);
    assert.match(res.agentPrompt, /STRIPE_KEY/);
    const serialized = JSON.stringify(res);
    assert.equal(serialized.includes('super-secret-value'), false);
    assert.equal(serialized.includes('SECRET_FROM_DOTENV'), false);
    assert.equal(serialized.includes('do-not-propose-or-read'), false);
  } finally {
    setDefaultKeyProviderForTests(null);
    process.env.HOME = prevHome;
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('appendEnvFromKey appends names only, is idempotent, and refuses missing or invalid keys', async () => {
  const root = fixtureRepo({ compose: false, makefile: false, apphost: false });
  try {
    await assert.rejects(() => appendEnvFromKey(root, 'DEMO_PASSWORD'), /No \.plenum\/lane\.yaml/);

    fs.mkdirSync(path.join(root, '.plenum'));
    const yaml = [
      '# keep me',
      'version: 1',
      'run: npm run dev',
      'env:',
      '  # secret keys',
      '  from:',
      '    - DATABASE_URL',
      'ports:',
      '  offset: 100',
      '  expose: {}',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(root, '.plenum', 'lane.yaml'), yaml);

    await assert.rejects(() => appendEnvFromKey(root, '1BAD'), /Invalid secret key/);

    const first = await appendEnvFromKey(root, 'DEMO_PASSWORD');
    assert.equal(first.appended, true);
    assert.deepEqual(first.from, ['DATABASE_URL', 'DEMO_PASSWORD']);
    const text = fs.readFileSync(path.join(root, '.plenum', 'lane.yaml'), 'utf8');
    assert.match(text, /^# keep me\n/);
    assert.match(text, /# secret keys\n {2}from:\n {4}- DATABASE_URL\n {4}- DEMO_PASSWORD\n/);
    assert.equal(text.includes('secret-value'), false);

    const again = await appendEnvFromKey(root, 'DEMO_PASSWORD');
    assert.equal(again.appended, false);
    assert.deepEqual(again.from, ['DATABASE_URL', 'DEMO_PASSWORD']);
    assert.deepEqual((await loadManifest(path.join(root, '.plenum', 'lane.yaml'))).env.from, ['DATABASE_URL', 'DEMO_PASSWORD']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('renameEnvFromKey swaps the name in place and no-ops without a recipe or listing', async () => {
  const root = fixtureRepo({ compose: false, makefile: false, apphost: false });
  try {
    assert.deepEqual(await renameEnvFromKey(root, 'A', 'B'), { renamed: false });
    fs.mkdirSync(path.join(root, '.plenum'));
    fs.writeFileSync(path.join(root, '.plenum', 'lane.yaml'), 'version: 1\nrun: npm run dev\nenv:\n  from:\n    - A\n    - OLD\n    - C\n');
    assert.deepEqual(await renameEnvFromKey(root, 'MISSING', 'X'), { renamed: false });
    const res = await renameEnvFromKey(root, 'OLD', 'NEW');
    assert.equal(res.renamed, true);
    assert.deepEqual((await loadManifest(path.join(root, '.plenum', 'lane.yaml'))).env.from, ['A', 'NEW', 'C']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('appendEnvFromKey refuses unreadable lane.yaml', async () => {
  const root = fixtureRepo({ compose: false, makefile: false, apphost: false });
  try {
    fs.mkdirSync(path.join(root, '.plenum'));
    fs.writeFileSync(path.join(root, '.plenum', 'lane.yaml'), 'version: 2\nrun: npm run dev\n');
    await assert.rejects(() => appendEnvFromKey(root, 'OK_KEY'), /Can’t parse lane\.yaml/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('legacy shared + run migrates to infra → apps resources', async () => {
  assert.equal(legacyResourcesMigration(null), null);
  assert.equal(legacyResourcesMigration({ version: 1, run: 'x' }), null);
  assert.equal(legacyResourcesMigration({ version: 1, shared: 'db', run: 'x', resources: { a: { run: 'a' } } }), null);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-migrate-'));
  fs.mkdirSync(path.join(root, '.plenum'));
  const file = path.join(root, '.plenum', 'lane.yaml');
  fs.writeFileSync(file, [
    '# keep me',
    'version: 1',
    'shared:',
    '  run: docker compose up db --port {port.db}',
    '  ready: [ "{port.db}" ]',
    '  env:',
    '    PGUSER: dev',
    '    API_URL: from-shared',
    'run: aspire run --port {port.web}',
    'ready: [ "{port.web}" ]',
    'env:',
    '  set:',
    '    API_URL: http://localhost:{port.web}',
    'ports:',
    '  offset: 100',
    '  expose:',
    '    web: 5173',
    '    db: 5432',
    '',
  ].join('\n'));
  try {
    const res = await doctor(root);
    assert.ok(res.migration);
    assert.ok(res.findings.some((f) => /plenum doctor --migrate/.test(f)));

    await migrateResources(root);
    const text = fs.readFileSync(file, 'utf8');
    assert.match(text, /# keep me/);
    const m = await loadManifest(file);
    assert.equal(m.shared, undefined);
    assert.equal(m.run, 'aspire run --port {port.web}');
    assert.deepEqual(m.resources.infra, {
      run: 'docker compose up db --port {port.db}', ready: ['{port.db}'], expose: ['db'], shared: true, icon: 'plugs-connected',
    });
    assert.deepEqual(m.resources.apps, {
      run: 'aspire run --port {port.web}', ready: ['{port.web}'], needs: ['infra'], expose: ['web'], icon: 'browser',
    });
    assert.deepEqual(m.env.set, { API_URL: 'http://localhost:{port.web}', PGUSER: 'dev' });
    assert.deepEqual(validateResources(m), []);
    await assert.rejects(migrateResources(root), /Nothing to migrate/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('doctor detects setup features and lets an explicit list win', async () => {
  const root = fixtureRepo({ apphost: false, makefile: false });
  try {
    let res = await doctor(root);
    assert.deepEqual(res.detectedFeatures, ['ports', 'shared', 'secrets']);
    assert.deepEqual(res.features, res.detectedFeatures);
    assert.match(res.agentPrompt, /## Secrets & env/);

    fs.mkdirSync(path.join(root, 'prisma', 'migrations'), { recursive: true });
    res = await doctor(root, { features: ['ports'] });
    assert.deepEqual(res.detectedFeatures, ['ports', 'shared', 'secrets', 'data']);
    assert.deepEqual(res.features, ['ports']);
    assert.doesNotMatch(res.agentPrompt, /## Secrets & env/);
    assert.match(res.agentPrompt, /Left out: shared, resources, secrets, data, origins/);

    await assert.rejects(doctor(root, { features: 'ports,nope' }), /Unknown setup feature "nope"/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('doctor detects only ports on a bare repo', async () => {
  const root = fixtureRepo({ compose: false, makefile: false, apphost: false, envFile: null });
  try {
    const res = await doctor(root);
    assert.deepEqual(res.detectedFeatures, ['ports']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('doctor treats an empty features string as unset', async () => {
  const root = fixtureRepo({ apphost: false, makefile: false });
  try {
    const res = await doctor(root, { features: ' ' });
    assert.deepEqual(res.features, res.detectedFeatures);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

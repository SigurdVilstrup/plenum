// Isolated HOME: registries, logs and baselines go to a temp dir, never the real ~/.plenum/run.
import '../electron/test-home.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, USAGE, resourceLine, printHuman as printHumanForTest } from './plenum.mjs';
import * as supervisor from '../electron/lane/supervisor.mjs';

const CLI = fileURLToPath(new URL('./plenum.mjs', import.meta.url));
const MAN = fileURLToPath(new URL('../man/plenum.1', import.meta.url));

test('man page lists every USAGE command and flag', () => {
  const man = fs.readFileSync(MAN, 'utf8');
  const commands = [...USAGE.matchAll(/^\s+plenum (\S+)/gm)].map((m) => m[1]);
  assert.ok(commands.length >= 7, `expected commands in USAGE, got ${commands.join(',')}`);
  for (const cmd of commands) assert.ok(man.includes(cmd), `man page missing command: ${cmd}`);
  for (const flag of ['--json', '--force', '--wait', '--with', '--help', '-h']) {
    // roff escapes dashes as \-
    const needle = flag.replace(/-/g, '\\-');
    assert.ok(man.includes(needle) || man.includes(flag), `man page missing flag: ${flag}`);
  }
});

test('parseArgs extracts command, rest, --json, --force, and --wait', () => {
  assert.deepEqual(parseArgs(['node', 'plenum', 'doctor']), {
    cmd: 'doctor', rest: [], json: false, force: false, wait: false,
  });
  assert.deepEqual(parseArgs(['node', 'plenum', '--json', 'status', '/tmp/r']), {
    cmd: 'status', rest: ['/tmp/r'], json: true, force: false, wait: false,
  });
  assert.deepEqual(parseArgs(['node', 'plenum', 'up', '2', '--json', '--wait']), {
    cmd: 'up', rest: ['2'], json: true, force: false, wait: true,
  });
  assert.deepEqual(parseArgs(['node', 'plenum', 'up', '2', '--force']), {
    cmd: 'up', rest: ['2'], json: false, force: true, wait: false,
  });
  assert.deepEqual(parseArgs(['node', 'plenum', 'create', 'feat-x']), {
    cmd: 'create', rest: ['feat-x'], json: false, force: false, wait: false,
  });
});

function sh(args, cwd) {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Regression: piped stdio must not keep the CLI event loop alive after `up`. */
test('plenum up exits within 3s while run child stays alive', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-cli-up-'));
  const wt = path.join(os.tmpdir(), `ovl-cli-up-wt-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  try {
    sh(['init', '-b', 'main', root]);
    sh(['config', 'user.email', 't@e.com'], root);
    sh(['config', 'user.name', 'T'], root);
    sh(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'README'), 'x\n');
    sh(['add', 'README'], root);
    sh(['commit', '-m', 'init'], root);
    sh(['worktree', 'add', '-b', 'feat/one', wt], root);
    fs.mkdirSync(path.join(root, '.plenum'));
    fs.writeFileSync(
      path.join(root, '.plenum', 'lane.yaml'),
      'version: 1\nrun: node -e "setInterval(()=>{}, 1000)"\ntest: node -e "process.exit(0)"\nports:\n  offset: 100\n  expose:\n    web:\n      port: 5001\n',
    );

    const started = Date.now();
    const result = spawnSync(process.execPath, [CLI, 'up', '1', '--json', root], {
      encoding: 'utf8',
      timeout: 3000,
    });
    assert.equal(result.error, undefined, result.stderr || String(result.error));
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.ok(Date.now() - started < 3000);
    const out = JSON.parse(result.stdout);
    assert.ok(out.pid);
    assert.equal(out.running, true);
    assert.ok(alive(out.pid));

    const down = spawnSync(process.execPath, [CLI, 'down', '1', '--json', root], {
      encoding: 'utf8',
      timeout: 8000,
    });
    assert.equal(down.status, 0, down.stderr || down.stdout);
    assert.equal(alive(out.pid), false);
  } finally {
    try { await supervisor.down(root, 1); } catch { /* */ }
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('registry file roundtrip: up writes, getProc reads, down clears', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-reg-'));
  const wt = path.join(os.tmpdir(), `ovl-reg-wt-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  try {
    sh(['init', '-b', 'main', root]);
    sh(['config', 'user.email', 't@e.com'], root);
    sh(['config', 'user.name', 'T'], root);
    sh(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'README'), 'x\n');
    sh(['add', 'README'], root);
    sh(['commit', '-m', 'init'], root);
    sh(['worktree', 'add', '-b', 'feat/one', wt], root);
    fs.mkdirSync(path.join(root, '.plenum'));
    fs.writeFileSync(
      path.join(root, '.plenum', 'lane.yaml'),
      'version: 1\nrun: node -e "setInterval(()=>{}, 1000)"\ntest: node -e "process.exit(0)"\nports:\n  offset: 100\n  expose:\n    web:\n      port: 5001\n',
    );

    const status = await supervisor.up(root, 1);
    const regPath = supervisor.registryPathFor(root);
    assert.ok(fs.existsSync(regPath));
    const raw = JSON.parse(fs.readFileSync(regPath, 'utf8'));
    const wtKey = fs.realpathSync.native(wt);
    assert.equal(raw.lanes[wtKey].pid, status.pid);
    assert.ok(raw.lanes[wtKey].startedAt);
    assert.equal(raw.lanes[wtKey].urls.web, 'http://localhost:5101');
    assert.equal(raw.slots[wtKey], 1);
    assert.equal(supervisor.getProc(root, 1)?.pid, status.pid);

    const abs = fs.realpathSync(root);
    const hash = crypto.createHash('sha256').update(abs).digest('hex').slice(0, 16);
    assert.ok(regPath.endsWith(`${hash}.json`));

    await supervisor.down(root, 1);
    const after = JSON.parse(fs.readFileSync(regPath, 'utf8'));
    assert.equal(after.lanes[wtKey], undefined);
    assert.equal(after.slots[wtKey], 1);
    assert.equal(alive(status.pid), false);
    assert.equal(supervisor.getProc(root, 1)?.running ?? false, false);
  } finally {
    try { await supervisor.down(root, 1); } catch { /* */ }
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

/** The launcher sets ELECTRON_RUN_AS_NODE; lane commands must not inherit it. */
test('plenum test does not pass ELECTRON_RUN_AS_NODE to the lane command', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-cli-env-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-cli-env-home-'));
  const wt = path.join(os.tmpdir(), `ovl-cli-env-wt-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  try {
    sh(['init', '-b', 'main', root]);
    sh(['config', 'user.email', 't@e.com'], root);
    sh(['config', 'user.name', 'T'], root);
    sh(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'README'), 'x\n');
    sh(['add', 'README'], root);
    sh(['commit', '-m', 'init'], root);
    sh(['worktree', 'add', '-b', 'feat/one', wt], root);
    fs.mkdirSync(path.join(root, '.plenum'));
    fs.writeFileSync(
      path.join(root, '.plenum', 'lane.yaml'),
      'version: 1\nrun: node -e "setInterval(()=>{}, 1000)"\ntest: node -e "process.exit(process.env.ELECTRON_RUN_AS_NODE ? 1 : 0)"\nports:\n  offset: 100\n  expose:\n    web:\n      port: 5001\n',
    );

    const result = spawnSync(process.execPath, [CLI, 'test', '1', '--json', root], {
      encoding: 'utf8',
      timeout: 10000,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', HOME: home, PLENUM_HOME: home },
    });
    assert.equal(result.error, undefined, result.stderr || String(result.error));
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const out = JSON.parse(result.stdout);
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.code, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('plenum ports --write is idempotent and plenum origins prints slot URLs', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-cli-ports-'));
  try {
    sh(['init', '-b', 'main', root]);
    sh(['config', 'user.email', 't@e.com'], root);
    sh(['config', 'user.name', 'T'], root);
    sh(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'README'), 'x\n');
    sh(['add', 'README'], root);
    sh(['commit', '-m', 'init'], root);
    fs.mkdirSync(path.join(root, '.plenum'), { recursive: true });
    fs.writeFileSync(
      path.join(root, '.plenum', 'lane.yaml'),
      [
        'version: 1',
        'run: node -e "setInterval(()=>{}, 1000)"',
        'ports:',
        '  offset: 100',
        '  slots: 3',
        '  expose:',
        '    web:',
        '      port: 5001',
        '      kind: frontend',
        '    otlp:',
        '      port: 21377',
        '      link: false',
        '',
      ].join('\n'),
    );
    const outFile = path.join(root, 'src', 'dev-ports.js');
    const first = spawnSync(
      process.execPath,
      [CLI, 'ports', '0', '--write', outFile, '--format', 'js', '--var', 'appPorts', '--json', root],
      { encoding: 'utf8', timeout: 5000 },
    );
    assert.equal(first.status, 0, first.stderr);
    const firstJson = JSON.parse(first.stdout);
    assert.equal(firstJson.writeResult.written, true);
    assert.match(fs.readFileSync(outFile, 'utf8'), /^window\.appPorts = /);

    const second = spawnSync(
      process.execPath,
      [CLI, 'ports', '0', '--write', outFile, '--format', 'js', '--var', 'appPorts', '--json', root],
      { encoding: 'utf8', timeout: 5000 },
    );
    assert.equal(second.status, 0, second.stderr);
    assert.equal(JSON.parse(second.stdout).writeResult.written, false);

    const origins = spawnSync(
      process.execPath,
      [CLI, 'origins', '--format', 'entra', '--json', root],
      { encoding: 'utf8', timeout: 5000 },
    );
    assert.equal(origins.status, 0, origins.stderr);
    const originsJson = JSON.parse(origins.stdout);
    assert.deepEqual(originsJson.urls, ['http://localhost:5001', 'http://localhost:5101', 'http://localhost:5201']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('plenum verify verifies two parallel lanes and catches unexposed fixed ports', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-cli-verify-'));
  const wt = path.join(os.tmpdir(), `ovl-cli-verify-wt-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const basePort = 43000 + Math.floor(Math.random() * 1000);
  const roguePort = basePort + 55;
  try {
    sh(['init', '-b', 'main', root]);
    sh(['config', 'user.email', 't@e.com'], root);
    sh(['config', 'user.name', 'T'], root);
    sh(['config', 'commit.gpgsign', 'false'], root);
    const srvFile = path.join(root, 'srv.mjs');
    fs.writeFileSync(
      srvFile,
      [
        "import http from 'node:http';",
        'const port = Number(process.env.PLENUM_PORT_WEB);',
        'const s = http.createServer((_req, res) => res.end("ok"));',
        's.listen(port, "127.0.0.1");',
        'if (process.env.OPEN_ROGUE === "1" && process.env.PLENUM_LANE === "1") {',
        `  http.createServer((_req, res) => res.end("rogue")).listen(${roguePort}, "127.0.0.1");`,
        '}',
        '',
      ].join('\n'),
    );
    sh(['add', 'srv.mjs'], root);
    sh(['commit', '-m', 'init'], root);
    sh(['worktree', 'add', '-b', 'feat/one', wt], root);
    fs.mkdirSync(path.join(root, '.plenum'), { recursive: true });
    fs.writeFileSync(
      path.join(root, '.plenum', 'lane.yaml'),
      [
        'version: 1',
        `run: node ${JSON.stringify(srvFile)}`,
        'ready: ["{port.web}"]',
        'ports:',
        '  offset: 100',
        '  expose:',
        '    web:',
        `      port: ${basePort}`,
        '      kind: frontend',
        '',
      ].join('\n'),
    );

    const okRes = spawnSync(
      process.execPath,
      [CLI, 'verify', '--lanes', '0,1', '--timeout', '15', '--json', root],
      { encoding: 'utf8', timeout: 20000 },
    );
    assert.equal(okRes.status, 0, okRes.stderr || okRes.stdout);
    const okOut = JSON.parse(okRes.stdout);
    assert.equal(okOut.ok, true);
    assert.equal(okOut.lanes.length, 2);
    assert.equal(supervisor.getProc(root, 0), null);
    assert.equal(supervisor.getProc(root, 1), null);

    // Now test rogue unexposed fixed-port detection.
    const badRes = spawnSync(
      process.execPath,
      [CLI, 'verify', '--lanes', '0,1', '--timeout', '15', '--json', root],
      { encoding: 'utf8', timeout: 20000, env: { ...process.env, OPEN_ROGUE: '1' } },
    );
    assert.equal(badRes.status, 1, badRes.stdout);
    const badOut = JSON.parse(badRes.stdout);
    assert.equal(badOut.ok, false);
    if (badOut.lanes[1]?.lsofSupported) {
      assert.ok(badOut.lanes[1].listeningNotExposed.includes(roguePort));
    }
  } finally {
    try { await supervisor.down(root, 0); } catch { /* */ }
    try { await supervisor.down(root, 1); } catch { /* */ }
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('plenum origins --format json outputs JSON and plenum ports -1 rejects negative index', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-cli-fmt-'));
  try {
    sh(['init', '-b', 'main', root]);
    sh(['config', 'user.email', 't@e.com'], root);
    sh(['config', 'user.name', 'T'], root);
    sh(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'README'), 'x\n');
    sh(['add', 'README'], root);
    sh(['commit', '-m', 'init'], root);
    fs.mkdirSync(path.join(root, '.plenum'), { recursive: true });
    fs.writeFileSync(
      path.join(root, '.plenum', 'lane.yaml'),
      'version: 1\nrun: node -e "1"\nports:\n  offset: 100\n  slots: 2\n  expose:\n    web:\n      port: 5001\n',
    );
    const originsJson = spawnSync(process.execPath, [CLI, 'origins', '--format', 'json', root], { encoding: 'utf8', timeout: 5000 });
    assert.equal(originsJson.status, 0, originsJson.stderr);
    const parsed = JSON.parse(originsJson.stdout);
    assert.deepEqual(parsed.urls, ['http://localhost:5001', 'http://localhost:5101']);

    const negPort = spawnSync(process.execPath, [CLI, 'ports', '-1', root], { encoding: 'utf8', timeout: 5000 });
    assert.notEqual(negPort.status, 0);
    assert.match(negPort.stderr, /invalid lane index: -1/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('parseArgs collects --with names from a comma list, repeats, and --with=', () => {
  assert.deepEqual(parseArgs(['node', 'plenum', 'up', '2', '--with', 'web,backend']), {
    cmd: 'up', rest: ['2'], json: false, force: false, wait: false, with: ['web', 'backend'],
  });
  assert.deepEqual(parseArgs(['node', 'plenum', 'up', '2', '--with', 'web', '--with=backend, , api ']).with, ['web', 'backend', 'api']);
  assert.deepEqual(parseArgs(['node', 'plenum', 'up', '2', '--with', 'suggested']).with, ['suggested']);
  assert.throws(() => parseArgs(['node', 'plenum', 'up', '2', '--with']), /--with requires a value/);
  assert.throws(() => parseArgs(['node', 'plenum', 'up', '2', '--with', '--wait']), /--with requires a value/);
  assert.throws(() => parseArgs(['node', 'plenum', 'up', '2', '--with', ' , ']), /--with needs at least one resource name/);
  assert.throws(() => parseArgs(['node', 'plenum', 'up', '2', '--with=']), /--with needs at least one resource name/);
});

test('USAGE documents up --with', () => {
  assert.match(USAGE, /plenum up <lane> \[--with a,b\]/);
  assert.match(USAGE, /--with\s+comma-separated resource names/);
});

test('resourceLine reads "web own · backend from baseline" and is empty without resources', () => {
  assert.equal(resourceLine(undefined), null);
  assert.equal(resourceLine([]), null);
  assert.equal(resourceLine([
    { name: 'infra', source: 'shared', state: 'ready' },
    { name: 'backend', source: 'baseline', state: 'ready' },
    { name: 'web', source: 'own', state: 'starting' },
    { name: 'api', source: 'protected', state: 'ready' },
  ]), 'infra shared · backend from baseline · web own · api from protected');
});

/** Repo with one lane worktree; `manifest` is the .plenum/lane.yaml text. */
function repoWithLane(manifest) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-cli-with-'));
  const wt = path.join(os.tmpdir(), `ovl-cli-with-wt-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  sh(['init', '-b', 'main', root]);
  sh(['config', 'user.email', 't@e.com'], root);
  sh(['config', 'user.name', 'T'], root);
  sh(['config', 'commit.gpgsign', 'false'], root);
  fs.writeFileSync(path.join(root, 'README'), 'x\n');
  sh(['add', 'README'], root);
  sh(['commit', '-m', 'init'], root);
  sh(['worktree', 'add', '-b', 'feat/one', wt], root);
  fs.mkdirSync(path.join(root, '.plenum'));
  fs.writeFileSync(path.join(root, '.plenum', 'lane.yaml'), manifest);
  return {
    root,
    wt,
    rm() {
      fs.rmSync(supervisor.registryPathFor(root), { force: true });
      fs.rmSync(supervisor.baselineTreeDir(root), { recursive: true, force: true });
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(wt, { recursive: true, force: true });
    },
  };
}

const RES_MANIFEST = [
  'version: 1', 'run: node -e "1"', 'ports:', '  offset: 10', '  expose:', '    api: 4801', '    web: 4802',
  'resources:', '  backend:', '    run: node -e "setInterval(()=>{},1000)"', '    expose: [api]',
  '  web:', '    run: node -e "setInterval(()=>{},1000)"', '    needs: [backend]', '    expose: [web]', '',
].join('\n');

test('plenum up --with suggested owns the resources the lane changed, and status names a stale saved set', async () => {
  const base = 26000 + Math.floor(Math.random() * 8000);
  const r = repoWithLane([
    'version: 1', 'run: node -e "1"', 'ports:', '  offset: 10', '  expose:', `    api: ${base}`, `    web: ${base + 1}`,
    'resources:',
    '  backend:', '    run: node -e "setInterval(()=>{},1000)"', '    expose: [api]',
    '  web:', '    run: node -e "setInterval(()=>{},1000)"', '    needs: [backend]', '    expose: [web]', '',
  ].join('\n'));
  try {
    fs.mkdirSync(path.join(r.wt, 'web'), { recursive: true });
    fs.writeFileSync(path.join(r.wt, 'web', 'page.txt'), 'hi\n');
    const up = spawnSync(process.execPath, [CLI, 'up', '1', '--with', 'suggested', '--wait', r.root], { encoding: 'utf8', timeout: 20000 });
    assert.equal(up.status, 0, up.stderr || up.stdout);
    assert.deepEqual(supervisor.getSelection(r.root, fs.realpathSync(r.wt)), ['web']);
    fs.mkdirSync(path.join(r.wt, 'backend'), { recursive: true });
    fs.writeFileSync(path.join(r.wt, 'backend', 'api.txt'), 'more\n');
    const status = spawnSync(process.execPath, [CLI, 'status', r.root], { encoding: 'utf8', timeout: 8000 });
    assert.equal(status.status, 0, status.stderr);
    assert.match(status.stdout, /suggested /);
    const again = spawnSync(process.execPath, [CLI, 'up', '1', '--with', 'suggested', '--wait', r.root], { encoding: 'utf8', timeout: 20000 });
    assert.equal(again.status, 0, again.stderr || again.stdout);
    assert.deepEqual([...supervisor.getSelection(r.root, fs.realpathSync(r.wt))].sort(), ['backend', 'web']);
  } finally {
    await supervisor.down(r.root, 1).catch(() => {});
    for (const k of Object.keys(supervisor.getInstances(r.root))) await supervisor.stopInstance(r.root, k).catch(() => {});
    r.rm();
  }
});

test('plenum up --with rejects an unknown resource and lists the valid ones, starting nothing', () => {
  const r = repoWithLane(RES_MANIFEST);
  try {
    const res = spawnSync(process.execPath, [CLI, 'up', '1', '--with', 'web,nope', r.root], { encoding: 'utf8', timeout: 8000 });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /unknown resource "nope" \(known: backend, web\)/);
    assert.equal(supervisor.getProc(r.root, 1)?.running ?? false, false);
  } finally {
    r.rm();
  }
});

test('plenum up --with on a recipe without resources or with invalid resources fails instead of ignoring it', () => {
  const r = repoWithLane('version: 1\nrun: node -e "setInterval(()=>{},1000)"\nports:\n  offset: 10\n  expose:\n    web: 4802\n');
  try {
    const res = spawnSync(process.execPath, [CLI, 'up', '1', '--with', 'web', r.root], { encoding: 'utf8', timeout: 8000 });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /declares no resources/);
    assert.equal(supervisor.getProc(r.root, 1)?.running ?? false, false);
  } finally {
    r.rm();
  }
  const invalid = repoWithLane([
    'version: 1', 'run: node -e "setInterval(()=>{},1000)"', 'resources:',
    '  a:', '    run: node -e "1"', '    needs: [b]',
    '  b:', '    run: node -e "1"', '    needs: [a]', '',
  ].join('\n'));
  try {
    const res = spawnSync(process.execPath, [CLI, 'up', '1', '--with', 'a', invalid.root], { encoding: 'utf8', timeout: 8000 });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /resources in \.plenum\/lane\.yaml are invalid/);
    assert.equal(supervisor.getProc(invalid.root, 1)?.running ?? false, false);
  } finally {
    invalid.rm();
  }
});

test('plenum status prints the same lines for a recipe without resources', () => {
  const r = repoWithLane('version: 1\nrun: node -e "1"\nports:\n  offset: 10\n  expose:\n    web: 4802\n');
  try {
    const res = spawnSync(process.execPath, [CLI, 'status', r.root], { encoding: 'utf8', timeout: 8000 });
    assert.equal(res.status, 0, res.stderr);
    const lines = res.stdout.trimEnd().split('\n');
    assert.equal(lines.length, 3, res.stdout); // header + two lanes, nothing extra
    assert.doesNotMatch(res.stdout, / own| from |shared/);
  } finally {
    r.rm();
  }
});

test('plenum down 0 while a lane uses Protected\'s backend exits 2, names the lane, and leaves Protected running', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-cli-down0-'));
  const wt = `${root}-wt`;
  const base = 24000 + Math.floor(Math.random() * 12000);
  try {
    sh(['init', '-b', 'main', root]);
    sh(['config', 'user.email', 't@e.com'], root);
    sh(['config', 'user.name', 'T'], root);
    sh(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'README'), 'x\n');
    sh(['add', 'README'], root);
    sh(['commit', '-m', 'init'], root);
    sh(['worktree', 'add', '-b', 'feat/one', wt], root);
    fs.mkdirSync(path.join(root, '.plenum'));
    fs.writeFileSync(path.join(root, '.plenum', 'lane.yaml'), [
      'version: 1', 'run: node -e "1"', 'protected: shared', 'ports:', '  offset: 10', '  expose:', `    api: ${base}`, `    web: ${base + 1}`,
      'resources:',
      '  backend:', '    run: node -e "setInterval(()=>{},1000)"', '    expose: [api]',
      '  web:', '    run: node -e "setInterval(()=>{},1000)"', '    needs: [backend]', '    expose: [web]', '',
    ].join('\n'));
    await supervisor.up(root, 0, { wait: true });
    await supervisor.up(root, 1, { resources: ['web'], wait: true });

    const human = spawnSync(process.execPath, [CLI, 'down', '0', root], { encoding: 'utf8', timeout: 8000 });
    assert.equal(human.status, 2, human.stderr || human.stdout);
    assert.equal(human.stdout, '');
    assert.match(human.stderr, /^Can't stop Protected while feat\/one use its backend\. Stop it from the Plenum board, which moves those lanes to a shared backend first, or stop the lanes with `plenum down <lane>`\./);

    const json = spawnSync(process.execPath, [CLI, 'down', '0', '--json', root], { encoding: 'utf8', timeout: 8000 });
    assert.equal(json.status, 2, json.stderr || json.stdout);
    const out = JSON.parse(json.stdout);
    assert.equal(out.needsConfirm, true);
    assert.deepEqual(out.lanes, ['feat/one']);
    assert.equal(supervisor.getProc(root, 0)?.running, true);
  } finally {
    await supervisor.down(root, 1).catch(() => {});
    await supervisor.down(root, 0, { confirm: true }).catch(() => {});
    for (const k of Object.keys(supervisor.getInstances(root))) await supervisor.stopInstance(root, k).catch(() => {});
    fs.rmSync(supervisor.registryPathFor(root), { force: true });
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('--with is only for up: any other command rejects it', async () => {
  const { main } = await import('./plenum.mjs');
  for (const cmd of ['down', 'status', 'test', 'doctor']) {
    await assert.rejects(main(['node', 'plenum', cmd, '1', '--with', 'web']), (err) => {
      assert.equal(err.exitCode, 2);
      assert.equal(err.message, `--with only works with plenum up (got plenum ${cmd})`);
      return true;
    });
  }
});

test('plenum up prints every warning line, indented, and still exits 0', () => {
  const lines = [];
  const log = console.log;
  console.log = (l) => lines.push(l);
  try {
    printHumanForTest('up', { laneIndex: 1, portSlot: 2, pid: 9, running: true, state: 'ready', warnings: [{ code: 'switch-failed', message: "Couldn't switch to its own backend. Still using the shared backend.\nboom\nline 2" }] });
  } finally {
    console.log = log;
  }
  assert.deepEqual(lines.slice(1), ["  warning: Couldn't switch to its own backend. Still using the shared backend.", '    boom', '    line 2']);
});

test('parseArgs keeps everything after -- as the exec command, flags included', () => {
  const p = parseArgs(['node', 'plenum', 'exec', '1', '--json', '--', 'curl', '-u', '"$A:$B"', '--force']);
  assert.equal(p.cmd, 'exec');
  assert.deepEqual(p.rest, ['1']);
  assert.equal(p.json, true);
  assert.equal(p.force, false);
  assert.equal(p.command, 'curl -u "$A:$B" --force');
  assert.equal(parseArgs(['node', 'plenum', 'status']).command, undefined);
});

test('parseArgs reads --features for doctor', () => {
  assert.equal(parseArgs(['node', 'plenum', 'doctor', '--features', 'secrets,shared', '.']).features, 'secrets,shared');
  assert.equal(parseArgs(['node', 'plenum', 'doctor', '--features=data']).features, 'data');
});

test('plenum create --type names the branch from the branch pattern', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-cli-create-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-cli-home-'));
  try {
    sh(['init', '-b', 'main', root]);
    sh(['config', 'user.email', 't@e.com'], root);
    sh(['config', 'user.name', 'T'], root);
    sh(['config', 'commit.gpgsign', 'false'], root);
    fs.writeFileSync(path.join(root, 'README'), 'x\n');
    sh(['add', 'README'], root);
    sh(['commit', '-m', 'init'], root);
    fs.mkdirSync(path.join(home, '.plenum', 'team'), { recursive: true });
    fs.writeFileSync(path.join(home, '.plenum', 'team', 'agent-conventions.json'), JSON.stringify({ branchPattern: '<type>/<topic>', branchTypes: 'feat, fix' }));
    const run = (...a) => spawnSync(process.execPath, [CLI, 'create', ...a, root], { encoding: 'utf8', env: { ...process.env, HOME: home }, timeout: 20000 });
    const bad = run('one', '--type', 'chore');
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /Use one of: feat, fix/);
    const ok = run('two', '--type', 'fix');
    assert.equal(ok.status, 0, ok.stderr || ok.stdout);
    assert.match(execFileSync('git', ['branch', '--list', 'fix/two'], { cwd: root }).toString(), /fix\/two/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

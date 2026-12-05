import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, USAGE } from './plenum.mjs';
import * as supervisor from '../electron/lane/supervisor.mjs';

const CLI = fileURLToPath(new URL('./plenum.mjs', import.meta.url));
const MAN = fileURLToPath(new URL('../man/plenum.1', import.meta.url));

test('man page lists every USAGE command and flag', () => {
  const man = fs.readFileSync(MAN, 'utf8');
  const commands = [...USAGE.matchAll(/^\s+plenum (\S+)/gm)].map((m) => m[1]);
  assert.ok(commands.length >= 7, `expected commands in USAGE, got ${commands.join(',')}`);
  for (const cmd of commands) assert.ok(man.includes(cmd), `man page missing command: ${cmd}`);
  for (const flag of ['--json', '--force', '--wait', '--help', '-h']) {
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

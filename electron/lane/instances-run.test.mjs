import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { buildInstanceEnv, loadManifest } from './manifest.mjs';
import { isPortFree } from './probes.mjs';
import * as supervisor from './supervisor.mjs';

const SUPERVISOR_URL = new URL('./supervisor.mjs', import.meta.url).href;

function sh(args, cwd) {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Tiny fake service: listens on PLENUM_PORT_<argv[2]> after DELAY ms; optional pid file, child, env dump.
const SERVER = `
import net from 'node:net';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
const port = Number(process.env['PLENUM_PORT_' + (process.argv[2] || 'WEB')]);
if (process.env.PIDFILE) fs.appendFileSync(process.env.PIDFILE, process.pid + '\\n');
if (process.env.KIDFILE) {
  const k = spawn(process.execPath, ['-e', 'setInterval(()=>{}, 1000)'], { stdio: 'ignore' });
  fs.writeFileSync(process.env.KIDFILE, String(k.pid));
}
if (process.env.ENVOUT) fs.writeFileSync(process.env.ENVOUT, JSON.stringify(process.env));
console.log('hello-from-service');
setTimeout(() => net.createServer().listen(port), Number(process.env.DELAY || 0));
`;

async function fixture() {
  const base = 21000 + Math.floor(Math.random() * 18000);
  const root = supervisor.canonicalPath(fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-irun-')));
  const wt = path.join(os.tmpdir(), `ovl-irun-wt-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  sh(['init', '-b', 'main', root]);
  sh(['config', 'user.email', 't@e.com'], root);
  sh(['config', 'user.name', 'T'], root);
  sh(['config', 'commit.gpgsign', 'false'], root);
  fs.writeFileSync(path.join(root, 'README'), 'x\n');
  sh(['add', 'README'], root);
  sh(['commit', '-m', 'init'], root);
  sh(['worktree', 'add', '-b', 'feat/one', wt], root);
  fs.writeFileSync(path.join(root, 'server.mjs'), SERVER);
  fs.mkdirSync(path.join(root, '.plenum'));
  fs.writeFileSync(
    path.join(root, '.plenum', 'lane.yaml'),
    [
      'version: 1',
      'run: node -e "setInterval(()=>{}, 1000)"',
      'ports:',
      '  offset: 100',
      '  expose:',
      `    web: ${base}`,
      `    admin: ${base + 1}`,
      `    other: ${base + 2}`,
      `    db: ${base + 3}`,
      'resources:',
      '  web:',
      '    run: node server.mjs WEB',
      '    expose: [web, admin]',
      '  infra:',
      '    run: node server.mjs DB',
      '    expose: [db]',
      '    shared: true',
      '',
    ].join('\n'),
  );
  const manifest = await loadManifest(path.join(root, '.plenum', 'lane.yaml'));
  return { root, wt: supervisor.canonicalPath(wt), base, manifest };
}

async function cleanup(f) {
  for (const key of Object.keys(supervisor.getInstances(f.root))) {
    const row = supervisor.getInstances(f.root)[key];
    if (row?.pid && alive(row.pid)) {
      try { process.kill(-row.pid, 'SIGKILL'); } catch { /* gone */ }
      try { process.kill(row.pid, 'SIGKILL'); } catch { /* gone */ }
    }
  }
  try { await supervisor.down(f.root, 1); } catch { /* not running */ }
  fs.rmSync(supervisor.registryPathFor(f.root), { force: true });
  fs.rmSync(f.root, { recursive: true, force: true });
  fs.rmSync(f.wt, { recursive: true, force: true });
}

function webSpec(f, { env = {}, ...extra } = {}) {
  const built = buildInstanceEnv(f.manifest, { ownerSlot: 0, bindings: {} }, process.env);
  return {
    key: supervisor.instanceKey(f.root, 'web'),
    resource: 'web',
    owner: f.root,
    cwd: f.root,
    slot: 0,
    command: 'node server.mjs WEB',
    readyEntries: [String(f.base)],
    env: { ...built.env, ...env },
    envSig: built.envSig,
    startedBy: 'plenum',
    shared: false,
    ...extra,
  };
}

async function until(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(50);
  }
  throw new Error('timed out');
}

test('startInstance: starting -> ready, row carries envSig/ports, per-instance log', async () => {
  const f = await fixture();
  try {
    const spec = webSpec(f, { env: { DELAY: '600' } });
    const first = await supervisor.startInstance(f.root, spec);
    assert.equal(first.state, 'starting');
    assert.equal(first.resource, 'web');
    assert.equal(first.startedBy, 'plenum');
    assert.equal(first.external, false);
    const row = supervisor.getInstances(f.root)[spec.key];
    assert.equal(row.envSig, spec.envSig);
    assert.deepEqual(row.ports, { web: f.base, admin: f.base + 1 });
    assert.equal(row.slot, 0);
    const ready = await until(async () => {
      const s = await supervisor.instanceStatus(f.root, spec.key);
      return s?.state === 'ready' ? s : null;
    });
    assert.equal(ready.running, true);
    assert.equal(ready.ready, true);

    const log = supervisor.logPathFor(f.root, spec.key);
    assert.notEqual(log, supervisor.logPathFor(f.root, f.root));
    assert.notEqual(log, supervisor.logPathFor(f.root, 'shared'));
    const logs = supervisor.readLogs(f.root, spec.key);
    assert.ok(logs.lines.some((l) => l.includes('hello-from-service')), logs.lines.join('\n'));
    assert.equal(logs.running, true);
    assert.equal(supervisor.clearLogs(f.root, spec.key).lines.length, 0);
  } finally {
    await cleanup(f);
  }
});

test('startInstance: command exiting 1 -> failed with log tail and pid cleared', async () => {
  const f = await fixture();
  try {
    const spec = webSpec(f, { command: 'node -e "console.error(\'boom-xyz\'); process.exit(1)"' });
    const s = await supervisor.startInstance(f.root, spec, { wait: true });
    assert.equal(s.state, 'failed');
    assert.match(s.error, /boom-xyz/);
    const row = supervisor.getInstances(f.root)[spec.key];
    assert.equal(row.pid, null);
    assert.equal(row.state, 'failed');
  } finally {
    await cleanup(f);
  }
});

test('startInstance: never ready -> failed and the started tree is stopped', async () => {
  const f = await fixture();
  try {
    const spec = webSpec(f, { command: 'node -e "setInterval(()=>{}, 1000)"' });
    const first = await supervisor.startInstance(f.root, spec, { timeoutMs: 800 });
    const s = await supervisor.startInstance(f.root, spec, { wait: true });
    assert.equal(s.state, 'failed');
    assert.match(s.error, /timed out/);
    assert.equal(alive(first.pid), false);
    assert.equal(supervisor.getInstances(f.root)[spec.key].pid, null);
  } finally {
    await cleanup(f);
  }
});

test('startInstance adopts an already-answering service as external; stop forgets it; a dead external is dropped', async () => {
  const f = await fixture();
  const srv = net.createServer();
  await new Promise((r) => srv.listen(f.base, r));
  const pidfile = path.join(f.root, 'pids');
  try {
    const spec = webSpec(f, { env: { PIDFILE: pidfile } });
    const s = await supervisor.startInstance(f.root, spec);
    assert.equal(s.external, true);
    assert.equal(s.state, 'ready');
    assert.equal(fs.existsSync(pidfile), false, 'nothing spawned');
    const row = supervisor.getInstances(f.root)[spec.key];
    assert.equal(row.external, true);
    assert.equal(row.envSig, spec.envSig);
    assert.equal(row.pid ?? null, null);

    const stopped = await supervisor.stopInstance(f.root, spec.key);
    assert.deepEqual(stopped, { removed: true, external: true });
    assert.equal(supervisor.getInstances(f.root)[spec.key], undefined);
    assert.equal(await isPortFree(f.base), false, 'external service untouched');

    await supervisor.startInstance(f.root, spec);
    assert.equal(supervisor.getInstances(f.root)[spec.key].external, true);
    await new Promise((r) => srv.close(r));
    assert.equal(await supervisor.instanceStatus(f.root, spec.key), null);
    assert.equal(supervisor.getInstances(f.root)[spec.key], undefined);
  } finally {
    srv.close();
    await cleanup(f);
  }
});

test('stopInstance kills the whole tree, frees the port and runs the stop command', async () => {
  const f = await fixture();
  const kidfile = path.join(f.root, 'kid');
  const stopped = path.join(f.root, 'stopped');
  try {
    const spec = webSpec(f, {
      env: { KIDFILE: kidfile },
      stop: `node -e "require('fs').writeFileSync('stopped', '1')"`,
    });
    const s = await supervisor.startInstance(f.root, spec, { wait: true });
    assert.equal(s.state, 'ready');
    const kid = Number(fs.readFileSync(kidfile, 'utf8'));
    assert.ok(alive(kid));
    await supervisor.stopInstance(f.root, spec.key);
    assert.equal(alive(s.pid), false);
    assert.equal(alive(kid), false, 'grandchild killed');
    assert.equal(await isPortFree(f.base), true);
    assert.equal(supervisor.getInstances(f.root)[spec.key], undefined);
    assert.equal(fs.existsSync(stopped), true, 'stop command ran');
  } finally {
    await cleanup(f);
  }
});

test('stopInstance refuses a user-started instance', async () => {
  const f = await fixture();
  try {
    const spec = webSpec(f, { startedBy: 'user' });
    const s = await supervisor.startInstance(f.root, spec, { wait: true });
    assert.equal(s.state, 'ready');
    assert.deepEqual(await supervisor.stopInstance(f.root, spec.key), { refused: 'user-started' });
    assert.ok(alive(s.pid));
    assert.ok(supervisor.getInstances(f.root)[spec.key]);
  } finally {
    await cleanup(f);
  }
});

test('concurrent startInstance for one key (same process and another process) spawns one service', async () => {
  const f = await fixture();
  const pidfile = path.join(f.root, 'pids');
  try {
    const spec = webSpec(f, { env: { PIDFILE: pidfile, DELAY: '300' } });
    const script = `import(${JSON.stringify(SUPERVISOR_URL)}).then((s) => s.startInstance(${JSON.stringify(f.root)}, ${JSON.stringify(spec)})).then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });`;
    const other = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'inherit' });
    const otherDone = new Promise((r) => other.on('exit', r));
    const [a, b] = await Promise.all([
      supervisor.startInstance(f.root, spec),
      supervisor.startInstance(f.root, spec),
    ]);
    assert.equal(await otherDone, 0);
    assert.equal(a.pid, b.pid);
    await until(async () => (await supervisor.instanceStatus(f.root, spec.key))?.state === 'ready');
    await sleep(300);
    const pids = fs.readFileSync(pidfile, 'utf8').trim().split('\n');
    assert.equal(pids.length, 1, `spawned ${pids.length}`);
  } finally {
    await cleanup(f);
  }
});

test('ports: only the instance own exposed ports must be free', async () => {
  const f = await fixture();
  const busyOther = net.createServer();
  await new Promise((r) => busyOther.listen(f.base + 2, r)); // not exposed by web: ignored
  try {
    const s = await supervisor.startInstance(f.root, webSpec(f), { wait: true });
    assert.equal(s.state, 'ready');
    await supervisor.stopInstance(f.root, s.key);

    const busyAdmin = net.createServer();
    await new Promise((r) => busyAdmin.listen(f.base + 1, r)); // exposed by web, not its ready probe
    try {
      await assert.rejects(supervisor.startInstance(f.root, webSpec(f)), (e) => e.code === 'PORT_IN_USE');
      assert.equal(supervisor.getInstances(f.root)[s.key], undefined);
    } finally {
      busyAdmin.close();
    }
  } finally {
    busyOther.close();
    await cleanup(f);
  }
});

test('shared instances run in the clean env, not the caller env', async () => {
  const f = await fixture();
  const envout = path.join(f.root, 'env.json');
  const prev = { ENVOUT: process.env.ENVOUT, PLENUM_LANE: process.env.PLENUM_LANE };
  process.env.ENVOUT = envout;
  process.env.PLENUM_LANE = '7';
  try {
    const built = buildInstanceEnv(f.manifest, { ownerSlot: 3, bindings: {} }, process.env);
    const spec = {
      key: supervisor.instanceKey(f.root, 'infra'), resource: 'infra', owner: f.root, cwd: f.root, slot: 0,
      command: 'node server.mjs DB', readyEntries: [String(f.base + 3)],
      env: { ...built.env, LEAK: '1' }, envSig: 'sig-infra', startedBy: 'plenum', shared: true,
    };
    const s = await supervisor.startInstance(f.root, spec, { wait: true });
    assert.equal(s.state, 'ready');
    const env = JSON.parse(fs.readFileSync(envout, 'utf8'));
    assert.equal(env.LEAK, undefined);
    assert.equal(env.PLENUM_LANE, '0');
    assert.equal(env.PLENUM_PORT_DB, String(f.base + 3));
    assert.equal(supervisor.getInstances(f.root)[spec.key].envSig, 'sig-infra');
  } finally {
    for (const [k, v] of Object.entries(prev)) { if (v == null) delete process.env[k]; else process.env[k] = v; }
    await cleanup(f);
  }
});

test('down of an unrelated lane leaves instances running', async () => {
  const f = await fixture();
  try {
    const s = await supervisor.startInstance(f.root, webSpec(f), { wait: true });
    const lane = await supervisor.up(f.root, 1);
    assert.ok(lane.pid);
    await supervisor.down(f.root, 1);
    assert.ok(alive(s.pid));
    assert.equal((await supervisor.instanceStatus(f.root, s.key)).state, 'ready');
  } finally {
    await cleanup(f);
  }
});

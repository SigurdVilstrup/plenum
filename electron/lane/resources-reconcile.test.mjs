// Reconciler: live selection and Protected-mode changes start, repoint and stop instances in order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { alive, cleanup, fixture, get, recipe, reg, sleep, spawnedPids, supervisor, until } from './resources-fixture.mjs';

const { isPortFree } = await import('./probes.mjs');
const SUPERVISOR_URL = new URL('./supervisor.mjs', import.meta.url).href;

const key = (owner, r) => supervisor.instanceKey(owner, r);
const rowOf = (f, k) => supervisor.getInstances(f.root)[k];
const ops = (res) => res.steps.map((s) => [s.op, s.key, s.state]);
const manifestFile = (f) => path.join(f.root, '.plenum', 'lane.yaml');
const setProtected = (f, on) => {
  const text = fs.readFileSync(manifestFile(f), 'utf8').replace(/\nprotected: shared\n/, '\n');
  fs.writeFileSync(manifestFile(f), on ? `${text}protected: shared\n` : text);
};

/** Every reconcile state the supervisor reports while `fn` runs (snapshots of the registry field). */
async function watchReconcile(f, fn) {
  const seen = [];
  supervisor.setStatusListener((_root, reason) => {
    if (reason === 'reconcile') seen.push(JSON.parse(JSON.stringify(supervisor.getReconcileState(f.root))));
  });
  try {
    return { result: await fn(), seen };
  } finally {
    supervisor.setStatusListener(null);
  }
}

test('expand A web → backend+web: own backend starts first, web restarts onto it, baseline left; narrow back repoints and stops own backend', async () => {
  const f = await fixture();
  try {
    const a = await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    assert.equal(a.state, 'ready', a.error);
    const bslot = reg(f).slots[supervisor.baselineOwner(f.root)];
    const baseKey = key(supervisor.baselineOwner(f.root), 'backend');
    const basePid = rowOf(f, baseKey).pid;
    const oldWeb = await get(f.port('web', a.portSlot));
    assert.equal(oldWeb.env.API, String(f.port('api', bslot)));

    // A's own backend is slow to listen: the old binding must keep serving until it is ready.
    fs.writeFileSync(path.join(f.lanes.a, 'delay-API'), '600');
    const during = [];
    let changing = true;
    const poll = (async () => {
      while (changing) {
        const st = supervisor.getReconcileState(f.root);
        const run = st?.steps.find((s) => s.state === 'running');
        try { during.push({ step: run && `${run.op} ${run.resource}`, api: (await get(f.port('web', a.portSlot))).env.API }); } catch { during.push({ step: run && `${run.op} ${run.resource}`, down: true }); }
        await sleep(40);
      }
    })();
    const { result, seen } = await watchReconcile(f, () => supervisor.setLaneResources(f.root, f.lanes.a, ['backend', 'web']));
    changing = false;
    await poll;
    assert.deepEqual(result, ['backend', 'web']);
    const last = seen.filter(Boolean).at(-1);
    assert.deepEqual(last.steps.map((s) => [s.op, s.key, s.state]), [
      ['start', key(f.lanes.a, 'backend'), 'done'],
      ['restart', key(f.lanes.a, 'web'), 'done'],
    ], JSON.stringify(seen));
    assert.equal(last.reason, 'selection');
    assert.equal(last.lockedBy, process.pid);
    assert.match(last.steps[0].message, /^Starting backend for feat\/a/);
    assert.match(last.steps[1].message, /^Restarting web on feat\/a to use the new backend/);
    assert.equal(seen[0].steps.every((s) => s.state === 'pending'), true, 'the step list is written before work begins');
    assert.equal(seen.at(-1), null, 'cleared when done');
    assert.equal(reg(f).reconcile, undefined, 'registry field gone');

    const starting = during.filter((d) => d.step === 'start backend');
    assert.ok(starting.length >= 3, JSON.stringify(during));
    // Successful polls must still show the baseline API. A single `down` at the
    // start→restart boundary is a poll race under CI load, not a flip to the new binding.
    const startingUp = starting.filter((d) => !d.down);
    assert.ok(startingUp.length >= 2, `web stayed reachable during start: ${JSON.stringify(during)}`);
    assert.ok(startingUp.every((d) => d.api === String(f.port('api', bslot))), `old binding serves while the new backend starts: ${JSON.stringify(during)}`);
    assert.ok(starting.every((d) => d.api !== String(f.port('api', a.portSlot))), `never flipped to the new backend mid-start: ${JSON.stringify(during)}`);
    const newWeb = await get(f.port('web', a.portSlot));
    assert.notEqual(newWeb.pid, oldWeb.pid, 'web restarted');
    assert.equal(newWeb.env.API, String(f.port('api', a.portSlot)), 'web now uses A\'s own backend');
    assert.equal(rowOf(f, key(f.lanes.a, 'web')).startedBy, 'user');
    assert.equal(rowOf(f, key(f.lanes.a, 'backend')).startedBy, 'user');
    assert.equal(rowOf(f, baseKey)?.pid, basePid, 'baseline left running for cleanup');
    assert.ok(alive(basePid));
    const proc = supervisor.getProc(f.root, f.lanes.a);
    assert.equal(proc.state, 'ready');
    assert.equal(proc.resources.find((r) => r.name === 'backend').source, 'own', 'reported source agrees with the wiring');

    // Narrow back: the baseline is running already, so web restarts onto it, then A's backend stops.
    const ownBackendPid = rowOf(f, key(f.lanes.a, 'backend')).pid;
    const back = await watchReconcile(f, () => supervisor.setLaneResources(f.root, f.lanes.a, ['web']));
    const steps = back.seen.filter(Boolean).at(-1).steps;
    assert.deepEqual(steps.map((s) => [s.op, s.key, s.state]), [
      ['restart', key(f.lanes.a, 'web'), 'done'],
      ['stop', key(f.lanes.a, 'backend'), 'done'],
    ]);
    assert.match(steps[1].message, /^Stopping backend on feat\/a/);
    assert.equal((await get(f.port('web', a.portSlot))).env.API, String(f.port('api', bslot)));
    assert.equal(alive(ownBackendPid), false, "A's own backend stopped");
    assert.equal(rowOf(f, key(f.lanes.a, 'backend')), undefined);
    assert.equal(rowOf(f, baseKey).pid, basePid, 'same baseline');
    assert.equal(supervisor.getProc(f.root, f.lanes.a).resources.find((r) => r.name === 'backend').source, 'baseline');
  } finally {
    await cleanup(f);
  }
});

test('up with a changed set on a running lane rewires it (no early return) and reconcile is a no-op when state matches', async () => {
  const f = await fixture();
  try {
    const a = await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    const before = spawnedPids(f).length;
    const regFile = supervisor.registryPathFor(f.root);
    const mtime = fs.statSync(regFile).mtimeMs;
    const noop = await supervisor.reconcile(f.root, { reason: 'test' });
    assert.deepEqual(noop.steps, []);
    assert.equal(fs.statSync(regFile).mtimeMs, mtime, 'a no-op writes nothing');
    assert.equal(spawnedPids(f).length, before, 'no restarts');

    const up = await supervisor.up(f.root, f.lanes.a, { resources: ['backend', 'web'], wait: true });
    assert.equal(up.state, 'ready', up.error);
    assert.equal((await get(f.port('web', a.portSlot))).env.API, String(f.port('api', a.portSlot)));
    assert.equal(up.resources.find((r) => r.name === 'backend').source, 'own');
  } finally {
    await cleanup(f);
  }
});

test('a failing new backend: A keeps running on its old binding with a notice (not failed), status shows the real wiring, retry works', async () => {
  const f = await fixture();
  try {
    const a = await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    const bslot = reg(f).slots[supervisor.baselineOwner(f.root)];
    const webPid = rowOf(f, key(f.lanes.a, 'web')).pid;
    fs.writeFileSync(path.join(f.lanes.a, 'fail-API'), '');
    await supervisor.setSelection(f.root, f.lanes.a, ['backend', 'web']);
    const r = await supervisor.reconcile(f.root, { reason: 'selection' });
    assert.deepEqual(r.steps.map((s) => [s.op, s.resource, s.state]), [['start', 'backend', 'failed'], ['restart', 'web', 'skipped']]);
    assert.match(r.steps[0].message, /boom-API cannot start/);
    assert.deepEqual(r.failed, {});
    assert.match(r.warned[f.lanes.a], /^Couldn't switch to its own backend\. Still using the shared backend\.\n[^]*boom-API cannot start/);
    assert.equal(rowOf(f, key(f.lanes.a, 'web')).pid, webPid, 'web not restarted');
    assert.ok(alive(webPid));
    assert.equal((await get(f.port('web', a.portSlot))).env.API, String(f.port('api', bslot)), 'old binding still serves');
    const p = supervisor.getProc(f.root, f.lanes.a);
    assert.equal(p.state, 'ready', 'the lane did not fail');
    assert.equal(p.error, undefined);
    assert.equal(p.resources.find((x) => x.name === 'backend').source, 'baseline', 'source = real wiring, not the selection');
    assert.equal(p.resources.find((x) => x.name === 'backend').instance, key(supervisor.baselineOwner(f.root), 'backend'));
    assert.match(p.warnings[0].message, /Still using the shared backend/);
    assert.equal(reg(f).lanes?.[f.lanes.a], undefined, 'no failure row');
    assert.equal(reg(f).reconcile, undefined);

    // Not retried by unrelated reconciles (no steps, notice kept).
    assert.deepEqual((await supervisor.reconcile(f.root, { reason: 'test' })).steps, []);
    assert.ok(supervisor.getProc(f.root, f.lanes.a).warnings);
    // Retry from Start once the backend is fixed: switches, notice gone.
    fs.rmSync(path.join(f.lanes.a, 'fail-API'));
    const again = await supervisor.up(f.root, f.lanes.a, { wait: true });
    assert.equal(again.state, 'ready', again.error);
    assert.equal(again.warnings, undefined);
    assert.equal((await get(f.port('web', a.portSlot))).env.API, String(f.port('api', a.portSlot)));
    assert.equal(again.resources.find((x) => x.name === 'backend').source, 'own');

    // Re-selecting web only after a failed switch also clears the notice.
    fs.writeFileSync(path.join(f.lanes.b, 'fail-API'), '');
    await supervisor.up(f.root, f.lanes.b, { resources: ['web'], wait: true });
    await supervisor.setLaneResources(f.root, f.lanes.b, ['backend', 'web']);
    assert.ok(supervisor.getProc(f.root, f.lanes.b).warnings);
    await supervisor.setLaneResources(f.root, f.lanes.b, ['web']);
    assert.equal(rowOf(f, key(f.lanes.b, 'backend')), undefined, 'failed row dropped');
    const pb = supervisor.getProc(f.root, f.lanes.b);
    assert.equal(pb.state, 'ready');
    assert.equal(pb.warnings, undefined);
  } finally {
    await cleanup(f);
  }
});

test('a dependent whose restart fails after the old one stopped leaves the lane failed with the log tail', async () => {
  const f = await fixture();
  try {
    await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    fs.writeFileSync(path.join(f.lanes.a, 'fail-WEB'), '');
    await supervisor.setSelection(f.root, f.lanes.a, ['backend', 'web']);
    const r = await supervisor.reconcile(f.root, { reason: 'selection' });
    assert.deepEqual(r.steps.map((s) => [s.op, s.resource, s.state]), [['start', 'backend', 'done'], ['restart', 'web', 'failed']]);
    assert.match(r.failed[f.lanes.a], /web failed to restart[^]*boom-WEB cannot start/);
    const p = supervisor.getProc(f.root, f.lanes.a);
    assert.equal(p.state, 'failed');
    assert.match(p.error, /boom-WEB/);
  } finally {
    await cleanup(f);
  }
});

test('a recipe that drops a lane\'s resources: Start and the planner agree, nothing is stopped as "no longer selected"', async () => {
  const f = await fixture({ cache: true });
  try {
    const a = await supervisor.up(f.root, f.lanes.a, { resources: ['cache'], wait: true });
    assert.equal(a.state, 'ready', a.error);
    const cachePid = rowOf(f, key(f.lanes.a, 'cache')).pid;
    fs.writeFileSync(manifestFile(f), recipe(f.base, { root: f.root })); // cache no longer declared
    const r = await supervisor.reconcile(f.root, { reason: 'manifest' });
    // Saved ['cache'] now names nothing the recipe has: both Start and the planner read it as "own everything".
    assert.deepEqual(r.steps.map((s) => [s.op, s.resource, s.state]), [['start', 'infra', 'done'], ['start', 'backend', 'done'], ['start', 'web', 'done']]);
    assert.ok(alive(cachePid), 'the undeclared instance keeps running');
    const p = supervisor.getProc(f.root, f.lanes.a);
    assert.equal(p.state, 'ready');
    assert.match(p.warnings.find((w) => w.code === 'resource-undeclared').message, /^cache is no longer in the recipe; it keeps running until the lane stops/);
    const again = await supervisor.up(f.root, f.lanes.a, { wait: true });
    assert.equal(again.state, 'ready', again.error);
    assert.deepEqual((await supervisor.reconcile(f.root, { reason: 'test' })).steps, [], 'Start and planner agree: nothing left to do');
    assert.ok(alive(cachePid));
    await supervisor.down(f.root, f.lanes.a);
    assert.equal(alive(cachePid), false, 'stopping the lane stops it');
  } finally {
    await cleanup(f);
  }
});

test('protected: shared with Protected running repoints A and B onto it and stops the baseline; back off starts the baseline first', async () => {
  const f = await fixture();
  try {
    await supervisor.up(f.root, f.root, { wait: true });
    const a = await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    const b = await supervisor.up(f.root, f.lanes.b, { resources: ['web'], wait: true });
    const bslot = reg(f).slots[supervisor.baselineOwner(f.root)];
    const baseKey = key(supervisor.baselineOwner(f.root), 'backend');
    const protBackend = rowOf(f, key(f.root, 'backend')).pid;
    const spawnsBefore = spawnedPids(f).length;

    setProtected(f, true);
    const on = await supervisor.reconcile(f.root, { reason: 'manifest' });
    assert.deepEqual(ops(on), [
      ['restart', key(f.lanes.a, 'web'), 'done'],
      ['restart', key(f.lanes.b, 'web'), 'done'],
      ['stop', baseKey, 'done'],
    ]);
    assert.match(on.steps[2].message, /^Stopping the shared backend/);
    assert.equal(spawnedPids(f).length - spawnsBefore, 2, 'only the two webs were started again');
    for (const l of [a, b]) assert.equal((await get(f.port('web', l.portSlot))).env.API, String(f.port('api', 0)));
    assert.equal(await isPortFree(f.port('api', bslot)), true, 'baseline stopped');
    assert.equal(rowOf(f, baseKey), undefined);
    assert.equal(rowOf(f, key(f.root, 'backend')).pid, protBackend, "Protected's backend untouched");
    assert.equal(supervisor.getProc(f.root, f.lanes.a).resources.find((r) => r.name === 'backend').source, 'protected');

    setProtected(f, false);
    const off = await supervisor.reconcile(f.root, { reason: 'manifest' });
    assert.deepEqual(ops(off), [
      ['start', baseKey, 'done'],
      ['restart', key(f.lanes.a, 'web'), 'done'],
      ['restart', key(f.lanes.b, 'web'), 'done'],
    ]);
    assert.match(off.steps[0].message, /^Starting a shared backend/);
    for (const l of [a, b]) assert.equal((await get(f.port('web', l.portSlot))).env.API, String(f.port('api', bslot)));
    assert.equal(rowOf(f, key(f.root, 'backend')).pid, protBackend, "Protected's (user-started) backend never stopped");
    assert.ok(alive(protBackend));
  } finally {
    await cleanup(f);
  }
});

test('an adopted (external) baseline is repointed away from but never stopped', async () => {
  const f = await fixture();
  let ext;
  try {
    await supervisor.up(f.root, f.root, { wait: true });
    // Something already answers on the baseline slot's api port before Plenum starts one.
    const bslot = await supervisor.ensureBaselineSlot(f.root);
    ext = http.createServer((q, s) => s.end('{}')).listen(f.port('api', bslot));
    await until(async () => !(await isPortFree(f.port('api', bslot))));
    const a = await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    assert.equal(a.state, 'ready', a.error);
    const baseKey = key(supervisor.baselineOwner(f.root), 'backend');
    assert.equal(rowOf(f, baseKey).external, true);
    setProtected(f, true);
    const on = await supervisor.reconcile(f.root, { reason: 'manifest' });
    assert.deepEqual(ops(on), [['restart', key(f.lanes.a, 'web'), 'done']], 'no stop for an external row');
    assert.equal(await isPortFree(f.port('api', bslot)), false, 'external server still listening');
  } finally {
    ext?.close();
    await cleanup(f);
  }
});

test('two concurrent reconciles (in-process and another process) apply one set of steps', async () => {
  const f = await fixture();
  try {
    const a = await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    fs.writeFileSync(path.join(f.lanes.a, 'delay-API'), '300');
    await supervisor.setSelection(f.root, f.lanes.a, ['backend', 'web']);
    const script = `import(${JSON.stringify(SUPERVISOR_URL)}).then((s) => s.reconcile(${JSON.stringify(f.root)}, { reason: 'other' })).then((r) => { console.log(JSON.stringify(r.steps)); process.exit(0); }, (e) => { console.error(e); process.exit(1); });`;
    const other = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'], env: process.env });
    let out = '';
    other.stdout.on('data', (d) => { out += d; });
    const otherDone = new Promise((r) => other.on('exit', r));
    const [x, y] = await Promise.all([supervisor.reconcile(f.root, { reason: 'one' }), supervisor.reconcile(f.root, { reason: 'two' })]);
    assert.equal(await otherDone, 0);
    const all = [x.steps, y.steps, JSON.parse(out)];
    assert.equal(all.filter((s) => s.length).length, 1, JSON.stringify(all));
    assert.deepEqual(all.find((s) => s.length).map((s) => [s.op, s.resource, s.state]), [['start', 'backend', 'done'], ['restart', 'web', 'done']]);
    assert.equal(spawnedPids(f).filter((p) => p.name === 'API').length, 2, 'baseline + A backend, once');
    assert.equal((await get(f.port('web', a.portSlot))).env.API, String(f.port('api', a.portSlot)));
  } finally {
    await cleanup(f);
  }
});

test('a reconcile left by a dead process does not block; getReconcileState hides it', async () => {
  const f = await fixture();
  try {
    await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    const dead = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' });
    const deadPid = Number(dead.stdout.trim());
    const data = reg(f);
    data.reconcile = { id: 'old', startedAt: Date.now(), updatedAt: Date.now(), reason: 'crashed', lockedBy: deadPid, steps: [{ key: 'x', op: 'start', state: 'running' }] };
    fs.writeFileSync(supervisor.registryPathFor(f.root), JSON.stringify(data));
    assert.equal(supervisor.getReconcileState(f.root), null);
    await supervisor.setSelection(f.root, f.lanes.a, ['backend', 'web']);
    const r = await Promise.race([supervisor.reconcile(f.root, { reason: 'test' }), sleep(8000).then(() => 'blocked')]);
    assert.notEqual(r, 'blocked');
    assert.deepEqual(r.steps.map((s) => s.state), ['done', 'done']);
    assert.equal(reg(f).reconcile, undefined);
  } finally {
    await cleanup(f);
  }
});

test('heartbeat: a long step keeps the claim; a live holder that stopped beating is taken over', async () => {
  const f = await fixture();
  const env = { stale: process.env.PLENUM_RECONCILE_STALE_MS, beat: process.env.PLENUM_RECONCILE_HEARTBEAT_MS };
  // Wide margin vs heartbeat so CI CPU starvation cannot look like a stopped beat.
  process.env.PLENUM_RECONCILE_STALE_MS = '800';
  process.env.PLENUM_RECONCILE_HEARTBEAT_MS = '50';
  let sleeper;
  let other;
  let done = false;
  try {
    await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    fs.writeFileSync(path.join(f.lanes.a, 'delay-API'), '1100'); // longer than stale window, short enough for CI
    await supervisor.setSelection(f.root, f.lanes.a, ['backend', 'web']);
    const mine = supervisor.reconcile(f.root, { reason: 'long' });
    await until(() => supervisor.getReconcileState(f.root)?.steps.some((s) => s.state === 'running'));
    const script = `import(${JSON.stringify(SUPERVISOR_URL)}).then((s) => s.reconcile(${JSON.stringify(f.root)}, { reason: 'other' })).then((r) => { console.log(JSON.stringify(r.steps)); process.exit(0); }, (e) => { console.error(e); process.exit(1); });`;
    other = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'], env: process.env });
    let out = '';
    other.stdout.on('data', (d) => { out += d; });
    // Attach exit before awaiting anything else — if the child finishes during `mine`, a late
    // listener never fires and the runner cancels with "event loop has already resolved".
    const otherDone = new Promise((r) => other.on('exit', r));
    const holders = [];
    const watch = (async () => { while (!done) { const st = reg(f).reconcile; if (st && holders.at(-1) !== st.lockedBy) holders.push(st.lockedBy); await sleep(30); } })();
    const res = await mine;
    done = true;
    await watch;
    assert.equal(await otherDone, 0);
    other = null;
    assert.deepEqual(res.steps.map((s) => s.state), ['done', 'done']);
    assert.deepEqual(JSON.parse(out), [], 'the other process waited and found nothing to do');
    // The other process may claim only after this one let go (then it plans nothing).
    assert.deepEqual(holders.filter((h) => h === process.pid).length, 1, `never taken over mid-step: ${holders}`);
    assert.equal(holders[0], process.pid);
    assert.equal(spawnedPids(f).filter((p) => p.name === 'WEB').length, 2, 'web restarted once');

    // A live process that holds a claim but stopped beating (pid reuse, wedged) is taken over.
    sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
    const data = reg(f);
    data.reconcile = { id: 'wedged', startedAt: Date.now() - 5000, updatedAt: Date.now() - 5000, reason: 'x', lockedBy: sleeper.pid, steps: [] };
    fs.writeFileSync(supervisor.registryPathFor(f.root), JSON.stringify(data));
    assert.equal(supervisor.getReconcileState(f.root), null);
    await supervisor.setSelection(f.root, f.lanes.a, ['web']);
    const back = await Promise.race([supervisor.reconcile(f.root, { reason: 'test' }), sleep(8000).then(() => 'blocked')]);
    assert.notEqual(back, 'blocked');
    assert.deepEqual(back.steps.map((s) => [s.op, s.state]), [['restart', 'done'], ['stop', 'done']]);
  } finally {
    done = true;
    sleeper?.kill('SIGKILL');
    other?.kill('SIGKILL');
    for (const [k, v] of [['PLENUM_RECONCILE_STALE_MS', env.stale], ['PLENUM_RECONCILE_HEARTBEAT_MS', env.beat]]) {
      if (v == null) delete process.env[k]; else process.env[k] = v;
    }
    await cleanup(f);
  }
});

test('legacy manifest: reconcile is a no-op that writes nothing', async () => {
  const f = await fixture({ manifest: 'version: 1\nrun: node server.mjs WEB\nports:\n  offset: 100\n  expose:\n    web: 39555\n' });
  try {
    const r = await supervisor.reconcile(f.root, { reason: 'test' });
    assert.deepEqual(r.steps, []);
    assert.equal(fs.existsSync(supervisor.registryPathFor(f.root)), false);
  } finally {
    await cleanup(f);
  }
});

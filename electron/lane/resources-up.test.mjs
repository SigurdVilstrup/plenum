// Start through the planner: up/down/getProc/stopAll on a manifest with `resources`, fake HTTP services.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { alive, byResource, cleanup, commitFile, fixture, get, reg, sleep, spawnedPids, supervisor, until } from './resources-fixture.mjs';

const { isPortFree } = await import('./probes.mjs');
const { laneStatus } = await import('./status.mjs');
const { loadManifest, buildInstanceEnv } = await import('./manifest.mjs');
const terminal = await import('./terminal.mjs');
const SUPERVISOR_URL = new URL('./supervisor.mjs', import.meta.url).href;

test('isolated Protected + lanes owning web borrow one baseline backend; down(A) leaves the baseline and B', async () => {
  const f = await fixture();
  try {
    const prot = await supervisor.up(f.root, f.root, { wait: true });
    assert.equal(prot.state, 'ready');
    const protBackend = await get(f.port('api', 0));
    assert.equal(protBackend.cwd, f.root);

    const a = await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    assert.equal(a.state, 'ready', a.error);
    const baselineSlot = reg(f).slots[supervisor.baselineOwner(f.root)];
    assert.ok(Number.isInteger(baselineSlot) && baselineSlot >= 1, `baseline slot ${baselineSlot}`);
    const aSlot = a.portSlot;
    assert.notEqual(aSlot, baselineSlot);
    const aWeb = await get(f.port('web', aSlot));
    assert.equal(aWeb.cwd, f.lanes.a);
    assert.equal(aWeb.env.API, String(f.port('api', baselineSlot)), 'web talks to the baseline backend');
    assert.equal(aWeb.env.DB, String(f.port('db', 0)), 'shared db is not offset by the lane slot');
    const baseBackend = await get(f.port('api', baselineSlot));
    assert.equal(baseBackend.cwd, supervisor.canonicalPath(supervisor.baselineTreeDir(f.root)), 'baseline runs from its own checkout');
    assert.equal(baseBackend.env.LANE, String(baselineSlot));
    assert.equal((await get(f.port('api', 0))).pid, protBackend.pid, "Protected's backend untouched");

    const rows = supervisor.getInstances(f.root);
    const baseKey = supervisor.instanceKey(supervisor.baselineOwner(f.root), 'backend');
    assert.equal(rows[baseKey].startedBy, 'plenum');
    assert.equal(rows[supervisor.instanceKey(f.lanes.a, 'web')].startedBy, 'user');
    assert.equal(rows[supervisor.instanceKey(f.root, 'infra')].startedBy, 'plenum');
    assert.equal(rows[supervisor.instanceKey(f.root, 'web')].startedBy, 'user');
    for (const row of Object.values(rows)) assert.ok(row.envSig, `${row.resource} row has envSig`);
    // Instances log straight to their file: the row pid is the service, not a log-tee wrapper.
    const cmd = execFileSync('ps', ['-o', 'command=', '-p', String(rows[baseKey].pid)], { encoding: 'utf8' });
    assert.match(cmd, /server\.mjs API/);
    assert.doesNotMatch(cmd, /log-tee/);
    assert.match(supervisor.readLogs(f.root, baseKey).lines[0], /^\d\d:\d\d:\d\d \[plenum\] \$ node server\.mjs API$/);
    assert.deepEqual(reg(f).selections[f.lanes.a], ['web']);
    assert.equal(reg(f).active[f.lanes.a], true);

    const b = await supervisor.up(f.root, f.lanes.b, { resources: ['web'], wait: true });
    assert.equal(b.state, 'ready', b.error);
    assert.equal((await get(f.port('api', baselineSlot))).pid, baseBackend.pid, 'B reuses the same baseline backend');
    assert.equal(byResource(f, 'backend').length, 2, 'Protected + baseline backends only');
    assert.equal(spawnedPids(f).filter((p) => p.name === 'API').length, 2);

    await supervisor.down(f.root, f.lanes.a);
    assert.equal(await isPortFree(f.port('web', aSlot)), true, "A's web stopped");
    assert.equal(supervisor.getInstances(f.root)[supervisor.instanceKey(f.lanes.a, 'web')], undefined);
    assert.equal(reg(f).active?.[f.lanes.a], undefined);
    assert.equal(supervisor.getProc(f.root, f.lanes.a), null);
    assert.equal((await get(f.port('api', baselineSlot))).pid, baseBackend.pid, 'baseline stays');
    assert.equal((await get(f.port('web', b.portSlot))).env.API, String(f.port('api', baselineSlot)), 'B still running');

    // Protected down stops its own backend and web, never the shared infra or the baseline.
    await supervisor.down(f.root, f.root);
    assert.equal(await isPortFree(f.port('api', 0)), true);
    assert.equal(await isPortFree(f.port('db', 0)), false, 'shared infra stays');
    assert.equal(await isPortFree(f.port('api', baselineSlot)), false, 'baseline stays');
  } finally {
    await cleanup(f);
  }
});

test('getProc aggregates owned instances and lists every needed resource with its source', async () => {
  const f = await fixture();
  try {
    await supervisor.up(f.root, f.lanes.a, { resources: ['backend', 'web'], wait: true });
    const p = supervisor.getProc(f.root, f.lanes.a);
    assert.equal(p.running, true);
    assert.equal(p.ready, true);
    assert.equal(p.state, 'ready');
    assert.equal(p.worktreePath, f.lanes.a);
    const res = Object.fromEntries(p.resources.map((r) => [r.name, r]));
    assert.deepEqual(Object.keys(res).sort(), ['backend', 'infra', 'web']);
    assert.equal(res.web.source, 'own');
    assert.equal(res.backend.source, 'own');
    assert.equal(res.infra.source, 'shared');
    assert.equal(res.web.instance, supervisor.instanceKey(f.lanes.a, 'web'));
    assert.equal(res.infra.state, 'ready');
    assert.equal(res.web.url, `http://localhost:${f.port('web', p.portSlot)}`);
    assert.equal(p.urls.api, `http://localhost:${f.port('api', p.portSlot)}`);
    // No baseline needed when the lane owns everything it borrows nothing but infra.
    assert.equal(reg(f).slots[supervisor.baselineOwner(f.root)], undefined);

    const board = laneStatus(await loadManifest(path.join(f.root, '.plenum', 'lane.yaml')), 1, p, null, { portSlot: p.portSlot });
    assert.equal(board.running, true);
    assert.equal(board.state, 'ready');
    assert.equal(board.resources.length, 3);

    // One owned instance dies → the lane reads failed with that instance's error; still running.
    const backendPid = supervisor.getInstances(f.root)[supervisor.instanceKey(f.lanes.a, 'backend')].pid;
    process.kill(backendPid, 'SIGKILL');
    const failed = await until(() => {
      const s = supervisor.getProc(f.root, f.lanes.a);
      return s.state === 'failed' ? s : null;
    });
    assert.equal(failed.running, true, 'web still runs');
    assert.equal(failed.ready, false);

    // Idempotent: up again starts only what is missing.
    const webPid = supervisor.getInstances(f.root)[supervisor.instanceKey(f.lanes.a, 'web')].pid;
    const again = await supervisor.up(f.root, f.lanes.a, { wait: true });
    assert.equal(again.state, 'ready');
    assert.equal(supervisor.getInstances(f.root)[supervisor.instanceKey(f.lanes.a, 'web')].pid, webPid);
  } finally {
    await cleanup(f);
  }
});

test('invalid resources (cycle) fall back to run with a resources-invalid warning', async () => {
  const f = await fixture({ cycle: true });
  try {
    const p = await supervisor.up(f.root, f.lanes.a);
    assert.equal(p.running, true);
    assert.ok(p.warnings?.some((w) => w.code === 'resources-invalid' && /cycle/.test(w.message)), JSON.stringify(p.warnings));
    assert.equal(p.command, 'node server.mjs WEB');
    assert.equal(Object.keys(supervisor.getInstances(f.root)).length, 0);
    assert.equal(p.resources, undefined);
    // The notice stays on the lane while it runs (board reads getProc), and goes with Stop.
    const again = supervisor.getProc(f.root, f.lanes.a);
    assert.deepEqual(again.warnings?.map((w) => w.code), ['resources-invalid']);
    assert.match(again.warnings[0].message, /^The resources in \.plenum\/lane\.yaml are invalid, so Start ran `run` instead\.\n.*cycle/);
    await supervisor.down(f.root, f.lanes.a);
    assert.equal(reg(f).warnings?.[f.lanes.a], undefined);
  } finally {
    await cleanup(f);
  }
});

test('legacy manifest: up/down write no instances, selections or active sections', async () => {
  const base = 21000 + Math.floor(Math.random() * 17000);
  const f = await fixture({ manifest: `version: 1\nrun: node server.mjs WEB\nports:\n  offset: 100\n  expose:\n    web: ${base + 2}\n` });
  try {
    const p = await supervisor.up(f.root, f.lanes.a, { wait: true });
    assert.equal(p.running, true);
    assert.equal(p.warnings, undefined);
    assert.equal(p.resources, undefined);
    for (const k of ['instances', 'selections', 'active']) assert.equal(Object.hasOwn(reg(f), k), false, k);
    await supervisor.down(f.root, f.lanes.a);
    for (const k of ['instances', 'selections', 'active']) assert.equal(Object.hasOwn(reg(f), k), false, k);
  } finally {
    await cleanup(f);
  }
});

test('selection: unknown names and nothing owned are rejected; setLaneResources saves; planLane previews', async () => {
  const f = await fixture();
  try {
    await assert.rejects(supervisor.up(f.root, f.lanes.a, { resources: ['nope'] }), /unknown resource "nope"/);
    await assert.rejects(supervisor.up(f.root, f.lanes.a, { resources: ['infra'] }), /at least one/);
    assert.equal(reg(f).active?.[f.lanes.a], undefined);

    await supervisor.setLaneResources(f.root, f.lanes.a, ['web']);
    assert.deepEqual(supervisor.getSelection(f.root, f.lanes.a), ['web']);
    const plan = await supervisor.planLane(f.root, f.lanes.a);
    assert.deepEqual(plan.owned, ['web']);
    assert.deepEqual(plan.start.map((s) => s.resource).sort(), ['backend', 'infra', 'web']);
    assert.equal(plan.bindings.backend.source, 'baseline');
    assert.equal(plan.start.find((s) => s.resource === 'backend').owner, supervisor.baselineOwner(f.root));
    assert.deepEqual(plan.reuse, []);
    assert.equal(Object.keys(supervisor.getInstances(f.root)).length, 0, 'plan starts nothing');
    assert.equal(reg(f).slots?.[supervisor.baselineOwner(f.root)], undefined, 'plan reserves nothing');

    await supervisor.up(f.root, f.lanes.b, { resources: ['web'], wait: true });
    const plan2 = await supervisor.planLane(f.root, f.lanes.a);
    assert.deepEqual(plan2.start.map((s) => s.resource), ['web']);
    assert.deepEqual(plan2.reuse.map((s) => s.resource).sort(), ['backend', 'infra']);
    await assert.rejects(supervisor.setLaneResources(f.root, f.lanes.a, ['bogus']), /unknown resource/);
    await supervisor.setLaneResources(f.root, f.lanes.a, null);
    assert.equal(supervisor.getSelection(f.root, f.lanes.a), null);
  } finally {
    await cleanup(f);
  }
});

test('concurrent up of A and B (two processes) starts exactly one baseline backend', async () => {
  const f = await fixture();
  try {
    const script = `import(${JSON.stringify(SUPERVISOR_URL)}).then((s) => s.up(${JSON.stringify(f.root)}, ${JSON.stringify(f.lanes.b)}, { resources: ['web'], wait: true })).then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });`;
    const other = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'inherit', env: process.env });
    const otherDone = new Promise((r) => other.on('exit', r));
    const a = await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    assert.equal(await otherDone, 0);
    assert.equal(a.state, 'ready', a.error);
    const b = await until(() => {
      const s = supervisor.getProc(f.root, f.lanes.b);
      return s?.state === 'ready' ? s : null;
    });
    assert.ok(b);
    const started = spawnedPids(f);
    assert.equal(started.filter((p) => p.name === 'API').length, 1, JSON.stringify(started));
    assert.equal(started.filter((p) => p.name === 'DB').length, 1, JSON.stringify(started));
    assert.equal(byResource(f, 'backend').length, 1);
  } finally {
    await cleanup(f);
  }
});

test('a failing baseline backend leaves the lane failed with the log tail and nothing orphaned', async () => {
  const f = await fixture();
  try {
    fs.writeFileSync(path.join(f.root, 'fail-API'), '');
    commitFile(f.root, 'fail-API');
    const a = await supervisor.up(f.root, f.lanes.a, { resources: ['web'] });
    assert.equal(a.state, 'failed');
    assert.equal(a.running, false);
    assert.match(a.error, /backend/);
    assert.match(a.error, /boom-API cannot start/);
    const later = supervisor.getProc(f.root, f.lanes.a);
    assert.equal(later.state, 'failed');
    assert.match(later.error, /boom-API/);
    assert.equal(reg(f).active?.[f.lanes.a], undefined, 'a failed start is not active');
    assert.equal(await isPortFree(f.port('web', a.portSlot ?? 1)), true, 'web never started');
    await sleep(200);
    const live = spawnedPids(f).filter((p) => alive(p.pid));
    assert.deepEqual(live.map((p) => p.name), ['DB'], 'only the shared infra runs');
    await assert.rejects(supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true }), /boom-API/);

    // Lane-owned failure: own backend fails → its web never starts, nothing of the lane stays up.
    fs.writeFileSync(path.join(f.lanes.b, 'fail-API'), '');
    const b = await supervisor.up(f.root, f.lanes.b, { resources: ['backend', 'web'] });
    assert.equal(b.state, 'failed');
    const bRows = Object.entries(supervisor.getInstances(f.root)).filter(([k]) => k.startsWith(`${f.lanes.b}::`));
    assert.deepEqual(bRows.map(([, r]) => [r.resource, r.state, r.pid]), [['backend', 'failed', null]], 'only the failed row, no process');
    assert.equal(spawnedPids(f).filter((p) => alive(p.pid) && p.name === 'WEB').length, 0, "B's web never started");
    await supervisor.down(f.root, f.lanes.b);
    assert.equal(supervisor.getProc(f.root, f.lanes.b), null, 'down clears the failure');
  } finally {
    await cleanup(f);
  }
});

test('stopAll stops every instance this runtime spawned, forgets externals, leaves no stale row', async () => {
  const f = await fixture();
  try {
    await supervisor.up(f.root, f.root, { wait: true });
    await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    const pids = Object.values(supervisor.getInstances(f.root)).map((r) => r.pid);
    assert.equal(pids.length, 5);
    // A stranded `starting` row whose process is already gone finishes as failed.
    const data = reg(f);
    data.instances[`${f.lanes.c}::web`] = { resource: 'web', owner: f.lanes.c, slot: 3, pid: 999999, state: 'starting', ready: false, startedBy: 'user', envSig: 'x' };
    // Protected also has an instance another runtime (CLI) started: it survives and keeps Protected active.
    const other = spawn(process.execPath, ['-e', 'setInterval(()=>{}, 1000)'], { detached: true, stdio: 'ignore' });
    data.instances[`${f.root}::extra`] = { resource: 'extra', owner: f.root, slot: 0, pid: other.pid, state: 'ready', ready: true, startedBy: 'user', envSig: 'x' };
    fs.writeFileSync(supervisor.registryPathFor(f.root), JSON.stringify(data));
    await supervisor.stopAll();
    await until(() => pids.every((p) => !alive(p)), 6000);
    const after = reg(f);
    const left = after.instances ?? {};
    assert.deepEqual(Object.keys(left).sort(), [`${f.root}::extra`, `${f.lanes.c}::web`].sort());
    assert.equal(left[`${f.lanes.c}::web`].state, 'failed');
    assert.equal(left[`${f.lanes.c}::web`].pid, null);
    assert.ok(alive(other.pid), 'not ours: left running');
    assert.deepEqual(after.active, { [f.root]: true }, 'A is stopped; Protected still has a live instance');
    process.kill(other.pid, 'SIGKILL');
    for (const p of [0, 1, 2]) assert.equal(await isPortFree(f.port('web', p)), true);
  } finally {
    supervisor.resumeAfterStopAll?.();
    await cleanup(f);
  }
});

test('after stopAll (app quitting) a late start spawns nothing and writes no row', async () => {
  const f = await fixture();
  try {
    await supervisor.stopAll();
    const key = supervisor.instanceKey(f.lanes.a, 'web');
    const res = await supervisor.startInstance(f.root, {
      key, resource: 'web', owner: f.lanes.a, cwd: f.lanes.a, slot: 1, command: 'node server.mjs WEB', env: { ...process.env }, envSig: 'x', startedBy: 'user',
    }).catch((e) => e);
    assert.equal(res?.code, 'APP_QUITTING', String(res?.message ?? JSON.stringify(res)));
    await sleep(300);
    assert.deepEqual(spawnedPids(f).filter((p) => alive(p.pid)), []);
    assert.equal(supervisor.getInstances(f.root)[key], undefined);
    // A whole Start after quit is refused the same way; nothing reads failed.
    const up = await supervisor.up(f.root, f.lanes.a, { resources: ['web'] }).catch((e) => e);
    assert.equal(up?.code, 'APP_QUITTING', String(up?.stack ?? JSON.stringify(up)));
    await sleep(300);
    assert.deepEqual(spawnedPids(f).filter((p) => alive(p.pid)), []);
    const after = reg(f);
    assert.deepEqual(after.instances ?? {}, {});
    assert.equal(after.lanes?.[f.lanes.a]?.state, undefined);
    assert.equal(after.warnings?.[f.lanes.a], undefined);
  } finally {
    supervisor.resumeAfterStopAll?.();
    await cleanup(f);
  }
});

test('quit during a Start: nothing starts afterwards, no process survives, no row stays starting or reads failed', async () => {
  const f = await fixture();
  try {
    // A's backend is slow to answer; B's Start queues behind A's reconcile.
    fs.writeFileSync(path.join(f.lanes.a, 'delay-API'), '400');
    const a = supervisor.up(f.root, f.lanes.a, { resources: ['backend', 'web'], wait: true }).catch((e) => e);
    const b = supervisor.up(f.root, f.lanes.b, { resources: ['backend', 'web'], wait: true }).catch((e) => e);
    await until(() => supervisor.getInstances(f.root)[supervisor.instanceKey(f.lanes.a, 'backend')]?.state === 'starting');
    await supervisor.stopAll();
    await Promise.all([a, b]);
    await sleep(450);
    const survivors = spawnedPids(f).filter((p) => alive(p.pid));
    assert.deepEqual(survivors, [], 'every instance process this runtime started is gone');
    const after = reg(f);
    for (const [k, row] of Object.entries(after.instances ?? {})) assert.notEqual(row.state, 'starting', k);
    for (const l of [f.lanes.a, f.lanes.b]) {
      assert.notEqual(after.lanes?.[l]?.state, 'failed', `${l} is not marked failed by the quit`);
      assert.equal(after.active?.[l], undefined);
    }
  } finally {
    supervisor.resumeAfterStopAll?.();
    await cleanup(f);
  }
});

test('terminal.start on a resource lane starts instances without a PTY', async () => {
  const f = await fixture();
  try {
    const s = await terminal.start(f.root, f.lanes.a, { resources: ['backend', 'web'], wait: true });
    assert.equal(s.state, 'ready');
    assert.ok(Array.isArray(s.resources));
    assert.equal(terminal.status(f.root, f.lanes.a), null, 'no terminal session');
  } finally {
    await cleanup(f);
  }
});

test('instance hardening: write failure after spawn kills the child; failing stop returns stopError with instance env', async () => {
  const f = await fixture();
  try {
    const manifest = await loadManifest(path.join(f.root, '.plenum', 'lane.yaml'));
    // A web instance of lane C (slot 3) bound to a backend at slot 5.
    const needs = { backend: { key: supervisor.instanceKey(supervisor.baselineOwner(f.root), 'backend'), slot: 5 } };
    const built = buildInstanceEnv(manifest, { ownerSlot: 3, bindings: needs }, process.env);
    const spec = {
      key: supervisor.instanceKey(f.lanes.c, 'web'), resource: 'web', owner: f.lanes.c, cwd: f.lanes.c, slot: 3,
      command: `node ${JSON.stringify(path.join(f.root, 'server.mjs'))} WEB`, readyEntries: [], env: built.env, envSig: built.envSig, needs,
      stop: `node -e "require('fs').writeFileSync('stopped.json', JSON.stringify(process.env)); process.exit(4)"`, startedBy: 'plenum',
    };

    // Registry path is a non-empty directory: the row write after the spawn fails.
    const regPath = supervisor.registryPathFor(f.root);
    fs.rmSync(regPath, { force: true, recursive: true });
    fs.mkdirSync(path.join(regPath, 'x'), { recursive: true });
    await assert.rejects(supervisor.startInstance(f.root, spec));
    const spawned = await until(() => {
      const w = spawnedPids(f).filter((p) => p.name === 'WEB');
      return w.length ? w : null;
    }).catch(() => []);
    for (const p of spawned) await until(() => !alive(p.pid), 6000);
    fs.rmSync(regPath, { force: true, recursive: true });
    assert.equal(await isPortFree(f.port('web', 3)), true, 'no orphan holds the port');

    const s = await supervisor.startInstance(f.root, spec, { wait: true });
    assert.equal(s.state, 'ready');
    assert.deepEqual(supervisor.getInstances(f.root)[spec.key].needs, needs);
    const stopped = await supervisor.stopInstance(f.root, spec.key);
    assert.equal(stopped.state, 'stopped');
    assert.match(stopped.stopError, /exit 4/);
    assert.equal(supervisor.getInstances(f.root)[spec.key], undefined, 'row removed');
    const env = JSON.parse(fs.readFileSync(path.join(f.lanes.c, 'stopped.json'), 'utf8'));
    assert.equal(env.PLENUM_PORT_API, String(f.port('api', 5)), 'stop env uses the instance bindings');
    assert.equal(env.PLENUM_PORT_WEB, String(f.port('web', 3)));
  } finally {
    await cleanup(f);
  }
});

test('Stop during a slow borrowed start: the lane web never starts and no failure row is written', async () => {
  const f = await fixture();
  try {
    fs.writeFileSync(path.join(f.root, 'delay-API'), '350'); // baseline backend answers after a short delay
    const upP = supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    const baseKey = supervisor.instanceKey(supervisor.baselineOwner(f.root), 'backend');
    await until(() => supervisor.getInstances(f.root)[baseKey]?.state === 'starting');
    assert.equal(supervisor.getProc(f.root, f.lanes.a).state, 'starting', 'mid-start lane reads starting');
    await supervisor.down(f.root, f.lanes.a);
    const res = await upP;
    assert.equal(res.state, 'stopped');
    assert.equal(res.stopped, true);
    await sleep(450);
    assert.equal(spawnedPids(f).filter((p) => p.name === 'WEB').length, 0, "A's web never started");
    assert.equal(supervisor.getInstances(f.root)[supervisor.instanceKey(f.lanes.a, 'web')], undefined);
    assert.equal(reg(f).lanes?.[f.lanes.a], undefined, 'no failure row');
    assert.equal(reg(f).active?.[f.lanes.a], undefined);
    assert.equal(supervisor.getProc(f.root, f.lanes.a), null);
  } finally {
    await cleanup(f);
  }
});

test('Stop during an owned instance readiness wait leaves no failed row and no process', async () => {
  const f = await fixture();
  try {
    fs.writeFileSync(path.join(f.lanes.a, 'delay-API'), '350'); // A's own backend answers after a short delay
    const upP = supervisor.up(f.root, f.lanes.a, { resources: ['backend', 'web'], wait: true });
    const key = supervisor.instanceKey(f.lanes.a, 'backend');
    await until(() => supervisor.getInstances(f.root)[key]?.state === 'starting');
    const pid = supervisor.getInstances(f.root)[key].pid;
    await supervisor.down(f.root, f.lanes.a);
    const res = await upP;
    assert.equal(res.state, 'stopped');
    await sleep(450);
    assert.equal(alive(pid), false);
    assert.equal(spawnedPids(f).filter((p) => p.name === 'WEB').length, 0, 'web never started');
    assert.equal(Object.keys(supervisor.getInstances(f.root)).filter((k) => k.startsWith(`${f.lanes.a}::`)).length, 0);
    assert.equal(reg(f).lanes?.[f.lanes.a], undefined, 'no failure row');
    assert.equal(await isPortFree(f.port('api', res.portSlot)), true);
  } finally {
    await cleanup(f);
  }
});

test('a lane whose own instances died is not planned, pins nothing and is not restarted; same after a hard kill', async () => {
  const f = await fixture();
  try {
    await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    const baseKey = supervisor.instanceKey(supervisor.baselineOwner(f.root), 'backend');
    assert.ok(supervisor.activePlan(f.root).instances.includes(baseKey));
    const webKey = supervisor.instanceKey(f.lanes.a, 'web');
    process.kill(supervisor.getInstances(f.root)[webKey].pid, 'SIGKILL');
    await until(() => !alive(supervisor.getInstances(f.root)[webKey]?.pid));
    const plan = supervisor.activePlan(f.root);
    assert.deepEqual(plan.lanes, []);
    assert.equal(plan.instances.includes(baseKey), false, 'baseline not pinned by the dead lane');

    await supervisor.up(f.root, f.lanes.b, { resources: ['backend', 'web'], wait: true });
    assert.equal(alive(supervisor.getInstances(f.root)[webKey]?.pid), false, 'A not restarted');
    assert.deepEqual(supervisor.activePlan(f.root).lanes, [f.lanes.b]);
    assert.equal(reg(f).active?.[f.lanes.a], undefined, 'stale active cleared by the next locked write');

    // Hard kill: rows pruned, `active` left set.
    const data = reg(f);
    data.active[f.lanes.c] = true;
    data.selections = { ...data.selections, [f.lanes.c]: ['web'] };
    data.slots[f.lanes.c] = 5;
    fs.writeFileSync(supervisor.registryPathFor(f.root), JSON.stringify(data));
    assert.deepEqual(supervisor.activePlan(f.root).lanes, [f.lanes.b]);
    assert.equal(supervisor.activePlan(f.root).instances.includes(baseKey), false);
    assert.equal(supervisor.getProc(f.root, f.lanes.c), null);
    await supervisor.up(f.root, f.lanes.b, { wait: true }); // its locked writes prune the stale flag
    assert.equal(reg(f).active?.[f.lanes.c], undefined);
  } finally {
    await cleanup(f);
  }
});

test('a failed re-Start tears down only what it started: the healthy web keeps running', async () => {
  const f = await fixture();
  try {
    const first = await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    assert.equal(first.state, 'ready');
    const webKey = supervisor.instanceKey(f.lanes.a, 'web');
    const webPid = supervisor.getInstances(f.root)[webKey].pid;
    fs.writeFileSync(path.join(f.lanes.a, 'fail-API'), '');
    const again = await supervisor.up(f.root, f.lanes.a, { resources: ['backend', 'web'] });
    // The switch failed, the lane did not: it keeps running on the baseline, with a notice.
    assert.equal(again.state, 'ready');
    assert.equal(again.running, true);
    assert.match(again.warnings.find((w) => w.code === 'switch-failed').message, /^Couldn't switch to its own backend\. Still using the shared backend\.\n[^]*boom-API cannot start/);
    assert.equal(again.resources.find((r) => r.name === 'backend').source, 'baseline', 'reports the real wiring');
    assert.ok(alive(webPid), 'healthy web untouched');
    assert.equal(supervisor.getInstances(f.root)[webKey].pid, webPid);
    const failedRow = supervisor.getInstances(f.root)[supervisor.instanceKey(f.lanes.a, 'backend')];
    assert.equal(failedRow.state, 'failed');
    assert.match(failedRow.error, /boom-API/);
    assert.equal(reg(f).active[f.lanes.a], true, 'still active: its web runs');
    assert.equal(reg(f).lanes?.[f.lanes.a], undefined, 'no failure row');
    assert.ok(alive(supervisor.getInstances(f.root)[supervisor.instanceKey(supervisor.baselineOwner(f.root), 'backend')].pid), 'borrowed baseline untouched');
  } finally {
    await cleanup(f);
  }
});

test('an aborted Start never stops what a newer Start of the same lane launched; stop runs once', async () => {
  const f = await fixture({ cache: true });
  try {
    fs.writeFileSync(path.join(f.root, 'delay-API'), '400'); // borrowed baseline backend is slow enough to race
    const cacheKey = supervisor.instanceKey(f.lanes.a, 'cache');
    const baseKey = supervisor.instanceKey(supervisor.baselineOwner(f.root), 'backend');
    const call1 = supervisor.up(f.root, f.lanes.a, { resources: ['cache', 'web'], wait: true });
    await until(() => supervisor.getInstances(f.root)[baseKey]?.state === 'starting');
    const pid1 = supervisor.getInstances(f.root)[cacheKey].pid;
    assert.ok(alive(pid1), 'cache started before the borrowed wait');
    await supervisor.down(f.root, f.lanes.a); // Stop during the backend wait
    const call2 = supervisor.up(f.root, f.lanes.a, { resources: ['cache', 'web'], wait: true });
    await until(() => {
      const r = supervisor.getInstances(f.root)[cacheKey];
      return r?.pid && r.pid !== pid1;
    });
    const [r1, r2] = await Promise.all([call1, call2]);
    assert.equal(r1.state, 'stopped');
    assert.equal(r2.state, 'ready', r2.error);
    const row = supervisor.getInstances(f.root)[cacheKey];
    assert.notEqual(row.pid, pid1);
    assert.ok(alive(row.pid), "call 2's cache is alive");
    assert.equal(row.state, 'ready');
    assert.equal(alive(pid1), false);
    await sleep(300);
    const stops = fs.readFileSync(path.join(f.root, 'stops.log'), 'utf8').trim().split('\n');
    assert.equal(stops.length, 1, 'stop ran once for the killed instance');
    assert.equal(reg(f).active[f.lanes.a], true);
  } finally {
    await cleanup(f);
  }
});

test('Stop then an immediate Start during an owned slow readiness: 2 spawns, stop once, the new instance survives', async () => {
  const f = await fixture({ cache: true });
  try {
    fs.writeFileSync(path.join(f.lanes.a, 'delay-CACHE'), '400'); // A's own cache answers after a short delay
    const cacheKey = supervisor.instanceKey(f.lanes.a, 'cache');
    const call1 = supervisor.up(f.root, f.lanes.a, { resources: ['cache'], wait: true });
    await until(() => supervisor.getInstances(f.root)[cacheKey]?.state === 'starting');
    const pid1 = supervisor.getInstances(f.root)[cacheKey].pid;
    // Wait until node has written PIDFILE — state=starting can land on the shell pid before exec.
    await until(() => spawnedPids(f).some((p) => p.name === 'CACHE'));
    await supervisor.down(f.root, f.lanes.a);
    const call2 = supervisor.up(f.root, f.lanes.a, { resources: ['cache'], wait: true }); // immediately
    const r1 = await call1;
    assert.equal(r1.state, 'stopped');
    const r2 = await call2;
    assert.equal(r2.state, 'ready', r2.error);
    const row = supervisor.getInstances(f.root)[cacheKey];
    assert.notEqual(row.pid, pid1);
    assert.ok(alive(row.pid));
    assert.equal(alive(pid1), false);
    await sleep(500);
    assert.equal(spawnedPids(f).filter((p) => p.name === 'CACHE').length, 2, 'exactly two spawns');
    assert.equal(fs.readFileSync(path.join(f.root, 'stops.log'), 'utf8').trim().split('\n').length, 1, 'stop ran once');
  } finally {
    await cleanup(f);
  }
});

test('two concurrent stops of one instance run its stop command once', async () => {
  const f = await fixture({ cache: true });
  try {
    const manifest = await loadManifest(path.join(f.root, '.plenum', 'lane.yaml'));
    const built = buildInstanceEnv(manifest, { ownerSlot: 2, bindings: {} }, process.env);
    const spec = {
      key: supervisor.instanceKey(f.lanes.c, 'cache'), resource: 'cache', owner: f.lanes.c, cwd: f.root, slot: 2,
      command: 'node server.mjs CACHE', readyEntries: [], env: built.env, envSig: built.envSig,
      stop: `node ${path.join(f.root, 'stop.mjs')}`, startedBy: 'plenum',
    };
    const s = await supervisor.startInstance(f.root, spec, { wait: true });
    assert.ok(alive(s.pid));
    const [a, b] = await Promise.all([supervisor.stopInstance(f.root, spec.key), supervisor.stopInstance(f.root, spec.key)]);
    assert.ok(a && b);
    await until(() => !alive(s.pid));
    await sleep(300);
    assert.equal(fs.readFileSync(path.join(f.root, 'stops.log'), 'utf8').trim().split('\n').length, 1);
    assert.equal(supervisor.getInstances(f.root)[spec.key], undefined);
  } finally {
    await cleanup(f);
  }
});

test('laneLogSources: one log per instance the lane uses (own first), each holding this run only; none when stopped or legacy', async () => {
  const f = await fixture();
  try {
    assert.equal(supervisor.laneLogSources(f.root, f.lanes.a), null, 'never started: no sources, never the lane-level log');
    // A stale lane-level log from an older run must not be what the lane shows.
    fs.mkdirSync(path.dirname(supervisor.logPathFor(f.root, f.lanes.a)), { recursive: true });
    fs.writeFileSync(supervisor.logPathFor(f.root, f.lanes.a), 'old run output\n');
    await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    const src = supervisor.laneLogSources(f.root, f.lanes.a);
    const baseKey = supervisor.instanceKey(supervisor.baselineOwner(f.root), 'backend');
    assert.deepEqual(src.map((s) => [s.resource, s.source, s.own, s.key]), [
      ['web', 'own', true, supervisor.instanceKey(f.lanes.a, 'web')],
      ['infra', 'shared', false, supervisor.instanceKey(f.root, 'infra')],
      ['backend', 'baseline', false, baseKey],
    ]);
    for (const s of src) {
      const log = supervisor.readLogs(f.root, s.key);
      assert.equal(log.running, true, `${s.resource} log reads its live instance`);
      assert.match(log.lines.join('\n'), /\[plenum\] \$ node server\.mjs/);
      assert.doesNotMatch(log.lines.join('\n'), /old run output/);
    }
    await supervisor.down(f.root, f.lanes.a);
    assert.equal(supervisor.laneLogSources(f.root, f.lanes.a), null, 'stopped: no sources');
  } finally {
    await cleanup(f);
  }
});

test('stopBaseline: refuses until the lanes that use it are confirmed; then stops those lanes and the baseline only', async () => {
  const f = await fixture();
  try {
    await supervisor.up(f.root, f.root, { wait: true });
    const a = await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    const b = await supervisor.up(f.root, f.lanes.b, { resources: ['web'], wait: true });
    const bslot = reg(f).slots[supervisor.baselineOwner(f.root)];
    const basePid = (await get(f.port('api', bslot))).pid;

    const refused = await supervisor.stopBaseline(f.root, { lanes: [f.lanes.a] });
    assert.deepEqual(refused, { confirm: [f.lanes.a, f.lanes.b] });
    assert.equal((await get(f.port('api', bslot))).pid, basePid, 'nothing stopped without confirmation');
    assert.equal(await isPortFree(f.port('web', a.portSlot)), false);
    assert.equal(await isPortFree(f.port('web', b.portSlot)), false);

    // Stop order: record, at every status change, whether the baseline and the lanes' webs are alive.
    const pidOf = (k) => supervisor.getInstances(f.root)[k]?.pid;
    const aWebPid = pidOf(supervisor.instanceKey(f.lanes.a, 'web'));
    const bWebPid = pidOf(supervisor.instanceKey(f.lanes.b, 'web'));
    const seen = [];
    supervisor.setStatusListener(() => seen.push({ base: alive(basePid), a: alive(aWebPid), b: alive(bWebPid) }));
    let done;
    try {
      done = await supervisor.stopBaseline(f.root, { lanes: [f.lanes.b, f.lanes.a] });
    } finally {
      supervisor.setStatusListener(null);
    }
    const firstBaseDead = seen.findIndex((x) => !x.base);
    assert.ok(firstBaseDead >= 0, 'baseline stop observed');
    assert.ok(seen.slice(0, firstBaseDead + 1).some((x) => !x.a && !x.b) || (!seen[firstBaseDead].a && !seen[firstBaseDead].b),
      `lanes stop before the baseline: ${JSON.stringify(seen)}`);
    assert.equal(seen.filter((x) => !x.base && (x.a || x.b)).length, 0, 'never a live lane web without its baseline');
    assert.deepEqual(done.lanes, [f.lanes.a, f.lanes.b]);
    assert.deepEqual(done.stopped, [supervisor.instanceKey(supervisor.baselineOwner(f.root), 'backend')]);
    assert.equal(await isPortFree(f.port('api', bslot)), true, 'baseline stopped');
    assert.equal(await isPortFree(f.port('web', a.portSlot)), true, 'A stopped first');
    assert.equal(await isPortFree(f.port('web', b.portSlot)), true, 'B stopped first');
    assert.equal(await isPortFree(f.port('api', 0)), false, 'Protected untouched');
    assert.equal(await isPortFree(f.port('db', 0)), false, 'shared infra untouched');
    assert.deepEqual(await supervisor.stopBaseline(f.root, { lanes: [] }), { refused: 'not-plenum' }, 'nothing Plenum started is left');
  } finally {
    await cleanup(f);
  }
});

test('stopBaseline holds the repo reconcile claim while it stops the baseline, so no other process binds a lane to it meanwhile', async () => {
  const f = await fixture();
  try {
    await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    await supervisor.down(f.root, f.lanes.a);
    const baseKey = supervisor.instanceKey(supervisor.baselineOwner(f.root), 'backend');
    assert.ok(supervisor.getInstances(f.root)[baseKey], 'baseline runs');
    const seen = [];
    supervisor.setStatusListener(() => {
      const r = reg(f);
      seen.push({ base: Boolean(r.instances?.[baseKey]), claim: r.reconcile?.lockedBy === process.pid ? r.reconcile.reason : null });
    });
    let done;
    try {
      done = await supervisor.stopBaseline(f.root, { lanes: [] });
    } finally {
      supervisor.setStatusListener(null);
    }
    assert.deepEqual(done.stopped, [baseKey]);
    const gone = seen.find((x) => !x.base);
    assert.ok(gone, JSON.stringify(seen));
    assert.equal(gone.claim, 'baseline-stop', `claim held when the baseline row went: ${JSON.stringify(seen)}`);
    assert.equal(reg(f).reconcile ?? null, null, 'claim released');
    assert.equal(supervisor.getReconcileState(f.root), null);
  } finally {
    await cleanup(f);
  }
});

test('stopBaseline refuses a baseline that was already running outside Plenum: no lane is stopped', async () => {
  const f = await fixture();
  try {
    const a = await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    const bslot = reg(f).slots[supervisor.baselineOwner(f.root)];
    const baseKey = supervisor.instanceKey(supervisor.baselineOwner(f.root), 'backend');
    const data = reg(f);
    Object.assign(data.instances[baseKey], { startedBy: 'user', external: true });
    fs.writeFileSync(supervisor.registryPathFor(f.root), JSON.stringify(data));
    const res = await supervisor.stopBaseline(f.root, { lanes: [f.lanes.a] });
    assert.deepEqual(res, { refused: 'not-plenum' });
    assert.equal(await isPortFree(f.port('api', bslot)), false, 'baseline keeps running');
    assert.equal(await isPortFree(f.port('web', a.portSlot)), false, 'lane not stopped');
    assert.ok(supervisor.getInstances(f.root)[baseKey], 'row kept');
  } finally {
    await cleanup(f);
  }
});

test('stopBaseline stops a baseline you started, after its lanes', async () => {
  const f = await fixture();
  try {
    const a = await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    const bslot = reg(f).slots[supervisor.baselineOwner(f.root)];
    const baseKey = supervisor.instanceKey(supervisor.baselineOwner(f.root), 'backend');
    const data = reg(f);
    data.instances[baseKey].startedBy = 'user';
    fs.writeFileSync(supervisor.registryPathFor(f.root), JSON.stringify(data));
    const res = await supervisor.stopBaseline(f.root, { lanes: [f.lanes.a] });
    assert.deepEqual(res, { lanes: [f.lanes.a], stopped: [baseKey] });
    assert.equal(await isPortFree(f.port('api', bslot)), true, 'baseline stopped');
    assert.equal(await isPortFree(f.port('web', a.portSlot)), true, 'lane stopped first');
  } finally {
    await cleanup(f);
  }
});

test('stopInfra: asks for every lane on it (Protected included), then stops lanes, the baseline and the infra in that order', async () => {
  const f = await fixture();
  try {
    await supervisor.up(f.root, f.root, { wait: true });
    const a = await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    const b = await supervisor.up(f.root, f.lanes.b, { wait: true });
    const bslot = reg(f).slots[supervisor.baselineOwner(f.root)];
    const infraKey = supervisor.instanceKey(f.root, 'infra');
    const baseKey = supervisor.instanceKey(supervisor.baselineOwner(f.root), 'backend');
    const dbPid = (await get(f.port('db', 0))).pid;

    const ask = await supervisor.stopInfra(f.root, { lanes: [f.lanes.a] });
    assert.deepEqual(ask, { confirm: [f.root, f.lanes.a, f.lanes.b].sort() });
    assert.equal((await get(f.port('db', 0))).pid, dbPid, 'nothing stopped without confirmation');

    const webPids = [f.root, f.lanes.a, f.lanes.b].map((l) => supervisor.getInstances(f.root)[supervisor.instanceKey(l, 'web')].pid);
    const basePid = supervisor.getInstances(f.root)[baseKey].pid;
    const seen = [];
    supervisor.setStatusListener(() => seen.push({ db: alive(dbPid), base: alive(basePid), webs: webPids.some(alive) }));
    let done;
    try {
      done = await supervisor.stopInfra(f.root, { lanes: [f.root, f.lanes.a, f.lanes.b] });
    } finally {
      supervisor.setStatusListener(null);
    }
    assert.equal(seen.filter((x) => !x.db && (x.base || x.webs)).length, 0, `nothing runs without infra: ${JSON.stringify(seen)}`);
    assert.equal(seen.filter((x) => !x.base && x.webs).length, 0, `no lane web without its baseline: ${JSON.stringify(seen)}`);
    assert.deepEqual(done.lanes, [f.root, f.lanes.a, f.lanes.b].sort());
    assert.deepEqual(done.stopped, [baseKey, infraKey]);
    for (const port of [f.port('db', 0), f.port('api', 0), f.port('api', bslot), f.port('web', a.portSlot), f.port('web', b.portSlot)]) {
      assert.equal(await isPortFree(port), true, `port ${port} free`);
    }
    assert.deepEqual(supervisor.getInstances(f.root), {});

    // Starting a lane again starts infra first.
    const again = await supervisor.up(f.root, f.lanes.b, { wait: true });
    assert.equal(again.state, 'ready', again.error);
    assert.equal(await isPortFree(f.port('db', 0)), false, 'infra back');
  } finally {
    await cleanup(f);
  }
});

test('stopInfra leaves infra that was already running outside Plenum alone', async () => {
  const f = await fixture();
  try {
    await supervisor.up(f.root, f.lanes.b, { wait: true });
    await supervisor.down(f.root, f.lanes.b);
    const infraKey = supervisor.instanceKey(f.root, 'infra');
    const data = reg(f);
    Object.assign(data.instances[infraKey], { startedBy: 'user', external: true });
    fs.writeFileSync(supervisor.registryPathFor(f.root), JSON.stringify(data));
    assert.deepEqual(await supervisor.stopInfra(f.root, { lanes: [] }), { refused: 'external' });
    assert.equal(await isPortFree(f.port('db', 0)), false);
  } finally {
    await cleanup(f);
  }
});

test('startInfra starts only the shared resources, marked started by you, and idle cleanup keeps them', async () => {
  const f = await fixture();
  try {
    const res = await supervisor.startInfra(f.root);
    const infraKey = supervisor.instanceKey(f.root, 'infra');
    assert.deepEqual(res, { started: [infraKey] });
    const rows = supervisor.getInstances(f.root);
    assert.deepEqual(Object.keys(rows), [infraKey]);
    assert.equal(rows[infraKey].startedBy, 'user');
    assert.equal(await isPortFree(f.port('db', 0)), false);
    const prev = process.env.PLENUM_IDLE_GRACE_MS;
    process.env.PLENUM_IDLE_GRACE_MS = '0';
    try {
      await supervisor.cleanupTick(f.root);
      await sleep(20);
      await supervisor.cleanupTick(f.root);
    } finally {
      if (prev == null) delete process.env.PLENUM_IDLE_GRACE_MS; else process.env.PLENUM_IDLE_GRACE_MS = prev;
    }
    assert.ok(supervisor.getInstances(f.root)[infraKey], 'infra you started stays up');
    assert.deepEqual(await supervisor.startInfra(f.root), { started: [] }, 'already running: nothing to start');
  } finally {
    await cleanup(f);
  }
});

test('stopBaseline: a lane that starts using the baseline while the confirmed lanes stop → asks again, baseline keeps running', async () => {
  const f = await fixture();
  try {
    await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    // B has a slot and a selection but is stopped, so the user confirms only A.
    await supervisor.up(f.root, f.lanes.b, { resources: ['web'], wait: true });
    await supervisor.down(f.root, f.lanes.b);
    const bslot = reg(f).slots[supervisor.baselineOwner(f.root)];
    // When A's stop is reported, B "starts" from elsewhere (CLI/MCP/second window): mid-Start marker.
    supervisor.setStatusListener(() => {
      const data = reg(f);
      if (data.active?.[f.lanes.a] || data.active?.[f.lanes.b]) return;
      data.active = { ...(data.active || {}), [f.lanes.b]: { starting: process.pid } };
      fs.writeFileSync(supervisor.registryPathFor(f.root), JSON.stringify(data));
    });
    let res;
    try {
      res = await supervisor.stopBaseline(f.root, { lanes: [f.lanes.a] });
    } finally {
      supervisor.setStatusListener(null);
    }
    assert.deepEqual(res, { confirm: [f.lanes.b], lanes: [f.lanes.a] });
    assert.equal(await isPortFree(f.port('api', bslot)), false, 'baseline not stopped');
    const data = reg(f);
    delete data.active[f.lanes.b];
    fs.writeFileSync(supervisor.registryPathFor(f.root), JSON.stringify(data));
  } finally {
    await cleanup(f);
  }
});

test('baseline runs committed code: Protected edits never reach it, the board shows its commit, a restart moves it', async () => {
  const { loadBoard } = await import('../git/board.mjs');
  const f = await fixture();
  try {
    // Uncommitted on Protected: would make the backend fail if the baseline saw it.
    fs.writeFileSync(path.join(f.root, 'fail-API'), '');
    const a = await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    assert.equal(a.state, 'ready', a.error);
    const slot = reg(f).slots[supervisor.baselineOwner(f.root)];
    const dir = supervisor.canonicalPath(supervisor.baselineTreeDir(f.root));
    assert.equal((await get(f.port('api', slot))).cwd, dir);

    const head = () => execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: f.root }).toString().trim();
    let base = (await loadBoard(f.root)).resourceTree.baseline;
    assert.deepEqual([base.branch, base.rev, base.behind], ['main', head(), 0]);

    fs.rmSync(path.join(f.root, 'fail-API'));
    fs.writeFileSync(path.join(f.root, 'v2.txt'), '2');
    commitFile(f.root, 'v2.txt');
    base = (await loadBoard(f.root)).resourceTree.baseline;
    assert.equal(base.behind, 1, 'still serving the old commit while the lane runs');
    assert.notEqual(base.rev, head());

    // B borrows too: restarting A must not move the copy B is using.
    assert.equal((await supervisor.up(f.root, f.lanes.b, { resources: ['web'], wait: true })).state, 'ready');
    await supervisor.down(f.root, f.lanes.a);
    assert.equal((await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true })).state, 'ready');
    assert.equal((await loadBoard(f.root)).resourceTree.baseline.behind, 1, 'not moved while B uses it');

    // Nobody else borrows: a lane restart (CLI or agent, no app) moves it to the latest commit.
    await supervisor.down(f.root, f.lanes.b);
    await supervisor.down(f.root, f.lanes.a);
    const again = await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    assert.equal(again.state, 'ready', again.error);
    base = (await loadBoard(f.root)).resourceTree.baseline;
    assert.deepEqual([base.rev, base.behind], [head(), 0], 'a restart moves it to the latest commit');
    assert.ok(fs.existsSync(path.join(dir, 'v2.txt')));
  } finally {
    await cleanup(f);
  }
});

test('a baseline whose checkout fails setup runs from the main checkout, says so, and retries on the next lane start', async () => {
  const f = await fixture();
  const yaml = path.join(f.root, '.plenum', 'lane.yaml');
  const good = fs.readFileSync(yaml, 'utf8');
  try {
    // The lane itself is already prepared; only the baseline's checkout runs this setup.
    fs.mkdirSync(path.join(f.lanes.a, '.plenum'), { recursive: true });
    fs.writeFileSync(path.join(f.lanes.a, '.plenum', 'prepared'), 'test\n');
    fs.writeFileSync(yaml, `${good}setup: node -e "console.error('TOKEN=leak'); process.exit(7)"\n`);
    const a = await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    assert.equal(a.state, 'ready', a.error);
    const slot = reg(f).slots[supervisor.baselineOwner(f.root)];
    assert.equal((await get(f.port('api', slot))).cwd, f.root, 'falls back to the main checkout');
    const notice = supervisor.getResourceNotices(f.root).find((n) => n.kind === 'baseline-fallback');
    assert.match(notice?.message ?? '', /uncommitted edits included.*setup failed \(exit 7\)/);
    assert.doesNotMatch(notice.message, /leak/, 'hook output stays out of the notice');

    fs.writeFileSync(yaml, good);
    await supervisor.down(f.root, f.lanes.a);
    assert.equal((await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true })).state, 'ready');
    assert.equal((await get(f.port('api', slot))).cwd, supervisor.canonicalPath(supervisor.baselineTreeDir(f.root)));
  } finally {
    await cleanup(f);
  }
});

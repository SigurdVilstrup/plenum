// Idle cleanup (`cleanupTick`), `getResourceHints`, registry notices, and board `resourceHints`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { alive, cleanup, fixture, get, recipe, reg, sleep, supervisor, until } from './resources-fixture.mjs';
import { loadBoard } from '../git/board.mjs';

const { isPortFree } = await import('./probes.mjs');

const key = (owner, r) => supervisor.instanceKey(owner, r);
const rowOf = (f, k) => supervisor.getInstances(f.root)[k];

async function withEnv(vars, fn) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) {
    if (v == null) delete process.env[k];
    else process.env[k] = String(v);
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v == null) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test('baseline backend and infra stay while borrowed, wait full grace after becoming idle, then stop in dependency order with notices', async () => {
  const f = await fixture();
  const events = [];
  supervisor.setStatusListener((_root, reason) => events.push(reason));
  try {
    await withEnv({ PLENUM_IDLE_GRACE_MS: 80, PLENUM_LONG_RUNNING_MS: 60_000 }, async () => {
      const a = await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
      assert.equal(a.state, 'ready', a.error);
      const baseKey = key(supervisor.baselineOwner(f.root), 'backend');
      const infraKey = key(f.root, 'infra');
      const basePid = rowOf(f, baseKey).pid;
      const infraPid = rowOf(f, infraKey).pid;

      // Stay alive even when running longer than grace while lane A borrows it.
      await sleep(120);
      const whileUsed = await supervisor.cleanupTick(f.root);
      assert.deepEqual(whileUsed.stopped, []);
      assert.ok(alive(basePid), 'baseline stays running while A is active');
      assert.ok(alive(infraPid), 'infra stays running while A is active');

      // Stopping A starts the idle clock from NOW, not from startedAt.
      await supervisor.down(f.root, f.lanes.a);
      const immediate = await supervisor.cleanupTick(f.root);
      assert.deepEqual(immediate.stopped, []);
      assert.ok(alive(basePid), 'must wait full grace after losing last dependent');
      assert.ok(alive(infraPid));

      await sleep(120);
      events.length = 0;
      const afterGrace = await supervisor.cleanupTick(f.root);
      assert.deepEqual(afterGrace.stopped, [baseKey, infraKey]);
      assert.equal(afterGrace.notices.length, 2);
      assert.equal(afterGrace.notices[0].kind, 'auto-stop');
      assert.equal(afterGrace.notices[0].key, baseKey);
      assert.match(afterGrace.notices[0].message, /backend/i);
      assert.equal(afterGrace.notices[1].key, infraKey);
      assert.ok(events.includes('cleanup'), 'cleanupTick notifies listeners');
      assert.equal(alive(basePid), false);
      assert.equal(alive(infraPid), false);
      assert.equal(rowOf(f, baseKey), undefined);
      assert.equal(rowOf(f, infraKey), undefined);
      assert.equal(reg(f).notices.length, 2);
      assert.equal(await isPortFree(f.port('api', reg(f).slots[supervisor.baselineOwner(f.root)] ?? 1)), true);
    });
  } finally {
    supervisor.setStatusListener(null);
    await cleanup(f);
  }
});

test('borrowing an idle baseline resets its idle timer; full grace applies again when B stops', async () => {
  const f = await fixture();
  try {
    await withEnv({ PLENUM_IDLE_GRACE_MS: 400, PLENUM_LONG_RUNNING_MS: 60_000 }, async () => {
      await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
      const baseKey = key(supervisor.baselineOwner(f.root), 'backend');
      const basePid = rowOf(f, baseKey).pid;
      await supervisor.down(f.root, f.lanes.a);

      // Partway through grace, B starts and borrows the same baseline.
      await sleep(50);
      await supervisor.cleanupTick(f.root);
      assert.ok(alive(basePid));
      const b = await supervisor.up(f.root, f.lanes.b, { resources: ['web'], wait: true });
      assert.equal(b.state, 'ready', b.error);
      assert.equal(rowOf(f, baseKey).pid, basePid);
      assert.equal(rowOf(f, baseKey).idleSince, undefined, 'idleSince cleared when borrowed again');

      // Past original grace + more: still stays because B uses it.
      await sleep(450);
      const tickWhileB = await supervisor.cleanupTick(f.root);
      assert.deepEqual(tickWhileB.stopped, []);
      assert.ok(alive(basePid));

      // Now B stops: full grace starts fresh from B's stop, not accumulated with A's idle time.
      await supervisor.down(f.root, f.lanes.b);
      await sleep(50);
      const tooSoon = await supervisor.cleanupTick(f.root);
      assert.deepEqual(tooSoon.stopped, []);
      assert.ok(alive(basePid), '50ms < 400ms grace after B stopped');

      await sleep(400);
      const stopped = await supervisor.cleanupTick(f.root);
      assert.ok(stopped.stopped.includes(baseKey));
      assert.equal(alive(basePid), false);
    });
  } finally {
    await cleanup(f);
  }
});

test('Protected (startedBy: user) and external instances are never stopped; Protected yields long-running hints that disappear when borrowed', async () => {
  const f = await fixture();
  try {
    await withEnv({ PLENUM_IDLE_GRACE_MS: 80, PLENUM_LONG_RUNNING_MS: 150 }, async () => {
      const prot = await supervisor.up(f.root, f.root, { wait: true });
      assert.equal(prot.state, 'ready', prot.error);
      const a = await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
      assert.equal(a.state, 'ready', a.error);

      const protBackendKey = key(f.root, 'backend');
      const protWebKey = key(f.root, 'web');
      const baseKey = key(supervisor.baselineOwner(f.root), 'backend');
      const protBackendPid = rowOf(f, protBackendKey).pid;
      const protWebPid = rowOf(f, protWebKey).pid;

      // Stop A, wait past both grace and long-running thresholds.
      await supervisor.down(f.root, f.lanes.a);
      await sleep(200);

      const res = await supervisor.cleanupTick(f.root);
      assert.deepEqual(res.stopped, [baseKey], 'only baseline backend stops; Protected and infra stay');
      assert.ok(alive(protBackendPid), 'Protected backend is never auto-stopped');
      assert.ok(alive(protWebPid), 'Protected web is never auto-stopped');
      assert.ok(alive(rowOf(f, key(f.root, 'infra')).pid), 'infra stays while Protected needs it');

      const hints = supervisor.getResourceHints(f.root);
      assert.ok(hints.some((h) => h.key === protBackendKey && h.kind === 'long-running' && h.message && Number.isFinite(h.since)), JSON.stringify(hints));
      assert.ok(hints.some((h) => h.key === protWebKey && h.kind === 'long-running' && h.message && Number.isFinite(h.since)), JSON.stringify(hints));

      const board = await loadBoard(f.root, { tier: 'light' });
      assert.deepEqual(
        board.resourceHints.map(({ key: hk, kind, since }) => ({ key: hk, kind, since })),
        hints.map(({ key: hk, kind, since }) => ({ key: hk, kind, since })),
      );
      assert.equal(board.resourceNotices.length, 1);

      // Enable protected: shared and start lane B borrowing Protected's backend -> hint on Protected's backend disappears.
      const yaml = fs.readFileSync(path.join(f.root, '.plenum', 'lane.yaml'), 'utf8');
      fs.writeFileSync(path.join(f.root, '.plenum', 'lane.yaml'), `${yaml}protected: shared\n`);
      const b = await supervisor.up(f.root, f.lanes.b, { resources: ['web'], wait: true });
      assert.equal(b.state, 'ready', b.error);
      assert.equal((await get(f.port('web', b.portSlot))).env.API, String(f.port('api', 0)));

      const hintsAfterBorrow = supervisor.getResourceHints(f.root);
      assert.equal(hintsAfterBorrow.some((h) => h.key === protBackendKey), false, 'hint disappears when a dependent borrows it');
    });
  } finally {
    await cleanup(f);
  }
});

test('external baseline yields idle hint with no active lanes, disappears when borrowed, and pins infra against auto-stop', async () => {
  const f = await fixture();
  let ext;
  try {
    await withEnv({ PLENUM_IDLE_GRACE_MS: 80, PLENUM_LONG_RUNNING_MS: 60_000 }, async () => {
      const bslot = await supervisor.ensureBaselineSlot(f.root);
      ext = http.createServer((_q, s) => s.end('{}')).listen(f.port('api', bslot));
      await until(async () => !(await isPortFree(f.port('api', bslot))));

      await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
      const baseKey = key(supervisor.baselineOwner(f.root), 'backend');
      const infraKey = key(f.root, 'infra');
      assert.equal(rowOf(f, baseKey).external, true);
      const infraPid = rowOf(f, infraKey).pid;

      await supervisor.down(f.root, f.lanes.a);
      await sleep(120);

      const tick = await supervisor.cleanupTick(f.root);
      assert.deepEqual(tick.stopped, [], 'external baseline is never stopped and pins infra');
      assert.equal(rowOf(f, baseKey).external, true);
      assert.ok(alive(infraPid));

      const hints = supervisor.getResourceHints(f.root);
      assert.ok(hints.some((h) => h.key === baseKey && h.kind === 'idle' && h.message && Number.isFinite(h.since)), JSON.stringify(hints));

      // Borrowing it again makes the idle hint disappear.
      await supervisor.up(f.root, f.lanes.b, { resources: ['web'], wait: true });
      assert.equal(supervisor.getResourceHints(f.root).some((h) => h.key === baseKey), false);
    });
  } finally {
    ext?.close();
    await cleanup(f);
  }
});

test('registry.notices keeps at most the last 20 entries', async () => {
  const f = await fixture();
  try {
    await withEnv({ PLENUM_IDLE_GRACE_MS: 10, PLENUM_LONG_RUNNING_MS: 60_000 }, async () => {
      await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
      await supervisor.down(f.root, f.lanes.a);
      // Seed 19 notices while idle instances still exist, then cleanup adds ~2 → slice(-20).
      const data = reg(f);
      data.notices = Array.from({ length: 19 }, (_, i) => ({
        id: `seed-${i}`,
        at: i,
        kind: 'auto-stop',
        key: `${f.root}::seed`,
        resource: 'backend',
        owner: f.root,
        message: `seed ${i}`,
      }));
      fs.writeFileSync(supervisor.registryPathFor(f.root), JSON.stringify(data));
      await sleep(25);
      await supervisor.cleanupTick(f.root);

      const notices = reg(f).notices;
      assert.equal(notices.length, 20);
      assert.equal(supervisor.getResourceNotices(f.root).length, 20);
      assert.ok(!notices.some((n) => n.id === 'seed-0'), 'oldest seeded notice was dropped');
    });
  } finally {
    await cleanup(f);
  }
});

test('legacy manifest (no resources): cleanupTick and getResourceHints are clean no-ops and board omits resourceHints', async () => {
  const f = await fixture({
    manifest: 'version: 1\nrun: node server.mjs WEB\nports:\n  offset: 100\n  expose:\n    web: 39556\n',
  });
  try {
    const tick = await supervisor.cleanupTick(f.root);
    assert.deepEqual(tick, { stopped: [], notices: [] });
    assert.deepEqual(supervisor.getResourceHints(f.root), []);
    assert.deepEqual(supervisor.getResourceNotices(f.root), []);
    assert.equal(fs.existsSync(supervisor.registryPathFor(f.root)), false);

    const board = await loadBoard(f.root, { tier: 'light' });
    assert.equal('resourceHints' in board, false);
    assert.equal('resourceNotices' in board, false);
  } finally {
    await cleanup(f);
  }
});

test('concurrent cleanupTicks produce one notice, and concurrent up waits cleanly while cleanupTick stops an idle baseline', async () => {
  const f = await fixture({
    stop: 'node -e "setTimeout(() => {}, 120)"',
  });
  const SUPERVISOR_URL = new URL('./supervisor.mjs', import.meta.url).href;
  try {
    await withEnv({ PLENUM_IDLE_GRACE_MS: 60, PLENUM_LONG_RUNNING_MS: 60_000 }, async () => {
      // 1. Two concurrent cleanupTicks in-process + one cross-process only record 1 notice per stopped instance.
      await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
      const baseKey = key(supervisor.baselineOwner(f.root), 'backend');
      await supervisor.down(f.root, f.lanes.a);
      await sleep(80);

      const script = `import(${JSON.stringify(SUPERVISOR_URL)}).then((s) => s.cleanupTick(${JSON.stringify(f.root)})).then((r) => { console.log(JSON.stringify(r)); process.exit(0); }, (e) => { console.error(e); process.exit(1); });`;
      const other = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'], env: process.env });
      let out = '';
      other.stdout.on('data', (d) => { out += d; });
      const otherDone = new Promise((r) => other.on('exit', r));

      const [t1, t2] = await Promise.all([supervisor.cleanupTick(f.root), supervisor.cleanupTick(f.root)]);
      assert.equal(await otherDone, 0);
      const t3 = JSON.parse(out);
      const allStopped = [...t1.stopped, ...t2.stopped, ...t3.stopped];
      assert.equal(allStopped.filter((k) => k === baseKey).length, 1, `stopped once across 3 concurrent ticks: ${JSON.stringify([t1, t2, t3])}`);
      assert.equal(reg(f).notices.filter((n) => n.key === baseKey).length, 1, 'exactly one notice recorded');

      // 2. Concurrent `up` while `cleanupTick` is mid-stop (slow stop) waits cleanly and leaves B with a live backend.
      await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
      await supervisor.down(f.root, f.lanes.a);
      await sleep(80);

      const cleanupPromise = supervisor.cleanupTick(f.root);
      await sleep(30);
      assert.equal(supervisor.getReconcileState(f.root), null, 'cleanup claim is hidden from UI reconcile state');
      const bPromise = supervisor.up(f.root, f.lanes.b, { resources: ['web'], wait: true });

      const [cRes, bRes] = await Promise.all([cleanupPromise, bPromise]);
      assert.equal(bRes.state, 'ready', bRes.error);
      const bRow = rowOf(f, baseKey);
      assert.ok(bRow && alive(bRow.pid), 'baseline backend is alive for B after race');
      const webData = await get(f.port('web', bRes.portSlot));
      const bslot = reg(f).slots[supervisor.baselineOwner(f.root)];
      assert.equal(webData.env.API, String(f.port('api', bslot)));
      assert.ok(Array.isArray(cRes.stopped));
    });
  } finally {
    await cleanup(f);
  }
});

test('empty or whitespace PLENUM_IDLE_GRACE_MS and PLENUM_LONG_RUNNING_MS fall back to 10m and 8h defaults', async () => {
  const f = await fixture();
  try {
    await withEnv({ PLENUM_IDLE_GRACE_MS: '', PLENUM_LONG_RUNNING_MS: '   ' }, async () => {
      assert.equal(supervisor.idleGraceMs(), 10 * 60 * 1000);
      assert.equal(supervisor.longRunningMs(), 8 * 60 * 60 * 1000);

      await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
      const baseKey = key(supervisor.baselineOwner(f.root), 'backend');
      const basePid = rowOf(f, baseKey).pid;
      await supervisor.down(f.root, f.lanes.a);
      await sleep(50);
      const tick = await supervisor.cleanupTick(f.root);
      assert.deepEqual(tick.stopped, [], 'empty env var must not treat grace as 0ms');
      assert.ok(alive(basePid));
    });
  } finally {
    await cleanup(f);
  }
});

test('stopBaseline/stopInstance vs cleanupTick race never emits a false auto-stop notice, and cross-process cleanupTick emits its notice even on exit 0', async () => {
  const f = await fixture();
  const SUPERVISOR_URL = new URL('./supervisor.mjs', import.meta.url).href;
  // Make backend exit 0 after a brief SIGTERM delay so `exit === 0` handler and `stopPidTree` overlap.
  const srv = path.join(f.root, 'server.mjs');
  const origServer = fs.readFileSync(srv, 'utf8');
  fs.writeFileSync(
    srv,
    `${origServer}\nprocess.on('SIGTERM', () => { setTimeout(() => process.exit(0), 80); });\n`,
  );
  try {
    await withEnv({ PLENUM_IDLE_GRACE_MS: 60, PLENUM_LONG_RUNNING_MS: 60_000 }, async () => {
      const baseKey = key(supervisor.baselineOwner(f.root), 'backend');

      // 1. In-process race: stopBaseline + cleanupTick when baseline is past grace -> stopBaseline wins, 0 notices.
      await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
      await supervisor.down(f.root, f.lanes.a);
      await sleep(80);
      const [blRes, tickAfterBl] = await Promise.all([
        supervisor.stopBaseline(f.root, { lanes: [] }),
        supervisor.cleanupTick(f.root),
      ]);
      assert.deepEqual(blRes.stopped, [baseKey]);
      assert.deepEqual(tickAfterBl.stopped, []);
      assert.equal(reg(f).notices?.length ?? 0, 0, 'no false auto-stop notice when stopBaseline won');

      // 2. Cross-process stopInstance vs cleanupTick race: only one claims `stopping` on the contested key.
      // Drop shared infra first so cleanupTick cannot legitimately auto-stop it after backend is gone.
      const infraKey = key(f.root, 'infra');
      await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
      await supervisor.down(f.root, f.lanes.a);
      await sleep(80);
      assert.equal((await supervisor.stopInstance(f.root, infraKey))?.removed, true);
      const stopPromise = supervisor.stopInstance(f.root, baseKey);
      // Wait for the claim itself — a fixed sleep is too short on slow CI runners.
      await until(() => Boolean(rowOf(f, baseKey)?.stopping));
      const tickScript = `import(${JSON.stringify(SUPERVISOR_URL)}).then((s) => s.cleanupTick(${JSON.stringify(f.root)})).then((r) => { console.log(JSON.stringify(r)); process.exit(0); }, (e) => { console.error(e); process.exit(1); });`;
      const childTick = spawn(process.execPath, ['--input-type=module', '-e', tickScript], { stdio: ['ignore', 'pipe', 'inherit'], env: process.env });
      let tickOut = '';
      childTick.stdout.on('data', (d) => { tickOut += d; });
      const tickDone = new Promise((r) => childTick.on('exit', r));

      const [stopRes, tickCode] = await Promise.all([stopPromise, tickDone]);
      assert.equal(tickCode, 0);
      const remoteTick = JSON.parse(tickOut);
      assert.equal(stopRes?.removed, true, 'stopInstance claimed stopping and removed the row');
      assert.ok(!remoteTick.stopped.includes(baseKey), `cleanupTick must not claim ${baseKey}: ${JSON.stringify(remoteTick)}`);
      assert.deepEqual(remoteTick.stopped, [], 'only the contested baseline remained; cleanupTick must report nothing');
      assert.equal((reg(f).notices || []).filter((n) => n.key === baseKey).length, 0, 'no false auto-stop notice when stopInstance won');

      // 3. Cross-process cleanupTick stops a baseline spawned by THIS process whose child exits with code 0:
      //    this process's exit === 0 handler must NOT delete the row before cleanupTick completes, so cleanupTick records 1 notice.
      await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
      await supervisor.down(f.root, f.lanes.a);
      await sleep(80);
      const childCleanup = spawn(process.execPath, ['--input-type=module', '-e', tickScript], { stdio: ['ignore', 'pipe', 'inherit'], env: process.env });
      let out3 = '';
      childCleanup.stdout.on('data', (d) => { out3 += d; });
      assert.equal(await new Promise((r) => childCleanup.on('exit', r)), 0);
      const res3 = JSON.parse(out3);
      assert.ok(res3.stopped.includes(baseKey), `cleanupTick should stop baseline: ${JSON.stringify(res3)}`);
      assert.equal(res3.notices.filter((n) => n.key === baseKey).length, 1);
      assert.equal(reg(f).notices.filter((n) => n.key === baseKey).length, 1);
    });
  } finally {
    await cleanup(f);
  }
});

test('stopBaseline does not deadlock when Protected has a narrowed selection borrowing from the baseline', async () => {
  const f = await fixture();
  try {
    const prot = await supervisor.up(f.root, f.root, { resources: ['web'], wait: true });
    assert.equal(prot.state, 'ready', prot.error);
    const baseKey = key(supervisor.baselineOwner(f.root), 'backend');
    const protWebKey = key(f.root, 'web');
    const bslot = reg(f).slots[supervisor.baselineOwner(f.root)];
    assert.equal((await get(f.port('web', 0))).env.API, String(f.port('api', bslot)));

    const ask = await supervisor.stopBaseline(f.root, { lanes: [] });
    assert.deepEqual(ask, { confirm: [f.root] });
    assert.ok(rowOf(f, baseKey)?.pid && alive(rowOf(f, baseKey).pid));
    assert.ok(rowOf(f, protWebKey)?.pid && alive(rowOf(f, protWebKey).pid));

    const res = await Promise.race([
      supervisor.stopBaseline(f.root, { lanes: [f.root] }),
      sleep(8000).then(() => 'deadlocked'),
    ]);
    assert.notEqual(res, 'deadlocked', 'stopBaseline must not deadlock on reconcileChains when stopping Protected');
    assert.deepEqual(res.lanes, [f.root]);
    assert.deepEqual(res.stopped, [baseKey]);
    assert.equal(rowOf(f, baseKey), undefined);
    assert.equal(rowOf(f, protWebKey), undefined);
    assert.equal(await isPortFree(f.port('api', bslot)), true);
    assert.equal(await isPortFree(f.port('web', 0)), true);
    assert.ok(rowOf(f, key(f.root, 'infra'))?.pid && alive(rowOf(f, key(f.root, 'infra')).pid));
  } finally {
    await cleanup(f);
  }
});

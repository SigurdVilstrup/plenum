import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { envSignature } from './manifest.mjs';
import * as supervisor from './supervisor.mjs';
import { desiredState, diffState, dependentsOf, instanceKey, baselineOwner } from './resource-plan.mjs';

const top = '/repo';
const A = '/wt/a';
const B = '/wt/b';
const C = '/wt/c';
const base = baselineOwner(top);
const k = instanceKey;

const manifest = {
  version: 1,
  run: 'x',
  ports: { offset: 10, expose: { db: 4600, api: 4601, web: 4602 } },
  resources: {
    infra: { run: 'db', shared: true, expose: ['db'] },
    backend: { run: 'api', needs: ['infra'], expose: ['api'] },
    web: { run: 'web', needs: ['backend'], expose: ['web'] },
  },
};

const P = { path: top, slot: 0, isPrimary: true, owned: null };
const lane = (path, slot, owned) => ({ path, slot, isPrimary: false, owned });
const plan = (lanes, extra = {}) => desiredState({ manifest, top, protectedMode: undefined, lanes, baselineSlot: 7, ...extra });

test('instanceKey and baselineOwner match supervisor for canonical paths', () => {
  const root = supervisor.canonicalPath(fs.mkdtempSync(`${os.tmpdir()}/plan-`));
  assert.equal(instanceKey(root, 'web'), supervisor.instanceKey(root, 'web'));
  assert.equal(baselineOwner(root), supervisor.baselineOwner(root));
  fs.rmSync(root, { recursive: true, force: true });
});

test('baselineCwd moves only baseline instances; shared infra and lanes stay put', () => {
  const d = plan([P, lane(A, 2, ['web'])], { baselineCwd: '/baseline-tree' });
  assert.equal(d.instances[k(base, 'backend')].cwd, '/baseline-tree');
  assert.equal(d.instances[k(top, 'infra')].cwd, top);
  assert.equal(d.instances[k(A, 'web')].cwd, A);
  assert.equal(d.instances[k(top, 'backend')].cwd, top);
});

test('Protected only: three instances at slot 0, sources own/shared', () => {
  const d = plan([P]);
  assert.deepEqual(Object.keys(d.instances).sort(), [k(top, 'backend'), k(top, 'infra'), k(top, 'web')]);
  for (const i of Object.values(d.instances)) {
    assert.equal(i.slot, 0);
    assert.equal(i.owner, top);
    assert.equal(i.cwd, top);
  }
  assert.equal(d.instances[k(top, 'infra')].shared, true);
  assert.equal(d.instances[k(top, 'web')].shared, false);
  assert.deepEqual(d.bindings[top], {
    backend: { key: k(top, 'backend'), source: 'own' },
    infra: { key: k(top, 'infra'), source: 'shared' },
    web: { key: k(top, 'web'), source: 'own' },
  });
  assert.deepEqual(d.instances[k(top, 'web')].needs, { backend: { key: k(top, 'backend'), slot: 0 } });
  assert.deepEqual(d.problems, []);
});

test('isolated + lane A owns web: baseline backend at baselineSlot from top; Protected untouched', () => {
  const alone = plan([P]);
  const d = plan([P, lane(A, 2, ['web'])]);
  const bk = k(base, 'backend');
  assert.deepEqual(d.instances[bk], {
    key: bk, resource: 'backend', owner: base, cwd: top, slot: 7, shared: false,
    envSig: envSignature({ infra: { key: k(top, 'infra'), slot: 0 } }),
    needs: { infra: { key: k(top, 'infra'), slot: 0 } },
  });
  assert.deepEqual(d.instances[k(A, 'web')].needs, { backend: { key: bk, slot: 7 } });
  assert.equal(d.instances[k(A, 'web')].slot, 2);
  assert.equal(d.instances[k(A, 'web')].cwd, A);
  assert.deepEqual(d.bindings[A], {
    backend: { key: bk, source: 'baseline' },
    infra: { key: k(top, 'infra'), source: 'shared' },
    web: { key: k(A, 'web'), source: 'own' },
  });
  for (const key of Object.keys(alone.instances)) assert.deepEqual(d.instances[key], alone.instances[key]);
});

test('lane B web-only reuses the one baseline backend', () => {
  const d = plan([P, lane(A, 2, ['web']), lane(B, 3, ['web'])]);
  const backends = Object.values(d.instances).filter((i) => i.resource === 'backend');
  assert.deepEqual(backends.map((i) => i.key).sort(), [k(base, 'backend'), k(top, 'backend')]);
  assert.equal(d.bindings[B].backend.key, k(base, 'backend'));
});

test('lane C owning backend + web gets its own backend at its slot', () => {
  const d = plan([P, lane(C, 4, ['backend', 'web'])]);
  assert.equal(d.instances[k(C, 'backend')].slot, 4);
  assert.equal(d.instances[k(C, 'backend')].cwd, C);
  assert.deepEqual(d.instances[k(C, 'web')].needs, { backend: { key: k(C, 'backend'), slot: 4 } });
  assert.deepEqual(d.instances[k(C, 'backend')].needs, { infra: { key: k(top, 'infra'), slot: 0 } });
  assert.ok(!(k(base, 'backend') in d.instances), 'no baseline when nothing borrows');
});

test('protectedMode shared with Protected active: lanes bind to Protected, no baseline', () => {
  const d = plan([P, lane(A, 2, ['web']), lane(B, 3, ['web'])], { protectedMode: 'shared' });
  assert.deepEqual(d.bindings[A].backend, { key: k(top, 'backend'), source: 'protected' });
  assert.deepEqual(d.bindings[B].backend, { key: k(top, 'backend'), source: 'protected' });
  assert.deepEqual(d.instances[k(A, 'web')].needs, { backend: { key: k(top, 'backend'), slot: 0 } });
  assert.ok(!Object.keys(d.instances).some((key) => key.startsWith(`${base}::`)));
});

test('protectedMode shared but Protected not active: baseline', () => {
  const d = plan([lane(A, 2, ['web'])], { protectedMode: 'shared' });
  assert.equal(d.bindings[A].backend.source, 'baseline');
  assert.ok(k(base, 'backend') in d.instances);
  assert.ok(!(k(top, 'backend') in d.instances));
});

test('protectedMode shared but Protected does not own the resource: baseline', () => {
  const d = plan([{ ...P, owned: ['web'] }, lane(A, 2, ['web'])], { protectedMode: 'shared' });
  assert.equal(d.bindings[A].backend.source, 'baseline');
  assert.equal(d.bindings[top].backend.source, 'baseline');
});

test('owned: [] is an empty set: the lane runs nothing and needs nothing', () => {
  const d = plan([lane(A, 2, [])]);
  assert.deepEqual(d.instances, {});
  assert.deepEqual(d.bindings, { [A]: {} });
});

test('a shared resource never appears under a lane owner; unknown owned names are ignored', () => {
  const d = plan([P, lane(A, 2, ['infra', 'web', 'nope']), lane(B, 3, null)]);
  for (const i of Object.values(d.instances)) {
    if (i.resource === 'infra') assert.equal(i.owner, top);
    assert.notEqual(i.resource, 'nope');
  }
  assert.deepEqual(d.bindings[A].infra, { key: k(top, 'infra'), source: 'shared' });
  assert.deepEqual(d.bindings[B].infra, { key: k(top, 'infra'), source: 'shared' });
  assert.ok(!('nope' in d.bindings[A]));
});

test('transitive needs: owning web pulls backend and infra', () => {
  const d = plan([lane(A, 2, ['web'])]);
  assert.deepEqual(Object.keys(d.bindings[A]), ['backend', 'infra', 'web']);
  assert.deepEqual(Object.keys(d.instances).sort(), [k(base, 'backend'), k(top, 'infra'), k(A, 'web')].sort());
});

test('lane-owned instances needing a shared resource resolve to the single shared instance', () => {
  const d = plan([lane(C, 4, ['backend']), lane(B, 3, ['backend'])]);
  assert.deepEqual(d.instances[k(C, 'backend')].needs, { infra: { key: k(top, 'infra'), slot: 0 } });
  assert.deepEqual(d.instances[k(B, 'backend')].needs, { infra: { key: k(top, 'infra'), slot: 0 } });
  assert.equal(Object.values(d.instances).filter((i) => i.resource === 'infra').length, 1);
});

test('diamond graph: one instance per provider, needs sorted', () => {
  const m = {
    version: 1, run: 'x',
    resources: {
      db: { run: 'db', shared: true },
      auth: { run: 'a', needs: ['db'] },
      api: { run: 'b', needs: ['db'] },
      web: { run: 'w', needs: ['auth', 'api'] },
    },
  };
  const d = desiredState({ manifest: m, top, lanes: [lane(A, 1, ['web', 'auth'])], baselineSlot: 9 });
  assert.deepEqual(Object.keys(d.instances[k(A, 'web')].needs), ['api', 'auth']);
  assert.deepEqual(d.instances[k(A, 'web')].needs.auth, { key: k(A, 'auth'), slot: 1 });
  assert.deepEqual(d.instances[k(A, 'web')].needs.api, { key: k(base, 'api'), slot: 9 });
  assert.equal(Object.values(d.instances).filter((i) => i.resource === 'db').length, 1);
  const order = diffState(d, {}).map((s) => s.key);
  assert.equal(order.at(-1), k(A, 'web'));
  assert.equal(order[0], k(top, 'db'));
});

test('cycles and unknown needs: no throw, nothing planned, problems recorded', () => {
  const cyc = { version: 1, run: 'x', resources: { a: { run: 'a', needs: ['b'] }, b: { run: 'b', needs: ['a'] } } };
  const d = desiredState({ manifest: cyc, top, lanes: [P], baselineSlot: 1 });
  assert.deepEqual(d.instances, {});
  assert.ok(d.problems.length > 0);
  const unk = { version: 1, run: 'x', resources: { a: { run: 'a', needs: ['zzz'] } } };
  assert.ok(desiredState({ manifest: unk, top, lanes: [P], baselineSlot: 1 }).problems.some((p) => p.includes('zzz')));
  assert.deepEqual(desiredState({ manifest: { version: 1, run: 'x' }, top, lanes: [P], baselineSlot: 1 }),
    { instances: {}, bindings: {}, uses: {}, problems: [], declared: [] });
});

const running = (d, key, extra = {}) => ({
  resource: d.instances[key].resource, owner: d.instances[key].owner, slot: d.instances[key].slot,
  pid: 1234, running: true, state: 'ready', startedBy: 'plenum', envSig: d.instances[key].envSig, ...extra,
});

test('diffState: start steps in dependency order infra -> backend -> web', () => {
  const d = plan([lane(A, 2, ['web'])]);
  const steps = diffState(d, {});
  assert.deepEqual(steps.map((s) => [s.op, s.key]), [
    ['start', k(top, 'infra')], ['start', k(base, 'backend')], ['start', k(A, 'web')],
  ]);
  assert.deepEqual(steps[2].dependsOn, [k(base, 'backend')]);
  assert.deepEqual(steps[0].dependsOn, []);
});

test('diffState: keep matching instances, restart a dependent whose binding slot changed', () => {
  const before = plan([P, lane(A, 2, ['web'])]);
  const actual = Object.fromEntries(Object.keys(before.instances).map((key) => [key, running(before, key)]));
  assert.ok(diffState(before, actual).every((s) => s.op === 'keep'));
  const after = plan([P, lane(A, 2, ['web'])], { baselineSlot: 6 });
  const actual2 = { ...actual, [k(base, 'backend')]: running(after, k(base, 'backend')) };
  const step = diffState(after, actual2).find((s) => s.key === k(A, 'web'));
  assert.deepEqual(step, { op: 'restart', key: k(A, 'web'), reason: 'bindings-changed', dependsOn: [k(base, 'backend')] });
});

test('diffState: not-running desired instance is started', () => {
  const d = plan([P]);
  const actual = { [k(top, 'infra')]: running(d, k(top, 'infra'), { running: false, state: 'failed', pid: null }) };
  assert.equal(diffState(d, actual).find((s) => s.key === k(top, 'infra')).op, 'start');
});

test('diffState: stop only plenum-started undesired instances, never user/external', () => {
  const d = plan([P]);
  const actual = {
    ...Object.fromEntries(Object.keys(d.instances).map((key) => [key, running(d, key, { startedBy: 'user' })])),
    [k(base, 'backend')]: { resource: 'backend', owner: base, slot: 7, running: true, startedBy: 'plenum', envSig: 'x' },
    [k(A, 'web')]: { resource: 'web', owner: A, slot: 2, running: true, startedBy: 'user', envSig: 'x' },
    [k(B, 'web')]: { resource: 'web', owner: B, slot: 3, running: false, external: true, startedBy: 'user' },
  };
  const stops = diffState(d, actual).filter((s) => s.op === 'stop');
  assert.deepEqual(stops, [{ op: 'stop', key: k(base, 'backend'), reason: 'redundant', dependsOn: [] }]);
});

test('planner is deterministic: same input, same steps and key order', () => {
  const lanes = [lane(B, 3, ['web']), P, lane(A, 2, ['web', 'backend'])];
  const a = plan(lanes);
  const b = plan([...lanes].reverse());
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(JSON.stringify(diffState(a, {})), JSON.stringify(diffState(b, {})));
});

test('diffState: an active lane\'s own user-started instances restart; external and unowned user rows get stale', () => {
  const d = plan([P]);
  const actual = {
    [k(top, 'web')]: running(d, k(top, 'web'), { startedBy: 'user', envSig: 'old' }),
    [k(top, 'backend')]: running(d, k(top, 'backend'), { startedBy: 'user', slot: 3 }),
    [k(top, 'infra')]: { resource: 'infra', owner: top, slot: 0, running: false, external: true, startedBy: 'user' },
    [k(A, 'web')]: { resource: 'web', owner: A, slot: 2, running: false, external: true, envSig: 'x' },
    [k(B, 'web')]: { resource: 'web', owner: B, slot: 3, running: true, startedBy: 'user', envSig: 'x' },
  };
  const steps = diffState(d, actual);
  // Protected (an active lane) owns these: restarting its own dependents is the feature.
  assert.deepEqual(steps.find((s) => s.key === k(top, 'web')),
    { op: 'restart', key: k(top, 'web'), reason: 'bindings-changed', dependsOn: [k(top, 'backend')] });
  assert.deepEqual(steps.find((s) => s.key === k(top, 'backend')), { op: 'restart', key: k(top, 'backend'), reason: 'slot-changed', dependsOn: [k(top, 'infra')] });
  assert.deepEqual(steps.find((s) => s.key === k(top, 'infra')), { op: 'keep', key: k(top, 'infra'), reason: 'external', dependsOn: [] });
  // A and B are not active: their rows are never touched.
  assert.ok(!steps.some((s) => s.key === k(A, 'web') || s.key === k(B, 'web')));

  // External rows and user-started rows outside the active lanes (here: a baseline someone started) get stale only.
  const d2 = plan([lane(A, 2, ['web'])]);
  const steps2 = diffState(d2, {
    [k(top, 'infra')]: { resource: 'infra', owner: top, slot: 0, running: false, external: true, startedBy: 'user', envSig: 'old' },
    [k(base, 'backend')]: running(d2, k(base, 'backend'), { startedBy: 'user', envSig: 'old' }),
    [k(A, 'web')]: running(d2, k(A, 'web'), { startedBy: 'user' }),
  });
  assert.equal(steps2.find((s) => s.key === k(top, 'infra')).op, 'stale');
  assert.equal(steps2.find((s) => s.key === k(base, 'backend')).op, 'stale');
  assert.equal(steps2.find((s) => s.key === k(A, 'web')).op, 'keep');
  assert.ok(!steps2.some((s) => s.op === 'restart' || s.op === 'stop'));
});

test('diffState stop reasons: deselected (active lane narrowed), replaced (now lent by Protected), redundant (unused)', () => {
  // A narrowed from backend+web to web: its own backend is deselected; the baseline it moves to is started.
  const narrowed = plan([lane(A, 2, ['web'])]);
  const wide = plan([lane(A, 2, ['backend', 'web'])]);
  const actual = Object.fromEntries(Object.keys(wide.instances).map((key) => [key, running(wide, key, { startedBy: key === k(top, 'infra') ? 'plenum' : 'user' })]));
  const steps = diffState(narrowed, actual);
  assert.deepEqual(steps.map((s) => [s.op, s.key, s.reason]), [
    ['keep', k(top, 'infra'), 'running'],
    ['start', k(base, 'backend'), 'missing'],
    ['restart', k(A, 'web'), 'bindings-changed'],
    ['stop', k(A, 'backend'), 'deselected'],
  ]);

  // Protected may share and runs: the baseline backend is replaced; A's web restarts onto Protected's.
  const isolated = plan([P, lane(A, 2, ['web'])]);
  const shared = plan([P, lane(A, 2, ['web'])], { protectedMode: 'shared' });
  const before = Object.fromEntries(Object.keys(isolated.instances).map((key) => [key, running(isolated, key, { startedBy: key.startsWith(base) || key === k(top, 'infra') ? 'plenum' : 'user' })]));
  assert.deepEqual(diffState(shared, before).filter((s) => s.op !== 'keep').map((s) => [s.op, s.key, s.reason]), [
    ['restart', k(A, 'web'), 'bindings-changed'],
    ['stop', k(base, 'backend'), 'replaced'],
  ]);

  // A stopped: nothing lends a backend, so the baseline is only redundant (idle cleanup decides).
  assert.deepEqual(diffState(plan([P]), before).filter((s) => s.op === 'stop').map((s) => [s.key, s.reason]), [[k(base, 'backend'), 'redundant']]);
  // A resource the recipe no longer declares is never stopped as "deselected" (left running, reported by the caller).
  const gone = { ...actual, [k(A, 'cache')]: { resource: 'cache', owner: A, slot: 2, running: true, startedBy: 'user', envSig: '' } };
  assert.ok(!diffState(narrowed, gone).some((s) => s.key === k(A, 'cache')));
  assert.deepEqual(narrowed.declared, ['backend', 'infra', 'web']);
  // External rows are never stopped, whatever the reason would be.
  const ext = { ...before, [k(base, 'backend')]: { ...before[k(base, 'backend')], external: true } };
  assert.ok(!diffState(shared, ext).some((s) => s.op === 'stop'));
});

const authManifest = {
  version: 1, run: 'x',
  resources: {
    infra: { run: 'db', shared: true },
    auth: { run: 'a', needs: ['infra'] },
    backend: { run: 'b', needs: ['auth'] },
    web: { run: 'w', needs: ['backend', 'auth'] },
  },
};
const authPlan = (lanes, protectedMode) => desiredState({ manifest: authManifest, top, protectedMode, lanes, baselineSlot: 7 });

test('uses follows the instance graph: borrowed backend pulls baseline auth even when the lane owns auth', () => {
  const d = authPlan([lane(A, 2, ['web', 'auth'])]);
  assert.equal(d.bindings[A].auth.key, k(A, 'auth'));
  assert.deepEqual(d.instances[k(base, 'backend')].needs.auth, { key: k(base, 'auth'), slot: 7 });
  assert.deepEqual(d.uses[A], [k(base, 'auth'), k(base, 'backend'), k(A, 'auth'), k(A, 'web'), k(top, 'infra')].sort());
  assert.deepEqual(dependentsOf(d, k(base, 'auth')), [A]);
  assert.deepEqual(dependentsOf(d, k(top, 'infra')), [A]);
  assert.deepEqual(dependentsOf(d, k(B, 'web')), []);
});

test('uses with protected: shared follows Protected-owned providers', () => {
  const d = authPlan([P, lane(A, 2, ['web', 'auth'])], 'shared');
  assert.deepEqual(d.uses[A], [k(A, 'auth'), k(A, 'web'), k(top, 'auth'), k(top, 'backend'), k(top, 'infra')].sort());
  assert.deepEqual(dependentsOf(d, k(top, 'auth')), [A, top].sort());
  assert.ok(!Object.keys(d.instances).some((key) => key.startsWith(`${base}::`)));
});

test('a borrowed provider needing a non-shared resource plans the baseline instance of it', () => {
  const d = authPlan([lane(A, 2, ['web'])]);
  assert.deepEqual(d.instances[k(base, 'auth')].needs, { infra: { key: k(top, 'infra'), slot: 0 } });
  assert.deepEqual(d.bindings[A].auth, { key: k(base, 'auth'), source: 'baseline' });
});

test('a lane owning backend only gets no web', () => {
  const d = plan([lane(C, 4, ['backend'])]);
  assert.ok(!Object.keys(d.instances).some((key) => key.endsWith('::web')));
  assert.ok(!('web' in d.bindings[C]));
  assert.deepEqual(d.uses[C], [k(C, 'backend'), k(top, 'infra')].sort());
});

test('uses and owned: [] / determinism', () => {
  assert.deepEqual(plan([lane(A, 2, [])]).uses, { [A]: [] });
  const lanes = [lane(B, 3, ['web']), lane(A, 2, ['web', 'auth'])];
  assert.equal(JSON.stringify(authPlan(lanes)), JSON.stringify(authPlan([...lanes].reverse())));
});

test('baselineSlot is required when a baseline instance is needed', () => {
  assert.throws(() => desiredState({ manifest, top, lanes: [lane(A, 2, ['web'])] }), /baselineSlot is required/);
  assert.doesNotThrow(() => desiredState({ manifest, top, lanes: [P] }));
});

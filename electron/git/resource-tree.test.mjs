import assert from 'node:assert/strict';
import test from 'node:test';
import { buildResourceTree } from './resource-tree.mjs';

const TOP = '/r';
const BASE = '/r/.plenum/baseline';
const RES = {
  infra: { run: 'db', shared: true },
  backend: { run: 'api', needs: ['infra'] },
  web: { run: 'web', needs: ['backend'] },
};
const row = (owner, resource, extra = {}) => [`${owner}::${resource}`, { resource, owner, startedBy: 'plenum', running: true, state: 'ready', ...extra }];
const res = (pairs) => pairs.map(([name, source]) => ({ name, source }));
const lane = (index, sources, extra = {}) => ({
  index, isPrimary: index === 0, path: index === 0 ? TOP : `/r/.worktrees/l${index}`, running: Boolean(sources), state: sources ? 'ready' : 'stopped',
  ...(sources ? { resources: res(sources) } : {}), ...extra,
});
const OWN_ALL = [['infra', 'shared'], ['backend', 'own'], ['web', 'own']];
const WEB_ONLY_BASE = [['infra', 'shared'], ['backend', 'baseline'], ['web', 'own']];
const WEB_ONLY_PROT = [['infra', 'shared'], ['backend', 'protected'], ['web', 'own']];
const tree = (o) => buildResourceTree({ resources: RES, valid: true, protectedMode: 'isolated', baselineOwner: BASE, ...o });

test('legacy recipe (no resources) and invalid resources → null', () => {
  assert.equal(buildResourceTree({ resources: null, lanes: [lane(0)], instances: {} }), null);
  assert.equal(buildResourceTree({ resources: {}, lanes: [lane(0)], instances: {} }), null);
  assert.equal(tree({ valid: false, lanes: [lane(0)], instances: {} }), null);
});

test('nothing running: the tree still has its shape, every lane plain under Infrastructure', () => {
  const t = tree({ lanes: [lane(0), lane(1), lane(2)], instances: {} });
  assert.deepEqual(t, {
    infra: { resources: ['infra'], state: 'stopped', external: false },
    protected: { index: 0, sharing: false, lanes: [] },
    baseline: null,
    lanes: [1, 2],
  });
  assert.doesNotThrow(() => JSON.stringify(t));
});

test('isolated Protected with a baseline: web-only lanes nest under the Plenum-started backend, full stack stays at the top', () => {
  const t = tree({
    lanes: [lane(0, OWN_ALL), lane(1, WEB_ONLY_BASE), lane(2, WEB_ONLY_BASE), lane(3, OWN_ALL), lane(4)],
    instances: Object.fromEntries([row(TOP, 'infra', { shared: true }), row(TOP, 'backend', { startedBy: 'user' }), row(BASE, 'backend')]),
  });
  assert.deepEqual(t, {
    infra: { resources: ['infra'], state: 'running', external: false },
    protected: { index: 0, sharing: false, lanes: [] },
    baseline: { resources: ['backend'], state: 'running', startedBy: 'plenum', lanes: [1, 2] },
    lanes: [3, 4],
  });
});

test('Infrastructure reads external only when every infra row was already running outside Plenum', () => {
  const ext = tree({ lanes: [lane(0)], instances: Object.fromEntries([row(TOP, 'infra', { shared: true, external: true })]) });
  assert.equal(ext.infra.external, true);
  const own = tree({ lanes: [lane(0)], instances: Object.fromEntries([row(TOP, 'infra', { shared: true, startedBy: 'user' })]) });
  assert.equal(own.infra.external, false);
});

test('sharing on with Protected running: borrowers nest under Protected, no baseline', () => {
  const t = tree({
    protectedMode: 'shared',
    lanes: [lane(0, OWN_ALL), lane(1, WEB_ONLY_PROT), lane(2, WEB_ONLY_PROT), lane(3, OWN_ALL)],
    instances: Object.fromEntries([row(TOP, 'infra', { shared: true }), row(TOP, 'backend', { startedBy: 'user' })]),
  });
  assert.deepEqual(t.protected, { index: 0, sharing: true, lanes: [1, 2] });
  assert.equal(t.baseline, null);
  assert.deepEqual(t.lanes, [3]);
});

test('sharing on but Protected stopped: not sharing; borrowers sit under the baseline', () => {
  const t = tree({
    protectedMode: 'shared',
    lanes: [lane(0), lane(1, WEB_ONLY_BASE)],
    instances: Object.fromEntries([row(BASE, 'backend')]),
  });
  assert.deepEqual(t.protected, { index: 0, sharing: false, lanes: [] });
  assert.deepEqual(t.baseline.lanes, [1]);
});

test('full-stack lane only: no baseline node', () => {
  const t = tree({ lanes: [lane(0), lane(1, OWN_ALL)], instances: Object.fromEntries([row(TOP, 'infra', { shared: true }), row('/r/.worktrees/l1', 'backend')]) });
  assert.equal(t.baseline, null);
  assert.deepEqual(t.lanes, [1]);
});

test('baseline starting / failed state is shown; a failed baseline with no lanes still shows', () => {
  const starting = tree({ lanes: [lane(0), lane(1, WEB_ONLY_BASE, { state: 'starting' })], instances: Object.fromEntries([row(BASE, 'backend', { state: 'starting' })]) });
  assert.equal(starting.baseline.state, 'starting');
  assert.deepEqual(starting.baseline.lanes, [1]);
  const failed = tree({ lanes: [lane(0), lane(1)], instances: Object.fromEntries([row(BASE, 'backend', { running: false, state: 'failed' })]) });
  assert.deepEqual(failed.baseline, { resources: ['backend'], state: 'failed', startedBy: 'plenum', lanes: [] });
  assert.deepEqual(failed.lanes, [1]);
  const infraFailed = tree({ lanes: [lane(0)], instances: Object.fromEntries([row(TOP, 'infra', { running: false, state: 'failed' })]) });
  assert.equal(infraFailed.infra.state, 'failed');
});

test('a stopped lane is never nested, even with stale borrowed sources', () => {
  const t = tree({ lanes: [lane(0), lane(1, WEB_ONLY_BASE, { running: false, state: 'failed' })], instances: Object.fromEntries([row(BASE, 'backend')]) });
  assert.deepEqual(t.baseline.lanes, []);
  assert.deepEqual(t.lanes, [1]);
});

test('partial borrow from the baseline and Protected: the lane sits under the baseline (stopping it affects the lane)', () => {
  const res3 = { ...RES, auth: { run: 'auth' } };
  const t = buildResourceTree({
    resources: res3, valid: true, protectedMode: 'shared', baselineOwner: BASE,
    lanes: [lane(0, OWN_ALL), lane(1, [['infra', 'shared'], ['auth', 'baseline'], ['backend', 'protected'], ['web', 'own']])],
    instances: Object.fromEntries([row(BASE, 'auth'), row(TOP, 'backend', { startedBy: 'user' })]),
  });
  assert.deepEqual(t.baseline.lanes, [1]);
  assert.deepEqual(t.protected.lanes, []);
  assert.deepEqual(t.baseline.resources, ['auth']);
});

test('an adopted (external) baseline instance reads as running and is not "started by Plenum"', () => {
  const t = tree({ lanes: [lane(0), lane(1, WEB_ONLY_BASE)], instances: Object.fromEntries([row(BASE, 'backend', { running: false, external: true, startedBy: 'user' })]) });
  assert.equal(t.baseline.state, 'running');
  assert.equal(t.baseline.startedBy, 'external');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyLaneView,
  captureLaneView,
  applyLaneView,
  switchLaneView,
  serializeLaneViews,
  asLaneViewsMap,
  syncSelectedIntoLaneViews,
  laneCommitDraft,
  setLaneCommitDraft,
  dropLaneView,
  putLaneView,
} from './lane-views.js';

function liveState(overrides = {}) {
  return {
    selectedLane: 0,
    changes: null,
    filePane: null,
    collapsedDirs: new Set(),
    commitDraft: '',
    laneViews: new Map(),
    ...overrides,
  };
}

test('emptyLaneView is closed with empty draft', () => {
  const v = emptyLaneView();
  assert.equal(v.changes, null);
  assert.equal(v.filePane, null);
  assert.deepEqual(v.collapsedDirs, []);
  assert.equal(v.commitDraft, '');
});

test('captureLaneView clones panes and folds', () => {
  const snap = captureLaneView({
    changes: { kind: 'wip', laneIndex: 1 },
    filePane: { sha: 'WORKTREE', path: 'a.ts', mode: 'diff' },
    collapsedDirs: new Set(['src']),
    commitDraft: 'wip msg',
  });
  assert.deepEqual(snap.changes, { kind: 'wip', laneIndex: 1 });
  assert.deepEqual(snap.collapsedDirs, ['src']);
  snap.changes.laneIndex = 99;
  assert.equal(snap.filePane.path, 'a.ts');
});

test('switchLaneView parks previous and restores next', () => {
  const state = liveState({
    selectedLane: 1,
    changes: { kind: 'wip', laneIndex: 1 },
    commitDraft: 'lane one',
    collapsedDirs: new Set(['a']),
  });
  assert.equal(switchLaneView(state, 2), true);
  assert.equal(state.selectedLane, 2);
  assert.equal(state.changes, null);
  assert.equal(state.commitDraft, '');
  assert.equal(state.laneViews.get(1).commitDraft, 'lane one');
  assert.deepEqual(state.laneViews.get(1).changes, { kind: 'wip', laneIndex: 1 });

  state.changes = { kind: 'commit', sha: 'abc' };
  state.commitDraft = 'lane two draft unused';
  assert.equal(switchLaneView(state, 1), true);
  assert.equal(state.selectedLane, 1);
  assert.deepEqual(state.changes, { kind: 'wip', laneIndex: 1 });
  assert.equal(state.commitDraft, 'lane one');
  assert.ok(state.collapsedDirs.has('a'));
  assert.deepEqual(state.laneViews.get(2).changes, { kind: 'commit', sha: 'abc' });
});

test('switchLaneView no-ops when index unchanged', () => {
  const state = liveState({
    selectedLane: 1,
    changes: { kind: 'wip', laneIndex: 1 },
  });
  assert.equal(switchLaneView(state, 1), false);
  assert.equal(state.laneViews.size, 0);
  assert.deepEqual(state.changes, { kind: 'wip', laneIndex: 1 });
});

test('serializeLaneViews round-trips two parked views', () => {
  const map = new Map([
    [1, { changes: { kind: 'wip', laneIndex: 1 }, filePane: null, collapsedDirs: ['x'], commitDraft: 'a' }],
    [2, { changes: { kind: 'commit', sha: 'dead' }, filePane: { sha: 'dead', path: 'f', mode: 'diff' }, collapsedDirs: [], commitDraft: '' }],
  ]);
  const plain = serializeLaneViews(map);
  const back = asLaneViewsMap(plain);
  assert.equal(back.get(1).commitDraft, 'a');
  assert.deepEqual(back.get(2).changes, { kind: 'commit', sha: 'dead' });
  plain['1'].commitDraft = 'mutated';
  assert.equal(map.get(1).commitDraft, 'a');
});

test('syncSelectedIntoLaneViews writes live slice for selected lane', () => {
  const state = liveState({
    selectedLane: 3,
    changes: { kind: 'wip', laneIndex: 3 },
    commitDraft: 'live',
  });
  syncSelectedIntoLaneViews(state);
  assert.equal(state.laneViews.get(3).commitDraft, 'live');
  assert.deepEqual(state.laneViews.get(3).changes, { kind: 'wip', laneIndex: 3 });
});

test('laneCommitDraft and setLaneCommitDraft respect selected vs parked', () => {
  const state = liveState({
    selectedLane: 1,
    commitDraft: 'selected',
    laneViews: new Map([[2, { ...emptyLaneView(), commitDraft: 'parked' }]]),
  });
  assert.equal(laneCommitDraft(state.laneViews, 1, state.selectedLane, state.commitDraft), 'selected');
  assert.equal(laneCommitDraft(state.laneViews, 2, state.selectedLane, state.commitDraft), 'parked');
  setLaneCommitDraft(state, 2, 'parked-2');
  assert.equal(state.laneViews.get(2).commitDraft, 'parked-2');
  setLaneCommitDraft(state, 1, 'selected-2');
  assert.equal(state.commitDraft, 'selected-2');
});

test('dropLaneView and putLaneView mutate the map cleanly', () => {
  let map = new Map([[1, emptyLaneView()], [2, { ...emptyLaneView(), commitDraft: 'x' }]]);
  map = dropLaneView(map, 1);
  assert.equal(map.has(1), false);
  map = putLaneView(map, 2, emptyLaneView());
  assert.equal(map.get(2).commitDraft, '');
});

test('applyLaneView restores Set folds', () => {
  const s = liveState();
  applyLaneView(s, {
    changes: null,
    filePane: null,
    collapsedDirs: ['lib'],
    commitDraft: '',
  });
  assert.ok(s.collapsedDirs instanceof Set);
  assert.ok(s.collapsedDirs.has('lib'));
});

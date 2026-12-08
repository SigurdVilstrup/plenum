import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldFreeze,
  evictOldest,
  markFrozen,
  WARM_MAX,
  emptyViewChrome,
  captureViewChrome,
  applyChromeToEntry,
  boardsEqual,
} from './warm-tabs.js';

test('shouldFreeze after ttl', () => {
  assert.equal(shouldFreeze(0, 119_999, 120_000), false);
  assert.equal(shouldFreeze(0, 120_000, 120_000), true);
});

test('evictOldest keeps newest leftAt up to max', () => {
  const m = new Map([
    ['a', { leftAt: 1 }],
    ['b', { leftAt: 3 }],
    ['c', { leftAt: 2 }],
    ['d', { leftAt: 4 }],
    ['e', { leftAt: 0 }],
  ]);
  const out = evictOldest(m, 4);
  assert.equal(out.size, 4);
  assert.equal(out.has('e'), false);
  assert.equal(out.has('d'), true);
});

test('markFrozen clears timer and sets frozen', () => {
  const entry = { frozen: false, timerId: setInterval(() => {}, 99999) };
  markFrozen(entry);
  assert.equal(entry.frozen, true);
  assert.equal(entry.timerId, null);
});

test('WARM_MAX is 8', () => {
  assert.equal(WARM_MAX, 8);
});

test('evictOldest clears the evicted entry timer', () => {
  const e = { leftAt: 1, timerId: setInterval(() => {}, 1e6), frozen: false };
  evictOldest(new Map([['a', e], ['b', { leftAt: 2 }]]), 1);
  assert.equal(e.timerId, null);
  assert.equal(e.frozen, true);
});

test('captureViewChrome clones selection and panes', () => {
  const chrome = captureViewChrome({
    selectedLane: 2,
    changes: { kind: 'commit', sha: 'abc' },
    filePane: { sha: 'abc', path: 'a.ts', mode: 'diff' },
    collapsedDirs: new Set(['src']),
    commitDraft: 'wip',
    laneViews: new Map(),
    historyLimit: 240,
    branchesOpen: false,
    conflictRoot: '/tmp/x',
  }, 420);
  assert.equal(chrome.selectedLane, 2);
  assert.deepEqual(chrome.changes, { kind: 'commit', sha: 'abc' });
  assert.deepEqual(chrome.collapsedDirs, ['src']);
  assert.equal(chrome.graphScrollTop, 420);
  assert.equal(chrome.laneViews['2'].commitDraft, 'wip');
  chrome.changes.sha = 'mutated';
  assert.equal(chrome.filePane.path, 'a.ts');
});

test('emptyViewChrome is a closed cold tab', () => {
  const e = emptyViewChrome();
  assert.equal(e.changes, null);
  assert.equal(e.historyLimit, 120);
  assert.equal(e.branchesOpen, true);
  assert.deepEqual(e.laneViews, {});
});

test('applyChromeToEntry writes onto warm entry', () => {
  const entry = { path: '/r', board: null };
  applyChromeToEntry(entry, captureViewChrome({
    selectedLane: 1,
    changes: { kind: 'wip', laneIndex: 1 },
    filePane: null,
    collapsedDirs: [],
    commitDraft: '',
    laneViews: new Map([
      [2, { changes: null, filePane: null, collapsedDirs: [], commitDraft: 'other' }],
    ]),
    historyLimit: 120,
    branchesOpen: true,
    conflictRoot: null,
  }, 12));
  assert.equal(entry.selectedLane, 1);
  assert.deepEqual(entry.changes, { kind: 'wip', laneIndex: 1 });
  assert.equal(entry.graphScrollTop, 12);
  assert.equal(entry.laneViews['1'].changes.kind, 'wip');
  assert.equal(entry.laneViews['2'].commitDraft, 'other');
});

test('boardsEqual ignores readAt, tier, displayRoot, and lane displayPath', () => {
  const a = {
    root: '/repo',
    readAt: 1000,
    tier: 'local',
    displayRoot: '~/repo',
    lanes: [{ index: 0, path: '/repo', head: 'abc', dirty: 0, displayPath: '~/repo' }],
    commits: [{ id: 'abc', lane: 0, subject: 'init', parents: [] }],
  };
  const b = {
    root: '/repo',
    readAt: 2500,
    tier: 'full',
    lanes: [{ index: 0, path: '/repo', head: 'abc', dirty: 0 }],
    commits: [{ id: 'abc', lane: 0, subject: 'init', parents: [] }],
  };
  assert.equal(boardsEqual(a, b), true);
});

test('boardsEqual detects lane, commit, or origin changes', () => {
  const base = () => ({
    root: '/repo',
    readAt: 1,
    origin: { status: 'ok' },
    lanes: [{ index: 0, path: '/repo', head: 'abc', dirty: 0, dirtyFiles: [] }],
    commits: [{ id: 'abc', lane: 0, subject: 'init', parents: [] }],
  });
  const dirtyChanged = base();
  dirtyChanged.lanes[0].dirty = 1;
  assert.equal(boardsEqual(base(), dirtyChanged), false);

  const originChanged = base();
  originChanged.origin = { status: 'missing' };
  assert.equal(boardsEqual(base(), originChanged), false);

  const commitAdded = base();
  commitAdded.commits.unshift({ id: 'def', lane: 0, subject: 'next', parents: ['abc'] });
  assert.equal(boardsEqual(base(), commitAdded), false);
});

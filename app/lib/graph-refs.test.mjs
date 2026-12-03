import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  visibleRefs,
  maxRefsForWidth,
  defaultGraphRefPriority,
  normalizeGraphRefPriority,
  moveGraphRefPriority,
} from './graph-refs.js';

test('maxRefsForWidth scales with column width', () => {
  assert.equal(maxRefsForWidth(40), 1);
  assert.ok(maxRefsForWidth(200) >= 2);
  assert.ok(maxRefsForWidth(900) <= 8);
});

test('normalizeGraphRefPriority fills defaults with tags first', () => {
  assert.deepEqual(normalizeGraphRefPriority(null)[0], 'tag');
  assert.deepEqual(normalizeGraphRefPriority(['remote', 'tag'])[0], 'remote');
  assert.ok(normalizeGraphRefPriority(['remote', 'tag']).includes('current'));
});

test('moveGraphRefPriority swaps neighbors', () => {
  const cur = defaultGraphRefPriority();
  const next = moveGraphRefPriority(cur, 'tag', 1);
  assert.equal(next[0], 'current');
  assert.equal(next[1], 'tag');
  assert.deepEqual(moveGraphRefPriority(cur, 'tag', -1), cur);
});

test('pins current and fills remaining by priority (tags before locals)', () => {
  const refs = [
    { name: 'a', tag: false },
    { name: 'v1', tag: true },
    { name: 'c', tag: false },
  ];
  const { shown, overflow } = visibleRefs(refs, {
    max: 2,
    currentBranch: 'c',
    priority: defaultGraphRefPriority(),
  });
  assert.equal(shown[0].name, 'c');
  assert.equal(shown[1].name, 'v1');
  assert.equal(overflow, 1);
});

test('puts drift on current tip and never invents a remote pill there', () => {
  const local = [{ name: 'feat', tag: false }];
  const sync = visibleRefs(local, {
    max: 3,
    currentBranch: 'feat',
    upstream: 'origin/feat',
    upstreamAhead: 0,
    upstreamBehind: 0,
  });
  assert.equal(sync.shown.length, 1);
  assert.ok(!sync.ranked.some((r) => r.name === 'origin/feat'));

  const drift = visibleRefs(local, {
    max: 3,
    currentBranch: 'feat',
    upstream: 'origin/feat',
    upstreamAhead: 1,
    upstreamBehind: 0,
  });
  assert.ok(!drift.ranked.some((r) => r.name === 'origin/feat'));
  assert.equal(drift.shown.find((r) => r.name === 'feat').driftAhead, 1);
});

test('keeps drifted upstream on its own tip (not stripped from history rows)', () => {
  const remoteTip = [{ name: 'origin/feat', remote: true, tag: false }];
  const { ranked, shown } = visibleRefs(remoteTip, {
    max: 3,
    currentBranch: 'feat',
    upstream: 'origin/feat',
    upstreamAhead: 1,
    upstreamBehind: 0,
  });
  assert.ok(ranked.some((r) => r.name === 'origin/feat'));
  assert.equal(shown[0].name, 'origin/feat');
  assert.equal(shown[0].driftAhead || 0, 0);
});

test('strips in-sync upstream if present in refs', () => {
  const refs = [
    { name: 'feat' },
    { name: 'origin/feat', remote: true },
  ];
  const { shown, ranked } = visibleRefs(refs, {
    max: 3,
    currentBranch: 'feat',
    upstream: 'origin/feat',
    upstreamAhead: 0,
    upstreamBehind: 0,
  });
  assert.ok(!ranked.some((r) => r.name === 'origin/feat'));
  assert.equal(shown[0].name, 'feat');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  visibleRefs,
  maxRefsForWidth,
  isShortRef,
  estimateRefWidth,
  minRefWidth,
  defaultGraphRefPriority,
  normalizeGraphRefPriority,
  moveGraphRefPriority,
} from './graph-refs.js';

test('maxRefsForWidth scales with column width', () => {
  assert.equal(maxRefsForWidth(40), 1);
  assert.ok(maxRefsForWidth(200) >= 2);
  assert.ok(maxRefsForWidth(900) <= 8);
});

test('normalizeGraphRefPriority fills defaults in shipping order', () => {
  assert.deepEqual(
    normalizeGraphRefPriority(null),
    ['current', 'primary', 'worktree', 'driftedRemote', 'tag', 'local', 'remote'],
  );
  assert.deepEqual(normalizeGraphRefPriority(['remote', 'tag'])[0], 'remote');
  assert.ok(normalizeGraphRefPriority(['remote', 'tag']).includes('current'));
});

test('moveGraphRefPriority swaps neighbors', () => {
  const cur = defaultGraphRefPriority();
  const next = moveGraphRefPriority(cur, 'current', 1);
  assert.equal(next[0], 'primary');
  assert.equal(next[1], 'current');
  assert.deepEqual(moveGraphRefPriority(cur, 'current', -1), cur);
});

test('pins current into visible set while honoring priority display order', () => {
  const refs = [
    { name: 'a', tag: false },
    { name: 'v1', tag: true },
    { name: 'c', tag: false },
  ];
  const tagsFirst = visibleRefs(refs, {
    max: 2,
    currentBranch: 'c',
    priority: ['tag', 'current', 'driftedRemote', 'primary', 'worktree', 'local', 'remote'],
  });
  assert.deepEqual(tagsFirst.shown.map((r) => r.name), ['v1', 'c']);
  assert.equal(tagsFirst.overflow, 1);

  const currentFirst = visibleRefs(refs, {
    max: 2,
    currentBranch: 'c',
    priority: defaultGraphRefPriority(),
  });
  assert.deepEqual(currentFirst.shown.map((r) => r.name), ['c', 'v1']);
  assert.equal(currentFirst.overflow, 1);

  const tight = visibleRefs(refs, {
    max: 1,
    currentBranch: 'c',
    priority: ['tag', 'current', 'driftedRemote', 'primary', 'worktree', 'local', 'remote'],
  });
  assert.deepEqual(tight.shown.map((r) => r.name), ['c']);
  assert.equal(tight.overflow, 2);
});

test('does not confuse a tag or remote with the current branch of the same name', () => {
  const refs = [
    { name: 'main', tag: true },
    { name: 'main', tag: false },
  ];
  const { shown } = visibleRefs(refs, {
    max: 2,
    currentBranch: 'main',
    upstream: 'origin/main',
    upstreamAhead: 1,
    priority: defaultGraphRefPriority(),
  });
  assert.equal(shown[0].tag, false);
  assert.equal(shown[0].driftAhead, 1);
  assert.equal(shown[1].tag, true);
  assert.equal(shown[1].driftAhead || 0, 0);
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

test('short refs like main and master keep full min width while long refs budget down', () => {
  assert.equal(isShortRef({ name: 'main' }), true);
  assert.equal(isShortRef({ name: 'master' }), true);
  assert.equal(isShortRef({ name: 'feat/very-long-branch' }), false);
  assert.equal(minRefWidth({ name: 'main' }), estimateRefWidth({ name: 'main' }));
  assert.equal(minRefWidth({ name: 'master' }), estimateRefWidth({ name: 'master' }));
  assert.ok(minRefWidth({ name: 'feat/very-long-branch' }) < estimateRefWidth({ name: 'feat/very-long-branch' }));
});

test('width-budgeted visibleRefs fits short pairs and avoids cramming long neighbors', () => {
  const pair = [
    { name: 'main', primary: true },
    { name: 'v0.4.15', tag: true },
  ];
  const fitBoth = visibleRefs(pair, { labelsWidth: 148, currentBranch: 'main' });
  assert.deepEqual(fitBoth.shown.map((r) => r.name), ['main', 'v0.4.15']);
  assert.equal(fitBoth.overflow, 0);

  const crowded = [
    { name: 'main', primary: true },
    { name: 'feat/very-long-branch-name' },
    { name: 'origin/main', remote: true },
  ];
  const atDefault = visibleRefs(crowded, { labelsWidth: 148, currentBranch: 'main' });
  assert.deepEqual(atDefault.shown.map((r) => r.name), ['main']);
  assert.equal(atDefault.overflow, 2);

  const atWider = visibleRefs(crowded, { labelsWidth: 190, currentBranch: 'main' });
  assert.deepEqual(atWider.shown.map((r) => r.name), ['main', 'feat/very-long-branch-name']);
  assert.equal(atWider.overflow, 1);
});

test('a current branch with no remote copy carries the unpushed count on its pill', () => {
  const refs = [{ name: 'feat/x' }, { name: 'main', primary: true }];
  const on = visibleRefs(refs, { currentBranch: 'feat/x', unpushed: 3 });
  assert.equal(on.shown.find((r) => r.name === 'feat/x').driftUnpushed, 3);
  const off = visibleRefs(refs, { currentBranch: 'feat/x' });
  assert.ok(!off.shown.some((r) => r.driftUnpushed));
});

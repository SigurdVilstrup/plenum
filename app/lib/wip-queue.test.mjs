import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyOptimisticBoardOps,
  applyOptimisticDirtyFiles,
  createBoardSeqGuard,
  createWipQueueManager,
  mergeTieredBoard,
  transformDirtyCode,
} from './wip-queue.js';

test('transformDirtyCode and applyOptimisticDirtyFiles cover untracked, modified, and path scoping', () => {
  assert.equal(transformDirtyCode('??', 'stage'), 'A ');
  assert.equal(transformDirtyCode(' M', 'stage'), 'M ');
  assert.equal(transformDirtyCode('MM', 'stage'), 'M ');
  assert.equal(transformDirtyCode('A ', 'unstage'), '??');
  assert.equal(transformDirtyCode('M ', 'unstage'), ' M');

  const files = [
    { path: 'a.js', code: '??', added: 1, deleted: 0 },
    { path: 'b.js', code: ' M', added: 2, deleted: 1 },
  ];
  const afterA = applyOptimisticDirtyFiles(files, { action: 'stage', paths: ['a.js'] });
  assert.deepEqual(afterA.map((f) => f.code), ['A ', ' M']);
  const afterAll = applyOptimisticDirtyFiles(afterA, { action: 'stage', paths: [] });
  assert.deepEqual(afterAll.map((f) => f.code), ['A ', 'M ']);
  const afterUnstage = applyOptimisticDirtyFiles(afterAll, { action: 'unstage', paths: ['a.js'] });
  assert.deepEqual(afterUnstage.map((f) => f.code), ['??', 'M ']);
});

test('mergeTieredBoard preserves local readiness/commits while carrying over origin', () => {
  const prev = {
    root: '/r',
    tier: 'full',
    teamRef: 'origin/main',
    origin: { status: 'ok', display: 'github.com/o/r' },
    commits: [{ id: 'abc' }],
    branches: [{ name: 'main' }],
    lanes: [{ path: '/r/wt', head: '111', dirty: 0, readiness: 'safe' }],
  };
  const local = {
    root: '/r',
    tier: 'local',
    teamRef: 'origin/main',
    origin: { status: 'unknown', display: '' },
    commits: [{ id: 'def' }],
    branches: [{ name: 'main' }, { name: 'feat/x' }],
    lanes: [{ path: '/r/wt', head: '222', dirty: 0, readiness: 'unmerged' }],
  };
  const merged = mergeTieredBoard(local, prev);
  assert.equal(merged.origin.status, 'ok');
  assert.equal(merged.commits[0].id, 'def');
  assert.equal(merged.branches.length, 2);
  assert.equal(merged.lanes[0].readiness, 'unmerged');
});

test('createBoardSeqGuard rejects stale sequence numbers', () => {
  const guard = createBoardSeqGuard();
  const s0 = guard.current('tab-1');
  assert.equal(guard.accept('tab-1', s0), true);
  const s1 = guard.bump('tab-1');
  assert.equal(guard.accept('tab-1', s0), false);
  assert.equal(guard.accept('tab-1', s1), true);
});

test('wipQueue serializes rapid clicks, defers settle until drained, and rolls back on failure', async () => {
  const q = createWipQueueManager();
  const baseBoard = {
    root: '/r',
    lanes: [
      { index: 0, dirty: 0, dirtyFiles: [] },
      {
        index: 1,
        dirty: 2,
        dirtyFiles: [
          { path: 'a.js', code: '??' },
          { path: 'b.js', code: ' M' },
        ],
      },
    ],
  };

  const optSnapshots = [];
  const settles = [];
  const rollbacks = [];
  let releaseFirst;
  let calls = 0;

  const p1 = q.enqueue({
    tabId: 't1',
    laneIndex: 1,
    op: { action: 'stage', paths: ['a.js'] },
    baseBoard,
    runIpc: async () => {
      calls += 1;
      await new Promise((r) => { releaseFirst = r; });
      return applyOptimisticBoardOps(baseBoard, 1, [{ action: 'stage', paths: ['a.js'] }]);
    },
    onOptimistic: (b) => optSnapshots.push(b.lanes[1].dirtyFiles.map((f) => f.code)),
    onSettle: (b) => settles.push(b.lanes[1].dirtyFiles.map((f) => f.code)),
    onRollback: (b, e) => rollbacks.push({ b, e }),
  });

  const p2 = q.enqueue({
    tabId: 't1',
    laneIndex: 1,
    op: { action: 'stage', paths: ['b.js'] },
    baseBoard,
    runIpc: async () => {
      calls += 1;
      return applyOptimisticBoardOps(baseBoard, 1, [
        { action: 'stage', paths: ['a.js'] },
        { action: 'stage', paths: ['b.js'] },
      ]);
    },
    onOptimistic: (b) => optSnapshots.push(b.lanes[1].dirtyFiles.map((f) => f.code)),
    onSettle: (b) => settles.push(b.lanes[1].dirtyFiles.map((f) => f.code)),
    onRollback: (b, e) => rollbacks.push({ b, e }),
  });

  assert.deepEqual(optSnapshots, [
    ['A ', ' M'],
    ['A ', 'M '],
  ]);
  assert.equal(q.hasPendingLane('t1', 1), true);
  assert.equal(settles.length, 0);

  releaseFirst();
  await Promise.all([p1, p2]);
  await q.drainLane('t1', 1);
  assert.equal(calls, 2);
  assert.equal(q.hasPendingLane('t1', 1), false);
  assert.deepEqual(settles, [['A ', 'M ']]);
  assert.equal(rollbacks.length, 0);

  // Failure on 2nd queued item rolls back to confirmed state after 1st item
  let failSecond = true;
  let releaseItem1;
  const r1 = q.enqueue({
    tabId: 't1',
    laneIndex: 1,
    op: { action: 'stage', paths: ['a.js'] },
    baseBoard,
    runIpc: async () => {
      await new Promise((r) => { releaseItem1 = r; });
      return applyOptimisticBoardOps(baseBoard, 1, [{ action: 'stage', paths: ['a.js'] }]);
    },
    onOptimistic: () => {},
    onSettle: () => {},
    onRollback: (b, e) => rollbacks.push({ codes: b.lanes[1].dirtyFiles.map((f) => f.code), msg: e.message }),
  });
  const r2 = q.enqueue({
    tabId: 't1',
    laneIndex: 1,
    op: { action: 'stage', paths: ['b.js'] },
    baseBoard,
    runIpc: async () => {
      if (failSecond) throw new Error('index lock');
    },
    onOptimistic: () => {},
    onSettle: () => {},
    onRollback: (b, e) => rollbacks.push({ codes: b.lanes[1].dirtyFiles.map((f) => f.code), msg: e.message }),
  });
  const r3 = q.enqueue({
    tabId: 't1',
    laneIndex: 1,
    op: { action: 'stage', paths: ['b.js'] },
    baseBoard,
    runIpc: async () => { throw new Error('should not run'); },
    onOptimistic: () => {},
    onSettle: () => {},
    onRollback: (b, e) => rollbacks.push({ codes: b.lanes[1].dirtyFiles.map((f) => f.code), msg: e.message }),
  });
  releaseItem1();
  await r1;
  await assert.rejects(r2, /index lock/);
  await assert.rejects(r3, /index lock/);
  assert.equal(q.hasPendingTab('t1'), false);
  assert.deepEqual(rollbacks, [{ codes: ['A ', ' M'], msg: 'index lock' }]);
});

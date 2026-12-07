import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  firstLine,
  splitMessageTail,
  reconcileProgressModel,
  reconcileSettledNotice,
  laneNotices,
  createRefreshCoalescer,
} from './reconcile-ui.js';

test('firstLine and splitMessageTail extract headline and log tail cleanly', () => {
  assert.equal(firstLine('\n  Starting backend for feat/alpha  \nsecond line'), 'Starting backend for feat/alpha');
  assert.equal(firstLine(''), '');
  assert.deepEqual(splitMessageTail('single line'), { headline: 'single line', tail: '' });
  assert.deepEqual(
    splitMessageTail("Couldn't switch to its own backend. Still using the shared backend.\nboom-API cannot start\nstack line 2"),
    {
      headline: "Couldn't switch to its own backend. Still using the shared backend.",
      tail: 'boom-API cannot start\nstack line 2',
    },
  );
});

test('reconcileProgressModel returns null when empty and maps step states and progress counts', () => {
  assert.equal(reconcileProgressModel(null), null);
  assert.equal(reconcileProgressModel({ id: '1', steps: [] }), null);

  const model = reconcileProgressModel({
    id: 'r1',
    reason: 'selection',
    steps: [
      { key: 'a::backend', op: 'start', resource: 'backend', state: 'done', message: 'Starting backend for feat/alpha' },
      { key: 'a::web', op: 'restart', resource: 'web', state: 'running', message: 'Restarting web on feat/alpha to use the new backend' },
      { key: 'b::backend', op: 'stop', resource: 'backend', state: 'pending', message: 'Stopping backend on feat/alpha: no longer selected' },
    ],
  });
  assert.equal(model.title, 'Applying changes');
  assert.equal(model.doneCount, 1);
  assert.equal(model.totalCount, 3);
  assert.deepEqual(
    model.steps.map((s) => [s.state, s.headline]),
    [
      ['done', 'Starting backend for feat/alpha'],
      ['running', 'Restarting web on feat/alpha to use the new backend'],
      ['pending', 'Stopping backend on feat/alpha: no longer selected'],
    ],
  );
});

test('reconcileSettledNotice formats selection, manifest, switch-failed warning, and failed lane notices', () => {
  const board = {
    lanes: [
      { index: 0, name: 'main', path: '/repo', state: 'ready' },
      { index: 1, name: 'feat/alpha', path: '/repo/.worktrees/alpha', state: 'ready' },
    ],
  };

  assert.deepEqual(
    reconcileSettledNotice({
      reason: 'selection',
      steps: [{ state: 'done', lanes: ['/repo/.worktrees/alpha'], message: 'Starting backend for feat/alpha' }],
    }, board),
    { text: 'Updated resources for feat/alpha', kind: 'ok' },
  );

  assert.deepEqual(
    reconcileSettledNotice({
      reason: 'manifest',
      steps: [{ state: 'done', lanes: ['/repo/.worktrees/alpha'], message: 'Restarting web on feat/alpha' }],
    }, board),
    { text: 'Applied recipe changes', kind: 'ok' },
  );

  assert.equal(
    reconcileSettledNotice({
      reason: 'up',
      steps: [{ state: 'done', lanes: ['/repo/.worktrees/alpha'], message: 'Starting web for feat/alpha' }],
    }, board),
    null,
  );

  const warnedBoard = {
    lanes: [
      {
        index: 1,
        name: 'feat/alpha',
        path: '/repo/.worktrees/alpha',
        state: 'ready',
        warnings: [{ code: 'switch-failed', message: "Couldn't switch to its own backend. Still using the shared backend.\nboom-API" }],
      },
    ],
  };
  assert.deepEqual(
    reconcileSettledNotice({
      reason: 'selection',
      steps: [{ state: 'failed', lanes: ['/repo/.worktrees/alpha'], message: 'backend failed to start: boom-API' }],
    }, warnedBoard),
    { text: "Couldn't switch to its own backend. Still using the shared backend.", kind: 'warn' },
  );

  const failedBoard = {
    lanes: [
      {
        index: 1,
        name: 'feat/alpha',
        path: '/repo/.worktrees/alpha',
        state: 'failed',
        error: 'web failed to restart: boom-WEB\nlog line 1',
      },
    ],
  };
  assert.deepEqual(
    reconcileSettledNotice({
      reason: 'selection',
      steps: [{ state: 'failed', lanes: ['/repo/.worktrees/alpha'], message: 'web failed to restart: boom-WEB' }],
    }, failedBoard),
    { text: 'feat/alpha: web failed to restart: boom-WEB', kind: 'bad' },
  );
});

test('laneNotices combines failed error with warnings and preserves tail', () => {
  assert.deepEqual(laneNotices({ state: 'ready' }), []);

  const notices = laneNotices({
    state: 'failed',
    error: 'web failed to restart: exit 1\nerr line 1\nerr line 2',
    warnings: [
      { code: 'resource-undeclared', message: 'cache is no longer in the recipe; it keeps running until the lane stops' },
    ],
  });
  assert.equal(notices.length, 2);
  assert.deepEqual(notices[0], {
    kind: 'bad',
    code: 'failed',
    headline: 'web failed to restart: exit 1',
    tail: 'err line 1\nerr line 2',
    full: 'web failed to restart: exit 1\nerr line 1\nerr line 2',
  });
  assert.deepEqual(notices[1], {
    kind: 'warn',
    code: 'resource-undeclared',
    headline: 'cache is no longer in the recipe; it keeps running until the lane stops',
    tail: '',
    full: 'cache is no longer in the recipe; it keeps running until the lane stops',
  });
});

test('createRefreshCoalescer: overlapping caller awaits trailing pass and promotes loud', async () => {
  const coalescer = createRefreshCoalescer();
  const calls = [];
  let releaseFirst;
  let releaseSecond;
  const firstGate = new Promise((r) => { releaseFirst = r; });
  const secondGate = new Promise((r) => { releaseSecond = r; });

  let settled1 = false;
  let settled2 = false;
  const fn = async ({ loud }) => {
    calls.push({ n: calls.length + 1, loud });
    if (calls.length === 1) await firstGate;
    else await secondGate;
  };

  const p1 = coalescer.run('tab-1', fn, { loud: false }).then(() => { settled1 = true; });
  await Promise.resolve();
  assert.equal(calls.length, 1);

  const p2 = coalescer.run('tab-1', fn, { loud: true }).then(() => { settled2 = true; });
  assert.equal(coalescer.hasPending('tab-1'), true);

  // Finishing pass #1 must NOT settle p2 before trailing pass #2 finishes.
  releaseFirst();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].loud, true);
  assert.equal(settled1, false);
  assert.equal(settled2, false);

  releaseSecond();
  await Promise.all([p1, p2]);
  assert.equal(settled1, true);
  assert.equal(settled2, true);
  assert.equal(coalescer.hasPending('tab-1'), false);
  assert.equal(coalescer.isInFlight('tab-1'), false);
});

test('createRefreshCoalescer: tab/root switch aborts trailing pass and clears pending state', async () => {
  const coalescer = createRefreshCoalescer();
  let activeRoot = '/repo-a';
  let releaseFirst;
  const firstGate = new Promise((r) => { releaseFirst = r; });
  let count = 0;

  const fn = async () => {
    count += 1;
    if (count === 1) await firstGate;
  };

  const p1 = coalescer.run('tab-1', fn, { canContinue: () => activeRoot === '/repo-a' });
  await Promise.resolve();
  const p2 = coalescer.run('tab-1', fn, { canContinue: () => activeRoot === '/repo-a' });
  assert.equal(coalescer.hasPending('tab-1'), true);

  // Switch root while pass #1 is still in flight.
  activeRoot = '/repo-b';
  releaseFirst();
  await Promise.all([p1, p2]);

  assert.equal(count, 1, 'trailing pass does not run after root switch');
  assert.equal(coalescer.hasPending('tab-1'), false, 'pending cleared on bail-out');
  assert.equal(coalescer.isInFlight('tab-1'), false);
});

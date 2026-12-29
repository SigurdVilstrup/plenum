import test from 'node:test';
import assert from 'node:assert/strict';
import { createReminderSweep, notificationFor, revealWindow } from './reminder-sweep.mjs';

const lane = (name, ageHours = 30, extra = {}) => ({ index: 1, path: `/r/${name}`, folder: name, branch: name, ageHours, readiness: 'wip', ...extra });

function setup({ enabled = true, boards, afterH = 12 }) {
  const calls = { notified: [], saved: null, swept: [] };
  const sweep = createReminderSweep({
    enabled: () => enabled,
    openRoots: () => Object.keys(boards),
    loadBoard: async (root) => { const b = boards[root]; if (b instanceof Error) throw b; return { lanes: b }; },
    loadState: () => ({}),
    saveState: (s) => { calls.saved = s; },
    notify: (l) => calls.notified.push(l),
    onSwept: (r) => calls.swept.push(r),
    afterH,
    now: () => 1e9,
  });
  return { sweep, calls };
}

test('pref off: nothing is loaded or notified', async () => {
  const { sweep, calls } = setup({ enabled: false, boards: { '/r': [lane('a')] } });
  await sweep();
  assert.deepEqual(calls.notified, []);
  assert.equal(calls.saved, null);
});

test('one old lane gives one notification', async () => {
  const { sweep, calls } = setup({ boards: { '/r': [lane('a')] } });
  await sweep();
  assert.equal(calls.notified.length, 1);
  assert.equal(calls.notified[0].length, 1);
  assert.deepEqual(calls.swept, ['/r']);
});

test('several old lanes are grouped in one notification', async () => {
  const { sweep, calls } = setup({ boards: { '/r': [lane('a'), lane('b')], '/s': [lane('c')] } });
  await sweep();
  assert.equal(calls.notified.length, 1);
  assert.equal(calls.notified[0].length, 3);
});

test('a failing repo does not stop the others', async () => {
  const { sweep, calls } = setup({ boards: { '/bad': new Error('boom'), '/r': [lane('a')] } });
  await sweep();
  assert.equal(calls.notified[0].length, 1);
  assert.deepEqual(calls.swept, ['/r']);
});

test('notification text', () => {
  const one = { label: 'a', ageHours: 13.7, landed: false };
  assert.deepEqual(notificationFor([one], 12), { title: 'a', body: 'Open for 13h. Finish or snooze?' });
  assert.equal(notificationFor([{ ...one, landed: true }], 12).body, 'Already merged. Clean it up?');
  assert.deepEqual(notificationFor([one, one], 12), { title: 'Old lanes', body: '2 lanes have been open over 12 hours' });
});

test('a throwing saveState does not reject the sweep', async () => {
  const sweep = createReminderSweep({
    enabled: () => true, openRoots: () => ['/r'], loadBoard: async () => ({ lanes: [lane('a')] }),
    loadState: () => ({}), saveState: () => { throw new Error('disk full'); }, notify: () => {}, afterH: 12, now: () => 1e9,
  });
  await sweep();
});

test('the sweep skips lanes on the board\'s team branch', async () => {
  const notified = [];
  const sweep = createReminderSweep({
    enabled: () => true, openRoots: () => ['/r'],
    loadBoard: async () => ({ teamBranch: 'main', lanes: [lane('a'), lane('m', 30, { branch: 'main' })] }),
    loadState: () => ({}), saveState: () => {}, notify: (l) => notified.push(...l), afterH: 12, now: () => 1e9,
  });
  await sweep();
  assert.deepEqual(notified.map((l) => l.path), ['/r/a']);
});

function fakeWin({ destroyed = false, minimized = false } = {}) {
  const calls = [];
  let onLoad;
  const w = {
    calls,
    isDestroyed: () => destroyed,
    isMinimized: () => { if (destroyed) throw new Error('Object has been destroyed'); return minimized; },
    restore: () => calls.push('restore'), show: () => calls.push('show'), focus: () => calls.push('focus'),
    webContents: { once: (ev, cb) => { calls.push(`once:${ev}`); onLoad = cb; } },
    load: () => onLoad(),
  };
  return w;
}

test('reminder click on a closed window opens a new one and sends after it loads', () => {
  const old = fakeWin({ destroyed: true });
  const fresh = fakeWin();
  const sent = [];
  revealWindow({ win: old, createWindow: () => fresh, then: (w) => sent.push(w) });
  assert.deepEqual(sent, []);
  assert.deepEqual(fresh.calls, ['once:did-finish-load']);
  fresh.load();
  assert.deepEqual(sent, [fresh]);
  assert.deepEqual(old.calls, []);
});

test('reminder click on a minimized window restores and sends now', () => {
  const w = fakeWin({ minimized: true });
  const sent = [];
  revealWindow({ win: w, createWindow: () => { throw new Error('should not create'); }, then: (x) => sent.push(x) });
  assert.deepEqual(w.calls, ['restore', 'show', 'focus']);
  assert.deepEqual(sent, [w]);
});

test('reminder click steals focus on macOS only', () => {
  const calls = [];
  revealWindow({ win: fakeWin(), createWindow: () => { throw new Error('no'); }, then() {}, app: { focus: (o) => calls.push(o) } });
  assert.deepEqual(calls, process.platform === 'darwin' ? [{ steal: true }] : []);
});

test('afterH can be a function, read on every pass', async () => {
  let h = 100;
  const notified = [];
  const sweep = createReminderSweep({
    enabled: () => true, openRoots: () => ['/r'],
    loadBoard: async () => ({ lanes: [{ index: 1, path: '/r/a', branch: 'a', ageHours: 20 }] }),
    loadState: () => ({}), saveState: () => {}, notify: (l) => notified.push(...l), afterH: () => h,
  });
  await sweep();
  assert.equal(notified.length, 0);
  h = 12;
  await sweep();
  assert.equal(notified.length, 1);
});

import { planReminders } from './reminders.mjs';

// One pass over the open repos: announce lanes that have been open a long time, once per period.
// Dependencies are passed in so the pass can run without Electron.
export function createReminderSweep({ enabled, openRoots, loadBoard, loadState, saveState, notify, onSwept, afterH, now = Date.now }) {
  return async function sweep() {
    try {
      await run();
    } catch { /* try again next tick */ }
  };

  async function run() {
    if (!enabled()) return;
    const boards = [];
    for (const root of openRoots()) {
      try {
        const board = await loadBoard(root, { tier: 'local' });
        boards.push({ root, lanes: board.lanes || [], teamBranch: board.teamBranch });
      } catch { /* a broken repo must not stop the others */ }
    }
    const plan = planReminders({ boards, state: loadState(), now: now(), afterH: typeof afterH === 'function' ? afterH() : afterH });
    saveState(plan.state);
    if (plan.notify.length) notify(plan.notify);
    for (const { root } of boards) onSwept?.(root);
  }
}

export function notificationFor(lanes, afterH) {
  if (lanes.length === 1) {
    const l = lanes[0];
    return {
      title: l.label,
      body: l.landed ? 'Already merged. Clean it up?' : `Open for ${Math.floor(l.ageHours)}h. Finish or snooze?`,
    };
  }
  return { title: 'Old lanes', body: `${lanes.length} lanes have been open over ${afterH} hours` };
}

// Brings the app window forward for a clicked reminder, opening a new one if it was closed
// (macOS keeps the app running), then calls `then` once the window can receive messages.
export function revealWindow({ win, createWindow, then, app }) {
  // A click is user-initiated, so macOS lets the app take focus from whatever is in front.
  if (process.platform === 'darwin') app?.focus?.({ steal: true });
  if (!win || win.isDestroyed()) {
    const w = createWindow();
    w.webContents.once('did-finish-load', () => then(w));
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  then(win);
}

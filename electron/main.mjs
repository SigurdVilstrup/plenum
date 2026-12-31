import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, net, Notification, protocol, screen, shell } from 'electron';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import { loadRepoEnv } from './load-env.mjs';
import { applyShellPathAsync } from './shell-path.mjs';
import { isPathUnderRepos } from './repo-favicon.mjs';
import { loadStats } from './git/stats.mjs';
import { appendExcludeFor, removeExcludeLines } from './git/exclude.mjs';
import { listWorktrees, loadBoard, postRemoteBoard, loadCommitChanges, loadCommitFacts, displayPath, setTeamBranch, setBaselines, assertOpenWorktree, resolveLaneContext, clearBoardRefCache } from './git/board.mjs';
import { probeOrigin, originSummaryFromUrl } from './git/remote-health.mjs';
import { createBoardCoordinator } from './git/board-coord.mjs';
import { loadBranchOverview } from './git/branch-overview.mjs';
import { watchRepo, stopWatch, stopAllWatches, isWatchingRepo, suppressWatch, releaseWatch } from './git/watch.mjs';
import { git } from './git/run.mjs';
import { loadFileDiff, loadFileHistory, loadFileBlame, loadFileShow, loadFilePreview, loadWorkingDiff, loadWorkingShow } from './git/file.mjs';
import { servePreviewMedia } from './file-preview-media.mjs';
import * as ops from './git/ops.mjs';
import { autoPull, setAutoPull, setFollow, setLongLived, syncFollowers } from './git/follow.mjs';
import * as undo from './git/undo.mjs';
import * as tags from './git/tags.mjs';
import * as rebaseI from './git/rebase-i.mjs';
import * as hunks from './git/hunks.mjs';
import * as remotes from './git/remotes.mjs';
import * as clone from './git/clone.mjs';
import * as reflog from './git/reflog.mjs';
import * as bisect from './git/bisect.mjs';
import * as submodules from './git/submodules.mjs';
import * as tabs from './tabs.mjs';
import { detectProject, rememberProject } from './project.mjs';
import { listGhRepos } from './git/gh-repos.mjs';
import * as supervisor from './lane/supervisor.mjs';
import { sampleUsage } from './lane/usage.mjs';
import { enrichPortConflicts, killListeners, normalizePorts } from './lane/port-kill.mjs';
import * as terminal from './lane/terminal.mjs';
import { planReminders, reminderKey, snooze } from './lane/reminders.mjs';
import { loadReminderState, saveReminderState } from './lane/reminders-store.mjs';
import { createReminderSweep, notificationFor, revealWindow } from './lane/reminder-sweep.mjs';
import { doctor, acceptManifest, writeManifest, appendEnvFromKey, renameEnvFromKey, migrateResources } from './lane/doctor.mjs';
import { getManifest } from './lane/manifest.mjs';
import * as secrets from './lane/secrets.mjs';
import { checkCommit } from './git/commit-check.mjs';
import * as team from './team/index.mjs';
import { makeRedactor } from './lane/redact.mjs';
import { getPrefs, setPrefs } from './prefs.mjs';
import { getIdentity, setIdentity } from './git/identity.mjs';
import * as creds from './git/credentials.mjs';
import {
  paintHighlight,
  writeFeedbackReport,
  collectFeedbackEnv,
  sendFeedbackViaGh,
  openFeedbackInBrowser,
  pruneFeedbackReports,
} from './feedback.mjs';
import { readBuildInfo } from './build-info.mjs';
import { env as brandEnv, runHome } from './paths.mjs';
import { createUpdater } from './updates.mjs';
import { ensureLauncher, ensureManPage, launcherPath, pathStatus, linkOnPath } from './agents/launcher.mjs';
import { agentsHome, getAgentSettings, setAgentSettings } from './agents/settings.mjs';
import * as approvals from './agents/approvals.mjs';
import { listClients, previewAdd, addClient, removeClient } from './agents/clients.mjs';
import { starPlenumRepo, hasStarredPlenumRepo } from './github-star.mjs';
import {
  listDiffMergeTools,
  listEditors,
  openEditor,
  openTerminal,
  terminalOptions,
} from './os-open.mjs';

loadRepoEnv();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const buildInfoPath = path.join(__dirname, 'build-info.json');

// Must run before app ready - lets the sandboxed UI load local repo images.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'plenum-img',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      bypassCSP: true,
      stream: true,
    },
  },
  // Plenum Team panel: serves only the verified module's renderer files, from memory.
  {
    scheme: 'plenum-mod',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
]);

/** `~` and `~/x` to the home dir; anything else unchanged. */
function expandHome(p) {
  return typeof p === 'string' && (p === '~' || p.startsWith('~/')) ? path.join(os.homedir(), p.slice(1)) : p;
}

function prefsDir() {
  const dir = app.getPath('userData');
  const legacy = path.join(path.dirname(dir), 'overlook');
  if (!fs.existsSync(path.join(dir, 'prefs.json')) && fs.existsSync(path.join(legacy, 'prefs.json'))) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      for (const name of fs.readdirSync(legacy)) {
        const dest = path.join(dir, name);
        if (!fs.existsSync(dest)) fs.renameSync(path.join(legacy, name), dest);
      }
    } catch { /* keep reading fresh prefs if migrate fails */ }
  }
  return dir;
}

function appIcon() {
  const candidates = [
    path.join(rootDir, 'build', 'icon.ico'),
    path.join(rootDir, 'build', 'icon.icns'),
    path.join(rootDir, 'build', 'icon.png'),
    path.join(process.resourcesPath || '', 'build', 'icon.ico'),
    path.join(process.resourcesPath || '', 'build', 'icon.icns'),
    path.join(process.resourcesPath || '', 'build', 'icon.png'),
  ];
  for (const p of candidates) {
    if (!p || !fs.existsSync(p)) continue;
    const img = nativeImage.createFromPath(p);
    if (!img.isEmpty()) return img;
  }
  return null;
}

let win;
let updates;
let cleanupTimer;

const windowStatePath = () => path.join(app.getPath('userData'), 'window.json');

/** Last size/position, if it still lands on a connected display. */
function savedBounds() {
  try {
    const s = JSON.parse(fs.readFileSync(windowStatePath(), 'utf8'));
    const { x, y, width, height } = s;
    if (![x, y, width, height].every(Number.isFinite)) return null;
    const onScreen = screen.getAllDisplays().some(({ workArea: a }) =>
      x < a.x + a.width && x + width > a.x && y < a.y + a.height && y + height > a.y);
    return onScreen ? s : { width, height, maximized: s.maximized };
  } catch {
    return null;
  }
}

// Paint the window in the saved theme from the first frame, so a light setup never flashes dark.
function windowBackground() {
  let theme = 'system';
  try { theme = getPrefs(prefsDir()).theme || 'system'; } catch { /* defaults */ }
  const dark = theme === 'system' ? nativeTheme.shouldUseDarkColors : theme === 'dark';
  return dark ? '#1a1b1e' : '#f5f6f8';
}

function createWindow() {
  const icon = appIcon();
  const isMac = process.platform === 'darwin';
  const saved = savedBounds();
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    ...(saved ? { x: saved.x, y: saved.y, width: saved.width, height: saved.height } : {}),
    minWidth: 960,
    minHeight: 640,
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset',
          trafficLightPosition: { x: 16, y: 14 },
        }
      : {
          titleBarStyle: 'hidden',
          titleBarOverlay: {
            color: '#1a1b1e',
            symbolColor: '#e8e8ea',
            height: 40,
          },
        }),
    backgroundColor: windowBackground(),
    ...(icon ? { icon } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const devUrl = brandEnv('DEV_URL');
  if (devUrl && !app.isPackaged) win.loadURL(devUrl);
  else win.loadFile(path.join(rootDir, 'dist', 'index.html'));

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  if (saved?.maximized) win.maximize();
  // Survives quit, restart, and update installs (quitAndInstall closes the window too).
  win.on('close', () => {
    try {
      fs.writeFileSync(windowStatePath(), JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() }));
    } catch { /* next launch uses defaults */ }
  });
  return win;
}

// plenum://signin?code=12345678 from the sign-in email (via plenum.sh/open). It only fills the sign-in
// window while it waits for a code; the code is verified against the email typed there.
// Packaged builds declare plenum:// in Info.plist and claim it at launch. Dev runs can't: every dev
// Electron shares one bundle id, so macOS would hand the link to whichever Electron it finds first.
if (app.isPackaged && !app.isDefaultProtocolClient('plenum')) app.setAsDefaultProtocolClient('plenum');
app.on('open-url', (e, url) => {
  e.preventDefault();
  try {
    const u = new URL(url);
    const code = u.searchParams.get('code') || '';
    if (u.hostname !== 'signin' || !/^\d{6}(\d{2})?$/.test(code) || !win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    win.webContents.send('team.changed', { event: 'code', code });
  } catch { /* not ours */ }
});

app.whenReady().then(async () => {
  // Match Terminal PATH so git hooks / lane recipes find pnpm, nvm, Homebrew, etc. Reading it
  // starts a login shell, which can take seconds; the window opens meanwhile and git waits for it.
  const shellPathReady = applyShellPathAsync();
  try {
    // rootDir is app.asar when packaged, the repo when not; Electron-as-node runs the CLI from either.
    ensureLauncher({ packaged: app.isPackaged, execPath: process.execPath, cliPath: path.join(rootDir, 'bin', 'plenum.mjs'), home: agentsHome() });
    ensureManPage({ packaged: app.isPackaged, home: agentsHome() });
  } catch (err) {
    console.error('plenum launcher not written:', err);
  }
  protocol.handle('plenum-img', async (request) => {
    try {
      const url = new URL(request.url);
      if (url.searchParams.has('path')) {
        return servePreviewMedia(request, {
          openRoots: tabs.openRoots(),
          netFetch: (href) => net.fetch(href),
        });
      }
      const abs = url.searchParams.get('p');
      if (!abs || !path.isAbsolute(abs)) return new Response('Bad path', { status: 400 });
      const roots = tabs.imageRoots();
      if (!isPathUnderRepos(abs, roots)) return new Response('Forbidden', { status: 403 });
      return net.fetch(pathToFileURL(abs).href);
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });

  protocol.handle('plenum-mod', (request) => {
    const a = team.asset(new URL(request.url).pathname.replace(/^\//, ''));
    if (!a) return new Response('Not found', { status: 404 });
    return new Response(a.body, {
      headers: { 'Content-Type': a.type, 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' },
    });
  });
  team.configure({
    listRoots: () => tabs.openRoots(),
    countLanes: () => supervisor.countRunningLanes(),
    notify: (event) => { try { win?.webContents.send('team.changed', { event }); } catch { /* gone */ } },
  });
  team.start().then(() => win?.webContents.send('team.changed', { event: 'team' })).catch((err) => console.error('team start:', err));

  if (process.platform === 'darwin') {
    app.setName('Plenum');
    const icon = appIcon();
    if (icon && app.dock) app.dock.setIcon(icon);
  }

  if (getPrefs(prefsDir()).reopenTabs === false) {
    for (const t of tabs.listTabs().tabs) tabs.closeTab(t.id);
  }

  // Sync favicon cache with the pref (clear stale data URLs when off).
  tabs.refreshFavicons(getPrefs(prefsDir()).tabFavicons !== false);
  pruneFeedbackReports(prefsDir());

  const openPath = brandEnv('OPEN');
  if (openPath && fs.existsSync(openPath)) {
    try {
      const board = await loadBoard(openPath);
      tabs.openTab(board.root, board.repoName, { favicons: getPrefs(prefsDir()).tabFavicons !== false });
    } catch (e) {
      console.error('[plenum] PLENUM_OPEN failed', e.message);
    }
  }
  // Undo / Copy / Paste go to the page first: it decides between a focused text field
  // (native editing) and the app-level action (undo last git op, copy SHA, paste repo path).
  const edit = (cmd) => () => win?.webContents.send('edit', cmd, cmd === 'paste' ? clipboard.readText() : undefined);
  const menuTemplate = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { label: 'Edit', submenu: [
      { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: edit('undo') },
      { role: 'redo' },
      { type: 'separator' },
      { role: 'cut' },
      { label: 'Copy', accelerator: 'CmdOrCtrl+C', click: edit('copy') },
      { label: 'Paste', accelerator: 'CmdOrCtrl+V', click: edit('paste') },
      { role: 'selectAll' },
    ] },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate));
  createWindow();
  // Opening Plenum again shows the window, and opens a new one if it was closed (macOS keeps the app running).
  app.on('second-instance', () => revealWindow({ win, createWindow, app, then() {} }));
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
  // Adopt what already runs (CLI, a previous session) and bring it in line with the recipe.
  // Projects restored from last session share slots with the CLI too.
  for (const t of tabs.listTabs().tabs) if (t.kind === 'project') rememberProject(t.root, t.repos);
  shellPathReady.then(() => {
    for (const root of tabs.openRoots()) {
      supervisor.reconcile(root, { reason: 'app-start' }).catch(() => { /* not a repo any more */ });
    }
  });
  updates = createUpdater({
    getVersion: () => app.getVersion(),
    isPackaged: app.isPackaged,
    platform: process.platform,
    send: (state) => {
      for (const w of BrowserWindow.getAllWindows()) {
        w.webContents.send('update', state);
      }
    },
    stashWhatsNew: (pending) => {
      try { setPrefs({ pendingWhatsNew: pending }, prefsDir()); } catch { /* best effort */ }
    },
  });
  updates.configure();
  updates.startBackground();
  let cleanupRunning = false;
  const lastHintsByRoot = new Map();
  const runCleanup = async () => {
    if (cleanupRunning) return;
    cleanupRunning = true;
    try {
      for (const root of tabs.openRoots()) {
        const t = { path: root };
        const res = await supervisor.cleanupTick(t.path).catch(() => null);
        const hints = supervisor.getResourceHints(t.path);
        const sig = hints.map((h) => `${h.key}:${h.kind}`).join('|');
        const prevSig = lastHintsByRoot.get(t.path) ?? '';
        if (sig !== prevSig) {
          lastHintsByRoot.set(t.path, sig);
          if (!res?.stopped?.length) {
            try { win?.webContents.send('repo.changed', { root: t.path, reason: 'hints' }); } catch { /* window gone */ }
          }
        }
      }
    } finally {
      cleanupRunning = false;
    }
  };
  const cleanupIntervalMs = Math.min(
    30_000,
    Math.max(250, Math.floor(Math.min(supervisor.idleGraceMs(), supervisor.longRunningMs()) / 2)),
  );
  shellPathReady.then(() => {
    cleanupTimer = setInterval(runCleanup, cleanupIntervalMs);
    cleanupTimer.unref();
  });
  setTimeout(() => { runReminderSweep(); setInterval(runReminderSweep, 15 * 60_000).unref(); }, 30_000).unref();
  try {
    unmarkAppRunning = approvals.markAppRunning();
    approvals.prune();
    try { fs.watch(approvals.approvalsDir(), { persistent: false }, scanRemoveRequests); } catch { /* the interval covers it */ }
    shellPathReady.then(() => {
      setInterval(scanRemoveRequests, 3000).unref();
      scanRemoveRequests();
    });
  } catch (err) {
    console.error('agent requests not watched:', err);
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

let quitCleanupDone = false;
app.on('will-quit', (e) => {
  if (quitCleanupDone) return;
  quitCleanupDone = true;
  unmarkAppRunning();
  updates?.stop();
  if (cleanupTimer) { clearInterval(cleanupTimer); cleanupTimer = null; }
  terminal.destroyAll();
  stopAllWatches();
  // stopAll signals synchronously, then drops the registry rows under the lock: hold the quit for it.
  e.preventDefault();
  Promise.race([supervisor.stopAll(), new Promise((r) => setTimeout(r, 3000))]).finally(() => app.quit());
});

/** #99 push a cheap refresh hint when .git changes under an open tab. */
function ensureRepoWatch(root) {
  if (!root || !win || isWatchingRepo(root)) return;
  watchRepo(root, (changedRoot) => {
    try { win?.webContents.send('repo.changed', { root: changedRoot }); } catch { /* gone */ }
    team.lanesMaybeChanged(changedRoot);
  });
}

function activePath() {
  const { tabs: list, activeId } = tabs.listTabs();
  return list.find((t) => t.id === activeId)?.path ?? null;
}

// Hours since a lane's worktree was created before it is flagged (Settings → Remind after);
// PLENUM_REMINDER_AFTER_H overrides it for testing.
const reminderAfterEnv = (() => {
  const raw = process.env.PLENUM_REMINDER_AFTER_H;
  const n = raw == null || raw.trim() === '' ? NaN : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
})();
const reminderAfterH = () => reminderAfterEnv ?? getPrefs(prefsDir()).laneReminderAfterH;

function showTabForRoot(root) {
  const { tabs: list } = tabs.listTabs();
  const tab = list.find((t) => t.path === root) || list.find((t) => t.repos?.includes(root));
  if (!tab) return;
  tabs.selectTab(tab.id);
  if (tab.kind === 'project' && tab.path !== root) tabs.selectRepo(tab.id, root);
}

// Held until dismissed so the click handler survives garbage collection.
const liveNotifications = new Set();

function notifyOldLanes(lanes) {
  if (!Notification.isSupported()) return;
  const n = new Notification(notificationFor(lanes, reminderAfterH()));
  liveNotifications.add(n);
  for (const ev of ['close', 'failed']) n.on(ev, () => liveNotifications.delete(n));
  n.on('click', () => {
    liveNotifications.delete(n);
    try {
      showTabForRoot(lanes[0].root);
      revealWindow({
        win,
        createWindow,
        app,
        then: (w) => { try { w.webContents.send('lane.remind', { root: lanes[0].root, path: lanes[0].path }); } catch { /* window gone */ } },
      });
    } catch { /* tab or window closed meanwhile */ }
  });
  n.show();
}

const runReminderSweep = createReminderSweep({
  enabled: () => getPrefs(prefsDir()).laneReminders !== false,
  openRoots: () => tabs.openRoots(),
  loadBoard,
  loadState: () => loadReminderState(prefsDir()),
  saveState: (s) => saveReminderState(prefsDir(), s),
  notify: notifyOldLanes,
  onSwept: (root) => sendRemindersChanged(root),
  afterH: reminderAfterH,
});

function sendRemindersChanged(root) {
  if (!win || win.isDestroyed()) return;
  try { win.webContents.send('repo.changed', { root, reason: 'reminders' }); } catch { /* window gone */ }
}

ipcMain.handle('reminders.list', async (_e, rootArg) => {
  const root = tabRoot(rootArg);
  if (!root) throw new Error('No repository open.');
  if (getPrefs(prefsDir()).laneReminders === false) return [];
  // A project tab gets old lanes from every repo in it, so one note covers the whole project.
  const tab = tabs.listTabs().tabs.find((t) => t.path === root || t.repos?.includes(root));
  const roots = tab?.repos?.length ? [...new Set([root, ...tab.repos])] : [root];
  const boards = (await Promise.all(roots.map(async (r) => {
    try {
      const board = await loadBoard(r, { tier: 'local' });
      return { root: r, lanes: board.lanes || [], teamBranch: board.teamBranch, repoName: board.repoName };
    } catch (err) {
      if (r === root) throw err;
      return null; // a broken sibling repo must not hide this one's reminders
    }
  }))).filter(Boolean);
  const names = new Map(boards.map((b) => [b.root, b.repoName]));
  return planReminders({ boards, state: loadReminderState(prefsDir()), now: Date.now(), afterH: reminderAfterH() })
    .due.map((d) => ({ ...d, repoName: names.get(d.root) }));
});
ipcMain.handle('reminders.snooze', (_e, rootArg, lanePath, until) => {
  const root = tabRoot(rootArg);
  if (!root) throw new Error('No repository open.');
  const key = reminderKey(root, lanePath);
  saveReminderState(prefsDir(), snooze(loadReminderState(prefsDir()), key, Number(until)));
  sendRemindersChanged(root);
});

ipcMain.handle('tabs.list', () => tabs.listTabs());
ipcMain.handle('tabs.open', async (_e, repoPath) => {
  const board = await boardCoord.load(expandHome(repoPath), { tier: 'local' });
  const favicons = getPrefs(prefsDir()).tabFavicons !== false;
  ensureRepoWatch(board.root);
  return { store: tabs.openTab(board.root, board.repoName, { favicons }), board };
});
// Select is sync - board loads in the renderer via board.get so rapid switches
// do not pile up loadBoard work against the wrong active tab.
ipcMain.handle('tabs.select', (_e, id) => {
  const store = tabs.selectTab(id);
  const tab = store.tabs.find((t) => t.id === store.activeId);
  if (tab?.path) ensureRepoWatch(tab.path);
  return { store };
});
ipcMain.handle('tabs.close', (_e, id) => {
  const before = tabs.openRoots();
  const store = tabs.closeTab(id);
  const still = new Set(tabs.openRoots());
  for (const r of before) if (!still.has(r)) stopWatch(r);
  const tab = store.tabs.find((t) => t.id === store.activeId);
  if (tab?.path) ensureRepoWatch(tab.path);
  return { store };
});
ipcMain.handle('project.detect', (_e, dir) => detectProject(expandHome(String(dir || ''))));
ipcMain.handle('tabs.openProject', async (_e, folder, repos) => {
  const found = detectProject(expandHome(String(folder || '')));
  if (found.kind !== 'project') throw new Error('This folder is not a project.');
  // Only repos the folder really holds; the renderer can leave some out.
  const pick = Array.isArray(repos) ? new Set(repos.map((r) => path.resolve(String(r)))) : null;
  const members = pick ? found.repos.filter((r) => pick.has(r)) : found.repos;
  const store = tabs.openProject(found.path, members);
  rememberProject(found.path, members);
  const tab = store.tabs.find((t) => t.id === store.activeId);
  const board = await boardCoord.load(tab.path, { tier: 'local' });
  ensureRepoWatch(board.root);
  return { store, board };
});
// Worktree folder names per member repo: a lane spans the repos that hold its folder name.
ipcMain.handle('project.lanes', async (_e, repos) => {
  const out = {};
  for (const r of Array.isArray(repos) ? repos : []) {
    let root;
    try { root = tabRoot(String(r)); } catch { continue; }
    const { trees } = await listWorktrees(root).catch(() => ({ trees: [] }));
    out[r] = trees.slice(1).map((t) => path.basename(t.path));
  }
  return out;
});
ipcMain.handle('tabs.selectRepo', (_e, id, repoPath) => {
  const store = tabs.selectRepo(id, repoPath);
  const tab = store.tabs.find((t) => t.id === id);
  if (tab?.path) ensureRepoWatch(tab.path);
  return { store };
});
ipcMain.handle('tabs.rename', (_e, id, title, icon) => tabs.renameTab(id, title, icon));
ipcMain.handle('tabs.setIcon', (_e, id, icon) => tabs.setIcon(id, icon));
ipcMain.handle('tabs.listImages', (_e, id) => tabs.listTabImages(id));
ipcMain.handle('tabs.setImage', (_e, id, relPath) => tabs.setTabImage(id, relPath));
ipcMain.handle('tabs.reorder', (_e, orderedIds) => tabs.reorderTabs(orderedIds));
ipcMain.handle('tabs.restore', (_e, snap, index) => tabs.restoreTab(snap, index));
ipcMain.handle('tabs.recents', () => tabs.listRecents());
ipcMain.handle('tabs.removeRecent', (_e, repoPath) => tabs.removeRecent(String(repoPath || '')));
ipcMain.handle('gh.repos', () => listGhRepos());

ipcMain.handle('undo.snapshot', (_e, ...args) => withRoot(undo.snapshotLane, ...args));
ipcMain.handle('undo.restorePaths', (_e, ...args) => withMutatedRoot(undo.restorePaths, ...args));
ipcMain.handle('undo.restoreLane', (_e, ...args) => withMutatedRoot(undo.restoreLane, ...args));
ipcMain.handle('undo.uncommit', (_e, ...args) => withMutatedRoot(undo.uncommit, ...args));
ipcMain.handle('undo.restoreBranch', (_e, ...args) => withMutatedRoot(undo.restoreBranch, ...args));

const NATIVE_EDIT = new Set(['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll']);
ipcMain.handle('edit.native', (e, cmd) => { if (NATIVE_EDIT.has(cmd)) e.sender[cmd](); });
ipcMain.handle('clipboard.write', (_e, text) => clipboard.writeText(String(text ?? '')));

ipcMain.handle('prefs.get', () => getPrefs(prefsDir()));
ipcMain.handle('prefs.set', (_e, partial) => {
  const next = setPrefs(partial, prefsDir());
  if ('tabFavicons' in (partial || {})) tabs.refreshFavicons(next.tabFavicons !== false);
  return next;
});
ipcMain.handle('app.version', () => {
  const info = readBuildInfo(buildInfoPath);
  return {
    version: app.getVersion(),
    commit: info.commit,
    committedAt: info.committedAt,
  };
});
ipcMain.handle('app.update.state', () => updates?.getState() || null);
ipcMain.handle('app.update.check', () => updates?.check('manual') || null);
ipcMain.handle('app.update.download', () => updates?.download() || null);
ipcMain.handle('app.update.install', () => updates?.install() || null);
ipcMain.handle('app.update.act', () => updates?.act() || null);
// Agents can ask the user to remove a lane that isn't safe to remove; the user decides in the Remove sheet.
let unmarkAppRunning = () => {};
const requestFirstSeen = new Map();
const requestNotified = new Set();
let requestSig = '';
let scanningRequests = false;

/** Pending requests that match a non-primary lane on an open board. Requests for lanes already gone are marked removed. */
async function pendingRemoveRequests(onlyRoot) {
  const now = Date.now();
  const out = [];
  const roots = new Map(tabs.openRoots().map((r) => [supervisor.canonicalPath(r), r]));
  for (const r of approvals.list()) {
    if (r.status !== 'pending') continue;
    const first = requestFirstSeen.get(r.id) ?? now;
    requestFirstSeen.set(r.id, first);
    if (now - Math.min(first, r.createdAt) >= approvals.EXPIRY_MS) continue;
    const root = roots.get(r.root);
    if (!root || (onlyRoot && root !== onlyRoot)) continue;
    const board = await loadBoard(root, { tier: 'local' }).catch(() => null);
    if (!board) continue;
    const lane = board.lanes.find((l) => supervisor.canonicalPath(l.path) === r.path);
    if (!lane) { approvals.decide(r.id, 'removed'); continue; }
    if (lane.isPrimary) continue;
    out.push({ id: r.id, root, path: lane.path, branch: lane.branch, reason: approvals.sanitizeReason(r.reason), dirty: lane.dirty || 0, readiness: lane.readiness, running: Boolean(lane.running) });
  }
  return out;
}

const forRenderer = ({ id, root, path: p, branch, reason }) => ({ id, root, path: p, branch, reason });

const quickRemovable = (req) => !req.dirty && !req.running;

function showRemoveRequest(req) {
  try {
    showTabForRoot(req.root);
    revealWindow({ win, createWindow, app, then: (w) => { try { w.webContents.send('agents.removeRequest', forRenderer(req)); } catch { /* window gone */ } } });
  } catch { /* tab or window closed meanwhile */ }
}

/** Remove a clean, stopped lane straight from the notification, after checking it is still the lane that was shown. */
async function removeFromNotification(req) {
  await boardCoord.withMutation(req.root, async () => {
    // A notification can outlive its request: act only while the request is still open.
    const open = approvals.read(req.id);
    if (!open || open.status !== 'pending' || Date.now() - open.createdAt >= approvals.EXPIRY_MS) return;
    const board = await loadBoard(req.root, { tier: 'local' });
    const lane = board.lanes.find((l) => l.path === req.path);
    if (!lane) { approvals.decide(req.id, 'removed'); return; }
    const same = lane.branch === req.branch && (!open.head || !lane.head || lane.head === open.head);
    if (lane.isPrimary || !same || !quickRemovable({ dirty: lane.dirty, running: lane.running })) throw new Error('Lane changed.');
    terminal.markStopping(req.root, lane.path);
    await ops.removeLane(req.root, lane.index, { force: lane.readiness !== 'safe', expectPath: lane.path, cleanOnly: true });
    approvals.decide(req.id, 'removed');
    terminal.destroy(req.root, lane.path);
    undo.rememberLane(req.root, lane);
  });
  try { win?.webContents.send('repo.changed', { root: req.root }); } catch { /* window gone */ }
  scanRemoveRequests();
}

function notifyRemoveRequest(req) {
  if (!Notification.isSupported()) return;
  const files = req.dirty === 1 ? '1 uncommitted file' : req.dirty ? `${req.dirty} uncommitted files` : '';
  const risks = [files, req.readiness === 'unmerged' ? 'not merged into the team branch' : ''].filter(Boolean).join(', ');
  const actions = quickRemovable(req) ? [{ type: 'button', text: 'Remove' }, { type: 'button', text: 'Decline' }] : [{ type: 'button', text: 'Decline' }];
  const n = new Notification({
    title: `An agent asks to remove ${approvals.sanitizeReason(req.branch) || 'a lane'}`,
    body: [path.basename(req.root), risks, req.reason ? `Agent says: “${req.reason}”` : ''].filter(Boolean).join(' · '),
    // Remove from the notification only when nothing uncommitted would go with the folder; otherwise review in the sheet.
    actions,
  });
  n.on('action', (_e, index) => {
    liveNotifications.delete(n);
    const action = actions[index]?.text;
    if (action === 'Decline') { approvals.decide(req.id, 'dismissed'); scanRemoveRequests(); }
    if (action === 'Remove') removeFromNotification(req).catch(() => showRemoveRequest(req));
  });
  liveNotifications.add(n);
  for (const ev of ['close', 'failed']) n.on(ev, () => liveNotifications.delete(n));
  n.on('click', () => {
    liveNotifications.delete(n);
    showRemoveRequest(req);
  });
  n.show();
}

async function scanRemoveRequests() {
  if (scanningRequests) return;
  scanningRequests = true;
  try {
    approvals.prune();
    const reqs = await pendingRemoveRequests();
    for (const r of reqs) {
      if (requestNotified.has(r.id)) continue;
      requestNotified.add(r.id);
      notifyRemoveRequest(r);
    }
    const sig = reqs.map((r) => r.id).sort().join(',');
    if (sig !== requestSig) {
      requestSig = sig;
      for (const root of tabs.openRoots()) {
        try { win?.webContents.send('repo.changed', { root, reason: 'agent-requests' }); } catch { /* window gone */ }
      }
    }
  } catch { /* retried on the next tick */ } finally {
    scanningRequests = false;
  }
}

ipcMain.handle('agents.requests', async (_e, rootArg) => {
  const root = tabRoot(rootArg);
  return root ? (await pendingRemoveRequests(root)).map(forRenderer) : [];
});
ipcMain.handle('agents.decide', (_e, id, outcome) => {
  if (!approvals.validId(id) || (outcome !== 'removed' && outcome !== 'dismissed')) throw new Error('Invalid request.');
  approvals.decide(id, outcome);
  scanRemoveRequests();
  return true;
});

ipcMain.handle('agents.get', () => ({ settings: getAgentSettings(), launcher: { path: launcherPath(), ...pathStatus() }, clients: listClients() }));
ipcMain.handle('agents.setSettings', (_e, partial) => setAgentSettings(partial));
ipcMain.handle('agents.preview', (_e, id) => previewAdd(id));
ipcMain.handle('agents.add', (_e, id) => addClient(id));
ipcMain.handle('agents.remove', (_e, id) => removeClient(id));
ipcMain.handle('agents.linkOnPath', () => linkOnPath());
ipcMain.handle('os.editors', () => listEditors());
ipcMain.handle('os.diffMergeTools', () => listDiffMergeTools());
ipcMain.handle('os.shells', () => terminal.listShells());

function feedbackEnvSnapshot() {
  return collectFeedbackEnv({
    getVersion: () => app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    getSystemVersion: () => process.getSystemVersion(),
    electronVersion: process.versions.electron,
    locale: app.getLocale(),
    getAllDisplays: () => screen.getAllDisplays(),
    primaryDisplayId: screen.getPrimaryDisplay().id,
    getContentSize: () => win.getContentSize(),
  });
}

function parseFeedbackTarget(target) {
  if (!target?.rect) return null;
  const r = target.rect;
  const nums = ['x', 'y', 'w', 'h'].map((k) => Number(r[k]));
  if (nums.some((n) => !Number.isFinite(n))) throw new Error('Invalid target rect.');
  return {
    label: String(target.label || '').slice(0, 200),
    rect: { x: nums[0], y: nums[1], w: nums[2], h: nums[3] },
  };
}

async function captureFeedbackPng(rect) {
  let png = (await win.webContents.capturePage()).toPNG();
  if (rect) {
    const { width: imgW, height: imgH } = nativeImage.createFromBuffer(png).getSize();
    const [cssW, cssH] = win.getContentSize();
    png = paintHighlight(png, rect, { scaleX: imgW / cssW, scaleY: imgH / cssH });
  }
  return png;
}

// Renderer must hide the sheet and apply redaction before capture.
ipcMain.handle('feedback.capture', async (_e, payload) => {
  const parsed = parseFeedbackTarget(payload?.target ?? null);
  const png = await captureFeedbackPng(parsed?.rect || null);
  return { pngBase64: png.toString('base64') };
});

ipcMain.handle('feedback.save', async (_e, payload) => {
  const comment = String(payload?.comment || '').trim();
  if (!comment) throw new Error('Add a comment.');
  const parsed = parseFeedbackTarget(payload?.target ?? null);
  const omitScreenshot = !!payload?.omitScreenshot;
  // Only the renderer's capture is redacted, so never take a fresh one here: this file can end up in a public issue.
  if (!omitScreenshot && !payload?.pngBase64) throw new Error('Screenshot preview missing. Try again.');
  const png = omitScreenshot ? null : Buffer.from(String(payload.pngBase64), 'base64');
  const env = feedbackEnvSnapshot();
  const dir = await writeFeedbackReport(prefsDir(), {
    comment,
    target: parsed?.label ? { label: parsed.label, rect: parsed.rect } : null,
    ...env,
    omitScreenshot,
    png,
  });
  return { dir };
});

function assertFeedbackDir(dir) {
  const root = path.resolve(prefsDir(), 'feedback');
  const reportDir = path.resolve(String(dir || ''));
  if (reportDir !== root && !reportDir.startsWith(root + path.sep)) {
    throw new Error('bad report path');
  }
  const metaPath = path.join(reportDir, 'meta.json');
  if (!fs.existsSync(metaPath)) throw new Error('bad report path');
  let meta;
  try {
    meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  } catch {
    throw new Error('bad report path');
  }
  // Screenshot-optional reports skip window.png; otherwise require it.
  if (!meta?.omitScreenshot && !fs.existsSync(path.join(reportDir, 'window.png'))) {
    throw new Error('bad report path');
  }
  return reportDir;
}

// Local lookup only (`gh config get`): signed in means Send files the issue as that user.
ipcMain.handle('feedback.ghStatus', async () => {
  const gh = await creds.ghStatus();
  return { signedIn: gh.state === 'signed-in' || gh.state === 'wired', login: gh.login || '' };
});

ipcMain.handle('feedback.sendViaGh', (_e, dir) => sendFeedbackViaGh(assertFeedbackDir(dir), {
  showItemInFolder: (p) => shell.showItemInFolder(p),
}));

ipcMain.handle('feedback.openInBrowser', (_e, dir) => openFeedbackInBrowser(assertFeedbackDir(dir), {
  openExternal: (url) => shell.openExternal(url),
  showItemInFolder: (p) => shell.showItemInFolder(p),
}));

// Statistics need a signed-in Plenum account. opts.me = { emails, names } shows only your own commits.
ipcMain.handle('stats.get', (_e, root, scope, opts = {}) => {
  if (!team.status().signedIn) throw new Error('Sign in to Plenum to see statistics.');
  const repo = root || activePath();
  const prefs = getPrefs(prefsDir());
  const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, 20) : []);
  const me = opts?.me ? { emails: list(opts.me.emails), names: list(opts.me.names) } : null;
  return loadStats(repo, scope, {
    me,
    cacheDir: path.join(prefsDir(), 'stats-cache'),
    getGroups: (key) => prefs.repoOverrides?.[key]?.statsGroups
      || prefs.repoOverrides?.[repo]?.statsGroups
      || [],
  });
});
const boardCoord = createBoardCoordinator({
  loader: loadBoard,
  onSuppress: suppressWatch,
  onRelease: releaseWatch,
  onInvalidate: (root) => {
    clearBoardRefCache(root);
    supervisor.invalidateWorktreePathsCache(root);
  },
});

ipcMain.handle('board.get', async (_e, root, opts) => {
  const repo = root || activePath();
  if (!repo) throw new Error('No repository open.');
  const board = await boardCoord.load(repo, opts || {});
  if (board?.root) ensureRepoWatch(board.root);
  return board;
});
ipcMain.handle('repo.setTeamBranch', async (_e, name, rootArg) => {
  const root = tabRoot(rootArg);
  if (!root) throw new Error('No repository open.');
  return boardCoord.withMutation(root, () => setTeamBranch(root, name));
});
ipcMain.handle('repo.setBaselines', async (_e, names, rootArg) => {
  const root = tabRoot(rootArg);
  if (!root) throw new Error('No repository open.');
  return boardCoord.withMutation(root, () => setBaselines(root, names));
});
ipcMain.handle('repo.refresh', async (_e, opts) => {
  const p = activePath();
  if (!p) return null;
  const board = await boardCoord.load(p, opts || {});
  if (board?.root) ensureRepoWatch(board.root);
  return board;
});
/** Non-blocking background fetch: updates remote refs and only loads board if refs moved. */
ipcMain.handle('repo.fetch', async (_e, rootArg, opts) => {
  const root = tabRoot(rootArg);
  if (!root) return { changed: false };
  return boardCoord.withMutation(root, async () => {
    const readRefs = () => git(['for-each-ref', 'refs/remotes/origin', '--format=%(refname)%09%(objectname)'], root).catch(() => '');
    // Auto-pull and follow main run after every fetch, even a failed one: a lane waiting on a dirty tree may be clean now.
    const followAfterFetch = async () => {
      const pulled = await autoPull(root).catch((e) => { console.error('[plenum] auto-pull failed', e.message); return []; });
      const followed = await syncFollowers(root).catch((e) => { console.error('[plenum] follow main failed', e.message); return []; });
      const follow = [...pulled, ...followed];
      if (!follow.length) return null;
      const board = await postRemoteBoard(root, { historyLimit: opts?.historyLimit });
      if (board?.root) ensureRepoWatch(board.root);
      return { changed: true, board, follow };
    };
    const before = await readRefs();
    try {
      await Promise.race([
        git(['fetch', '--prune', '--quiet', 'origin'], root),
        new Promise((_, reject) => setTimeout(() => reject(new Error('fetch timeout')), 15000)),
      ]);
    } catch (err) {
      // Say why, so a project can show which of its repos failed to fetch.
      const line = String(err?.message || err).split('\n').find((l) => /fatal|error|timeout/i.test(l)) || 'Fetch failed';
      // Never pass on credentials embedded in a remote URL.
      const hasOrigin = (await git(['remote'], root).catch(() => '')).split('\n').includes('origin');
      const error = !hasOrigin ? null : line.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s'"@]+@/gi, '$1');
      const follow = await followAfterFetch();
      if (follow) return { ...follow, error };
      if (opts?.checkOrigin) {
        const origin = await probeOrigin(root).catch(() => null);
        return { changed: false, origin, error };
      }
      return { changed: false, error };
    }
    const after = await readRefs();
    const follow = await followAfterFetch();
    if (follow) return follow;
    if (before === after) {
      if (opts?.checkOrigin) {
        const url = (await git(['remote', 'get-url', 'origin'], root).catch(() => '')).trim();
        return {
          changed: false,
          origin: originSummaryFromUrl(url, url ? 'ok' : 'none', url ? '' : 'No origin remote set.'),
        };
      }
      return { changed: false };
    }
    const board = await postRemoteBoard(root, { historyLimit: opts?.historyLimit });
    if (board?.root) ensureRepoWatch(board.root);
    return { changed: true, board };
  });
});
/** Active tab, or another open tab's root (Settings > Repository / Lane setup). Never an arbitrary path. */
function tabRoot(root) {
  const chosen = root ? path.resolve(String(root)) : activePath();
  if (!chosen) return chosen;
  const abs = path.resolve(chosen);
  const home = path.resolve(runHome());
  if (abs === home || abs.startsWith(home + path.sep)) throw new Error('Not an open repository.');
  if (root && !tabs.openRoots().some((r) => path.resolve(r) === abs)) throw new Error('Not an open repository.');
  return abs;
}

ipcMain.handle('repo.doctor', async (_e, rootArg, opts) => {
  const root = tabRoot(rootArg);
  if (!root) throw new Error('No repository open.');
  const result = await doctor(root, { features: opts?.features });
  return {
    findings: result.findings,
    proposedYaml: result.proposedYaml,
    proposed: result.proposed,
    canAccept: result.canAccept,
    hits: result.hits || [],
    allowlist: result.allowlist || [],
    origins: result.origins || [],
    frontends: result.frontends || [],
    diff: result.diff || null,
    scanStats: result.scanStats || null,
    wiring: result.wiring || null,
    agentPrompt: result.agentPrompt || '',
    features: result.features,
    detectedFeatures: result.detectedFeatures,
  };
});
/** Run `write`; when it changed the recipe's resources or Protected setting, rewire running lanes (load state via status events). */
async function writeRecipe(root, write) {
  const graph = async () => {
    const m = (await getManifest(root).catch(() => null))?.manifest;
    return JSON.stringify([m?.protected ?? null, m?.resources ?? null]);
  };
  const before = await graph();
  await write();
  if (await graph() !== before) {
    supervisor.reconcile(root, { reason: 'manifest' }).catch((e) => console.error('[plenum] reconcile failed', e.message));
  }
}
ipcMain.handle('repo.acceptManifest', async (_e, yaml, rootArg) => {
  const root = tabRoot(rootArg);
  if (!root) throw new Error('No repository open.');
  return boardCoord.withMutation(root, async () => {
    await writeRecipe(root, () => acceptManifest(root, yaml));
    return boardCoord.load(root);
  });
});
ipcMain.handle('repo.getManifest', async (_e, rootArg) => {
  const root = tabRoot(rootArg);
  if (!root) throw new Error('No repository open.');
  return getManifest(root);
});
ipcMain.handle('repo.writeManifest', async (_e, obj, rootArg) => {
  const root = tabRoot(rootArg);
  if (!root) throw new Error('No repository open.');
  return boardCoord.withMutation(root, async () => {
    await writeRecipe(root, () => writeManifest(root, obj || {}));
    return boardCoord.load(root);
  });
});
ipcMain.handle('repo.migrateResources', async (_e, rootArg) => {
  const root = tabRoot(rootArg);
  if (!root) throw new Error('No repository open.');
  return boardCoord.withMutation(root, async () => {
    await writeRecipe(root, () => migrateResources(root));
    return boardCoord.load(root);
  });
});
ipcMain.handle('repo.allowlistPort', async (_e, entry, rootArg, opts) => {
  const root = tabRoot(rootArg);
  if (!root) throw new Error('No repository open.');
  const { addAllowlistEntry } = await import('./lane/port-scour.mjs');
  await addAllowlistEntry(root, entry || {});
  return doctor(root, { features: opts?.features });
});

ipcMain.handle('os.pickFolder', async (_e, opts) => {
  const prefs = getPrefs(prefsDir());
  const res = await dialog.showOpenDialog(win, {
    properties: ['openDirectory', 'createDirectory'],
    title: String(opts?.title || 'Open Repository'),
    ...(opts?.buttonLabel ? { buttonLabel: String(opts.buttonLabel) } : {}),
    defaultPath: [expandHome(prefs.cloneDefaultPath), expandHome(prefs.lastCloneDir)].find((p) => p && fs.existsSync(p)),
  });
  if (res.canceled || !res.filePaths[0]) return null;
  return res.filePaths[0];
});

function assertPath(target) {
  const abs = path.resolve(String(target || ''));
  if (!abs || abs.startsWith('-')) throw new Error('Invalid path.');
  return abs;
}

ipcMain.handle('os.savePatch', async (e, { filename, content } = {}) => {
  const text = String(content ?? '');
  if (!text) throw new Error('Patch is empty.');
  const safeName = path.basename(String(filename || 'commit.patch')).replace(/[\r\n\0/\\:*?"<>|]/g, '-') || 'commit.patch';
  const senderWin = BrowserWindow.fromWebContents(e.sender) || win;
  const prefs = getPrefs(prefsDir());
  const baseDir = [expandHome(prefs.lastCloneDir), expandHome(prefs.cloneDefaultPath)].find((p) => p && fs.existsSync(p));
  const res = await dialog.showSaveDialog(senderWin, {
    title: 'Save Patch',
    defaultPath: baseDir ? path.join(baseDir, safeName) : safeName,
    filters: [{ name: 'Patch files', extensions: ['patch', 'diff'] }],
  });
  if (res.canceled || !res.filePath) return { saved: false };
  fs.writeFileSync(res.filePath, text, 'utf8');
  return { saved: true, path: res.filePath };
});

ipcMain.handle('os.reveal', (_e, target) => {
  shell.showItemInFolder(assertPath(target));
});

ipcMain.handle('os.openExternal', (_e, url) => {
  let parsed;
  try { parsed = new URL(String(url || '')); } catch { throw new Error('Invalid URL.'); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http(s) URLs allowed.');
  }
  return shell.openExternal(parsed.href);
});

/** Try `gh api` to star the public repo; fall back to opening GitHub in the browser. */
ipcMain.handle('github.star', () => starPlenumRepo({
  openExternal: (url) => shell.openExternal(url),
}));

/** `{ starred: true|false|null }` — null means unknown (no gh / auth); UI fails open. */
ipcMain.handle('github.hasStarred', () => hasStarredPlenumRepo());

ipcMain.handle('os.openEditor', (_e, target) => {
  const abs = assertPath(target);
  // #103 a file from an old commit may be gone: say so instead of opening a blank buffer.
  if (!fs.existsSync(abs)) throw new Error(`${path.basename(abs)} isn't in the working tree (deleted or moved since).`);
  const prefs = getPrefs(prefsDir());
  return openEditor(abs, prefs);
});

ipcMain.handle('os.openTerminal', (_e, target) => {
  const abs = assertPath(target);
  const prefs = getPrefs(prefsDir());
  return openTerminal(abs, prefs);
});

ipcMain.handle('os.platform', () => ({
  platform: process.platform,
  isMac: process.platform === 'darwin',
  isWindows: process.platform === 'win32',
  terminalOptions: terminalOptions(),
}));

ipcMain.handle('os.displayPath', (_e, p) => displayPath(p));

/** Peel trailing `{ __root }` so ops stay pinned to the tab that started them. */
function takePinnedRoot(args) {
  const last = args[args.length - 1];
  if (last && typeof last === 'object' && !Array.isArray(last) && typeof last.__root === 'string') {
    return { root: tabRoot(last.__root), args: args.slice(0, -1) };
  }
  return { root: activePath(), args };
}

async function withRoot(fn, ...args) {
  const { root, args: rest } = takePinnedRoot(args);
  if (!root) throw new Error('No repository open.');
  return fn(root, ...rest);
}

async function withMutatedRoot(fn, ...args) {
  const { root, args: rest } = takePinnedRoot(args);
  if (!root) throw new Error('No repository open.');
  return boardCoord.withMutation(root, () => fn(root, ...rest));
}

function progressSender(e, act, root) {
  return (phase) => {
    const payload = phase && typeof phase === 'object'
      ? { act, root, ...phase }
      : { act, phase, root };
    try { e.sender.send('op.progress', payload); } catch { /* gone */ }
  };
}

function setupRunnerFor(e, act, root) {
  const send = progressSender(e, act, root);
  return async (command, cwd, env, meta = {}) => {
    try {
      await terminal.runSetup(meta.root || root, meta.laneIndex, {
        cwd,
        env,
        command,
        shellPath: getPrefs(prefsDir()).shellPath,
        secretNames: meta.secretNames,
        onReady: () => send({
          phase: 'Running setup…',
          laneIndex: meta.laneIndex,
          label: meta.label,
          root: meta.root || root,
        }),
      });
    } catch (err) {
      if (err?.code !== 'NO_PTY') throw err;
      send('Running setup…');
      // Fall back to quiet child execution when node-pty is unavailable.
      const { spawnShellAsync } = await import('./lane/shell.mjs');
      await new Promise((resolve, reject) => {
        const child = spawnShellAsync(command, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
        let stderr = '';
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (d) => { stderr += d; });
        child.on('error', reject);
        child.on('close', (code) => {
          if (code === 0) resolve();
          else reject(new Error(`setup failed (exit ${code}): ${stderr.trim() || '(no stderr)'}`));
        });
      });
    }
  };
}

ipcMain.handle('lane.create', (e, ...args) => withMutatedRoot(async (root, p) => {
  const prefs = getPrefs(prefsDir());
  const lanesFolder = expandHome(prefs.repoOverrides?.[root]?.lanesFolder || prefs.defaultLanesFolder);
  const res = await ops.createLane(root, {
    ...p,
    fromWorkingTree: Boolean(p?.fromWorkingTree),
    lanesFolder,
    onProgress: progressSender(e, 'create', root),
    runSetup: setupRunnerFor(e, 'create', root),
  });
  await team.prepare(root);
  return res;
}, ...args));
async function accountsList() {
  return {
    hosts: getPrefs(prefsDir()).credentialHosts,
    helper: await creds.credentialHelper(),
    ssh: await creds.sshStatus(),
    gh: await creds.ghStatus(),
  };
}
// The token goes to `git credential approve` and nowhere else: not prefs, not the reply, not a log.
ipcMain.handle('accounts.setHttps', async (_e, { kind, host, username, token }) => {
  const h = creds.sanitizeHost(kind === 'github' ? 'github.com' : host);
  // GitHub ignores the username for token auth; the helper just needs one to file it under.
  const user = String(username ?? '').trim() || (kind === 'github' ? 'x-access-token' : '');
  if (!(await creds.credentialHelper()).length) {
    throw new Error(
      process.platform === 'win32'
        ? 'No git credential helper set. Run: git config --global credential.helper manager'
        : 'No git credential helper set. Run: git config --global credential.helper osxkeychain',
    );
  }
  await creds.approve({ host: h, username: user, password: token });
  const list = creds.upsertHost(getPrefs(prefsDir()).credentialHosts, { host: h, username: user, kind });
  setPrefs({ credentialHosts: list }, prefsDir());
  return accountsList();
});
ipcMain.handle('accounts.removeHttps', async (_e, { host, username }) => {
  const h = creds.sanitizeHost(host);
  await creds.reject({ host: h, username });
  setPrefs({ credentialHosts: creds.removeHost(getPrefs(prefsDir()).credentialHosts, h, username) }, prefsDir());
  return accountsList();
});
ipcMain.handle('accounts.list', accountsList);
ipcMain.handle('accounts.ghSetup', async () => {
  await creds.ghSetupGit();
  return accountsList();
});
async function secretsState(root) {
  const m = await getManifest(root).catch((err) => ({ manifest: null, error: String(err?.message || err) }));
  let storedKeys = [];
  let agentKeys = [];
  let storeError = null;
  let notHidden = [];
  try {
    storedKeys = await secrets.listKeys(root);
    agentKeys = await secrets.listAgentKeys(root);
  } catch (err) {
    storeError = String(err?.message || err);
  }
  // Values too short to hide without mangling output (names only leave this process).
  if (storedKeys.length) {
    try { notHidden = makeRedactor(await secrets.getMap(root, storedKeys)).skipped.sort(); } catch { /* locked keychain */ }
  }
  return {
    root,
    envFrom: m?.manifest?.env?.from || [],
    envCopy: m?.manifest?.env?.copy || [],
    hasResources: Boolean(m?.manifest?.resources),
    notHidden,
    storedKeys,
    agentKeys,
    syncedKeys: team.syncedKeys(root),
    agentsMayRead: getAgentSettings().readSecrets === 'allow',
    storeError,
    manifestError: m?.error || null,
  };
}
ipcMain.handle('secrets.list', async (_e, rootArg) => {
  const root = tabRoot(rootArg);
  if (!root) throw new Error('No repository open.');
  return secretsState(root);
});
/** Setup gaps for one open tab: env.from names with no stored value, and whether a lane recipe exists. Names only, no values read. */
ipcMain.handle('secrets.gaps', async (_e, rootsArg) => {
  const roots = (Array.isArray(rootsArg) ? rootsArg : []).map((r) => tabRoot(r));
  let missing = 0;
  for (const root of roots) {
    const m = await getManifest(root).catch(() => null);
    const from = m?.manifest?.env?.from || [];
    if (!from.length) continue;
    const stored = new Set(await secrets.listKeys(root).catch(() => from));
    missing += from.filter((k) => !stored.has(k)).length;
  }
  const first = roots[0] ? await getManifest(roots[0]).catch(() => null) : null;
  return { missing, hasRecipe: Boolean(first?.hasManifest) };
});
ipcMain.handle('secrets.set', async (_e, payload) => {
  const root = tabRoot(payload?.root);
  if (!root) throw new Error('No repository open.');
  await secrets.set(root, payload?.key, payload?.value);
  team.secretsChanged(root);
  if (payload?.declare) {
    return boardCoord.withMutation(root, async () => {
      await writeRecipe(root, () => appendEnvFromKey(root, payload.key));
      return secretsState(root);
    });
  }
  return secretsState(root);
});
ipcMain.handle('secrets.declare', async (_e, payload) => {
  const root = tabRoot(payload?.root);
  if (!root) throw new Error('No repository open.');
  return boardCoord.withMutation(root, async () => {
    await writeRecipe(root, () => appendEnvFromKey(root, payload?.key));
    return secretsState(root);
  });
});
ipcMain.handle('secrets.rename', async (_e, payload) => {
  const root = tabRoot(payload?.root);
  if (!root) throw new Error('No repository open.');
  return boardCoord.withMutation(root, async () => {
    await secrets.rename(root, payload?.from, payload?.to);
    team.secretsChanged(root);
    let declared = false;
    await writeRecipe(root, async () => { declared = (await renameEnvFromKey(root, payload.from, payload.to)).renamed; });
    return { ...(await secretsState(root)), declared };
  });
});
ipcMain.handle('secrets.agentAccess', async (_e, payload) => {
  const root = tabRoot(payload?.root);
  if (!root) throw new Error('No repository open.');
  await secrets.setAgentAccess(root, payload?.key, Boolean(payload?.allow));
  return secretsState(root);
});
ipcMain.handle('secrets.remove', async (_e, payload) => {
  const root = tabRoot(payload?.root);
  if (!root) throw new Error('No repository open.');
  await secrets.remove(root, payload?.key);
  team.secretsChanged(root);
  return secretsState(root);
});
ipcMain.handle('team.status', () => team.status());
ipcMain.handle('team.start', () => team.start());
ipcMain.handle('team.sendCode', (_e, payload) => team.sendCode(payload?.email ?? payload, payload?.invite, { create: Boolean(payload?.create) }));
ipcMain.handle('team.createInvite', () => team.createInvite());
ipcMain.handle('team.inviteLink', (_e, code) => team.inviteLink(code));
ipcMain.handle('team.verifyCode', (_e, payload) => team.verifyCode(payload?.email, payload?.code));
ipcMain.handle('team.signOut', () => team.signOut());
// Opened here so the sign-in link never passes through the renderer.
ipcMain.handle('team.openUpgrade', async () => { await shell.openExternal(await team.upgradeUrl()); });
ipcMain.handle('team.call', (_e, payload) => team.call(payload?.method, payload?.args));
ipcMain.handle('team.devices', () => team.devices());
ipcMain.handle('team.removeDevice', (_e, id) => team.removeDevice(id));
ipcMain.handle('team.setConventions', (_e, patch) => team.setConventions(patch));
// Secret values are read and compared here; the renderer only gets key names and file paths.
ipcMain.handle('lane.checkCommit', (_e, ...args) => withRoot(async (root, idx, payload) => {
  const message = String(payload?.message ?? '');
  const conventions = team.conventions();
  if (!conventions) return { message: message.trim(), problems: [] };
  const { lane } = await resolveLaneContext(root, idx);
  // A store that can't be read throws: the renderer says the check didn't run instead of passing silently.
  const keys = conventions.secretCheck === 'off' ? [] : await secrets.listKeys(root);
  const secretMap = keys.length ? await secrets.getMap(root, keys) : {};
  const paths = Array.isArray(payload?.paths) ? payload.paths.map(String) : undefined;
  return checkCommit({ lanePath: lane.path, message, paths, conventions, secretMap });
}, ...args));
ipcMain.handle('git.identity.get', () => getIdentity(activePath()));
ipcMain.handle('git.identity.set', (_e, payload) => setIdentity(activePath(), payload || {}));
ipcMain.handle('lane.remove', (_e, ...args) => withMutatedRoot(async (root, idx, opts) => {
  const { lane } = await resolveLaneContext(root, idx);
  if (lane) terminal.markStopping(root, lane.path);
  const board = await ops.removeLane(root, idx, opts);
  if (lane) {
    terminal.destroy(root, lane.path);
    undo.rememberLane(root, lane);
  }
  return board;
}, ...args));
ipcMain.handle('lane.commit', (_e, ...args) => withMutatedRoot(ops.commitLane, ...args));
ipcMain.handle('lane.stage', (_e, ...args) => withMutatedRoot(ops.stageLaneFiles, ...args));
ipcMain.handle('lane.unstage', (_e, ...args) => withMutatedRoot(ops.unstageLaneFiles, ...args));
ipcMain.handle('lane.revert', (_e, ...args) => withMutatedRoot(ops.revertLaneChanges, ...args));
ipcMain.handle('lane.push', (e, ...args) => withMutatedRoot((root, laneIndex, opts) => ops.pushLane(root, laneIndex, {
  ...(opts && typeof opts === 'object' ? opts : {}),
  onProgress: progressSender(e, 'push', root),
}), ...args));
ipcMain.handle('lane.pull', async (e, ...args) => {
  try {
    return await withMutatedRoot((root, laneIndex, opts) => ops.pullLane(root, laneIndex, {
      ...(opts && typeof opts === 'object' ? opts : {}),
      onProgress: progressSender(e, 'pull', root),
    }), ...args);
  } catch (err) {
    if (err.code === 'CONFLICT') return { conflict: true, conflicts: err.conflicts, operation: err.operation, conflictRoot: err.conflictRoot };
    throw err;
  }
});
ipcMain.handle('lane.follow', (_e, ...args) => withMutatedRoot(async (root, laneIndex, on) => {
  const follow = await setFollow(root, laneIndex, Boolean(on));
  return { board: await postRemoteBoard(root), follow };
}, ...args));
ipcMain.handle('lane.autoPull', (_e, ...args) => withMutatedRoot(async (root, laneIndex, on) => {
  const follow = await setAutoPull(root, laneIndex, Boolean(on));
  return { board: await postRemoteBoard(root), follow };
}, ...args));
ipcMain.handle('lane.longLived', (_e, ...args) => withMutatedRoot(async (root, laneIndex, on) => {
  await setLongLived(root, laneIndex, Boolean(on));
  sendRemindersChanged(root);
  return { board: await postRemoteBoard(root) };
}, ...args));
ipcMain.handle('lane.rebase', async (e, ...args) => {
  try {
    return await withMutatedRoot((root, laneIndex, onto) => ops.rebaseLane(root, laneIndex, onto, {
      onProgress: progressSender(e, 'rebase', root),
    }), ...args);
  } catch (err) {
    if (err.code === 'CONFLICT') return { conflict: true, conflicts: err.conflicts, operation: err.operation, conflictRoot: err.conflictRoot };
    throw err;
  }
});
ipcMain.handle('branch.checkout', async (e, ...args) => {
  try {
    return await withMutatedRoot((root, payload) => ops.checkoutBranch(root, {
      ...(payload || {}),
      onProgress: progressSender(e, 'checkout', root),
    }), ...args);
  } catch (err) {
    if (err.code === 'CONFLICT') {
      return { conflict: true, conflicts: err.conflicts, operation: err.operation, conflictRoot: err.conflictRoot };
    }
    throw err;
  }
});
ipcMain.handle('branch.update', (_e, ...args) => withMutatedRoot((root, payload) => ops.updateBranchFromRemote(root, payload || {}), ...args));
ipcMain.handle('branch.push', (_e, ...args) => withMutatedRoot((root, payload) => ops.pushBranchToRemote(root, payload || {}), ...args));
ipcMain.handle('branch.rename', (_e, ...args) => withMutatedRoot(ops.renameBranch, ...args));
ipcMain.handle('branch.delete', (_e, ...args) => withMutatedRoot(ops.deleteBranch, ...args));
ipcMain.handle('branch.overview', (_e, ...args) => withRoot((root, payload = {}) => loadBranchOverview(root, {
  branch: payload.branch,
  vs: payload.vs,
  limit: payload.limit,
  team: payload.team,
  primaryBranch: payload.primaryBranch,
  laneBranches: payload.laneBranches,
}), ...args));
ipcMain.handle('lane.merge', async (e, ...args) => {
  try {
    return await withMutatedRoot((root, laneIndex, opts) => ops.mergeLaneIntoMain(root, laneIndex, {
      ...(opts && typeof opts === 'object' ? opts : {}),
      onProgress: progressSender(e, 'merge', root),
    }), ...args);
  } catch (err) {
    if (err.code === 'CONFLICT') {
      return { conflict: true, conflicts: err.conflicts, operation: err.operation, conflictRoot: err.conflictRoot };
    }
    throw err;
  }
});
ipcMain.handle('lane.mergeBranch', async (e, ...args) => {
  try {
    return await withMutatedRoot((root, laneIndex, branch) => ops.mergeBranchIntoLane(root, laneIndex, branch, {
      onProgress: progressSender(e, 'merge', root),
    }), ...args);
  } catch (err) {
    if (err.code === 'CONFLICT') {
      return { conflict: true, conflicts: err.conflicts, operation: err.operation, conflictRoot: err.conflictRoot };
    }
    throw err;
  }
});
ipcMain.handle('lane.finish', async (e, ...args) => {
  try {
    return await withMutatedRoot((root, laneIndex, opts) => ops.finishLane(root, laneIndex, {
      ...(opts && typeof opts === 'object' ? opts : {}),
      onProgress: progressSender(e, 'finish', root),
      onStop: (stopRoot, stopIdx) => terminal.markStopping(stopRoot, stopIdx),
      onDestroy: (stopRoot, stopIdx) => terminal.destroy(stopRoot, stopIdx),
    }), ...args);
  } catch (err) {
    if (err.code === 'CONFLICT') {
      return { conflict: true, conflicts: err.conflicts, operation: err.operation, conflictRoot: err.conflictRoot };
    }
    throw err;
  }
});
ipcMain.handle('lane.finishCleanup', (e, ...args) => withMutatedRoot((root, opts) => ops.finishLaneCleanup(root, {
  ...(opts && typeof opts === 'object' ? opts : {}),
  onProgress: progressSender(e, 'finish', root),
  onStop: (stopRoot, stopIdx) => terminal.markStopping(stopRoot, stopIdx),
  onDestroy: (stopRoot, stopIdx) => terminal.destroy(stopRoot, stopIdx),
}), ...args));
ipcMain.handle('lane.repair', (e, ...args) => withMutatedRoot(async (root, idx) => {
  const res = await ops.repairLane(root, idx, {
    onProgress: progressSender(e, 'repair', root),
    runSetup: setupRunnerFor(e, 'repair', root),
  });
  await team.prepare(root);
  return res;
}, ...args));
ipcMain.handle('lane.conflicts', (_e, ...args) => withRoot(ops.conflictStatus, ...args));
ipcMain.handle('lane.conflictStage', (_e, ...args) => withMutatedRoot(ops.conflictStage, ...args));
ipcMain.handle('lane.conflictContinue', (_e, ...args) => withMutatedRoot(ops.conflictContinue, ...args));
ipcMain.handle('lane.conflictAbort', (_e, ...args) => withMutatedRoot(ops.conflictAbort, ...args));
ipcMain.handle('lane.conflictSkip', (_e, ...args) => withMutatedRoot(ops.conflictSkip, ...args));
ipcMain.handle('lane.stash', (_e, ...args) => withMutatedRoot(ops.stashLane, ...args));
ipcMain.handle('lane.stashPop', async (_e, ...args) => {
  try {
    return await withMutatedRoot(ops.stashPopLane, ...args);
  } catch (e) {
    if (e.code === 'CONFLICT') return { conflict: true, conflicts: e.conflicts, operation: e.operation, conflictRoot: e.conflictRoot };
    throw e;
  }
});
ipcMain.handle('lane.stashApply', async (_e, ...args) => {
  try {
    return await withMutatedRoot(ops.stashApplyLane, ...args);
  } catch (e) {
    if (e.code === 'CONFLICT') return { conflict: true, conflicts: e.conflicts, operation: e.operation, conflictRoot: e.conflictRoot };
    throw e;
  }
});
ipcMain.handle('lane.stashDrop', (_e, ...args) => withMutatedRoot(ops.stashDropLane, ...args));
ipcMain.handle('lane.stashClear', (_e, ...args) => withMutatedRoot(ops.stashClearLane, ...args));
ipcMain.handle('lane.stashShow', (_e, ...args) => withRoot(ops.stashShow, ...args));
ipcMain.handle('lane.amend', (_e, ...args) => withMutatedRoot((root, idx, opts) => ops.amendLane(root, idx, opts || {}), ...args));
ipcMain.handle('lane.reset', (_e, ...args) => withMutatedRoot((root, idx, opts) => ops.resetLane(root, idx, opts || {}), ...args));
ipcMain.handle('lane.revertCommit', async (_e, ...args) => {
  try {
    return await withMutatedRoot(ops.revertCommitLane, ...args);
  } catch (e) {
    if (e.code === 'CONFLICT') return { conflict: true, conflicts: e.conflicts, operation: e.operation, conflictRoot: e.conflictRoot };
    throw e;
  }
});
ipcMain.handle('lane.cherryPick', async (_e, ...args) => {
  try {
    return await withMutatedRoot(ops.cherryPickLane, ...args);
  } catch (e) {
    if (e.code === 'CONFLICT') return { conflict: true, conflicts: e.conflicts, operation: e.operation, conflictRoot: e.conflictRoot };
    throw e;
  }
});
ipcMain.handle('lane.checkoutCommit', (_e, ...args) => withMutatedRoot(ops.checkoutCommitLane, ...args));
ipcMain.handle('lane.branchAtCommit', (_e, ...args) => withMutatedRoot((root, idx, opts) => ops.branchAtCommit(root, idx, opts || {}), ...args));
ipcMain.handle('lane.copyBranch', (_e, ...args) => withMutatedRoot((root, idx, opts) => ops.copyBranchLane(root, idx, opts || {}), ...args));
ipcMain.handle('commit.formatPatch', (_e, ...args) => withRoot(ops.formatCommitPatch, ...args));
ipcMain.handle('tag.create', (_e, ...args) => withMutatedRoot((root, idx, opts) => tags.createTag(root, idx, opts || {}), ...args));
ipcMain.handle('tag.delete', (_e, ...args) => withMutatedRoot((root, idx, opts) => tags.deleteTag(root, idx, opts || {}), ...args));
ipcMain.handle('tag.push', (_e, ...args) => withMutatedRoot(tags.pushTags, ...args));
ipcMain.handle('tag.signingAvailable', (_e, ...args) => withRoot(async (root) => tags.signingAvailable(root), ...args));
ipcMain.handle('undo.restoreReset', (_e, ...args) => withMutatedRoot(undo.restoreReset, ...args));
ipcMain.handle('lane.rebaseInteractive', async (_e, ...args) => {
  try {
    return await withMutatedRoot((root, idx, opts) => rebaseI.rebaseInteractive(root, idx, opts || {}), ...args);
  } catch (e) {
    if (e.code === 'CONFLICT') return { conflict: true, conflicts: e.conflicts, operation: e.operation, conflictRoot: e.conflictRoot };
    throw e;
  }
});
ipcMain.handle('lane.rebaseRange', (_e, ...args) => withRoot((root, idx, opts) => rebaseI.listRebaseRange(root, idx, opts || {}), ...args));
ipcMain.handle('lane.applyHunk', (_e, ...args) => withMutatedRoot((root, idx, opts) => hunks.applyHunk(root, idx, opts || {}), ...args));
ipcMain.handle('lane.clean', (_e, ...args) => withMutatedRoot((root, idx, opts) => hunks.cleanUntracked(root, idx, opts || {}), ...args));
ipcMain.handle('lane.restoreFile', (_e, ...args) => withMutatedRoot((root, idx, opts) => hunks.restoreFileFromCommit(root, idx, opts || {}), ...args));
ipcMain.handle('remote.list', (_e, ...args) => withRoot(async (root) => remotes.listRemotes(root), ...args));
ipcMain.handle('remote.add', (_e, ...args) => withMutatedRoot((root, opts) => remotes.addRemote(root, opts || {}), ...args));
ipcMain.handle('remote.rename', (_e, ...args) => withMutatedRoot((root, opts) => remotes.renameRemote(root, opts || {}), ...args));
ipcMain.handle('remote.setUrl', (_e, ...args) => withMutatedRoot((root, opts) => remotes.setRemoteUrl(root, opts || {}), ...args));
ipcMain.handle('remote.remove', (_e, ...args) => withMutatedRoot((root, opts) => remotes.removeRemote(root, opts || {}), ...args));
ipcMain.handle('repo.clone', (_e, opts) => clone.cloneRepo({ ...opts, dir: expandHome(String(opts?.dir || '').trim()) }));
ipcMain.handle('repo.init', (_e, opts) => clone.initRepo(opts || {}));
ipcMain.handle('lane.pushTags', (_e, ...args) => withMutatedRoot(tags.pushTags, ...args));
ipcMain.handle('lane.pushAll', (_e, ...args) => withMutatedRoot(ops.pushAllBranches, ...args));
ipcMain.handle('reflog.list', (_e, ...args) => withRoot((root, idx, opts) => reflog.listReflog(root, idx, opts || {}), ...args));
ipcMain.handle('reflog.recover', (_e, ...args) => withMutatedRoot((root, idx, opts) => reflog.recoverFromReflog(root, idx, opts || {}), ...args));
ipcMain.handle('bisect.status', (_e, ...args) => withRoot(async (root) => bisect.bisectStatus(root), ...args));
ipcMain.handle('bisect.start', (_e, ...args) => withMutatedRoot((root, idx, opts) => bisect.bisectStart(root, idx, opts || {}), ...args));
ipcMain.handle('bisect.mark', (_e, ...args) => withMutatedRoot((root, idx, which, ref) => bisect.bisectMark(root, idx, which, ref), ...args));
ipcMain.handle('bisect.end', (_e, ...args) => withMutatedRoot(bisect.bisectEnd, ...args));
ipcMain.handle('submodule.status', (_e, ...args) => withRoot(submodules.submoduleStatus, ...args));
ipcMain.handle('submodule.init', (_e, ...args) => withMutatedRoot(submodules.submoduleInit, ...args));
ipcMain.handle('submodule.update', (_e, ...args) => withMutatedRoot(submodules.submoduleUpdate, ...args));
ipcMain.handle('submodule.sync', (_e, ...args) => withMutatedRoot(submodules.submoduleSync, ...args));
ipcMain.handle('submodule.deinit', (_e, ...args) => withMutatedRoot((root, idx, opts) => submodules.submoduleDeinit(root, idx, opts || {}), ...args));
terminal.setEmitter((event, payload) => {
  try { win?.webContents.send(event, payload); } catch { /* window gone */ }
});
supervisor.setStatusListener((changedRoot, reason) => {
  team.noteLaneActivity();
  if (reason === 'reconcile' && !supervisor.getReconcileState(changedRoot)) {
    boardCoord.withMutation(changedRoot, () => {}, 0).catch(() => {});
  }
  try { win?.webContents.send('repo.changed', { root: changedRoot, reason }); } catch { /* window gone */ }
});
let ptyFallbackNoted = false;
ipcMain.handle('lane.up', (_e, ...args) => withRoot(async (root, idx, opts) => {
  await team.prepare(root);
  const resourcesOpt = Array.isArray(opts?.resources)
    ? { resources: opts.resources.map(String) }
    : (opts?.resources === 'suggested' ? { resources: 'suggested' } : {});
  try {
    let started;
    try {
      // Only `force` crosses IPC; the shell comes from prefs, never from the renderer.
      // `resources` (owned resource names) is saved as the lane's selection.
      started = await terminal.start(root, idx, { force: !!opts?.force, ...resourcesOpt, shellPath: getPrefs(prefsDir()).shellPath });
    } catch (e) {
      if (e.code !== 'NO_PTY') throw e;
      // No terminal (native module didn't load): run detached so the lane still starts.
      if (!ptyFallbackNoted) console.error('[plenum] terminal unavailable, using log runner:', e.message);
      ptyFallbackNoted = true;
      started = await supervisor.up(root, idx, { force: !!opts?.force, ...resourcesOpt });
    }
    const board = await boardCoord.load(root, { tier: 'light' });
    return started?.warnings?.length ? { ...board, warnings: started.warnings } : board;
  } catch (e) {
    if (e.code === 'DRIFT') return { drift: true, pending: e.pending ?? [], canApply: Boolean(e.canApply) };
    if (e.code === 'DRIFT_ERROR') return { driftError: true, message: e.message || String(e) };
    if (e.code === 'UNPREPARED') return { unprepared: true, message: e.message || String(e) };
    if (e.code === 'SLOTS_EXHAUSTED') return { slotsExhausted: true, message: e.message || String(e) };
    if (e.code === 'PORT_IN_USE') {
      const enriched = await enrichPortConflicts(e.conflicts ?? []);
      return {
        portInUse: true,
        conflicts: enriched.conflicts,
        canForceKill: enriched.canForceKill,
        isPrimary: Boolean(e.isPrimary),
        canReassign: Boolean(e.canReassign),
        message: e.message || String(e),
      };
    }
    if (e.code === 'SHARED_ERROR') return { sharedError: true, message: e.message || String(e) };
    if (e.code === 'RESOURCES_INVALID') return { resourcesInvalid: true, message: e.message || String(e) };
    if (e.code === 'SECRETS_MISSING') return { missingSecrets: e.missingKeys ?? [], message: e.message || String(e) };
    throw e;
  }
}, ...args));
ipcMain.handle('lane.setResources', (_e, ...args) => withRoot(async (root, idx, names) => {
  try {
    await supervisor.setLaneResources(root, idx, Array.isArray(names) ? names.map(String) : null);
    return boardCoord.withMutation(root, () => boardCoord.load(root, { tier: 'light' }), 0);
  } catch (e) {
    if (e.code === 'SECRETS_MISSING') return { missingSecrets: e.missingKeys ?? [], message: e.message || String(e) };
    throw e;
  }
}, ...args));
ipcMain.handle('reconcile.state', (_e, ...args) => withRoot((root) => supervisor.getReconcileState(root), ...args));
ipcMain.handle('resources.usage', (_e, ...args) => withRoot((root) => sampleUsage(root, {
  budgetBytes: getPrefs(prefsDir()).resourcesBudgetBytes,
}), ...args));
ipcMain.handle('lane.plan', (_e, ...args) => withRoot((root, idx, opts) => supervisor.planLane(root, idx, {
  ...(Array.isArray(opts?.resources) ? { resources: opts.resources.map(String) } : {}),
}), ...args));
ipcMain.handle('lane.suggest', (_e, ...args) => withRoot((root, idx) => supervisor.suggestLaneResources(root, idx), ...args));
ipcMain.handle('lane.logSources', (_e, ...args) => withRoot(async (root, idx) => {
  const target = await supervisor.resolveTarget(root, idx);
  return supervisor.laneLogSources(root, target);
}, ...args));
// Only an instance the lane uses right now can be read (the key comes from the renderer).
ipcMain.handle('lane.instanceLogs', (_e, ...args) => withRoot(async (root, idx, key) => {
  const target = await supervisor.resolveTarget(root, idx);
  const src = supervisor.laneLogSources(root, target);
  if (!src?.some((s) => s.key === key)) return null;
  return supervisor.readLogs(root, key);
}, ...args));
/** Lane paths → `{ path, name }` for a confirm sheet, matched on canonical paths (/var vs /private/var). */
async function laneNames(root, paths) {
  const { trees } = await listWorktrees(root);
  const branchOf = new Map(trees.map((t) => [supervisor.canonicalPath(t.path), t.branch]));
  return paths.map((p) => ({ path: p, name: branchOf.get(p) || path.basename(p) }));
}
ipcMain.handle('baseline.stop', (_e, ...args) => withRoot(async (root, opts) => {
  const lanes = Array.isArray(opts?.lanes) ? opts.lanes.map(String) : [];
  const res = await supervisor.stopBaseline(root, { lanes });
  if (res.refused) return { refused: res.refused };
  if (res.confirm) return { confirm: await laneNames(root, res.confirm), stoppedLanes: res.lanes ?? [] };
  return { ...(await boardCoord.load(root, { tier: 'light' })), stoppedLanes: res.lanes };
}, ...args));
ipcMain.handle('infra.stop', (_e, ...args) => withRoot(async (root, opts) => {
  const lanes = Array.isArray(opts?.lanes) ? opts.lanes.map(String) : [];
  const res = await supervisor.stopInfra(root, { lanes });
  if (res.refused) return { refused: res.refused };
  if (res.confirm) return { confirm: await laneNames(root, res.confirm), stoppedLanes: res.lanes ?? [] };
  return { ...(await boardCoord.load(root, { tier: 'light' })), stoppedLanes: res.lanes };
}, ...args));
ipcMain.handle('infra.start', (_e, ...args) => withRoot(async (root) => {
  try {
    const res = await supervisor.startInfra(root);
    if (res.error) return { sharedError: true, message: `${res.resource} failed to start: ${res.error}` };
    return boardCoord.load(root, { tier: 'light' });
  } catch (e) {
    if (e.code === 'SECRETS_MISSING') return { missingSecrets: e.missingKeys ?? [], message: e.message || String(e) };
    throw e;
  }
}, ...args));
ipcMain.handle('lane.applyMigrations', (_e, ...args) => withRoot(async (root, idx) => {
  await supervisor.applyLaneMigrations(root, idx);
  return boardCoord.load(root, { tier: 'light' });
}, ...args));
ipcMain.handle('lane.reassignSlot', (_e, ...args) => withRoot(async (root, idx) => {
  await supervisor.reassignSlot(root, idx);
  return boardCoord.load(root, { tier: 'light' });
}, ...args));
ipcMain.handle('ports.killListeners', async (_e, ports) => {
  const list = normalizePorts(ports);
  return killListeners(list);
});
ipcMain.handle('shared.up', (_e, ...args) => withRoot(async (root, opts) => {
  try {
    await supervisor.sharedUp(root, opts || {});
    return boardCoord.load(root, { tier: 'light' });
  } catch (e) {
    if (e.code === 'SHARED_ERROR') return { sharedError: true, message: e.message || String(e) };
    if (e.code === 'SECRETS_MISSING') return { missingSecrets: e.missingKeys ?? [], message: e.message || String(e) };
    throw e;
  }
}, ...args));
ipcMain.handle('shared.down', (_e, ...args) => withRoot(async (root) => {
  await supervisor.sharedDown(root);
  return boardCoord.load(root, { tier: 'light' });
}, ...args));
ipcMain.handle('shared.restart', (_e, ...args) => withRoot(async (root) => {
  try {
    await supervisor.sharedRestart(root);
    return boardCoord.load(root, { tier: 'light' });
  } catch (e) {
    if (e.code === 'SHARED_ERROR') return { sharedError: true, message: e.message || String(e) };
    if (e.code === 'SECRETS_MISSING') return { missingSecrets: e.missingKeys ?? [], message: e.message || String(e) };
    throw e;
  }
}, ...args));
ipcMain.handle('shared.status', (_e, ...args) => withRoot((root) => supervisor.sharedStatus(root, null, { probeExternal: true }), ...args));
ipcMain.handle('shared.logs', (_e, ...args) => withRoot((root) => supervisor.readSharedLogs(root), ...args));
ipcMain.handle('shared.clearLogs', (_e, ...args) => withRoot((root) => supervisor.clearSharedLogs(root), ...args));
ipcMain.handle('lane.down', (_e, ...args) => withRoot(async (root, idx, opts) => {
  const confirm = Boolean(opts?.confirm);
  const target = await supervisor.resolveTarget(root, idx);
  const resRepo = await supervisor.startsWithResources(root);
  if (!resRepo) terminal.markStopping(root, target);
  const res = await supervisor.down(root, target, { confirm });
  if (res?.needsConfirm) {
    const { trees } = await listWorktrees(root);
    const branchOf = new Map(trees.map((t) => [supervisor.canonicalPath(t.path), t.branch]));
    return {
      needsConfirm: true,
      dependents: res.dependents.map((p) => ({ path: p, name: branchOf.get(p) || path.basename(p) })),
    };
  }
  terminal.markStopping(root, target);
  terminal.destroy(root, target, { keepScrollback: true });
  return boardCoord.load(root, { tier: 'light' });
}, ...args));
ipcMain.handle('lane.status', (_e, ...args) => withRoot(async (root, idx) => {
  await supervisor.resolveTarget(root, idx);
  return supervisor.getProc(root, idx);
}, ...args));
ipcMain.handle('lane.logs', (_e, ...args) => withRoot(async (root, idx) => {
  const target = await supervisor.resolveTarget(root, idx);
  return supervisor.readLogs(root, target);
}, ...args));
ipcMain.handle('lane.clearLogs', (_e, ...args) => withRoot(async (root, idx) => {
  const target = await supervisor.resolveTarget(root, idx);
  terminal.clear(root, target);
  return supervisor.clearLogs(root, target);
}, ...args));
ipcMain.handle('term.attach', (_e, ...args) => withRoot(async (root, idx) => {
  const target = await supervisor.resolveTarget(root, idx);
  return terminal.attach(root, target);
}, ...args));
ipcMain.handle('term.shell', (_e, ...args) => withRoot(async (root, idx) => {
  const target = await supervisor.resolveTarget(root, idx);
  // The shell comes from prefs, never from the renderer.
  return terminal.openShell(root, target, { laneIndex: idx, shellPath: getPrefs(prefsDir()).shellPath });
}, ...args));
ipcMain.handle('term.status', (_e, ...args) => withRoot(async (root, idx) => {
  const target = await supervisor.resolveTarget(root, idx);
  return terminal.status(root, target);
}, ...args));
ipcMain.handle('term.write', (_e, ...args) => withRoot(async (root, idx, data) => {
  const target = await supervisor.resolveTarget(root, idx);
  return terminal.write(root, target, data);
}, ...args));
ipcMain.handle('term.resize', (_e, ...args) => withRoot(async (root, idx, cols, rows) => {
  const target = await supervisor.resolveTarget(root, idx);
  return terminal.resize(root, target, cols, rows);
}, ...args));
ipcMain.handle('lane.test', (_e, ...args) => withRoot(async (root, idx) => {
  try {
    await supervisor.test(root, idx);
    return boardCoord.load(root, { tier: 'light' });
  } catch (e) {
    if (e.code === 'SECRETS_MISSING') return { missingSecrets: e.missingKeys ?? [], message: e.message || String(e) };
    throw e;
  }
}, ...args));
ipcMain.handle('commit.changes', (_e, ...args) => withRoot(loadCommitChanges, ...args));
ipcMain.handle('commit.facts', (_e, ...args) => withRoot(loadCommitFacts, ...args));
ipcMain.handle('repo.excludePaths', (_e, cwdArg, paths, ...rest) => withMutatedRoot(async (root) => {
  const cwd = await assertOpenWorktree(root, cwdArg || root);
  return appendExcludeFor(cwd, Array.isArray(paths) ? paths : []);
}, ...rest));
ipcMain.handle('repo.unexcludeLines', (_e, cwdArg, lines, ...rest) => withMutatedRoot(async (root) => {
  const cwd = await assertOpenWorktree(root, cwdArg || root);
  return removeExcludeLines(cwd, Array.isArray(lines) ? lines : []);
}, ...rest));
ipcMain.handle('file.diff', (_e, ...args) => withRoot(loadFileDiff, ...args));
ipcMain.handle('file.workingDiff', async (_e, filePath, cwdArg, pin) => {
  const root = (pin && pin.__root) ? tabRoot(pin.__root) : activePath();
  if (!root) throw new Error('No repository open.');
  const cwd = await assertOpenWorktree(root, cwdArg || root);
  return loadWorkingDiff(cwd, filePath);
});
ipcMain.handle('file.workingShow', async (_e, filePath, cwdArg, pin) => {
  const root = (pin && pin.__root) ? tabRoot(pin.__root) : activePath();
  if (!root) throw new Error('No repository open.');
  const cwd = await assertOpenWorktree(root, cwdArg || root);
  return loadWorkingShow(cwd, filePath);
});
ipcMain.handle('file.history', (_e, ...args) => withRoot(loadFileHistory, ...args));
ipcMain.handle('file.blame', (_e, ...args) => withRoot(loadFileBlame, ...args));
ipcMain.handle('file.show', (_e, ...args) => withRoot(loadFileShow, ...args));
ipcMain.handle('file.preview', (_e, ...args) => withRoot(loadFilePreview, ...args));

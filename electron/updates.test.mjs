import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  actionKind,
  actionLabel,
  bumpPatchVersion,
  CHECK_MIN_MS,
  createUpdater,
  DEFAULT_UPDATE_FEED_URL,
  initialState,
  reduceOnCheckFailure,
  reduceOnCheckStart,
  reduceOnDownloadComplete,
  reduceOnDownloadFailure,
  reduceOnDownloadProgress,
  reduceOnDownloadStart,
  reduceOnInstallFailure,
  reduceOnNoUpdate,
  reduceOnUpdateAvailable,
  resolveUpdateFeed,
  notesText,
} from './updates.mjs';

test('notesText keeps feat/fix/perf with prefixes and drops the rest', () => {
  assert.equal(
    notesText('- feat: one\n- chore: no\n- fix(ui): two\n- plain'),
    '- feat: one\n- fix(ui): two',
  );
  assert.equal(notesText([{ note: 'perf: zippy' }, { note: 'docs: skip' }]), '- perf: zippy');
});

test('resolveUpdateFeed defaults to public plenum.sh generic URL', () => {
  assert.deepEqual(resolveUpdateFeed(() => undefined), {
    provider: 'generic',
    url: DEFAULT_UPDATE_FEED_URL,
  });
  assert.deepEqual(
    resolveUpdateFeed((name) => (name === 'UPDATE_FEED_URL' ? 'https://cdn.example/upd' : undefined)),
    { provider: 'generic', url: 'https://cdn.example/upd/' },
  );
});

test('actionLabel and actionKind follow T3 available → download → install', () => {
  assert.equal(actionKind(initialState({ status: 'idle', enabled: true })), 'check');
  assert.equal(actionLabel(initialState({ status: 'available', availableVersion: '0.3.0' })), 'Download 0.3.0');
  assert.equal(actionKind(initialState({ status: 'available', availableVersion: '0.3.0' })), 'download');
  assert.equal(actionLabel(initialState({ status: 'downloading', downloadPercent: 41.2 })), 'Downloading 41%');
  assert.equal(actionKind(initialState({ status: 'downloading' })), null);
  assert.equal(actionLabel(initialState({ status: 'downloaded' })), 'Close & update');
  assert.equal(actionKind(initialState({ status: 'downloaded' })), 'install');
  assert.equal(actionKind(initialState({ status: 'disabled' })), null);
});

test('reducers preserve a downloaded package across a failed re-check', () => {
  let s = initialState({ enabled: true, status: 'idle', currentVersion: '0.2.5' });
  s = reduceOnCheckStart(s, 't1');
  s = reduceOnUpdateAvailable(s, '0.3.0', 't1');
  assert.equal(s.status, 'available');
  s = reduceOnDownloadStart(s);
  s = reduceOnDownloadProgress(s, 50);
  s = reduceOnDownloadComplete(s, '0.3.0');
  assert.equal(s.status, 'downloaded');
  s = reduceOnCheckStart(s, 't2');
  s = reduceOnCheckFailure(s, 'offline', 't2');
  assert.equal(s.status, 'downloaded');
  assert.equal(s.downloadedVersion, '0.3.0');
  assert.equal(s.canRetry, true);
});

test('download failure returns to available when a version is known', () => {
  let s = initialState({
    enabled: true,
    status: 'available',
    availableVersion: '0.3.0',
    currentVersion: '0.2.5',
  });
  s = reduceOnDownloadStart(s);
  s = reduceOnDownloadFailure(s, 'network');
  assert.equal(s.status, 'available');
  assert.equal(s.message, 'network');
  assert.equal(s.canRetry, true);
});

test('no-update clears available unless something is already downloaded', () => {
  let s = reduceOnNoUpdate(initialState({
    status: 'checking',
    availableVersion: '0.3.0',
  }), 't');
  assert.equal(s.status, 'up-to-date');
  assert.equal(s.availableVersion, null);

  s = reduceOnNoUpdate(initialState({
    status: 'checking',
    downloadedVersion: '0.3.0',
  }), 't');
  assert.equal(s.status, 'downloaded');
  assert.equal(s.availableVersion, '0.3.0');
});

test('install failure keeps the downloaded package', () => {
  const s = reduceOnInstallFailure(initialState({
    status: 'downloaded',
    downloadedVersion: '0.3.0',
  }), 'swap failed');
  assert.equal(s.status, 'downloaded');
  assert.equal(s.message, 'swap failed');
  assert.equal(s.canRetry, true);
});

test('createUpdater enables mock updates in unpackaged (dev) builds', async () => {
  const fake = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowPrerelease: true,
    fullChangelog: true,
    verifyUpdateCodeSignature: true,
    removeAllListeners() {},
    on() {},
    setFeedURL() {},
    checkForUpdates: async () => { throw new Error('should not run'); },
  };
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-upd-dev-'));
  const u = createUpdater({
    getVersion: () => '0.2.5',
    isPackaged: false,
    platform: 'darwin',
    send: () => {},
    updater: fake,
    envGet: () => undefined,
    runHome: emptyHome,
    checkMinMs: 0,
    mockDownloadMs: 0,
  });
  const s = u.configure();
  assert.equal(s.enabled, true);
  assert.equal(s.status, 'idle');
  assert.equal(fake.autoDownload, false);
  await u.check();
  assert.equal(u.getState().status, 'available');
  assert.equal(u.getState().availableVersion, bumpPatchVersion('0.2.5'));
  assert.equal(u.getState().releaseNotes, '- feat: Mock release note one\n- fix: Mock release note two');
});

test('check holds checking status for at least CHECK_MIN_MS', async () => {
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-upd-min-'));
  const u = createUpdater({
    getVersion: () => '0.2.5',
    isPackaged: false,
    platform: 'darwin',
    send: () => {},
    updater: { removeAllListeners() {}, on() {}, setFeedURL() {} },
    envGet: () => undefined,
    runHome: emptyHome,
    checkMinMs: CHECK_MIN_MS,
    mockDownloadMs: 0,
  });
  u.configure();
  const t0 = Date.now();
  const done = u.check();
  assert.equal(u.getState().status, 'checking');
  await done;
  assert.ok(Date.now() - t0 >= CHECK_MIN_MS - 20);
  assert.equal(u.getState().status, 'available');
});

test('createUpdater configures no-auto download/install and runs check', async () => {
  const sent = [];
  let checked = 0;
  const listeners = new Map();
  const fake = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowPrerelease: true,
    fullChangelog: true,
    verifyUpdateCodeSignature: true,
    removeAllListeners(ev) { listeners.delete(ev); },
    on(ev, fn) { listeners.set(ev, fn); },
    setFeedURL() {},
    async checkForUpdates() {
      checked += 1;
      listeners.get('update-available')?.({ version: '0.3.0' });
    },
    async downloadUpdate() {
      listeners.get('download-progress')?.({ percent: 80 });
      listeners.get('update-downloaded')?.({ version: '0.3.0' });
    },
    quitAndInstall() { fake._installed = true; },
  };
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-upd-home-'));
  const u = createUpdater({
    getVersion: () => '0.2.5',
    isPackaged: true,
    platform: 'darwin',
    send: (s) => sent.push(s),
    updater: fake,
    envGet: () => undefined,
    runHome: emptyHome,
    checkMinMs: 0,
    mockDownloadMs: 0,
  });
  u.configure();
  assert.equal(fake.autoDownload, false);
  assert.equal(fake.autoInstallOnAppQuit, false);
  assert.equal(u.getState().status, 'idle');

  await u.act();
  assert.equal(checked, 1);
  assert.equal(u.getState().status, 'available');
  assert.equal(u.getState().availableVersion, '0.3.0');

  await u.act();
  assert.equal(u.getState().status, 'downloaded');
  assert.equal(u.getState().downloadPercent, 100);

  await u.act();
  assert.equal(fake._installed, true);
});

test('install stashes feat-only what’s new after the mock gate', async () => {
  const listeners = new Map();
  const stashed = [];
  const fake = {
    removeAllListeners(ev) { listeners.delete(ev); },
    on(ev, fn) { listeners.set(ev, fn); },
    setFeedURL() {},
    async checkForUpdates() {
      listeners.get('update-available')?.({
        version: '0.3.0',
        releaseNotes: '- feat: try this\n- fix: quieter remove\n- perf: snappier\n- chore: no',
      });
    },
    async downloadUpdate() {
      listeners.get('update-downloaded')?.({ version: '0.3.0' });
    },
    quitAndInstall() { fake._installed = true; },
  };
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-upd-stash-'));
  const u = createUpdater({
    getVersion: () => '0.2.5',
    isPackaged: true,
    platform: 'darwin',
    send: () => {},
    updater: fake,
    envGet: () => undefined,
    runHome: emptyHome,
    checkMinMs: 0,
    mockDownloadMs: 0,
    stashWhatsNew: (p) => stashed.push(p),
  });
  u.configure();
  await u.check('manual');
  await u.download();
  await u.install();
  assert.equal(fake._installed, true);
  assert.deepEqual(stashed, [{ version: '0.3.0', items: ['try this'] }]);
});

test('install with only fix/perf does not stash what’s new', async () => {
  const listeners = new Map();
  const stashed = [];
  const fake = {
    removeAllListeners(ev) { listeners.delete(ev); },
    on(ev, fn) { listeners.set(ev, fn); },
    setFeedURL() {},
    async checkForUpdates() {
      listeners.get('update-available')?.({
        version: '0.3.0',
        releaseNotes: '- fix: quieter remove\n- perf: snappier',
      });
    },
    async downloadUpdate() {
      listeners.get('update-downloaded')?.({ version: '0.3.0' });
    },
    quitAndInstall() { fake._installed = true; },
  };
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-upd-nofeat-'));
  const u = createUpdater({
    getVersion: () => '0.2.5',
    isPackaged: true,
    platform: 'darwin',
    send: () => {},
    updater: fake,
    envGet: () => undefined,
    runHome: emptyHome,
    checkMinMs: 0,
    mockDownloadMs: 0,
    stashWhatsNew: (p) => stashed.push(p),
  });
  u.configure();
  await u.check('manual');
  await u.download();
  await u.install();
  assert.equal(fake._installed, true);
  assert.deepEqual(stashed, []);
});

test('mock install does not stash what’s new', async () => {
  const stashed = [];
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-upd-mock-stash-'));
  fs.writeFileSync(path.join(emptyHome, 'mock-update'), '0.3.0\n');
  const u = createUpdater({
    getVersion: () => '0.2.5',
    isPackaged: true,
    platform: 'darwin',
    send: () => {},
    updater: {
      removeAllListeners() {},
      on() {},
      setFeedURL() {},
      quitAndInstall() { throw new Error('should not install'); },
    },
    envGet: () => undefined,
    runHome: emptyHome,
    checkMinMs: 0,
    mockDownloadMs: 0,
    stashWhatsNew: (p) => stashed.push(p),
  });
  u.configure();
  await u.check('manual');
  await u.download();
  await u.install();
  assert.equal(u.getState().status, 'downloaded');
  assert.ok(u.getState().message);
  assert.deepEqual(stashed, []);
});

test('mock-update file forces available without calling GitHub', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-upd-'));
  fs.writeFileSync(path.join(dir, 'mock-update'), '0.3.0\n');
  const u = createUpdater({
    getVersion: () => '0.2.6',
    isPackaged: true,
    platform: 'darwin',
    send: () => {},
    updater: {
      removeAllListeners() {},
      on() {},
      setFeedURL() {},
      async checkForUpdates() { throw new Error('should not hit network'); },
    },
    envGet: () => undefined,
    runHome: dir,
    checkMinMs: 0,
    mockDownloadMs: 0,
  });
  u.configure();
  await u.check();
  assert.equal(u.getState().status, 'available');
  assert.equal(u.getState().availableVersion, '0.3.0');
});

test('PLENUM_DISABLE_AUTO_UPDATE disables the updater', () => {
  const u = createUpdater({
    getVersion: () => '0.2.5',
    isPackaged: true,
    platform: 'darwin',
    send: () => {},
    updater: {
      removeAllListeners() {},
      on() {},
      setFeedURL() {},
    },
    envGet: (name) => (name === 'DISABLE_AUTO_UPDATE' ? '1' : undefined),
  });
  const s = u.configure();
  assert.equal(s.enabled, false);
  assert.equal(s.status, 'disabled');
});

test('download refreshes feed before downloading so a newer release replaces a stale version', async () => {
  const listeners = new Map();
  let liveVersion = '0.3.0';
  let downloadFailOnce = true;
  const downloadedVersions = [];
  const fake = {
    removeAllListeners(ev) { listeners.delete(ev); },
    on(ev, fn) { listeners.set(ev, fn); },
    setFeedURL() {},
    async checkForUpdates() {
      listeners.get('update-available')?.({
        version: liveVersion,
        releaseNotes: `- feat: Notes for ${liveVersion}`,
      });
    },
    async downloadUpdate() {
      if (downloadFailOnce) {
        downloadFailOnce = false;
        const err = new Error('404 Not Found');
        listeners.get('error')?.(err);
        throw err;
      }
      downloadedVersions.push(liveVersion);
      listeners.get('download-progress')?.({ percent: 100 });
      listeners.get('update-downloaded')?.({ version: liveVersion });
    },
  };
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-upd-refresh-'));
  const sent = [];
  const u = createUpdater({
    getVersion: () => '0.2.5',
    isPackaged: true,
    platform: 'darwin',
    send: (s) => sent.push(s),
    updater: fake,
    envGet: () => undefined,
    runHome: emptyHome,
    checkMinMs: 0,
    mockDownloadMs: 0,
  });
  u.configure();

  await u.check('manual');
  assert.equal(u.getState().status, 'available');
  assert.equal(u.getState().availableVersion, '0.3.0');

  // New version ships while 0.3.0 is stored as available; first attempt fails, retry picks up 0.4.0.
  liveVersion = '0.3.1';
  await u.act();
  assert.equal(u.getState().status, 'available');
  assert.equal(u.getState().availableVersion, '0.3.1');
  assert.equal(u.getState().message, '404 Not Found');

  liveVersion = '0.4.0';
  await u.act();
  assert.deepEqual(downloadedVersions, ['0.4.0']);
  assert.equal(u.getState().status, 'downloaded');
  assert.equal(u.getState().downloadedVersion, '0.4.0');
  assert.equal(u.getState().releaseNotes, '- feat: Notes for 0.4.0');
  // Error emitted once per failed download attempt, not duplicated across event + catch.
  assert.equal(sent.filter((s) => s.message === '404 Not Found').length, 1);
});

test('download transitions to up-to-date when pre-download refresh sees no update', async () => {
  const listeners = new Map();
  let available = true;
  let downloaded = false;
  const fake = {
    removeAllListeners(ev) { listeners.delete(ev); },
    on(ev, fn) { listeners.set(ev, fn); },
    setFeedURL() {},
    async checkForUpdates() {
      if (available) listeners.get('update-available')?.({ version: '0.3.0' });
      else listeners.get('update-not-available')?.();
    },
    async downloadUpdate() {
      downloaded = true;
    },
  };
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-upd-yanked-'));
  const u = createUpdater({
    getVersion: () => '0.2.5',
    isPackaged: true,
    platform: 'darwin',
    send: () => {},
    updater: fake,
    envGet: () => undefined,
    runHome: emptyHome,
    checkMinMs: 0,
    mockDownloadMs: 0,
  });
  u.configure();
  await u.check('manual');
  assert.equal(u.getState().status, 'available');

  available = false;
  await u.act();
  assert.equal(downloaded, false);
  assert.equal(u.getState().status, 'up-to-date');
  assert.equal(u.getState().availableVersion, null);
});

test('background poll silently updates available version and survives transient errors', async () => {
  const listeners = new Map();
  let mode = 'v1';
  const sent = [];
  const fake = {
    removeAllListeners(ev) { listeners.delete(ev); },
    on(ev, fn) { listeners.set(ev, fn); },
    setFeedURL() {},
    async checkForUpdates() {
      if (mode === 'error') {
        const err = new Error('offline');
        listeners.get('error')?.(err);
        throw err;
      }
      const version = mode === 'v1' ? '0.3.0' : '0.3.2';
      listeners.get('update-available')?.({ version });
    },
  };
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-upd-poll-'));
  const u = createUpdater({
    getVersion: () => '0.2.5',
    isPackaged: true,
    platform: 'darwin',
    send: (s) => sent.push(s),
    updater: fake,
    envGet: () => undefined,
    runHome: emptyHome,
    checkMinMs: 0,
    mockDownloadMs: 0,
  });
  u.configure();

  await u.check('manual');
  assert.equal(u.getState().availableVersion, '0.3.0');
  sent.length = 0;

  // Poll fails offline: keep available without flashing checking or error.
  mode = 'error';
  await u.check('poll');
  assert.equal(u.getState().status, 'available');
  assert.equal(u.getState().availableVersion, '0.3.0');
  assert.equal(sent.some((s) => s.status === 'checking' || s.status === 'error'), false);

  // Subsequent poll sees 0.3.2 silently without flickering to checking.
  mode = 'v2';
  await u.check('poll');
  assert.equal(u.getState().status, 'available');
  assert.equal(u.getState().availableVersion, '0.3.2');
  assert.equal(sent.some((s) => s.status === 'checking'), false);
});

test('startBackground continues intermittent polling when an update is already available', async () => {
  const listeners = new Map();
  let checkCount = 0;
  const fake = {
    removeAllListeners(ev) { listeners.delete(ev); },
    on(ev, fn) { listeners.set(ev, fn); },
    setFeedURL() {},
    async checkForUpdates() {
      checkCount += 1;
      const version = checkCount === 1 ? '0.3.0' : '0.3.5';
      listeners.get('update-available')?.({ version });
    },
  };
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-upd-bg-'));
  const u = createUpdater({
    getVersion: () => '0.2.5',
    isPackaged: true,
    platform: 'darwin',
    send: () => {},
    updater: fake,
    envGet: () => undefined,
    runHome: emptyHome,
    checkMinMs: 0,
    mockDownloadMs: 0,
    startupDelayMs: 5,
    pollIntervalMs: 25,
  });
  u.configure();
  u.startBackground();
  try {
    await new Promise((r) => setTimeout(r, 90));
    assert.ok(checkCount >= 2, `expected intermittent background checks, got ${checkCount}`);
    assert.equal(u.getState().status, 'available');
    assert.equal(u.getState().availableVersion, '0.3.5');
  } finally {
    u.stop();
  }
});

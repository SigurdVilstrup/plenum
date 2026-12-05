import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isLanePrepared, listWorktrees } from '../git/board.mjs';
import {
  buildLaneEnv,
  isLaneEnvKey,
  loadManifest,
  renderTemplate,
  resolvePorts,
  resolveUrls,
  sharedConfig,
} from './manifest.mjs';
import { applyMigrations, driftError, listPendingMigrations, usesSharedData } from './drift.mjs';
import { assertPortsFree, checkAllReady, isPortFree, waitForReady } from './probes.mjs';
import { manifestPath, runDir } from '../paths.mjs';
import { findGitBash, missingGitBashError, spawnShellAsync } from './shell.mjs';

const LOG_TEE = fileURLToPath(new URL('./log-tee.mjs', import.meta.url));

const LOG_LINES = 200;
const DISPLAY_LOG_LINES = 500;
const LOG_TAIL_BYTES = 512 * 1024;
const TEST_LOG_LINES = 50;
const TEST_TIMEOUT_MS = 10 * 60 * 1000;
const LANE_READY_TIMEOUT_MS = 10 * 60 * 1000;
const LOCK_WAIT_MS = 15_000;
const LOCK_STALE_MS = 15_000;
const RUN_DIR = runDir();

/** In-process child handles (keyed by `${absTop}#${absWorktree}` or `${absTop}#shared`). */
const children = new Map();
/** @type {Map<string, { ok: boolean, code: number|null, at: number, log: string[] }>} */
const lastTests = new Map();
/** @type {Map<string, Promise<{ ok: boolean, code: number|null, at: number, log: string[] }>>} */
const inflightTests = new Map();
/** Single-flight shared startup per repo root. */
const inflightShared = new Map();
/** procKey -> promise while `up` spawns that lane (in-process single-flight). */
const spawningLanes = new Map();
/** In-process async mutex chain per repo root. */
const repoMutexes = new Map();
/** Background lane readiness monitors keyed by procKey. */
const readinessMonitors = new Map();
/** Fast TCP external-shared check cache per repo root (`{ at, result }`). */
const externalSharedCache = new Map();

let statusListener = () => {};

/** Subscribe to background `shared` and lane readiness changes (`(root, reason)`). */
export function setStatusListener(fn) {
  statusListener = typeof fn === 'function' ? fn : () => {};
}

function notifyStatus(root, reason) {
  try {
    statusListener(absRoot(root), reason);
  } catch { /* ignore listener errors */ }
}

export function canonicalPath(p) {
  const abs = path.resolve(String(p));
  try { return fs.realpathSync.native(abs); } catch { return abs; }
}

function absRoot(root) {
  return canonicalPath(root);
}

function pathHash(p) {
  return crypto.createHash('sha256').update(canonicalPath(p)).digest('hex').slice(0, 16);
}

function rootHash(root) {
  return pathHash(root);
}

function procKey(root, target) {
  const t = target === 'shared' ? 'shared' : canonicalPath(target);
  return `${absRoot(root)}#${t}`;
}

/** Shared pid/slot registry path for a repo root (CLI + Electron). */
export function registryPathFor(root) {
  return path.join(RUN_DIR, `${rootHash(root)}.json`);
}

function lockPathFor(root) {
  return `${registryPathFor(root)}.lock`;
}

function parseWorktreePathsSync(root) {
  try {
    const out = execFileSync('git', ['worktree', 'list', '--porcelain'], {
      cwd: absRoot(root),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const trees = [];
    let cur = null;
    const flush = () => {
      if (cur?.path && !cur.bare && !cur.prunable) trees.push(canonicalPath(cur.path));
      cur = null;
    };
    for (const line of String(out || '').split('\n')) {
      if (!line) { flush(); continue; }
      if (line.startsWith('worktree ')) { flush(); cur = { path: line.slice(9), bare: false, prunable: false }; }
      else if (line === 'bare' && cur) cur.bare = true;
      else if ((line === 'prunable' || line.startsWith('prunable ')) && cur) cur.prunable = true;
    }
    flush();
    return trees;
  } catch {
    return [];
  }
}

/** Resolve numeric index, canonical path, or `'shared'` synchronously for log/status callers. */
export function resolveTargetSync(root, target) {
  if (target === 'shared') return 'shared';
  if (typeof target === 'string' && !/^\d+$/.test(target.trim())) {
    return canonicalPath(target);
  }
  const idx = Number(target);
  if (!Number.isInteger(idx) || idx < 0) {
    throw new Error(`invalid lane target: ${target}`);
  }
  const trees = parseWorktreePathsSync(root);
  if (trees[idx]) return trees[idx];
  return `index:${idx}`;
}

/** Per-lane or shared run log path (keyed by canonical worktree path hash). */
export function logPathFor(root, target) {
  const resolved = resolveTargetSync(root, target);
  if (resolved === 'shared') return path.join(RUN_DIR, `${rootHash(root)}-shared.log`);
  const suffix = resolved.startsWith('index:') ? resolved.slice(6) : pathHash(resolved);
  return path.join(RUN_DIR, `${rootHash(root)}-${suffix}.log`);
}

function logMetaPath(root, target) {
  const resolved = resolveTargetSync(root, target);
  if (resolved === 'shared') return path.join(RUN_DIR, `${rootHash(root)}-shared.meta.json`);
  const suffix = resolved.startsWith('index:') ? resolved.slice(6) : pathHash(resolved);
  return path.join(RUN_DIR, `${rootHash(root)}-${suffix}.meta.json`);
}

function writeLogMeta(root, target, meta) {
  fs.mkdirSync(RUN_DIR, { recursive: true });
  fs.writeFileSync(logMetaPath(root, target), JSON.stringify(meta));
}

function readLogMeta(root, target) {
  try {
    const raw = JSON.parse(fs.readFileSync(logMetaPath(root, target), 'utf8'));
    if (raw && typeof raw === 'object') return raw;
  } catch { /* missing */ }
  return null;
}

/** Tail last N lines from a log file without loading the whole file. */
function tailLogLines(file, maxLines = DISPLAY_LOG_LINES) {
  if (!fs.existsSync(file)) return { lines: [], truncated: false };
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return { lines: [], truncated: false };
  }
  if (!stat.size) return { lines: [], truncated: false };

  const readBytes = Math.min(stat.size, LOG_TAIL_BYTES);
  const buf = Buffer.alloc(readBytes);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, buf, 0, readBytes, stat.size - readBytes);
  } finally {
    fs.closeSync(fd);
  }

  let text = buf.toString('utf8');
  if (stat.size > readBytes) {
    const nl = text.indexOf('\n');
    if (nl >= 0) text = text.slice(nl + 1);
  }
  const all = text.split(/\r?\n/);
  if (all.length && all.at(-1) === '') all.pop();
  const truncated = all.length > maxLines || stat.size > readBytes;
  return { lines: all.slice(-maxLines), truncated };
}

function emptyReg(root) {
  return { version: 2, root: absRoot(root), lanes: {}, slots: {}, prereqsDone: {}, shared: null };
}

function readReg(root) {
  try {
    const data = JSON.parse(fs.readFileSync(registryPathFor(root), 'utf8'));
    if (!data || typeof data !== 'object') return emptyReg(root);
    const lanes = {};
    const slots = {};
    const prereqsDone = {};
    let v1Trees = null;
    if (data.lanes && typeof data.lanes === 'object') {
      for (const [k, v] of Object.entries(data.lanes)) {
        if (!v || typeof v !== 'object') continue;
        if (path.isAbsolute(k)) {
          lanes[canonicalPath(k)] = v;
        } else if (/^\d+$/.test(k) && alive(v.pid)) {
          // v1 keyed by worktree index (slot == index). Keep live lanes tracked across the upgrade.
          v1Trees ??= parseWorktreePathsSync(root);
          const wt = v1Trees[Number(k)];
          if (wt) {
            const p = canonicalPath(wt);
            lanes[p] = { ...v, portSlot: Number(k) };
            if (Number(k) >= 1) slots[p] = Number(k);
          }
        }
      }
    }
    if (data.slots && typeof data.slots === 'object') {
      for (const [k, v] of Object.entries(data.slots)) {
        const n = Number(v);
        if (path.isAbsolute(k) && Number.isInteger(n) && n >= 1) {
          slots[canonicalPath(k)] = n;
        }
      }
    }
    if (data.prereqsDone && typeof data.prereqsDone === 'object' && !Array.isArray(data.prereqsDone)) {
      for (const [k, v] of Object.entries(data.prereqsDone)) {
        if (k && v) prereqsDone[k] = v;
      }
    }
    const shared = data.shared && typeof data.shared === 'object' ? data.shared : null;
    return { version: 2, root: absRoot(root), lanes, slots, prereqsDone, shared };
  } catch {
    return emptyReg(root);
  }
}

function writeReg(root, data) {
  fs.mkdirSync(RUN_DIR, { recursive: true });
  const file = registryPathFor(root);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const payload = {
    version: 2,
    root: absRoot(root),
    lanes: data.lanes || {},
    slots: data.slots || {},
    ...(data.prereqsDone && Object.keys(data.prereqsDone).length ? { prereqsDone: data.prereqsDone } : {}),
    ...(data.shared ? { shared: data.shared } : {}),
  };
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 0));
  fs.renameSync(tmp, file);
}

export function prereqKey(command) {
  return crypto.createHash('sha256').update(String(command || '')).digest('hex').slice(0, 16);
}

export function isPrereqDone(root, command) {
  if (!command) return true;
  const reg = readReg(root);
  return Boolean(reg.prereqsDone?.[prereqKey(command)]);
}

export async function markPrereqDone(root, command) {
  if (!command) return;
  const top = absRoot(root);
  const key = prereqKey(command);
  await withRepoLock(top, async () => {
    const data = readReg(top);
    data.prereqsDone = { ...(data.prereqsDone || {}), [key]: Date.now() };
    writeReg(top, data);
  });
}

function alive(pid) {
  if (!pid || !Number.isFinite(Number(pid)) || Number(pid) <= 1) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
}

async function acquireFileLock(root) {
  fs.mkdirSync(RUN_DIR, { recursive: true });
  const lockFile = lockPathFor(root);
  const deadline = Date.now() + LOCK_WAIT_MS;
  while (true) {
    try {
      const fd = fs.openSync(lockFile, 'wx');
      try { fs.writeFileSync(fd, `${process.pid}\n`); } finally { fs.closeSync(fd); }
      return () => {
        try { fs.unlinkSync(lockFile); } catch { /* already gone */ }
      };
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      let stale = false;
      try {
        const holder = Number(fs.readFileSync(lockFile, 'utf8').trim());
        const st = fs.statSync(lockFile);
        if ((holder > 1 && !alive(holder)) || (Date.now() - st.mtimeMs > LOCK_STALE_MS)) {
          stale = true;
        }
      } catch {
        continue; // holder released between open and read; retry
      }
      if (stale) {
        try { fs.unlinkSync(lockFile); } catch { /* raced */ }
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error('Plenum lane registry is busy (another Plenum process holds the lock). Try again.');
      }
      await new Promise((r) => setTimeout(r, 15));
    }
  }
}

/** Serialize registry mutations in-process and across CLI/Electron via lockfile. */
export async function withRepoLock(root, fn) {
  const key = absRoot(root);
  const prev = repoMutexes.get(key) || Promise.resolve();
  let releaseMutex;
  const mine = new Promise((r) => { releaseMutex = r; });
  const tail = prev.then(() => mine, () => mine);
  repoMutexes.set(key, tail);
  await prev.catch(() => {});
  let releaseFile = null;
  try {
    releaseFile = await acquireFileLock(key);
    return await fn();
  } finally {
    try { releaseFile?.(); } catch { /* ignore */ }
    releaseMutex();
    if (repoMutexes.get(key) === tail) repoMutexes.delete(key);
  }
}

function pushLog(lines, chunk, max = LOG_LINES) {
  for (const line of String(chunk).split(/\r?\n/)) {
    if (!line && lines.length && lines.at(-1) === '') continue;
    lines.push(line);
  }
  while (lines.length > max) lines.shift();
}

function snapshot(stored, local, { running } = {}) {
  if (!stored) return null;
  const isRunning = running ?? Boolean(stored.pid && alive(stored.pid));
  const state = isRunning
    ? (stored.state || (stored.ready === false ? 'starting' : 'ready'))
    : (stored.state === 'failed' ? 'failed' : 'stopped');
  const ready = isRunning ? (stored.ready ?? state === 'ready') : false;
  return {
    root: stored.root,
    laneIndex: stored.laneIndex,
    worktreePath: stored.worktreePath,
    portSlot: stored.portSlot,
    pid: stored.pid,
    startedAt: stored.startedAt,
    urls: stored.urls ?? {},
    command: stored.command || local?.command || '',
    running: isRunning,
    ready,
    state,
    ...(stored.error ? { error: stored.error } : {}),
    logs: {
      stdout: local?.logs?.stdout?.slice() ?? [],
      stderr: local?.logs?.stderr?.slice() ?? [],
    },
  };
}

function getStored(root, target, { laneIndex = null } = {}) {
  const data = readReg(root);
  const wtPath = target === 'shared' ? 'shared' : canonicalPath(target);
  const raw = data.lanes[wtPath];
  if (!raw || (!raw.pid && raw.state !== 'failed')) return { data, stored: null, wtPath };
  return {
    data,
    wtPath,
    stored: {
      root: data.root ?? absRoot(root),
      laneIndex,
      worktreePath: wtPath,
      portSlot: raw.portSlot ?? null,
      pid: raw.pid ?? null,
      startedAt: raw.startedAt,
      urls: raw.urls ?? {},
      command: raw.command ?? '',
      hup: !!raw.hup,
      ready: raw.ready,
      state: raw.state,
      ...(raw.error ? { error: raw.error } : {}),
    },
  };
}

async function resolveLaneTarget(root, laneOrPath) {
  const { top, trees, paths } = await resolveLanes(root);
  if (laneOrPath === 'shared') {
    return { top, trees, paths, laneIndex: 'shared', cwd: top, isPrimary: false };
  }
  if (typeof laneOrPath === 'string' && !/^\d+$/.test(laneOrPath.trim())) {
    const wt = canonicalPath(laneOrPath);
    const idx = trees.findIndex((t) => canonicalPath(t.path) === wt);
    return { top, trees, paths, laneIndex: idx >= 0 ? idx : null, cwd: wt, isPrimary: idx === 0 };
  }
  const idx = Number(laneOrPath);
  const cwd = paths[idx];
  if (!cwd) throw new Error(`lane ${laneOrPath} not found`);
  return { top, trees, paths, laneIndex: idx, cwd: canonicalPath(cwd), isPrimary: idx === 0 };
}

async function resolveLanes(root) {
  const { trees } = await listWorktrees(root);
  if (!trees.length) throw new Error(`${path.resolve(root)} is not a git repository.`);
  const canonicalTrees = trees.map((t) => ({ ...t, path: canonicalPath(t.path) }));
  return { top: canonicalTrees[0].path, trees: canonicalTrees, paths: canonicalTrees.map((t) => t.path) };
}

/**
 * Process lookup for board / IPC / CLI. Writes nothing itself; may adopt an orphaned readiness monitor.
 * Never mutates the registry file (dead PIDs are pruned by locked writers).
 */
export function getProc(root, laneOrPath) {
  if (laneOrPath === 'shared') return getSharedProcSync(root);
  const wtPath = resolveTargetSync(root, laneOrPath);
  const idx = (typeof laneOrPath === 'number' || /^\d+$/.test(String(laneOrPath))) ? Number(laneOrPath) : null;
  const key = procKey(root, wtPath);
  const { stored } = getStored(root, wtPath, { laneIndex: idx });
  if (!stored) {
    children.delete(key);
    return null;
  }
  const local = children.get(key);
  if (!stored.pid || !alive(stored.pid)) {
    children.delete(key);
    return snapshot(stored, local, { running: false });
  }
  // Started by a process that has since exited (CLI, restarted app): keep promoting starting → ready here.
  // ponytail: adopted command probes get process.env, not the lane's env.set.
  if (stored.state === 'starting' && stored.readyEntries?.length && !readinessMonitors.has(key)) {
    startReadinessMonitor(absRoot(root), wtPath, stored.pid, stored.readyEntries, process.env);
  }
  return snapshot(stored, local, { running: true });
}

function getSharedProcSync(root) {
  const top = absRoot(root);
  const data = readReg(top);
  const raw = data.shared;
  if (!raw?.pid) return null;
  const isRunning = alive(raw.pid);
  return {
    root: top,
    laneIndex: 'shared',
    pid: raw.pid,
    startedAt: raw.startedAt,
    command: raw.command || '',
    running: isRunning,
    ready: isRunning ? Boolean(raw.ready) : false,
    state: isRunning ? (raw.state || (raw.ready ? 'ready' : 'starting')) : (raw.state === 'failed' ? 'failed' : 'stopped'),
  };
}

/** Last one-shot test result for board / IPC. */
export function getLastTest(root, laneOrPath) {
  const wtPath = resolveTargetSync(root, laneOrPath);
  return lastTests.get(procKey(root, wtPath)) ?? null;
}

/**
 * Read the durable run log for a lane or `'shared'`.
 */
export function readLogs(root, laneOrPath, { maxLines = DISPLAY_LOG_LINES } = {}) {
  const top = absRoot(root);
  if (laneOrPath === 'shared') return readSharedLogs(top, { maxLines });
  const wtPath = resolveTargetSync(top, laneOrPath);
  const file = logPathFor(top, wtPath);
  const { lines, truncated } = tailLogLines(file, maxLines);
  const proc = getProc(top, wtPath);
  const meta = readLogMeta(top, wtPath);
  return {
    running: proc?.running ?? false,
    pid: proc?.pid ?? meta?.pid ?? null,
    startedAt: proc?.startedAt ?? meta?.startedAt ?? null,
    command: proc?.command || meta?.command || '',
    ready: proc?.ready ?? false,
    state: proc?.state ?? 'stopped',
    lines,
    truncated,
  };
}

/** Truncate the durable log in place (running child keeps writing to the same inode). */
export function clearLogs(root, laneOrPath) {
  const top = absRoot(root);
  if (laneOrPath === 'shared') return clearSharedLogs(top);
  const wtPath = resolveTargetSync(top, laneOrPath);
  const file = logPathFor(top, wtPath);
  fs.mkdirSync(RUN_DIR, { recursive: true });
  try {
    if (fs.existsSync(file)) fs.truncateSync(file, 0);
    else fs.writeFileSync(file, '');
  } catch (err) {
    throw new Error(`Couldn’t clear log: ${err.message || err}`);
  }
  return readLogs(top, wtPath);
}

export function readSharedLogs(root, { maxLines = DISPLAY_LOG_LINES } = {}) {
  const top = absRoot(root);
  const file = logPathFor(top, 'shared');
  const { lines, truncated } = tailLogLines(file, maxLines);
  const proc = getSharedProcSync(top);
  const meta = readLogMeta(top, 'shared');
  return {
    running: proc?.running ?? false,
    pid: proc?.pid ?? meta?.pid ?? null,
    startedAt: proc?.startedAt ?? meta?.startedAt ?? null,
    command: proc?.command || meta?.command || '',
    ready: proc?.ready ?? false,
    state: proc?.state ?? 'stopped',
    lines,
    truncated,
  };
}

export function clearSharedLogs(root) {
  const top = absRoot(root);
  const file = logPathFor(top, 'shared');
  fs.mkdirSync(RUN_DIR, { recursive: true });
  try {
    if (fs.existsSync(file)) fs.truncateSync(file, 0);
    else fs.writeFileSync(file, '');
  } catch (err) {
    throw new Error(`Couldn’t clear log: ${err.message || err}`);
  }
  return readSharedLogs(top);
}

function pruneDeadRegistryEntries(data, activeTreePaths) {
  const activeSet = activeTreePaths ? new Set(activeTreePaths.map(canonicalPath)) : null;
  for (const [p, entry] of Object.entries(data.lanes || {})) {
    if (!entry?.pid || !alive(entry.pid)) {
      if (entry?.state === 'failed' && entry?.error && (!activeSet || activeSet.has(p))) {
        data.lanes[p] = { ...entry, pid: null, ready: false };
      } else {
        delete data.lanes[p];
      }
    }
  }
  if (activeSet) {
    for (const p of Object.keys(data.slots || {})) {
      const hasLive = Boolean(data.lanes?.[p]?.pid && alive(data.lanes[p].pid));
      if (!activeSet.has(p) && !hasLive) {
        delete data.slots[p];
      }
    }
  }
  if (data.shared?.pid && !alive(data.shared.pid)) {
    // Keep terminal state if failed/legacyDone; clear stale dead pid.
    const { state, error, legacyDone, command, startedAt } = data.shared;
    if (state === 'failed' || legacyDone) {
      data.shared = {
        ...(command ? { command } : {}),
        ...(startedAt ? { startedAt } : {}),
        ...(legacyDone ? { legacyDone: true } : {}),
        state,
        ...(error ? { error } : {}),
      };
    } else {
      data.shared = null;
    }
  }
}

function slotsExhaustedError(maxSlots) {
  const err = new Error(
    `All ${maxSlots} port slot${maxSlots === 1 ? '' : 's'} (0..${maxSlots - 1}) are in use. Remove an existing lane or raise ports.slots in .plenum/lane.yaml (and update external origin allowlists).`,
  );
  err.code = 'SLOTS_EXHAUSTED';
  err.slots = maxSlots;
  return err;
}

async function pickFreeSlot(usedSlots, manifest, { checkFree = true, strictSlots = false } = {}) {
  const hasExposed = Object.keys(manifest?.ports?.expose || {}).length > 0;
  const offset = Number(manifest?.ports?.offset ?? 0);
  const rawSlots = manifest?.ports?.slots;
  const maxSlots = rawSlots != null && Number.isInteger(Number(rawSlots)) && Number(rawSlots) >= 1
    ? Number(rawSlots)
    : null;
  let candidate = 1;
  while (usedSlots.has(candidate)) candidate += 1;
  if (maxSlots != null && candidate >= maxSlots) {
    if (strictSlots) throw slotsExhaustedError(maxSlots);
    return null;
  }
  if (!checkFree || !hasExposed || offset <= 0) return candidate;

  const limit = maxSlots != null ? Math.min(50, maxSlots - candidate) : 50;
  let firstUnused = candidate;
  for (let tries = 0; tries < limit; tries += 1) {
    if (maxSlots != null && candidate >= maxSlots) break;
    if (!usedSlots.has(candidate)) {
      const ports = resolvePorts(manifest, candidate);
      const checks = await Promise.all(Object.values(ports).map((p) => isPortFree(p)));
      if (checks.every(Boolean)) return candidate;
    }
    candidate += 1;
  }
  // Fall back to lowest unused slot within the slot cap if probe failed.
  while (usedSlots.has(firstUnused)) firstUnused += 1;
  if (maxSlots != null && firstUnused >= maxSlots) {
    if (strictSlots) throw slotsExhaustedError(maxSlots);
    return null;
  }
  return firstUnused;
}

/**
 * Get or allocate a persistent `portSlot` for `worktreePath` (0 for primary).
 */
export async function ensurePortSlot(root, worktreePath, { trees = null, manifest = null, checkFree = true, strictSlots = true } = {}) {
  const top = absRoot(root);
  const wt = canonicalPath(worktreePath);
  if (wt === top) return 0;

  return withRepoLock(top, async () => {
    const data = readReg(top);
    const activePaths = Array.isArray(trees) ? trees.map((t) => canonicalPath(t.path)) : null;
    pruneDeadRegistryEntries(data, activePaths);
    const m = manifest ?? await loadManifest(manifestPath(top)).catch(() => null);
    const maxSlots = m?.ports?.slots != null ? Number(m.ports.slots) : null;
    if (Number.isInteger(data.slots[wt]) && data.slots[wt] >= 1 && (maxSlots == null || data.slots[wt] < maxSlots)) {
      return data.slots[wt];
    }
    const used = new Set();
    for (const [p, s] of Object.entries(data.slots)) {
      if (p !== wt && Number.isInteger(s) && s >= 1) used.add(s);
    }
    for (const [p, entry] of Object.entries(data.lanes)) {
      if (p !== wt && Number.isInteger(entry?.portSlot) && entry.portSlot >= 1) used.add(entry.portSlot);
    }
    const slot = await pickFreeSlot(used, m, { checkFree, strictSlots });
    if (slot == null) return null;
    // Re-read after the awaits: register() writes without the lock.
    const fresh = readReg(top);
    pruneDeadRegistryEntries(fresh, activePaths);
    fresh.slots[wt] = slot;
    writeReg(top, fresh);
    return slot;
  });
}

/** Release a removed worktree's stored slot. */
export async function releasePortSlot(root, worktreePath) {
  const top = absRoot(root);
  const wt = canonicalPath(worktreePath);
  return withRepoLock(top, async () => {
    const data = readReg(top);
    let changed = false;
    // A still-live process keeps its entry and slot so its ports are never handed out again.
    if (alive(data.lanes[wt]?.pid)) return;
    if (wt in data.slots) { delete data.slots[wt]; changed = true; }
    if (wt in data.lanes) { delete data.lanes[wt]; changed = true; }
    if (changed) writeReg(top, data);
  });
}

/**
 * Sync stored slots for `loadBoard` without locking on fast-path hits.
 * Returns `Map<canonicalPath, number | null>` (null for unprepared worktrees).
 */
export async function syncBoardSlots(root, trees, manifest) {
  const top = absRoot(root);
  const map = new Map();
  if (!Array.isArray(trees) || !trees.length) return map;

  const canonicalTrees = trees.map((t) => ({ ...t, path: canonicalPath(t.path) }));
  const preparedPaths = [];
  for (let i = 0; i < canonicalTrees.length; i += 1) {
    const wt = canonicalTrees[i].path;
    if (i === 0) {
      map.set(wt, 0);
      continue;
    }
    const prepared = isLanePrepared(manifest, wt, false);
    if (prepared) {
      preparedPaths.push(wt);
    } else {
      map.set(wt, null);
    }
  }

  const fastReg = readReg(top);
  const maxSlots = manifest?.ports?.slots != null ? Number(manifest.ports.slots) : null;
  const activeSet = new Set(canonicalTrees.map((t) => t.path));
  const missingPrepared = preparedPaths.filter((p) => {
    const s = fastReg.slots[p];
    return !Number.isInteger(s) || (maxSlots != null && s >= maxSlots);
  });
  const hasStale = Object.keys(fastReg.slots).some((p) => !activeSet.has(p) && !alive(fastReg.lanes[p]?.pid));
  // Worktree deleted outside Plenum while its lane ran: stop it so it stops holding ports.
  // The next board load prunes the dead entry and frees the slot.
  for (const [p, entry] of Object.entries(fastReg.lanes)) {
    if (!activeSet.has(p) && entry?.pid && alive(entry.pid)) {
      stopPidTree(entry.pid, { hup: entry.hup }).catch(() => {});
    }
  }

  if (!missingPrepared.length && !hasStale) {
    for (const p of preparedPaths) map.set(p, fastReg.slots[p]);
    return map;
  }

  return withRepoLock(top, async () => {
    const data = readReg(top);
    pruneDeadRegistryEntries(data, canonicalTrees.map((t) => t.path));
    let dirty = hasStale;
    const assigned = {};
    const used = new Set();
    for (const [p, s] of Object.entries(data.slots)) {
      if (Number.isInteger(s) && s >= 1 && (maxSlots == null || s < maxSlots)) {
        used.add(s);
      } else if (maxSlots != null && s >= maxSlots) {
        delete data.slots[p];
        dirty = true;
      }
    }
    for (const entry of Object.values(data.lanes)) {
      if (Number.isInteger(entry?.portSlot) && entry.portSlot >= 1) used.add(entry.portSlot);
    }
    for (const p of preparedPaths) {
      if (Number.isInteger(data.slots[p]) && data.slots[p] >= 1) {
        map.set(p, data.slots[p]);
        continue;
      }
      const slot = await pickFreeSlot(used, manifest, { checkFree: false, strictSlots: false });
      if (slot == null) {
        map.set(p, null);
        continue;
      }
      assigned[p] = slot;
      used.add(slot);
      map.set(p, slot);
      dirty = true;
    }
    if (dirty) {
      const fresh = readReg(top);
      pruneDeadRegistryEntries(fresh, canonicalTrees.map((t) => t.path));
      if (maxSlots != null) {
        for (const [p, s] of Object.entries(fresh.slots)) {
          if (s >= maxSlots) delete fresh.slots[p];
        }
      }
      Object.assign(fresh.slots, assigned);
      writeReg(top, fresh);
    }
    return map;
  });
}

/** Reassign a non-primary stopped lane to the next free slot whose ports are free. */
export async function reassignSlot(root, laneOrPath) {
  const { top, trees, cwd, isPrimary } = await resolveLaneTarget(root, laneOrPath);
  if (isPrimary) throw new Error('Protected checkout always uses port slot 0.');
  const manifest = await loadManifest(manifestPath(top));
  if (!manifest) throw new Error('No .plenum/lane.yaml found.');
  const expose = manifest.ports?.expose || {};
  const offset = Number(manifest.ports?.offset ?? 0);
  if (!Object.keys(expose).length || offset <= 0) {
    throw new Error('Cannot reassign slot when ports.offset <= 0 or no ports are exposed.');
  }

  const proc = getProc(top, cwd);
  if (proc?.running) throw new Error('Stop the lane before reassigning its port slot.');

  return withRepoLock(top, async () => {
    const data = readReg(top);
    pruneDeadRegistryEntries(data, trees.map((t) => t.path));
    const current = data.slots[cwd];
    const used = new Set(Object.values(data.slots));
    for (const entry of Object.values(data.lanes)) {
      if (Number.isInteger(entry?.portSlot) && entry.portSlot >= 1) used.add(entry.portSlot);
    }
    if (current != null) used.add(current);

    const maxSlots = manifest.ports?.slots != null ? Number(manifest.ports.slots) : null;
    const upper = maxSlots != null ? Math.min(100, maxSlots - 1) : 100;
    let chosen = null;
    for (let candidate = 1; candidate <= upper; candidate += 1) {
      if (used.has(candidate)) continue;
      const ports = resolvePorts(manifest, candidate);
      const free = await Promise.all(Object.values(ports).map((p) => isPortFree(p)));
      if (free.every(Boolean)) {
        chosen = candidate;
        break;
      }
    }
    if (chosen == null) {
      if (maxSlots != null) throw slotsExhaustedError(maxSlots);
      throw new Error('Could not find a free port slot without port conflicts.');
    }
    const fresh = readReg(top);
    pruneDeadRegistryEntries(fresh, trees.map((t) => t.path));
    fresh.slots[cwd] = chosen;
    writeReg(top, fresh);
    notifyStatus(top, 'slot');
    return {
      worktreePath: cwd,
      portSlot: chosen,
      ports: resolvePorts(manifest, chosen),
      urls: resolveUrls(manifest, chosen),
    };
  });
}

async function prepareLane(root, laneOrPath, { checkPrepared = false } = {}) {
  const { top, trees, laneIndex, cwd, isPrimary } = await resolveLaneTarget(root, laneOrPath);
  const manifest = await loadManifest(manifestPath(top));
  if (checkPrepared && !isPrimary && manifest && !isLanePrepared(manifest, cwd, false)) {
    const err = new Error(
      'Worktree is not opened as a lane yet. Open as lane in Plenum or run `plenum repair <lane>` first.',
    );
    err.code = 'UNPREPARED';
    throw err;
  }
  const portSlot = isPrimary
    ? 0
    : await ensurePortSlot(top, cwd, { trees, manifest, checkFree: true, strictSlots: true });
  const urls = resolveUrls(manifest ?? { ports: { offset: 0, expose: {} } }, portSlot);
  const { env, ctx, ports, offset } = buildLaneEnv(manifest, portSlot, process.env);
  return { top, cwd, laneIndex, isPrimary, manifest, ports, portSlot, offset, urls, ctx, env };
}

/** True when any other lane for this repo currently has a live registered process. */
export function hasOtherRunningLane(top, targetPathOrIndex) {
  const target = targetPathOrIndex === 'shared' ? 'shared' : resolveTargetSync(top, targetPathOrIndex);
  const data = readReg(top);
  for (const [p, entry] of Object.entries(data.lanes || {})) {
    if (p === target) continue;
    if (entry?.pid && alive(entry.pid)) return true;
  }
  return false;
}

function selfPgid() {
  try {
    const out = spawnSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' });
    const n = Number(String(out.stdout || '').trim());
    return Number.isFinite(n) && n > 1 ? n : null;
  } catch {
    return null;
  }
}

/** Snapshot a process and all its descendants + distinct non-Plenum process groups. */
export function collectProcessTree(rootPid) {
  const pid = Number(rootPid);
  if (!Number.isFinite(pid) || pid <= 1) return { pids: [], pgids: [] };
  if (process.platform === 'win32') return { pids: [pid], pgids: [] };
  const byParent = new Map();
  const pgidByPid = new Map();
  try {
    const out = spawnSync('ps', ['-eo', 'pid=,ppid=,pgid='], { encoding: 'utf8' });
    for (const line of String(out.stdout || '').split(/\r?\n/)) {
      const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)$/);
      if (!m) continue;
      const p = Number(m[1]);
      const pp = Number(m[2]);
      const pg = Number(m[3]);
      pgidByPid.set(p, pg);
      let arr = byParent.get(pp);
      if (!arr) { arr = []; byParent.set(pp, arr); }
      arr.push(p);
    }
  } catch { /* ps unavailable */ }
  const seen = new Set();
  const queue = [pid];
  while (queue.length) {
    const cur = queue.shift();
    if (seen.has(cur) || cur <= 1 || cur === process.pid) continue;
    seen.add(cur);
    for (const kid of byParent.get(cur) || []) queue.push(kid);
  }
  const myPgid = selfPgid();
  const myPid = process.pid;
  const myParent = process.ppid;
  const pids = [...seen];
  const pgids = [];
  const pgSeen = new Set();
  for (const p of pids) {
    const pg = pgidByPid.get(p);
    if (pg && pg > 1 && pg !== myPgid && pg !== myPid && pg !== myParent && !pgSeen.has(pg)) {
      pgSeen.add(pg);
      pgids.push(pg);
    }
  }
  return { pids, pgids };
}

function killTargets({ pids, pgids }, signal, { hupPid = null } = {}) {
  if (hupPid && hupPid > 1) {
    try { process.kill(hupPid, 'SIGHUP'); } catch { /* already gone */ }
  }
  for (const pg of pgids) {
    try { process.kill(-pg, signal); } catch { /* group gone */ }
  }
  for (const p of pids) {
    try { process.kill(p, signal); } catch { /* already gone */ }
  }
}

export function killGroup(pid, signal, { hup = false } = {}) {
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      }).unref();
    } catch {
      try { process.kill(pid, signal); } catch { /* already gone */ }
    }
    return;
  }
  try {
    const kids = fs.readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map(Number)
      .filter((n) => Number.isFinite(n) && n > 0);
    for (const kid of kids) killGroup(kid, signal);
  } catch {
    try {
      const out = spawnSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' });
      const kids = String(out.stdout || '')
        .trim()
        .split(/\n/)
        .map(Number)
        .filter((n) => Number.isFinite(n) && n > 0);
      for (const kid of kids) killGroup(kid, signal);
    } catch { /* no pgrep / no children */ }
  }
  if (hup) {
    try { process.kill(pid, 'SIGHUP'); } catch { /* already gone */ }
  }
  try {
    process.kill(-pid, signal);
  } catch { /* not a group leader */ }
  try {
    process.kill(pid, signal);
  } catch { /* already gone */ }
}

async function stopPidTree(pid, { hup = false } = {}) {
  if (!pid) return;
  const tree = collectProcessTree(pid);
  const allPids = tree.pids.length ? tree.pids : [pid];
  if (!allPids.some(alive)) return;

  if (process.platform === 'win32') {
    killGroup(pid, 'SIGTERM', { hup });
  } else {
    killTargets(tree, 'SIGTERM', { hupPid: hup ? pid : null });
  }

  await new Promise((resolve) => {
    const done = () => resolve();
    const anyAlive = () => allPids.some(alive);
    if (!anyAlive()) { done(); return; }
    let iv = null;
    const t = setTimeout(() => {
      clearInterval(iv);
      if (process.platform === 'win32') {
        if (anyAlive()) killGroup(pid, 'SIGKILL');
      } else {
        const fresh = collectProcessTree(pid);
        const merged = {
          pids: [...new Set([...allPids, ...fresh.pids])].filter(alive),
          pgids: [...new Set([...tree.pgids, ...fresh.pgids])],
        };
        if (merged.pids.length || merged.pgids.length) killTargets(merged, 'SIGKILL');
      }
      done();
    }, 5000);
    iv = setInterval(() => {
      if (!anyAlive()) {
        clearInterval(iv);
        clearTimeout(t);
        done();
      }
    }, 50);
  });
}

/** One-shot shell command; rejects with stderr on non-zero exit. */
function runOnce(command, cwd, env, label) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnShellAsync(command, {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      reject(err);
      return;
    }
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${label} failed (exit ${code}): ${stderr.trim() || '(no stderr)'}`));
    });
  });
}

/** For each snapshot service, run services.<name>.snapshot or data.snapshot once. */
async function runSnapshots(manifest, cwd, ctx, env) {
  for (const [name, svc] of Object.entries(manifest?.services ?? {})) {
    if (svc?.mode !== 'snapshot') continue;
    const cmd = svc.snapshot ?? manifest.data?.snapshot;
    if (!cmd) throw new Error(`snapshot service "${name}" has no snapshot command`);
    await runOnce(renderTemplate(String(cmd), ctx), cwd, env, `snapshot(${name})`);
  }
}

/**
 * Repo-level `shared` status for board, UI, CLI, and MCP.
 * Uses a short-TTL fast TCP check for external detection so `loadBoard` never blocks.
 */
export async function sharedStatus(root, manifest = null, { probeExternal = false } = {}) {
  const top = absRoot(root);
  const m = manifest ?? await loadManifest(manifestPath(top)).catch(() => null);
  const cfg = sharedConfig(m);
  if (!cfg) {
    return { configured: false, running: false, ready: false, external: false, state: 'none', command: '' };
  }

  const data = readReg(top);
  const raw = data.shared;
  const procAlive = Boolean(raw?.pid && alive(raw.pid));

  if (procAlive) {
    const state = raw.state || (raw.ready ? 'ready' : 'starting');
    return {
      configured: true,
      running: true,
      ready: Boolean(raw.ready || state === 'ready'),
      external: false,
      state,
      pid: raw.pid,
      startedAt: raw.startedAt || null,
      command: raw.command || cfg.run,
      readyProbes: cfg.ready,
      stopCommand: cfg.stop,
    };
  }

  if (raw?.state === 'failed') {
    return {
      configured: true,
      running: false,
      ready: false,
      external: false,
      state: 'failed',
      command: cfg.run,
      error: raw.error || '',
      readyProbes: cfg.ready,
      stopCommand: cfg.stop,
    };
  }

  if (probeExternal && cfg.ready.length > 0) {
    const cached = externalSharedCache.get(top);
    let external = false;
    if (cached && Date.now() - cached.at < 2000) {
      external = cached.ok;
    } else {
      const probe = await checkAllReady(cfg.ready, { cwd: top, env: process.env, fastTcpOnly: true });
      external = probe.ok;
      externalSharedCache.set(top, { at: Date.now(), ok: external });
    }
    if (external) {
      return {
        configured: true,
        running: false,
        ready: true,
        external: true,
        state: 'external',
        command: cfg.run,
        readyProbes: cfg.ready,
      stopCommand: cfg.stop,
      };
    }
  }

  if (raw?.legacyDone) {
    return {
      configured: true,
      running: false,
      ready: true,
      external: false,
      state: 'ready',
      command: cfg.run,
      readyProbes: cfg.ready,
      stopCommand: cfg.stop,
    };
  }

  return {
    configured: true,
    running: false,
    ready: false,
    external: false,
    state: 'stopped',
    command: cfg.run,
    readyProbes: cfg.ready,
      stopCommand: cfg.stop,
  };
}

/** process.env minus anything a lane terminal injects (a CLI run from a lane inherits it). */
function buildCleanSharedEnv(cfg, manifest) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (isLaneEnvKey(k)) delete env[k];
  }
  for (const k of Object.keys(manifest?.env?.set || {})) delete env[k];
  return { ...env, ...(cfg.env || {}) };
}

function makeSharedError(message, extra = {}) {
  const err = new Error(message);
  err.code = 'SHARED_ERROR';
  Object.assign(err, extra);
  return err;
}

/**
 * Ensure the repo-level `shared` service is running & ready (single-flight, clean env).
 * Survives individual lane `down`.
 */
export async function sharedUp(root, { restart = false, wait = true } = {}) {
  const top = absRoot(root);
  if (restart) {
    await sharedDown(top);
  }
  const existingFlight = inflightShared.get(top);
  if (existingFlight) return existingFlight;

  const flight = (async () => {
    const manifest = await loadManifest(manifestPath(top));
    const cfg = sharedConfig(manifest);
    if (!cfg) return null;

    if (process.platform === 'win32' && !findGitBash()) throw missingGitBashError();

    const cleanEnv = buildCleanSharedEnv(cfg, manifest);
    const { ctx: sharedCtx } = buildLaneEnv(manifest, 0, cleanEnv);
    const sharedCmd = cfg.run ? renderTemplate(cfg.run, sharedCtx) : '';
    const readyEntries = cfg.ready.map((r) => (typeof r === 'string' ? renderTemplate(r, sharedCtx) : r));

    // 1. If readiness probes already pass (e.g. external DBs), skip starting shared.
    if (readyEntries.length > 0) {
      const pre = await checkAllReady(readyEntries, { cwd: top, env: cleanEnv });
      if (pre.ok) {
        externalSharedCache.set(top, { at: Date.now(), ok: true });
        const cur = readReg(top).shared;
        if (cur?.pid && alive(cur.pid)) {
          await withRepoLock(top, async () => {
            const data = readReg(top);
            if (data.shared?.pid === cur.pid) {
              data.shared = { ...data.shared, ready: true, state: 'ready' };
              writeReg(top, data);
            }
          });
          notifyStatus(top, 'shared');
          return sharedStatus(top, manifest, { probeExternal: true });
        }
        return {
          configured: true,
          running: false,
          ready: true,
          external: true,
          state: 'external',
          command: sharedCmd,
          readyProbes: readyEntries,
        };
      }
    }

    // 2. Check under lock if shared is already alive or legacy-done.
    let spawnState = null;
    await withRepoLock(top, async () => {
      const data = readReg(top);
      pruneDeadRegistryEntries(data);
      if (data.shared?.pid && alive(data.shared.pid)) {
        spawnState = { alreadyAlive: true, pid: data.shared.pid };
        return;
      }
      if (cfg.legacyString && !readyEntries.length && data.shared?.legacyDone) {
        spawnState = { legacyDone: true };
        return;
      }
      if (!sharedCmd) {
        throw makeSharedError(`shared.ready probes did not answer and no shared.run command is set (${readyEntries.join(', ')})`);
      }

      const logFile = resetLog(top, 'shared');
      const child = spawn(process.execPath, [LOG_TEE, logFile, sharedCmd], {
        shell: false,
        detached: true,
        cwd: top,
        env: { ...cleanEnv, ELECTRON_RUN_AS_NODE: '1' },
        stdio: 'ignore',
        windowsHide: true,
      });

      await new Promise((resolve, reject) => {
        const onError = (err) => reject(err);
        child.once('error', onError);
        if (child.pid != null) { child.off('error', onError); resolve(); return; }
        child.once('spawn', () => {
          child.off('error', onError);
          if (child.pid == null) reject(new Error('spawn produced no pid'));
          else resolve();
        });
      });

      const startedAt = Date.now();
      const key = procKey(top, 'shared');
      const tracker = { child, pid: child.pid, root: top, laneIndex: 'shared', command: sharedCmd, exitCode: null };
      children.set(key, tracker);
      data.shared = {
        pid: child.pid,
        startedAt,
        command: sharedCmd,
        ready: false,
        state: 'starting',
      };
      writeReg(top, data);
      writeLogMeta(top, 'shared', { pid: child.pid, startedAt, command: sharedCmd });

      child.on('exit', (code) => {
        tracker.exitCode = code == null ? 1 : code;
        if (children.get(key) === tracker) children.delete(key);
        externalSharedCache.delete(top);
        withRepoLock(top, async () => {
          const cur = readReg(top);
          if (cur.shared?.pid !== child.pid) return;
          if (tracker.exitCode === 0 && cfg.legacyString && !readyEntries.length) {
            cur.shared = { command: sharedCmd, startedAt, legacyDone: true, state: 'ready' };
          } else if (tracker.exitCode === 0 && readyEntries.length) {
            // Exited 0 (e.g. docker compose up -d); keep waiting or clear pid cleanly.
            cur.shared = { ...cur.shared, pid: null };
          } else if (tracker.exitCode !== 0) {
            const tail = tailLogLines(logPathFor(top, 'shared'), 12).lines.join('\n');
            cur.shared = {
              command: sharedCmd,
              startedAt,
              state: 'failed',
              error: `shared exited with code ${tracker.exitCode}${tail ? `:\n${tail}` : ''}`,
            };
          } else {
            cur.shared = null;
          }
          writeReg(top, cur);
        }).finally(() => notifyStatus(top, 'shared'));
      });
      child.on('error', () => {
        tracker.exitCode = 1;
        if (children.get(key) === tracker) children.delete(key);
      });
      child.unref();
      spawnState = { alreadyAlive: false, pid: child.pid, tracker, startedAt };
    });

    externalSharedCache.delete(top);
    notifyStatus(top, 'shared');

    if (spawnState?.legacyDone) {
      return sharedStatus(top, manifest, { probeExternal: true });
    }

    const getExitCode = () => {
      if (spawnState?.tracker?.exitCode != null) return spawnState.tracker.exitCode;
      const cur = readReg(top).shared;
      if (cur?.state === 'failed') return 1;
      if (spawnState?.pid && !alive(spawnState.pid)) return cur?.legacyDone ? 0 : null;
      return null;
    };

    // Legacy string without `ready`: wait for the one-shot command to exit 0.
    if (cfg.legacyString && !readyEntries.length) {
      if (!wait) return sharedStatus(top, manifest);
      const deadline = Date.now() + cfg.timeoutMs;
      while (Date.now() <= deadline) {
        const cur = readReg(top).shared;
        if (cur?.legacyDone) {
          notifyStatus(top, 'shared');
          return sharedStatus(top, manifest);
        }
        if (cur?.state === 'failed') {
          throw makeSharedError(cur.error || 'shared command failed');
        }
        if (spawnState?.tracker?.exitCode != null) {
          if (spawnState.tracker.exitCode === 0) return sharedStatus(top, manifest);
          const tail = tailLogLines(logPathFor(top, 'shared'), 12).lines.join('\n');
          throw makeSharedError(`shared exited with code ${spawnState.tracker.exitCode}${tail ? `:\n${tail}` : ''}`);
        }
        if (spawnState?.pid && !alive(spawnState.pid)) {
          return sharedStatus(top, manifest);
        }
        await new Promise((r) => setTimeout(r, 40));
      }
      throw makeSharedError('shared command timed out');
    }

    // Object `shared` with `ready:` (or without `ready:`): wait if requested.
    if (!readyEntries.length) {
      await withRepoLock(top, async () => {
        const cur = readReg(top);
        if (cur.shared?.pid === spawnState?.pid) {
          cur.shared = { ...cur.shared, ready: true, state: 'ready' };
          writeReg(top, cur);
        }
      });
      notifyStatus(top, 'shared');
      return sharedStatus(top, manifest);
    }

    if (!wait) return sharedStatus(top, manifest);

    try {
      await waitForReady(readyEntries, {
        cwd: top,
        env: cleanEnv,
        timeoutMs: cfg.timeoutMs,
        getExitCode,
        label: 'shared',
      });
    } catch (err) {
      const tail = tailLogLines(logPathFor(top, 'shared'), 12).lines.join('\n');
      const fullMsg = tail ? `${err.message}\n${tail}` : err.message;
      // We started it and it never became ready: don't leave it holding ports.
      if (spawnState?.tracker && alive(spawnState.pid)) {
        await stopPidTree(spawnState.pid).catch(() => {});
      }
      await withRepoLock(top, async () => {
        const cur = readReg(top);
        if (cur.shared) {
          cur.shared = { ...cur.shared, ready: false, state: 'failed', error: fullMsg };
          writeReg(top, cur);
        }
      });
      notifyStatus(top, 'shared');
      throw makeSharedError(fullMsg);
    }

    externalSharedCache.set(top, { at: Date.now(), ok: true });
    await withRepoLock(top, async () => {
      const cur = readReg(top);
      if (cur.shared?.pid && alive(cur.shared.pid)) {
        cur.shared = { ...cur.shared, ready: true, state: 'ready' };
        writeReg(top, cur);
      } else {
        cur.shared = null;
        writeReg(top, cur);
      }
    });
    notifyStatus(top, 'shared');
    return sharedStatus(top, manifest, { probeExternal: true });
  })();

  inflightShared.set(top, flight);
  try {
    return await flight;
  } finally {
    if (inflightShared.get(top) === flight) inflightShared.delete(top);
  }
}

export async function sharedDown(root) {
  const top = absRoot(root);
  const key = procKey(top, 'shared');
  const stored = readReg(top).shared;
  if (stored?.pid) {
    await stopPidTree(stored.pid);
  }
  children.delete(key);
  externalSharedCache.delete(top);
  await withRepoLock(top, async () => {
    const data = readReg(top);
    data.shared = null;
    writeReg(top, data);
  });
  // `shared.stop` tears down what outlives the process (detached containers, external daemons).
  const manifest = await loadManifest(manifestPath(top)).catch(() => null);
  const cfg = sharedConfig(manifest);
  if (cfg?.stop) {
    const { ctx: sharedCtx } = buildLaneEnv(manifest, 0, process.env);
    const cmd = renderTemplate(cfg.stop, sharedCtx);
    try {
      await runOnce(cmd, top, buildCleanSharedEnv(cfg, manifest), 'shared.stop');
    } finally {
      externalSharedCache.delete(top);
      notifyStatus(top, 'shared');
    }
    return sharedStatus(top, manifest);
  }
  notifyStatus(top, 'shared');
  return sharedStatus(top);
}

export async function sharedRestart(root, opts = {}) {
  await sharedDown(root);
  return sharedUp(root, opts);
}

/** Apply pending migrations for a lane via `manifest.data.apply`. */
export async function applyLaneMigrations(root, laneOrPath) {
  const prep = await prepareLane(root, laneOrPath);
  const { top, cwd, manifest, ctx, env } = prep;
  if (!manifest?.data?.apply) {
    throw new Error('lane.yaml has no data.apply command');
  }
  if (sharedConfig(manifest)) {
    await sharedUp(top);
  }
  return applyMigrations({ laneRoot: cwd, manifest, env, ctx });
}

async function checkRecipeMismatch(top, cwd, manifest) {
  if (!manifest) return [];
  try {
    execFileSync('git', ['ls-files', '--error-unmatch', '.plenum/lane.yaml'], { cwd: top, stdio: 'ignore' });
  } catch {
    return [];
  }
  const wtManifest = await loadManifest(manifestPath(cwd)).catch(() => null);
  if (!wtManifest) {
    return [{
      code: 'recipe-mismatch',
      message: 'Lane branch is missing .plenum/lane.yaml (using Protected’s recipe).',
    }];
  }
  const sameRun = String(wtManifest.run || '') === String(manifest.run || '');
  const sameExpose = JSON.stringify(Object.keys(wtManifest.ports?.expose || {}))
    === JSON.stringify(Object.keys(manifest.ports?.expose || {}));
  if (!sameRun || !sameExpose) {
    return [{
      code: 'recipe-mismatch',
      message: 'Lane branch .plenum/lane.yaml differs from Protected’s recipe (using Protected’s recipe).',
    }];
  }
  return [];
}

/**
 * Everything before spawning a lane's run command:
 * prepared check → idempotency → port-free check → shared readiness → drift check → snapshots → rendered command.
 */
export async function prepareUp(root, laneOrPath, { force = false } = {}) {
  const prep = await prepareLane(root, laneOrPath, { checkPrepared: true });
  const { top, cwd, laneIndex, isPrimary, manifest, ports, portSlot, offset, ctx, env } = prep;

  // 1. Idempotency check BEFORE port-free check so an already-running lane isn't flagged against itself.
  const existing = getProc(top, cwd);
  if (existing?.running) return { existing, laneIndex, warnings: [] };
  if (!manifest?.run) throw new Error('lane.yaml has no run command');

  const warnings = isPrimary ? [] : await checkRecipeMismatch(top, cwd, manifest);

  // 2. Port-free check before starting shared or lane.
  await assertPortsFree(ports, { offset, isPrimary });

  // 3. Ensure supervised shared service is running & ready before drift/run.
  if (sharedConfig(manifest)) {
    await sharedUp(top);
  }

  // 4. Shared-data drift check (command hook `data.pending` or folder `data.migrations`).
  const hasDriftHook = Boolean(manifest.data?.pending || manifest.data?.migrations);
  if (!force && hasDriftHook && usesSharedData(manifest)) {
    const pending = await listPendingMigrations({
      laneRoot: cwd,
      markerRoot: top,
      manifest,
      env,
      ctx,
    });
    if (pending.length) {
      throw driftError(pending, { canApply: Boolean(manifest.data?.apply) });
    }
  }

  // 5. Per-service snapshot seeds.
  await runSnapshots(manifest, cwd, ctx, env);

  if (process.platform === 'win32' && !findGitBash()) throw missingGitBashError();

  const runCmd = renderTemplate(String(manifest.run), ctx);
  const readyEntries = (manifest.ready || []).map((r) => (typeof r === 'string' ? renderTemplate(r, ctx) : r));
  return {
    ...prep,
    laneIndex,
    worktreePath: cwd,
    portSlot,
    command: runCmd,
    displayCommand: runCmd,
    readyEntries,
    warnings,
  };
}

/** Fresh (truncated) run log for a new session. */
export function resetLog(top, target) {
  fs.mkdirSync(RUN_DIR, { recursive: true });
  const logFile = logPathFor(top, target);
  fs.writeFileSync(logFile, '');
  return logFile;
}

function startReadinessMonitor(top, wtPath, pid, readyEntries, readyEnv) {
  const key = procKey(top, wtPath);
  const prev = readinessMonitors.get(key);
  if (prev) prev.abort.abort();

  const abort = new AbortController();
  let cmdExitCode = null;
  const promise = (async () => {
    try {
      await waitForReady(readyEntries, {
        cwd: wtPath,
        env: readyEnv,
        timeoutMs: LANE_READY_TIMEOUT_MS,
        intervalMs: 400,
        signal: abort.signal,
        getExitCode: () => {
          if (cmdExitCode != null) return cmdExitCode;
          if (!alive(pid)) return 1;
          return null;
        },
        label: path.basename(wtPath),
      });
      await withRepoLock(top, async () => {
        const data = readReg(top);
        const cur = data.lanes[wtPath];
        if (cur?.pid === pid) {
          cur.ready = true;
          cur.state = 'ready';
          writeReg(top, data);
        }
      });
      notifyStatus(top, 'lane');
      return true;
    } catch (err) {
      if (abort.signal.aborted) return false;
      const tail = tailLogLines(logPathFor(top, wtPath), 12).lines.join('\n');
      const fullMsg = tail ? `${err.message}\n${tail}` : err.message;
      await withRepoLock(top, async () => {
        const data = readReg(top);
        const cur = data.lanes[wtPath];
        if (cur?.pid === pid) {
          cur.ready = false;
          cur.state = (cmdExitCode === 0) ? 'stopped' : 'failed';
          if (cur.state === 'failed') {
            cur.error = fullMsg;
            if (!alive(pid)) cur.pid = null;
          }
          writeReg(top, data);
        }
      });
      notifyStatus(top, 'lane');
      return false;
    } finally {
      if (readinessMonitors.get(key)?.abort === abort) {
        readinessMonitors.delete(key);
      }
    }
  })();

  readinessMonitors.set(key, {
    abort,
    promise,
    setCommandExit(code) {
      cmdExitCode = code;
    },
  });
  return promise;
}

/**
 * Record a spawned run session in the shared pid registry (CLI, MCP and the app all read it).
 */
export function register(top, worktreePathOrIndex, {
  pid,
  command,
  urls,
  portSlot = null,
  readyEntries = [],
  readyEnv = process.env,
  child = null,
  hup = false,
}) {
  const canonTop = absRoot(top);
  const wtPath = resolveTargetSync(canonTop, worktreePathOrIndex);
  const key = procKey(canonTop, wtPath);
  const startedAt = Date.now();
  const hasReady = Array.isArray(readyEntries) && readyEntries.length > 0;
  const initialState = hasReady ? 'starting' : 'ready';
  const local = {
    child,
    logs: { stdout: [], stderr: [] },
    pid,
    root: canonTop,
    worktreePath: wtPath,
    command,
  };
  children.set(key, local);

  // Write synchronously so immediate `getProc` after `register` never misses,
  // while also updating slots safely.
  const data = readReg(canonTop);
  pruneDeadRegistryEntries(data);
  data.lanes[wtPath] = {
    pid,
    startedAt,
    urls: urls ?? {},
    command: command ?? '',
    portSlot,
    ready: !hasReady,
    state: initialState,
    ...(hasReady ? { readyEntries } : {}),
    ...(hup ? { hup: true } : {}),
  };
  writeReg(canonTop, data);
  writeLogMeta(canonTop, wtPath, { pid, startedAt, command });

  if (hasReady) {
    startReadinessMonitor(canonTop, wtPath, pid, readyEntries, readyEnv);
  }
  notifyStatus(canonTop, 'lane');

  return {
    local,
    snapshot: snapshot({
      root: canonTop,
      worktreePath: wtPath,
      portSlot,
      pid,
      startedAt,
      urls,
      command,
      ready: !hasReady,
      state: initialState,
    }, local, { running: true }),
    /** Notify readiness monitor when a foreground PTY command finishes inside an open shell. */
    commandExited(code) {
      const mon = readinessMonitors.get(key);
      if (mon) mon.setCommandExit(Number.isFinite(Number(code)) ? Number(code) : 1);
      // If no readiness monitor was running, leave shell status managed by terminal/exited.
    },
    /** Call when the session/process ends on its own. */
    exited(code) {
      const mon = readinessMonitors.get(key);
      if (children.get(key) === local) children.delete(key);
      if (mon) {
        mon.setCommandExit(Number.isFinite(Number(code)) ? Number(code) : 1);
        return;
      }
      withRepoLock(canonTop, async () => {
        const cur = readReg(canonTop);
        if (cur.lanes[wtPath]?.pid === pid) {
          delete cur.lanes[wtPath];
          writeReg(canonTop, cur);
        }
      }).finally(() => notifyStatus(canonTop, 'lane'));
    },
  };
}

export async function waitUntilLaneReady(root, laneOrPath, { timeoutMs = LANE_READY_TIMEOUT_MS } = {}) {
  const { top, cwd } = await resolveLaneTarget(root, laneOrPath);
  const key = procKey(top, cwd);
  const mon = readinessMonitors.get(key);
  if (mon) {
    const ok = await mon.promise;
    if (!ok) {
      const proc = getProc(top, cwd);
      const tail = tailLogLines(logPathFor(top, cwd), 12).lines.join('\n');
      const detail = proc?.error || (tail ? `Lane exited or failed before becoming ready:\n${tail}` : 'Lane exited or failed before becoming ready');
      throw new Error(detail);
    }
    return getProc(top, cwd);
  }
  const manifest = await loadManifest(manifestPath(top)).catch(() => null);
  const proc = getProc(top, cwd);
  if (!proc?.running) return proc;
  const slot = proc.portSlot ?? 0;
  const { ctx, ports } = buildLaneEnv(manifest, slot, process.env);
  const readyEntries = manifest?.ready?.length
    ? manifest.ready.map((r) => (typeof r === 'string' ? renderTemplate(r, ctx) : r))
    : Object.values(ports);
  if (!readyEntries.length) return proc;

  try {
    await waitForReady(readyEntries, {
      cwd,
      env: process.env,
      timeoutMs,
      getExitCode: () => (alive(proc.pid) ? null : 1),
      label: path.basename(cwd),
    });
  } catch (err) {
    const tail = tailLogLines(logPathFor(top, cwd), 12).lines.join('\n');
    const detail = tail ? `${err.message}\n${tail}` : err.message;
    throw new Error(detail);
  }
  return getProc(top, cwd);
}

export async function up(root, laneOrPath, opts = {}) {
  const prep = await prepareUp(root, laneOrPath, opts);
  const withMeta = (snap) => (snap
    ? { ...snap, laneIndex: snap.laneIndex ?? prep.laneIndex, ...(prep.warnings?.length ? { warnings: prep.warnings } : {}) }
    : snap);
  if (prep.existing) {
    if (opts.wait && !prep.existing.ready) {
      return withMeta(await waitUntilLaneReady(root, laneOrPath, { timeoutMs: opts.timeoutMs }));
    }
    return withMeta(prep.existing);
  }
  const { top, cwd, laneIndex, portSlot, urls, env, command, displayCommand, readyEntries } = prep;

  // prepareUp may wait minutes on shared; another start of this lane can land meanwhile.
  const key = procKey(top, cwd);
  while (spawningLanes.has(key)) await spawningLanes.get(key);
  const again = getProc(top, cwd);
  if (again?.running) {
    if (opts.wait && !again.ready) return withMeta(await waitUntilLaneReady(top, cwd, { timeoutMs: opts.timeoutMs }));
    return withMeta(again);
  }
  let releaseSpawn;
  spawningLanes.set(key, new Promise((r) => { releaseSpawn = r; }));
  let reg;
  try {
    const logFile = resetLog(top, cwd);
    const child = spawn(process.execPath, [LOG_TEE, logFile, command], {
      shell: false,
      detached: true,
      cwd,
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: 'ignore',
      windowsHide: true,
    });

    await new Promise((resolve, reject) => {
      const onError = (err) => reject(err);
      child.once('error', onError);
      if (child.pid != null) {
        child.off('error', onError);
        resolve();
        return;
      }
      child.once('spawn', () => {
        child.off('error', onError);
        if (child.pid == null) reject(new Error('spawn produced no pid'));
        else resolve();
      });
    });

    if (child.pid == null) throw new Error('spawn produced no pid');

    reg = register(top, cwd, {
      pid: child.pid,
      command: displayCommand || command,
      urls,
      portSlot,
      readyEntries,
      readyEnv: env,
      child,
    });
    child.on('error', reg.exited);
    child.on('exit', reg.exited);
    child.unref();
  } finally {
    spawningLanes.delete(key);
    releaseSpawn();
  }

  if (opts.wait) {
    return withMeta(await waitUntilLaneReady(top, cwd, { timeoutMs: opts.timeoutMs }));
  }
  return withMeta({ ...reg.snapshot, laneIndex });
}

/**
 * Stop a running lane (never stops `shared`): SIGTERM, then SIGKILL after 5s.
 */
export async function down(root, laneOrPath) {
  if (laneOrPath === 'shared') return sharedDown(root);
  const { top, cwd, laneIndex } = await resolveLaneTarget(root, laneOrPath);
  const key = procKey(top, cwd);
  const mon = readinessMonitors.get(key);
  if (mon) mon.abort.abort();

  const { stored } = getStored(top, cwd, { laneIndex });
  if (!stored) {
    children.delete(key);
    return null;
  }

  const local = children.get(key);
  await stopPidTree(stored.pid, { hup: stored.hup });

  await withRepoLock(top, async () => {
    const cur = readReg(top);
    if (cur.lanes[cwd]?.pid === stored.pid || !alive(cur.lanes[cwd]?.pid)) {
      delete cur.lanes[cwd];
      writeReg(top, cur);
    }
  });
  children.delete(key);
  notifyStatus(top, 'lane');
  return snapshot(stored, local, { running: false });
}

/**
 * Run the lane's `test` command to completion. Does not touch the long-lived procs map.
 */
export async function test(root, laneOrPath, { timeoutMs = TEST_TIMEOUT_MS } = {}) {
  const { top, cwd, manifest, ctx, env } = await prepareLane(root, laneOrPath, { checkPrepared: true });
  const key = procKey(top, cwd);
  if (inflightTests.has(key)) throw new Error('test already in progress for this lane');

  const run = (async () => {
    if (!manifest?.test) throw new Error('lane.yaml has no test command');

    const child = spawnShellAsync(renderTemplate(String(manifest.test), ctx), {
      detached: true,
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    await new Promise((resolve, reject) => {
      const onError = (err) => reject(err);
      child.once('error', onError);
      if (child.pid != null) {
        child.off('error', onError);
        resolve();
        return;
      }
      child.once('spawn', () => {
        child.off('error', onError);
        if (child.pid == null) reject(new Error('spawn produced no pid'));
        else resolve();
      });
    });

    if (child.pid == null) throw new Error('spawn produced no pid');

    const log = [];
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => pushLog(log, d, TEST_LOG_LINES));
    child.stderr.on('data', (d) => pushLog(log, d, TEST_LOG_LINES));

    let timedOut = false;
    const code = await new Promise((resolve) => {
      let settled = false;
      const finish = (exitCode) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(forceDone);
        resolve(exitCode);
      };
      const timer = setTimeout(() => {
        timedOut = true;
        if (alive(child.pid)) killGroup(child.pid, 'SIGKILL');
      }, timeoutMs);
      const forceDone = setTimeout(() => finish(null), timeoutMs + 2000);
      child.once('exit', (exitCode) => finish(exitCode));
      child.once('error', () => finish(null));
    });

    const result = {
      ok: !timedOut && code === 0,
      code: timedOut ? null : code,
      at: Date.now(),
      log: log.slice(),
    };
    lastTests.set(key, result);
    return result;
  })();

  inflightTests.set(key, run);
  try {
    return await run;
  } finally {
    if (inflightTests.get(key) === run) inflightTests.delete(key);
  }
}

/** Force-stop every process this runtime spawned (app quit). */
export function stopAll() {
  for (const mon of readinessMonitors.values()) {
    try { mon.abort.abort(); } catch { /* ignore */ }
  }
  readinessMonitors.clear();
  for (const local of children.values()) {
    if (process.platform === 'win32') {
      if (alive(local.pid)) killGroup(local.pid, 'SIGKILL');
    } else {
      const tree = collectProcessTree(local.pid);
      if (tree.pids.length || tree.pgids.length) killTargets(tree, 'SIGKILL');
    }
    try {
      const data = readReg(local.root);
      if (local.laneIndex === 'shared') {
        data.shared = null;
      } else if (local.worktreePath && data.lanes[local.worktreePath]?.pid === local.pid) {
        delete data.lanes[local.worktreePath];
      }
      writeReg(local.root, data);
    } catch { /* best effort */ }
  }
  children.clear();
}

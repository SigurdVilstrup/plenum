import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isLanePrepared, listWorktrees, parseDirty, PREPARED_STAMP, teamBranch } from '../git/board.mjs';
import { git } from '../git/run.mjs';
import { trackedFingerprint, withTestRecord } from './test-results.mjs';
import {
  buildInstanceEnv,
  buildLaneEnv,
  buildManifestFromRaw,
  isLaneEnvKey,
  loadManifest,
  parseYaml,
  renderTemplate,
  resolvePorts,
  resolveUrls,
  sharedConfig,
  validateResources,
} from './manifest.mjs';
import { readAvailableSecrets, resolveManifestSecrets } from './secrets.mjs';
import { makeRedactor, redactionPairs } from './redact.mjs';
import { dependentsOf, desiredState, diffState } from './resource-plan.mjs';
import { expandSuggestedResources, suggestForWorktree } from './suggest-resources.mjs';
import { applyMigrations, driftError, listPendingMigrations, usesSharedData } from './drift.mjs';
import { assertPortsFree, checkAllReady, isPortFree, waitForReady } from './probes.mjs';
import { manifestPath, runDir } from '../paths.mjs';
import { projectMembers } from '../project.mjs';
import { findGitBash, missingGitBashError, spawnShellAsync } from './shell.mjs';

const LOG_TEE = fileURLToPath(new URL('./log-tee.mjs', import.meta.url));
// macOS: release builds can't run Plenum as Node, so the tee is perl (passed with -e: it lives in app.asar).
const LOG_TEE_PL = fileURLToPath(new URL('./log-tee.pl', import.meta.url));

/** argv + env for the log tee of `command`; exported for the perl/JS parity test. */
export function teeSpawnArgs(logFile, command, env, secretNames = [], platform = process.platform) {
  if (platform !== 'darwin') {
    return { file: process.execPath, args: [LOG_TEE, logFile, command, secretNames.join(',')], env: { ...env, ELECTRON_RUN_AS_NODE: '1' } };
  }
  const map = {};
  for (const k of secretNames) if (env?.[k]) map[k] = env[k];
  const redact = redactionPairs(map).pairs.map(([v, name]) => `${Buffer.from(v, 'utf8').toString('hex')}\t${name}`).join('\n');
  const { ELECTRON_RUN_AS_NODE, ...clean } = env ?? {};
  return { file: '/usr/bin/perl', args: ['-e', fs.readFileSync(LOG_TEE_PL, 'utf8'), '--', logFile, command], env: { ...clean, PLENUM_TEE_REDACT: redact } };
}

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
/** `${root}#${instanceKey}` -> promise while startInstance runs (in-process single-flight). */
const startingInstances = new Map();
/** `${root}#${instanceKey}` -> { pid, stopping } for instance processes this runtime spawned. */
const instanceChildren = new Map();
/** Set by `stopAll` (app quit): nothing spawns afterwards, in-flight reconciles skip their steps. */
let quitting = false;
const quittingError = () => Object.assign(new Error('Plenum is quitting'), { code: 'APP_QUITTING' });
/** Spawn guard: throws once quitting; `child` spawned while `stopAll` ran is killed first. */
function refuseWhenQuitting(child = null) {
  if (!quitting) return;
  if (child?.pid != null) killGroup(child.pid, 'SIGKILL');
  throw quittingError();
}
/** Tests only: undo `stopAll`'s quitting flag so later tests in the same process can start lanes. */
export function resumeAfterStopAll() { quitting = false; }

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

const worktreePathsCache = new Map(); // absRoot -> { paths: string[], stamp: string, at: number }
const WORKTREE_CACHE_TTL_MS = 2000;

function worktreesDirStamp(root) {
  const top = absRoot(root);
  const dotGit = path.join(top, '.git');
  try {
    const st = fs.statSync(dotGit);
    let gitDir = null;
    if (st.isDirectory()) gitDir = dotGit;
    else if (st.isFile()) {
      const m = fs.readFileSync(dotGit, 'utf8').match(/gitdir:\s*(.+)/i);
      if (m) gitDir = path.resolve(top, m[1].trim());
    }
    if (!gitDir) return 'unknown';
    try {
      return `wt:${fs.statSync(path.join(gitDir, 'worktrees')).mtimeMs}`;
    } catch {
      return 'wt:enoent';
    }
  } catch {
    return 'unknown';
  }
}

export function invalidateWorktreePathsCache(root) {
  if (!root) {
    worktreePathsCache.clear();
    return;
  }
  worktreePathsCache.delete(absRoot(root));
}

function seedWorktreePathsCache(root, paths) {
  if (!root || !Array.isArray(paths) || !paths.length) return;
  const top = absRoot(root);
  worktreePathsCache.set(top, {
    paths: paths.map((p) => canonicalPath(p)),
    stamp: worktreesDirStamp(top),
    at: Date.now(),
  });
}

function parseWorktreePathsSync(root) {
  const top = absRoot(root);
  const stamp = worktreesDirStamp(top);
  const cached = worktreePathsCache.get(top);
  if (cached && stamp !== 'unknown' && cached.stamp === stamp && Date.now() - cached.at < WORKTREE_CACHE_TTL_MS) {
    return cached.paths;
  }
  try {
    const out = execFileSync('git', ['worktree', 'list', '--porcelain'], {
      cwd: top,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const trees = [];
    let cur = null;
    const flush = () => {
      if (cur?.path && !cur.bare && !cur.prunable && !isBaselineTree(cur.path)) trees.push(canonicalPath(cur.path));
      cur = null;
    };
    for (const line of String(out || '').split('\n')) {
      if (!line) { flush(); continue; }
      if (line.startsWith('worktree ')) { flush(); cur = { path: line.slice(9), bare: false, prunable: false }; }
      else if (line === 'bare' && cur) cur.bare = true;
      else if ((line === 'prunable' || line.startsWith('prunable ')) && cur) cur.prunable = true;
    }
    flush();
    if (trees.length) {
      worktreePathsCache.set(top, { paths: trees, stamp, at: Date.now() });
    }
    return trees;
  } catch {
    return [];
  }
}

/** Resolve numeric index, canonical path, or `'shared'` synchronously for log/status callers. */
export function resolveTargetSync(root, target) {
  if (target === 'shared') return 'shared';
  if (isInstanceTarget(target)) return normInstanceKey(target);
  if (typeof target === 'string') {
    const idxMatch = /^index:(\d+)$/.exec(target.trim());
    if (idxMatch) {
      const idx = Number(idxMatch[1]);
      const trees = parseWorktreePathsSync(root);
      return trees[idx] || `index:${idx}`;
    }
    if (!/^\d+$/.test(target.trim())) {
      return canonicalPath(target);
    }
  }
  const idx = Number(target);
  if (!Number.isInteger(idx) || idx < 0) {
    throw new Error(`invalid lane target: ${target}`);
  }
  const trees = parseWorktreePathsSync(root);
  if (trees[idx]) return trees[idx];
  return `index:${idx}`;
}

/** Resolve numeric index, canonical path, or `'shared'` asynchronously without blocking the event loop. */
export async function resolveTarget(root, target) {
  if (target === 'shared') return 'shared';
  if (isInstanceTarget(target)) return normInstanceKey(target);
  if (typeof target === 'string') {
    const idxMatch = /^index:(\d+)$/.exec(target.trim());
    if (idxMatch) {
      const idx = Number(idxMatch[1]);
      const trees = parseWorktreePathsSync(root);
      return trees[idx] || `index:${idx}`;
    }
    if (!/^\d+$/.test(target.trim())) {
      return canonicalPath(target);
    }
  }
  const idx = Number(target);
  if (!Number.isInteger(idx) || idx < 0) {
    throw new Error(`invalid lane target: ${target}`);
  }
  const top = absRoot(root);
  const stamp = worktreesDirStamp(top);
  const cached = worktreePathsCache.get(top);
  if (cached && stamp !== 'unknown' && cached.stamp === stamp && Date.now() - cached.at < WORKTREE_CACHE_TTL_MS) {
    return cached.paths[idx] ?? `index:${idx}`;
  }
  try {
    const { paths } = await resolveLanes(top);
    return paths[idx] ?? `index:${idx}`;
  } catch {
    return `index:${idx}`;
  }
}

/** Per-lane or shared run log path (keyed by canonical worktree path hash). */
export function logPathFor(root, target) {
  const resolved = resolveTargetSync(root, target);
  if (resolved === 'shared') return path.join(RUN_DIR, `${rootHash(root)}-shared.log`);
  if (isInstanceTarget(resolved)) return path.join(RUN_DIR, `${rootHash(root)}-i-${instanceHash(resolved)}.log`);
  const suffix = resolved.startsWith('index:') ? resolved.slice(6) : pathHash(resolved);
  return path.join(RUN_DIR, `${rootHash(root)}-${suffix}.log`);
}

function logMetaPath(root, target) {
  const resolved = resolveTargetSync(root, target);
  if (resolved === 'shared') return path.join(RUN_DIR, `${rootHash(root)}-shared.meta.json`);
  if (isInstanceTarget(resolved)) return path.join(RUN_DIR, `${rootHash(root)}-i-${instanceHash(resolved)}.meta.json`);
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

/** Registry key for a resource instance: owner worktree (canonical) + resource name. */
export function instanceKey(owner, resource) {
  return `${canonicalPath(owner)}::${resource}`;
}

function isInstanceTarget(target) {
  return typeof target === 'string' && target.includes('::');
}

/** Canonical form of an instance key (owner path canonicalized). */
function normInstanceKey(key) {
  return instanceKey(instanceOwnerOf(key), resourceOf(key));
}

/** Log-file hash for an instance key; the `-i-` prefix keeps it apart from lane path hashes. */
function instanceHash(key) {
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
}

/** Pseudo-owner path of the Plenum-started baseline (not a worktree; holds a reserved slot). */
export function baselineOwner(top) {
  return path.join(absRoot(top), '.plenum', 'baseline');
}

/** Folder holding every repo's baseline checkout. Outside the repos, so their tools never see it. */
export function baselinesRoot() {
  return path.join(RUN_DIR, 'baselines');
}

/** Plenum's own checkout of the base branch that the baseline runs from. */
export function baselineTreeDir(top) {
  return path.join(baselinesRoot(), rootHash(top));
}

/** True for a path inside `baselinesRoot()` (such worktrees are Plenum's, not lanes). */
export function isBaselineTree(p) {
  const root = canonicalPath(baselinesRoot());
  const c = canonicalPath(p);
  return c === root || c.startsWith(root + path.sep);
}

/** Where baseline instances run: the prepared baseline checkout, else the primary checkout. */
export function baselineCwd(top) {
  const dir = baselineTreeDir(top);
  return fs.existsSync(path.join(dir, PREPARED_STAMP)) ? canonicalPath(dir) : absRoot(top);
}

function emptyReg(root) {
  return {
    version: 2, root: absRoot(root), lanes: {}, slots: {}, prereqsDone: {}, shared: null,
    instances: {}, selections: {}, active: {}, reconcile: null, warnings: {}, notices: [],
  };
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function readNewSections(data) {
  const instances = {};
  const selections = {};
  const active = {};
  if (isPlainObject(data.instances)) {
    for (const [k, v] of Object.entries(data.instances)) {
      // Re-key so owner paths compare canonically (/tmp vs /private/tmp).
      if (k.includes('::') && isPlainObject(v)) instances[instanceKey(instanceOwnerOf(k), resourceOf(k))] = v;
    }
  }
  if (isPlainObject(data.selections)) {
    for (const [k, v] of Object.entries(data.selections)) {
      if (path.isAbsolute(k) && Array.isArray(v)) selections[canonicalPath(k)] = v.filter((n) => typeof n === 'string');
    }
  }
  if (isPlainObject(data.active)) {
    for (const [k, v] of Object.entries(data.active)) {
      // true, or `{ starting: pid }` while that process runs the lane's Start.
      if (path.isAbsolute(k) && (v === true || (isPlainObject(v) && Number.isInteger(v.starting)))) active[canonicalPath(k)] = v;
    }
  }
  // The reconcile in progress (any process): `{ id, startedAt, updatedAt, reason, lockedBy, steps }`.
  const r = data.reconcile;
  const reconcile = isPlainObject(r) && typeof r.id === 'string' && Number.isInteger(r.lockedBy) && Array.isArray(r.steps) ? r : null;
  // Per-lane notices (e.g. a switch to a new backend that failed): `{ lane: [{ code, message }] }`.
  const warnings = {};
  if (isPlainObject(data.warnings)) {
    for (const [k, v] of Object.entries(data.warnings)) if (path.isAbsolute(k) && Array.isArray(v) && v.length) warnings[canonicalPath(k)] = v.filter(isPlainObject);
  }
  const notices = Array.isArray(data.notices) ? data.notices.filter(isPlainObject).slice(-20) : [];
  return { instances, selections, active, reconcile, warnings, notices };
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
    return { version: 2, root: absRoot(root), lanes, slots, prereqsDone, shared, ...readNewSections(data) };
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
    // Omitted when empty so a legacy-only repo writes the same registry as before.
    ...(data.instances && Object.keys(data.instances).length ? { instances: data.instances } : {}),
    ...(data.selections && Object.keys(data.selections).length ? { selections: data.selections } : {}),
    ...(data.active && Object.keys(data.active).length ? { active: data.active } : {}),
    ...(data.reconcile ? { reconcile: data.reconcile } : {}),
    ...(data.warnings && Object.keys(data.warnings).length ? { warnings: data.warnings } : {}),
    ...(Array.isArray(data.notices) && data.notices.length ? { notices: data.notices.slice(-20) } : {}),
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

/**
 * Resource instances with `running` from pid liveness. External instances (no pid) read
 * `running: false` here; the caller probes their `ready` entries.
 */
export function getInstances(root) {
  const out = {};
  for (const [k, v] of Object.entries(readReg(root).instances)) out[k] = { ...v, running: alive(v.pid) };
  return out;
}

/** Legacy `run`-based lane rows with `running` from pid liveness. */
export function getLanes(root) {
  const out = {};
  for (const [k, v] of Object.entries(readReg(root).lanes)) out[k] = { ...v, running: alive(v.pid) };
  return out;
}

/** A lane's owned resources, or null when it uses the default. */
export function getSelection(root, lane) {
  const sel = readReg(root).selections[canonicalPath(lane)];
  return sel ? sel.slice() : null;
}

export async function setSelection(root, lane, names) {
  const top = absRoot(root);
  const wt = canonicalPath(lane);
  await withRepoLock(top, async () => {
    const data = readReg(top);
    if (names == null) delete data.selections[wt];
    else data.selections[wt] = [...new Set(names.map(String))];
    writeReg(top, data);
  });
}

/** Mark a lane as started by the user (true, or `{ starting: pid }` mid-Start) or stopped (false). */
export async function setActive(root, lane, on) {
  const top = absRoot(root);
  const wt = canonicalPath(lane);
  await withRepoLock(top, async () => {
    const data = readReg(top);
    pruneStaleActive(data); // other lanes' flags; this lane's is set explicitly below
    if (on) data.active[wt] = on === true ? true : on;
    else delete data.active[wt];
    writeReg(top, data);
  });
}

const midStart = (v) => isPlainObject(v) && alive(v.starting);

/**
 * A lane counts as running for planning (and status) only while it is mid-Start or at least one
 * of its own instances is live. `active` is user intent; a lane whose instances all died (or a
 * hard-killed app that never ran stopAll) must not pin its borrowed instances or be restarted.
 */
function laneLive(data, lane) {
  return midStart(data.active[lane]) || ownedEntries(data, lane).some(([, r]) => r.external || alive(r.pid));
}

/** How many lanes run on this Mac right now, across every repo. A count only, no names. */
export function countRunningLanes() {
  let files = [];
  try { files = fs.readdirSync(RUN_DIR).filter((f) => /^[0-9a-f]{16}\.json$/.test(f)); } catch { return 0; }
  let n = 0;
  for (const f of files) {
    let root;
    try { root = JSON.parse(fs.readFileSync(path.join(RUN_DIR, f), 'utf8'))?.root; } catch { continue; }
    if (typeof root !== 'string' || path.basename(registryPathFor(root)) !== f) continue;
    const data = readReg(root);
    const live = new Set(Object.entries(data.lanes).filter(([, e]) => alive(e?.pid)).map(([p]) => p));
    for (const p of Object.keys(data.active)) if (laneLive(data, p)) live.add(p);
    n += live.size;
  }
  return n;
}

/** Drop `active` for lanes that are no longer live (caller holds the lock and writes). */
function pruneStaleActive(data) {
  for (const p of Object.keys(data.active || {})) if (!laneLive(data, p)) delete data.active[p];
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
  if (typeof laneOrPath === 'string') {
    const idxMatch = /^index:(\d+)$/.exec(laneOrPath.trim());
    if (idxMatch) {
      const idx = Number(idxMatch[1]);
      const cwd = paths[idx];
      if (!cwd) throw new Error(`lane ${idx} not found`);
      return { top, trees, paths, laneIndex: idx, cwd: canonicalPath(cwd), isPrimary: idx === 0 };
    }
    if (!/^\d+$/.test(laneOrPath.trim())) {
      const wt = canonicalPath(laneOrPath);
      const idx = trees.findIndex((t) => canonicalPath(t.path) === wt);
      return { top, trees, paths, laneIndex: idx >= 0 ? idx : null, cwd: wt, isPrimary: idx === 0 };
    }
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
  const paths = canonicalTrees.map((t) => t.path);
  seedWorktreePathsCache(canonicalTrees[0].path, paths);
  return { top: canonicalTrees[0].path, trees: canonicalTrees, paths };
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
  const { data, stored } = getStored(root, wtPath, { laneIndex: idx });
  // A resource lane (own instances or marked active) reads from its instances, unless it is
  // still running a `run` process. Legacy repos never have either, so they skip this.
  if (!(stored?.pid && alive(stored.pid)) && (laneLive(data, wtPath) || ownedEntries(data, wtPath).length)) {
    return resourceProc(absRoot(root), wtPath, idx, data, stored);
  }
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
  const warnings = data.warnings[wtPath];
  return { ...snapshot(stored, local, { running: true }), ...(warnings?.length ? { warnings } : {}) };
}

/** Instance row state for display: external rows read as ready. Honours `running` (getInstances rows). */
export function rowState(row) {
  if (!row) return 'stopped';
  if (row.external) return 'ready';
  if (typeof row.running === 'boolean' ? row.running : alive(row.pid)) return row.state || (row.ready ? 'ready' : 'starting');
  return row.state === 'failed' ? 'failed' : 'stopped';
}

/**
 * Lane snapshot aggregated from its own instances: running if any runs, ready if all are ready,
 * failed if any failed, else starting. `resources` lists every resource the lane needs with the
 * instance serving it and its source (own | protected | baseline | shared).
 */
function resourceProc(top, wtPath, laneIndex, data, stored) {
  const manifest = loadManifestSync(top);
  const slot = wtPath === top ? 0 : (data.slots[wtPath] ?? stored?.portSlot ?? null);
  const desired = usesResources(manifest) && slot != null
    ? planFrom(top, manifest, data, { path: wtPath, slot, owned: selectionOf(manifest, data.selections[wtPath]) })
    : null;
  // What the lane really runs on (a failed switch leaves it on the old binding), planned for the rest.
  const bindings = { ...(desired?.bindings[wtPath] ?? {}), ...wiredBindings(top, wtPath, data, desired) };
  const own = desired
    ? Object.values(bindings).filter((b) => b.source === 'own').map((b) => b.key)
    : ownedEntries(data, wtPath).map(([k]) => k);
  const rows = own.map((k) => data.instances[k]).filter(Boolean);
  // Started by a process that has since exited: keep promoting starting → ready here.
  for (const b of [...own, ...Object.values(bindings).map((x) => x.key)]) {
    const r = data.instances[b];
    if (r && !r.external && r.state === 'starting' && r.readyEntries?.length && alive(r.pid) && !readinessMonitors.has(instanceProcKey(top, b))) {
      monitorInstance(top, b, r.pid, { readyEntries: r.readyEntries, cwd: r.cwd || top, env: process.env });
    }
  }
  const states = own.map((k) => rowState(data.instances[k]));
  const liveRows = rows.filter((r) => r.external || alive(r.pid));
  const running = liveRows.length > 0;
  const failed = states.includes('failed') || stored?.state === 'failed';
  const ready = running && states.every((x) => x === 'ready');
  const state = failed ? 'failed' : ready ? 'ready' : (running || midStart(data.active[wtPath])) ? 'starting' : 'stopped';
  const error = rows.find((r) => r.state === 'failed' && r.error)?.error ?? (stored?.state === 'failed' ? stored.error : undefined);
  const urls = {};
  const declared = Object.keys(manifest?.resources ?? {});
  const warnings = [
    ...(data.warnings[wtPath] ?? []),
    ...ownedEntries(data, wtPath).filter(([k, r]) => manifest?.resources && !declared.includes(r.resource) && (r.external || alive(r.pid)))
      .map(([, r]) => ({ code: 'resource-undeclared', message: `${r.resource} is no longer in the recipe; it keeps running until the lane stops` })),
  ];
  const order = [...declared.filter((n) => Object.hasOwn(bindings, n)), ...Object.keys(bindings).filter((n) => !declared.includes(n))];
  const resources = order.map((name) => {
    const b = bindings[name];
    const row = data.instances[b.key];
    const instSlot = desired?.instances[b.key]?.slot ?? row?.slot ?? 0;
    const expose = manifest?.resources?.[name]?.expose ?? [];
    const instUrls = row?.urls && Object.keys(row.urls).length
      ? row.urls
      : (manifest ? Object.fromEntries(Object.entries(resolveUrls(manifest, instSlot)).filter(([n]) => expose.includes(n))) : {});
    Object.assign(urls, instUrls);
    const url = Object.values(instUrls)[0];
    return { name, source: b.source, instance: b.key, state: rowState(row), ...(url ? { url } : {}) };
  });
  return {
    root: top,
    laneIndex,
    worktreePath: wtPath,
    portSlot: slot,
    pid: liveRows.find((r) => r.pid)?.pid ?? null,
    startedAt: liveRows.length ? Math.min(...liveRows.map((r) => r.startedAt || Date.now())) : stored?.startedAt,
    urls,
    command: rows.map((r) => r.command).filter(Boolean).join(' · '),
    running,
    ready,
    state,
    ...(failed && error ? { error } : {}),
    logs: { stdout: [], stderr: [] },
    resources,
    ...(warnings.length ? { warnings } : {}),
  };
}

/** Source of instance `key` as seen from `lane`. */
function sourceOfKey(top, lane, key, data, desired) {
  const owner = instanceOwnerOf(key);
  if (owner === lane && !(data.instances[key]?.shared || desired?.instances[key]?.shared)) return 'own';
  if (data.instances[key]?.shared || desired?.instances[key]?.shared) return 'shared';
  return owner === baselineOwner(top) ? 'baseline' : owner === top ? 'protected' : 'own';
}

/**
 * Resource → `{ key, source }` the lane really runs on: from its live own instances (and its planned
 * top-level ones, e.g. web), following each instance's recorded `needs`, else the planned ones.
 */
function wiredBindings(top, lane, data, desired) {
  const plannedOwn = Object.values(desired?.bindings[lane] ?? {}).filter((b) => b.source === 'own').map((b) => b.key);
  const needed = new Set(plannedOwn.flatMap((k) => Object.values(desired.instances[k]?.needs ?? {}).map((n) => n.key)));
  const todo = [
    ...ownedEntries(data, lane).filter(([, r]) => r.external || alive(r.pid)).map(([k]) => k),
    ...plannedOwn.filter((k) => !needed.has(k)),
  ];
  const out = {};
  const seen = new Set();
  while (todo.length) {
    const k = todo.shift();
    if (seen.has(k)) continue;
    seen.add(k);
    out[resourceOf(k)] ??= { key: k, source: sourceOfKey(top, lane, k, data, desired) };
    const row = data.instances[k];
    todo.push(...Object.values(row?.needs ?? desired?.instances[k]?.needs ?? {}).map((n) => n.key));
  }
  return out;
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
  const proc = isInstanceTarget(wtPath) ? instanceSnapshotSync(top, wtPath) : getProc(top, wtPath);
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

function instanceOwnerOf(key) {
  return key.slice(0, key.lastIndexOf('::'));
}

/** Resource name of an instance key (`<owner>::<resource>`). */
export function resourceOf(key) {
  return key.slice(key.lastIndexOf('::') + 2);
}

function liveInstanceEntries(data) {
  return Object.entries(data.instances || {}).filter(([, i]) => i.external || alive(i.pid));
}

function hasLiveInstance(data, owner) {
  return liveInstanceEntries(data).some(([k]) => instanceOwnerOf(k) === owner);
}

/** Slots held by anything but `except`: stored slots, lane processes and live instances. */
function usedSlots(data, except = null) {
  const used = new Set();
  const add = (p, s) => { if (p !== except && Number.isInteger(s) && s >= 1) used.add(s); };
  for (const [p, s] of Object.entries(data.slots)) add(p, s);
  for (const [p, e] of Object.entries(data.lanes)) add(p, e?.portSlot);
  for (const [k, i] of liveInstanceEntries(data)) add(instanceOwnerOf(k), i.slot);
  return used;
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
  const baseline = data.root ? baselineOwner(data.root) : null;
  for (const [k, entry] of Object.entries(data.instances || {})) {
    if (entry.external || alive(entry.pid)) continue;
    // Let an in-flight killInstance finish deleting the row and running its stop command.
    if (entry.stopping && (!entry.stopping.by || alive(entry.stopping.by))) continue;
    const owner = instanceOwnerOf(k);
    const ownerGone = activeSet && owner !== baseline && !activeSet.has(owner);
    if (entry.state === 'failed' && !ownerGone) data.instances[k] = { ...entry, pid: null, ready: false };
    else delete data.instances[k];
  }
  if (activeSet) {
    for (const p of Object.keys(data.slots || {})) {
      const hasLive = Boolean(data.lanes?.[p]?.pid && alive(data.lanes[p].pid)) || hasLiveInstance(data, p);
      if (!activeSet.has(p) && !hasLive && p !== baseline) {
        delete data.slots[p];
      }
    }
    for (const section of [data.selections, data.active, data.warnings]) {
      for (const p of Object.keys(section || {})) if (!activeSet.has(p)) delete section[p];
    }
  }
  pruneStaleActive(data);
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

/**
 * Slots held in the other repos of a project. A lane spans repos under one name
 * (the worktree folder), so it gets one slot everywhere: `same` is the slot that
 * lane already holds in another repo, `taken` the slots other lanes hold there.
 */
function projectSlots(top, wt) {
  const taken = new Set();
  let same = null;
  const name = path.basename(wt);
  for (const peer of projectMembers(top)) {
    if (canonicalPath(peer) === top) continue;
    // ponytail: reads peer registries without their lock; a racing create in a peer can pick the same slot.
    const data = readReg(peer);
    for (const [p, s] of Object.entries(data.slots)) {
      if (!Number.isInteger(s) || s < 1) continue;
      if (path.basename(p) === name) same ??= s;
      else taken.add(s);
    }
  }
  return { taken, same };
}

/** Pick a slot that is free here and agrees with the lane's slot in the rest of its project. */
async function pickLaneSlot(top, wt, used, manifest, opts) {
  const { taken, same } = projectSlots(top, wt);
  const maxSlots = manifest?.ports?.slots != null ? Number(manifest.ports.slots) : null;
  if (same != null && !used.has(same) && (maxSlots == null || same < maxSlots)) return same;
  return pickFreeSlot(new Set([...used, ...taken]), manifest, opts);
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
    const held = Number.isInteger(data.slots[wt]) && data.slots[wt] >= 1;
    // Over the cap but still serving a live instance: keep it until that instance stops.
    if (held && (maxSlots == null || data.slots[wt] < maxSlots || hasLiveInstance(data, wt))) {
      return data.slots[wt];
    }
    const used = usedSlots(data, wt);
    const slot = await pickLaneSlot(top, wt, used, m, { checkFree, strictSlots });
    if (slot == null) return null;
    // Re-read after the awaits.
    const fresh = readReg(top);
    pruneDeadRegistryEntries(fresh, activePaths);
    fresh.slots[wt] = slot;
    writeReg(top, fresh);
    return slot;
  });
}

/** Reserve the baseline pseudo-owner's slot (counts against `ports.slots`; throws SLOTS_EXHAUSTED). */
export function ensureBaselineSlot(root, { manifest = null, trees = null } = {}) {
  return ensurePortSlot(root, baselineOwner(root), { trees, manifest, checkFree: true, strictSlots: true });
}

/** Release a removed worktree's stored slot. */
export async function releasePortSlot(root, worktreePath) {
  const top = absRoot(root);
  const wt = canonicalPath(worktreePath);
  if (wt === baselineOwner(top)) return;
  return withRepoLock(top, async () => {
    const data = readReg(top);
    let changed = false;
    // A still-live process keeps its entry and slot so its ports are never handed out again.
    if (alive(data.lanes[wt]?.pid)) return;
    const liveInstance = hasLiveInstance(data, wt);
    if (wt in data.slots && !liveInstance) { delete data.slots[wt]; changed = true; }
    if (wt in data.lanes) { delete data.lanes[wt]; changed = true; }
    if (wt in data.selections) { delete data.selections[wt]; changed = true; }
    if (wt in data.active) { delete data.active[wt]; changed = true; }
    if (data.warnings && wt in data.warnings) { delete data.warnings[wt]; changed = true; }
    // Live instances stay (and keep the slot) until they are stopped.
    for (const k of Object.keys(data.instances)) {
      if (instanceOwnerOf(k) === wt && !data.instances[k].external && !alive(data.instances[k].pid)) {
        delete data.instances[k];
        changed = true;
      }
    }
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
  seedWorktreePathsCache(top, canonicalTrees.map((t) => t.path));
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
    return !Number.isInteger(s) || (maxSlots != null && s >= maxSlots && !hasLiveInstance(fastReg, p));
  });
  activeSet.add(baselineOwner(top));
  const hasStale = Object.keys(fastReg.slots).some(
    (p) => !activeSet.has(p) && !alive(fastReg.lanes[p]?.pid) && !hasLiveInstance(fastReg, p),
  );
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
    for (const [p, s] of Object.entries(data.slots)) {
      if (maxSlots != null && s >= maxSlots && !hasLiveInstance(data, p)) {
        delete data.slots[p];
        dirty = true;
      }
    }
    const used = usedSlots(data);
    for (const p of preparedPaths) {
      if (Number.isInteger(data.slots[p]) && data.slots[p] >= 1) {
        map.set(p, data.slots[p]);
        continue;
      }
      const slot = await pickLaneSlot(top, p, used, manifest, { checkFree: false, strictSlots: false });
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
          if (s >= maxSlots && !hasLiveInstance(fresh, p)) delete fresh.slots[p];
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

  await dropGoneExternals(top); // a stale adopted instance must not pin the slot
  const proc = getProc(top, cwd);
  if (proc?.running) throw new Error('Stop the lane before reassigning its port slot.');

  return withRepoLock(top, async () => {
    const data = readReg(top);
    pruneDeadRegistryEntries(data, trees.map((t) => t.path));
    if (hasLiveInstance(data, cwd)) throw new Error('Stop the lane’s resource instances before reassigning its port slot.');
    const current = data.slots[cwd];
    const used = usedSlots(data);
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
  const secrets = await resolveManifestSecrets(top, manifest);
  const urls = resolveUrls(manifest ?? { ports: { offset: 0, expose: {} } }, portSlot);
  const { env, ctx, ports, offset } = buildLaneEnv(manifest, portSlot, process.env, { secrets });
  return { top, cwd, laneIndex, isPrimary, manifest, ports, portSlot, offset, urls, ctx, env, secrets };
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

let cachedSelfPgid;
function selfPgid() {
  if (cachedSelfPgid !== undefined) return cachedSelfPgid;
  try {
    const out = spawnSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' });
    const n = Number(String(out.stdout || '').trim());
    cachedSelfPgid = Number.isFinite(n) && n > 1 ? n : null;
  } catch {
    cachedSelfPgid = null;
  }
  return cachedSelfPgid;
}

/** Collect a root PID and all descendant PIDs from a parent-to-children map. */
export function collectTreeFromMap(rootPid, byParent, { excludeSelf = true } = {}) {
  const pid = Number(rootPid);
  if (!Number.isFinite(pid) || pid <= 1) return [];
  const seen = new Set();
  const queue = [pid];
  while (queue.length) {
    const cur = queue.shift();
    if (seen.has(cur) || cur <= 1) continue;
    if (excludeSelf && cur === process.pid) continue;
    seen.add(cur);
    for (const kid of byParent.get(cur) || []) queue.push(kid);
  }
  return [...seen];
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
  const myPgid = selfPgid();
  const myPid = process.pid;
  const myParent = process.ppid;
  const pids = collectTreeFromMap(pid, byParent, { excludeSelf: true });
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
function buildCleanSharedEnv(cfg, manifest, secrets = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (isLaneEnvKey(k)) delete env[k];
  }
  for (const k of Object.keys(manifest?.env?.set || {})) delete env[k];
  if (secrets && typeof secrets === 'object') {
    for (const k of manifest?.env?.from ?? []) {
      if (Object.hasOwn(secrets, k)) env[k] = String(secrets[k]);
    }
  }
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
    const manifest = await loadManifest(manifestPath(top));
    if (sharedConfig(manifest)) await resolveManifestSecrets(top, manifest);
    await sharedDown(top);
  }
  const existingFlight = inflightShared.get(top);
  if (existingFlight) return existingFlight;

  const flight = (async () => {
    const manifest = await loadManifest(manifestPath(top));
    const cfg = sharedConfig(manifest);
    if (!cfg) return null;

    if (process.platform === 'win32' && !findGitBash()) throw missingGitBashError();

    const secrets = await resolveManifestSecrets(top, manifest);
    const cleanEnv = buildCleanSharedEnv(cfg, manifest, secrets);
    const { ctx: sharedCtx } = buildLaneEnv(manifest, 0, cleanEnv, { secrets });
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
      const child = await spawnTee(logFile, sharedCmd, top, cleanEnv, Object.keys(secrets));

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
    const secrets = await readAvailableSecrets(top, manifest);
    const { ctx: sharedCtx } = buildLaneEnv(manifest, 0, process.env, { secrets });
    const cmd = renderTemplate(cfg.stop, sharedCtx);
    try {
      await runOnce(cmd, top, buildCleanSharedEnv(cfg, manifest, secrets), 'shared.stop');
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
  const top = absRoot(root);
  const manifest = await loadManifest(manifestPath(top));
  if (sharedConfig(manifest)) {
    await resolveManifestSecrets(top, manifest);
  }
  await sharedDown(top);
  return sharedUp(top, opts);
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

/** Drift gate (`data.pending` / `data.migrations`) and snapshot seeds, in the lane's cwd and env. */
async function checkDriftAndSnapshots({ top, cwd, manifest, ctx, env }, force) {
  // Shared-data drift check (command hook `data.pending` or folder `data.migrations`).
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

  // Per-service snapshot seeds.
  await runSnapshots(manifest, cwd, ctx, env);
}

/**
 * Everything before spawning a lane's run command:
 * prepared check → idempotency → port-free check → shared readiness → drift check → snapshots → rendered command.
 * With valid `resources` it returns `{ resourcePath: true, owned }` instead of a command (see `prepareResourceUp`);
 * invalid `resources` fall back to `run` with a `resources-invalid` warning.
 */
export async function prepareUp(root, laneOrPath, { force = false, resources } = {}) {
  const prep = await prepareLane(root, laneOrPath, { checkPrepared: true });
  const { top, cwd, laneIndex, isPrimary, manifest, ports, offset } = prep;
  const problems = manifest?.resources ? validateResources(manifest) : [];
  if (manifest?.resources && !problems.length) return prepareResourceUp(prep, { force, resources });
  // A named set only means something to a recipe whose resources are valid; never ignore it silently.
  if (resources != null) {
    throw Object.assign(new Error(problems.length
      ? `Can't pick resources: the resources in .plenum/lane.yaml are invalid (${problems.join('; ')}).`
      : "Can't pick resources: .plenum/lane.yaml declares no resources."), { code: 'RESOURCES_INVALID' });
  }

  // 1. Idempotency check BEFORE port-free check so an already-running lane isn't flagged against itself.
  const existing = getProc(top, cwd);
  if (existing?.running) return { existing, laneIndex, warnings: [] };
  if (!manifest?.run) throw new Error('lane.yaml has no run command');

  const warnings = isPrimary ? [] : await checkRecipeMismatch(top, cwd, manifest);
  if (problems.length) {
    warnings.unshift({
      code: 'resources-invalid',
      message: `The resources in .plenum/lane.yaml are invalid, so Start ran \`run\` instead.\n${problems.join('\n')}`,
    });
  }

  // 2. Port-free check before starting shared or lane.
  await assertPortsFree(ports, { offset, isPrimary });

  // 3. Ensure supervised shared service is running & ready before drift/run.
  if (sharedConfig(manifest)) {
    await sharedUp(top);
  }

  // 4–5. Drift gate and snapshots.
  await checkDriftAndSnapshots(prep, force);

  if (process.platform === 'win32' && !findGitBash()) throw missingGitBashError();

  const runCmd = renderTemplate(String(manifest.run), prep.ctx);
  const readyEntries = (manifest.ready || []).map((r) => (typeof r === 'string' ? renderTemplate(r, prep.ctx) : r));
  return {
    ...prep,
    laneIndex,
    worktreePath: cwd,
    portSlot: prep.portSlot,
    command: runCmd,
    displayCommand: runCmd,
    readyEntries,
    warnings,
  };
}

// ---- Start through the planner (manifest with valid `resources`) ----

/** True when Start runs this manifest's resources (declared and valid) instead of `run`. */
export function usesResources(manifest) {
  return Boolean(manifest?.resources) && !validateResources(manifest).length;
}

/** `usesResources` for the repo's recipe (terminal.start routes resource lanes to `up`). */
export async function startsWithResources(root) {
  const { top } = await resolveLanes(root);
  return usesResources(await loadManifest(manifestPath(top)).catch(() => null));
}

/** Sync recipe read for `getProc` (board/IPC callers are sync); null when missing or unreadable. */
function loadManifestSync(top) {
  try {
    return buildManifestFromRaw(parseYaml(fs.readFileSync(manifestPath(top), 'utf8')));
  } catch {
    return null;
  }
}

/** Suggestion for one feature lane, or null on Protected / a recipe without valid resources. */
export async function suggestLaneResources(root, laneOrPath) {
  const { top, cwd, isPrimary } = await resolveLaneTarget(root, laneOrPath);
  return suggestForWorktree({ top, cwd, isPrimary, selection: getSelection(top, cwd) });
}

async function ownedResources(root, laneOrPath, manifest, resources) {
  const expanded = await expandSuggestedResources(manifest, resources, () => suggestLaneResources(root, laneOrPath));
  return checkSelection(manifest, expanded);
}

/** Validated owned set: null (own everything) or known names with at least one non-shared resource. */
function checkSelection(manifest, names) {
  if (names == null) return null;
  if (!Array.isArray(names)) throw new Error('resources must be a list of resource names');
  const list = [...new Set(names.map((n) => String(n).trim()).filter(Boolean))];
  const res = manifest.resources;
  const unknown = list.filter((n) => !Object.hasOwn(res, n));
  if (unknown.length) {
    throw Object.assign(new Error(`unknown resource "${unknown[0]}" (known: ${Object.keys(res).join(', ')})`), { code: 'RESOURCES_INVALID' });
  }
  if (!list.some((n) => !res[n].shared)) {
    throw Object.assign(new Error('Pick at least one resource the lane runs itself (shared resources are never lane-owned).'), { code: 'RESOURCES_INVALID' });
  }
  return list;
}

/** The saved selection minus names the recipe no longer declares (null when nothing ownable is left). */
function savedSelection(manifest, top, cwd) {
  return selectionOf(manifest, readReg(top).selections[canonicalPath(cwd)]);
}

/** Start and the planner read a saved selection the same way: names the recipe still declares, else null (own everything). */
function selectionOf(manifest, saved) {
  const known = saved?.filter((n) => Object.hasOwn(manifest.resources, n));
  return known?.some((n) => !manifest.resources[n].shared) ? known : null;
}

/**
 * Planner input from the registry: every active lane (plus `extra`, the lane being started or
 * previewed) with its slot and selection. `baselineSlot` falls back to the reserved slot, else -1
 * (a placeholder: callers that start a baseline instance reserve a real slot and plan again).
 */
function planFrom(top, manifest, data, extra = null, baselineSlot = null) {
  const lanes = new Map();
  const add = (p, owned, slot) => {
    const isPrimary = p === top;
    const s = isPrimary ? 0 : (slot ?? data.slots[p]);
    if (!Number.isInteger(s)) return;
    lanes.set(p, { path: p, slot: s, isPrimary, owned: owned ?? selectionOf(manifest, data.selections[p]) });
  };
  for (const p of Object.keys(data.active)) if (laneLive(data, p)) add(p);
  if (extra) add(extra.path, extra.owned, extra.slot);
  const reserved = data.slots[baselineOwner(top)];
  return desiredState({
    manifest,
    top,
    protectedMode: manifest.protected === 'shared' ? 'shared' : 'isolated',
    lanes: [...lanes.values()],
    baselineSlot: baselineSlot ?? (Number.isInteger(reserved) ? reserved : -1),
    baselineCwd: baselineCwd(top),
  });
}

/** Rendered `startInstance` spec for a planned instance: env, command and ready probes at its own slot. */
function instanceSpec(manifest, inst, startedBy, secrets) {
  const def = manifest.resources[inst.resource];
  // Shared and borrowed ports come from the bound instance's slot (bindings carry `{ key, slot }`).
  const { env, ctx } = buildInstanceEnv(manifest, { ownerSlot: inst.slot, bindings: inst.needs, secrets }, process.env);
  const render = (v) => (typeof v === 'string' ? renderTemplate(v, ctx) : v);
  return {
    key: inst.key,
    resource: inst.resource,
    owner: inst.owner,
    cwd: inst.cwd,
    slot: inst.slot,
    shared: inst.shared,
    command: render(def.run),
    readyEntries: (def.ready ?? []).map(render),
    ...(def.stop ? { stop: render(def.stop) } : {}),
    env,
    secrets,
    envSig: inst.envSig,
    needs: inst.needs,
    startedBy,
  };
}

/**
 * Start (or wait for) the shared instances (infra) `lane` depends on, each waited to ready, before
 * the drift check. Everything else starts through `reconcile`. Returns null, or `{ resource, key,
 * error }` for the first instance that did not become ready. Throws for PORT_IN_USE.
 */
async function startSharedInstances(top, manifest, lane, extra, secrets) {
  await waitForIdleReconcile(top);
  const desired = planFrom(top, manifest, readReg(top), extra);
  const uses = new Set(desired.uses[lane] ?? []);
  for (const step of diffState(desired, getInstances(top))) {
    const inst = desired.instances[step.key];
    if (step.op === 'stop' || !uses.has(step.key) || !inst.shared) continue;
    if (readReg(top).instances[step.key]?.idleSince != null) {
      await withRepoLock(top, async () => {
        const data = readReg(top);
        if (data.instances[step.key]?.idleSince != null) {
          delete data.instances[step.key].idleSince;
          writeReg(top, data);
        }
      });
    }
    const spec = instanceSpec(manifest, inst, 'plenum', secrets);
    const before = readReg(top).instances[step.key];
    let s = await startInstance(top, spec, { wait: true });
    // Only an adopted external that stopped answering is started again.
    if (!s && before?.external) s = await startInstance(top, spec, { wait: true });
    if (s?.state !== 'ready') {
      return { resource: inst.resource, key: inst.key, error: s?.error || `${inst.resource} did not become ready` };
    }
  }
  return null;
}

/**
 * `prepareUp` for a resource lane. No lane-wide port check: each instance checks only its own
 * exposed ports as it starts, and shared or borrowed ports belong to instances that may already run.
 * Shared resources (infra) start here, before the drift check, as `shared` does for `run` lanes.
 */
async function prepareResourceUp(prep, { force = false, resources } = {}) {
  const { top, cwd, laneIndex, isPrimary, manifest, portSlot, secrets } = prep;
  // Still running its `run` command from before the resources were valid: leave it be.
  const legacy = getStored(top, cwd).stored;
  if (legacy?.pid && alive(legacy.pid)) return { existing: getProc(top, cwd), laneIndex, warnings: [] };

  await waitForIdleReconcile(top);
  const owned = await ownedResources(top, cwd, manifest, resources ?? savedSelection(manifest, top, cwd));
  const extra = { path: cwd, slot: portSlot, owned };
  const data = readReg(top);
  const desired = planFrom(top, manifest, data, extra);
  const own = Object.values(desired.bindings[cwd] ?? {}).filter((b) => b.source === 'own').map((b) => b.key);
  const uses = desired.uses[cwd] ?? [];
  const live = (k) => Boolean(data.instances[k] && (data.instances[k].external || alive(data.instances[k].pid)));
  const base = { ...prep, laneIndex, worktreePath: cwd, resourcePath: true, owned };
  if (own.length && uses.every(live)) return { ...base, existing: getProc(top, cwd), warnings: [] };

  const warnings = isPrimary ? [] : await checkRecipeMismatch(top, cwd, manifest);
  if (sharedConfig(manifest)) await sharedUp(top);
  const failed = await startSharedInstances(top, manifest, cwd, extra, secrets);
  refuseWhenQuitting();
  if (failed) throw makeSharedError(`${failed.resource} failed to start: ${failed.error}`);
  await checkDriftAndSnapshots(prep, force);
  if (process.platform === 'win32' && !findGitBash()) throw missingGitBashError();
  return { ...base, warnings };
}

/** Record (or clear, `error` null) a resource lane's failed start in its `lanes` row. */
async function setLaneFailure(top, cwd, portSlot, error) {
  await withRepoLock(top, async () => {
    const data = readReg(top);
    const cur = data.lanes[cwd];
    if (cur?.pid && alive(cur.pid)) return;
    if (error) data.lanes[cwd] = { pid: null, startedAt: Date.now(), urls: {}, command: '', portSlot, ready: false, state: 'failed', error };
    else if (cur) delete data.lanes[cwd];
    else return;
    writeReg(top, data);
  });
}

/** Owned rows of `lane`: its own instances, never shared or adopted (external) ones. */
function ownedEntries(data, lane) {
  return Object.entries(data.instances).filter(([k, r]) => instanceOwnerOf(k) === lane && !r.shared);
}

/** Stop the lane's own instances (adopted ones are only forgotten); returns `stop` command errors. */
async function stopOwned(top, lane) {
  const errors = [];
  await Promise.all(ownedEntries(readReg(top), lane).map(async ([k, row]) => {
    if (row.external) return forgetExternal(top, k);
    const r = await killInstance(top, k, row);
    if (r.stopError) errors.push(r.stopError);
  }));
  return errors;
}

/** In-process Start tokens per lane (procKey → Set); `down` aborts them. */
const laneStarts = new Map();

/**
 * Stop `[key, pid]` instances a Start launched, only while the row still holds that pid (a newer
 * Start may have respawned it). Adopted ones are only forgotten; `keepFailed` leaves failed rows.
 */
async function stopKeys(top, entries, { keepFailed = false } = {}) {
  await Promise.all(entries.map(async ([k, pid]) => {
    const row = readReg(top).instances[k];
    if (!row || (row.pid ?? null) !== pid) return;
    if (instanceChildren.get(instanceProcKey(top, k))?.stopping) return;
    if (row.external) return forgetExternal(top, k);
    if (keepFailed && row.state === 'failed' && !alive(row.pid)) return;
    await killInstance(top, k, row);
  }));
}

/**
 * After a Start (`call` = its marker id): `active` stays (as true) only while one of the lane's own
 * instances runs; never revived after Stop, never touching a newer Start's marker.
 */
async function settleActive(top, cwd, call) {
  await withRepoLock(top, async () => {
    const data = readReg(top);
    const v = data.active[cwd];
    if (!v || (isPlainObject(v) && v.call !== call)) return;
    if (ownedEntries(data, cwd).some(([, r]) => r.external || alive(r.pid))) data.active[cwd] = true;
    else delete data.active[cwd];
    writeReg(top, data);
  });
}

async function upResources(prep, opts) {
  const { top, cwd, laneIndex, manifest, portSlot } = prep;
  const withMeta = (snap) => {
    const warnings = [...(prep.warnings ?? []), ...(snap?.warnings ?? [])];
    return snap ? { ...snap, laneIndex: snap.laneIndex ?? laneIndex, ...(warnings.length ? { warnings } : {}) } : snap;
  };
  if (opts.resources != null) await setSelection(top, cwd, prep.owned);
  // Even when everything it owns runs: a changed set (or a moved provider) is rewired by reconcile.
  const key = procKey(top, cwd);
  const ctl = new AbortController();
  const token = {
    call: crypto.randomUUID(),
    signal: ctl.signal,
    get aborted() { return ctl.signal.aborted; },
    set aborted(v) { if (v) ctl.abort(); },
  };
  if (!laneStarts.has(key)) laneStarts.set(key, new Set());
  laneStarts.get(key).add(token);
  const started = [];
  let failed = null;
  try {
    await setActive(top, cwd, { starting: process.pid, call: token.call });
    await setLaneFailure(top, cwd, portSlot, null);
    if (readReg(top).warnings[cwd]) await setLaneWarning(top, cwd, null);
    // Starts (dependencies first), repoints and stops for every active lane, this one included.
    const r = await reconcile(top, { reason: 'up', lane: cwd, token, started });
    if (token.aborted || !readReg(top).active[cwd]) failed = { aborted: true };
    else if (r.thrown?.[cwd]) failed = { thrown: r.thrown[cwd] };
    else if (!r.warned[cwd]) { // a failed switch leaves the lane running as before, with a notice
      const error = r.failed[cwd] ?? await laneOutcome(top, manifest, cwd, token.signal);
      if (token.aborted || !readReg(top).active[cwd]) failed = { aborted: true };
      else if (error) failed = { error };
    }
  } catch (err) {
    failed = { thrown: err };
  } finally {
    laneStarts.get(key)?.delete(token);
    if (!laneStarts.get(key)?.size) laneStarts.delete(key);
  }
  // The app quit meanwhile (stopAll stopped what this runtime started): no failure row.
  if (quitting) failed = { aborted: true };
  // Only what THIS call started is torn down, and only the lane's own instances: healthy
  // pre-existing ones and borrowed ones (shared, baseline) stay.
  const startedOwned = started.filter(([k]) => instanceOwnerOf(k) === cwd);
  if (failed?.aborted) {
    // Stop pressed: no failure row, nothing of this Start left running.
    await stopKeys(top, startedOwned);
    // Drop this call's own `starting` marker (Stop normally cleared it; a lock hiccup there must not
    // leave the lane "starting" until quit). A newer Start's marker is left alone.
    await withRepoLock(top, async () => {
      const data = readReg(top);
      if (data.active[cwd]?.call === token.call) {
        delete data.active[cwd];
        writeReg(top, data);
      }
    }).catch(() => {});
    await syncIdleTimestamps(top, manifest).catch(() => {});
    notifyStatus(top, 'lane');
    const snap = getProc(top, cwd) ?? { root: top, worktreePath: cwd, portSlot, urls: {}, logs: { stdout: [], stderr: [] } };
    return withMeta({ ...snap, pid: null, running: false, ready: false, state: 'stopped', stopped: true });
  }
  if (failed) {
    // Failed rows stay (no process) so the lane reads failed with the log tail.
    await stopKeys(top, startedOwned, { keepFailed: true });
    await settleActive(top, cwd, token.call);
    await syncIdleTimestamps(top, manifest).catch(() => {});
    if (failed.thrown) throw failed.thrown;
    await setLaneFailure(top, cwd, portSlot, failed.error);
    notifyStatus(top, 'lane');
    if (opts.wait) throw new Error(failed.error);
    return withMeta(getProc(top, cwd));
  }
  await settleActive(top, cwd, token.call);
  await syncIdleTimestamps(top, manifest).catch(() => {});
  return withMeta(getProc(top, cwd));
}

/** Planner view of the running lanes (live active lanes only): `{ lanes, instances, uses }`. */
export function activePlan(root) {
  const top = absRoot(root);
  const manifest = loadManifestSync(top);
  if (!usesResources(manifest)) return { lanes: [], instances: [], uses: {} };
  const d = planFrom(top, manifest, readReg(top));
  return { lanes: Object.keys(d.uses).sort(), instances: Object.keys(d.instances), uses: d.uses };
}

/**
 * Log tabs for a resource lane: one per instance it uses, its own first, then borrowed ones (read
 * with `readLogs(root, key)`; each instance log is reset when that instance starts). Null when the
 * lane has no resource state (stopped, never started, legacy): there is no current log to show.
 */
export function laneLogSources(root, laneOrPath) {
  const res = getProc(root, laneOrPath)?.resources;
  if (!res?.length) return null;
  const own = res.filter((r) => r.source === 'own');
  return [...own, ...res.filter((r) => r.source !== 'own')]
    .map((r) => ({ key: r.instance, resource: r.name, source: r.source, own: r.source === 'own', state: r.state }));
}

/**
 * Stop the shared baseline. Lanes that use it (`dependentsOf`) are stopped first, so none is
 * left running against a backend that is gone; Protected, shared infra and other lanes stay.
 * Plenum stops rows it started or you started (app, CLI or MCP); one that was already running
 * outside Plenum (external) is left alone. With nothing to stop → `{ refused: 'not-plenum' }`
 * before any lane is touched.
 * `lanes` = the lane paths the user confirmed; any other dependent → `{ confirm: [...] }`, nothing stops.
 * Dependents are checked again after the lanes stop: a lane that started meanwhile → `{ confirm }`
 * with the new list, the baseline left running.
 */
export async function stopBaseline(root, { lanes = [] } = {}) {
  const top = absRoot(root);
  const base = canonicalPath(baselineOwner(top));
  return stopWithDependents(top, {
    lanes,
    reason: 'baseline-stop',
    pick: (data) => Object.entries(data.instances)
      .filter(([k, r]) => instanceOwnerOf(k) === base && !r.external)
      .map(([k]) => k),
  });
}

/**
 * Stop Infrastructure and everything that runs on it: the lanes using it (Protected included),
 * then the shared baseline and any other instance that needs it, then the infra itself.
 * - Top-level `shared:` → every running lane and instance depends on it; `sharedDown` runs last.
 * - `shared: true` resources → their instances plus whatever needs them, directly or not.
 * Same confirm contract as `stopBaseline`. External rows stay: with nothing Plenum may stop →
 * `{ refused: 'external' }`.
 */
export async function stopInfra(root, { lanes = [] } = {}) {
  const top = absRoot(root);
  const manifest = loadManifestSync(top);
  const legacy = Boolean(sharedConfig(manifest));
  const base = canonicalPath(baselineOwner(top));
  const pick = (data) => {
    const live = Object.entries(data.instances).filter(([, r]) => !r.external);
    if (legacy) return live.map(([k]) => k);
    const keys = new Set(live.filter(([k, r]) => r.shared && instanceOwnerOf(k) !== base).map(([k]) => k));
    for (let grew = keys.size > 0; grew;) {
      grew = false;
      for (const [k, r] of live) {
        if (!keys.has(k) && Object.values(r.needs ?? {}).some((n) => keys.has(n?.key))) { keys.add(k); grew = true; }
      }
    }
    return [...keys];
  };
  const runningLanes = legacy ? () => parseWorktreePathsSync(top).filter((p) => getProc(top, p)?.running) : null;
  const res = await stopWithDependents(top, { lanes, reason: 'infra-stop', pick, runningLanes, refused: legacy ? null : 'external' });
  if (legacy && !res.confirm && !res.refused) await sharedDown(top);
  return res;
}

/**
 * Start a recipe's `shared: true` resources (Infrastructure) without a lane, in need order, each
 * waited to ready. Marked started by you, so idle cleanup leaves them running. A top-level
 * `shared:` starts through `sharedUp` instead. Returns `{ started }` or `{ resource, key, error }`.
 */
export async function startInfra(root) {
  const top = canonicalPath(absRoot(root));
  const manifest = loadManifestSync(top);
  if (!usesResources(manifest)) throw new Error('.plenum/lane.yaml declares no shared resources.');
  const secrets = await resolveManifestSecrets(top, manifest);
  await waitForIdleReconcile(top);
  // Protected owning everything plans every shared instance with no baseline in between.
  const desired = planFrom(top, manifest, readReg(top), { path: top, slot: 0, owned: null });
  const started = [];
  for (const step of diffState(desired, getInstances(top))) {
    const inst = desired.instances[step.key];
    if (step.op !== 'start' || !inst?.shared) continue;
    const s = await startInstance(top, instanceSpec(manifest, inst, 'user', secrets), { wait: true });
    if (s && s.state !== 'ready') return { resource: inst.resource, key: inst.key, error: s.error || `${inst.resource} did not become ready` };
    started.push(inst.key);
  }
  notifyStatus(top, 'instance');
  return { started };
}

/**
 * Stop `pick(data)` instance keys after the active lanes that depend on them (planner `uses`, plus
 * `runningLanes()` when given). Lanes stop first, Protected last; instances stop dependents first.
 */
async function stopWithDependents(top, { lanes, reason, pick, runningLanes = null, refused = 'not-plenum' }) {
  const manifest = loadManifestSync(top);
  const confirmed = new Set(lanes.map((l) => canonicalPath(l)));
  const state = () => {
    const data = readReg(top);
    const keys = pick(data).sort();
    const desired = usesResources(manifest) ? planFrom(top, manifest, data) : { uses: {} };
    const deps = new Set(keys.flatMap((k) => dependentsOf(desired, k)));
    if (runningLanes) for (const p of runningLanes()) deps.add(p);
    return { keys, dependents: [...deps].sort() };
  };
  // Drain in-flight reconcile/cleanup before reading dependents, then run `down` outside
  // `reconcileChains` so `down(Protected)` -> `reconcile` never deadlocks on our own promise.
  while (reconcileChains.has(top) || liveReconcile(readReg(top).reconcile)) {
    while (reconcileChains.has(top)) await reconcileChains.get(top).catch(() => {});
    if (liveReconcile(readReg(top).reconcile)) await waitForRemoteReconcile(top);
  }
  const first = state();
  if (refused && !first.keys.length) return { refused };
  if (first.dependents.some((l) => !confirmed.has(l))) return { confirm: first.dependents };
  const prot = canonicalPath(top);
  // Protected last: by then nothing borrows from it, so its stop has no lanes to move.
  for (const l of [...first.dependents.filter((p) => p !== prot), ...first.dependents.filter((p) => p === prot)]) {
    await down(top, l, { confirm: true });
  }

  const prev = reconcileChains.get(top) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(async () => {
    // Hold the repo's reconcile claim from the re-check through the stops: a CLI/MCP `up` in
    // another process cannot bind a lane to these instances in between.
    const id = crypto.randomUUID();
    await claimReconcile(top, id, reason);
    const beat = setInterval(() => { saveReconcile(top, id, 'beat').catch(() => {}); }, reconcileHeartbeatMs());
    beat.unref?.();
    try {
      const again = state();
      if (again.dependents.length) return { confirm: again.dependents, lanes: first.dependents };
      const stopped = [];
      for (const k of reverseDepOrder(again.keys, readReg(top).instances)) {
        const r = await stopInstance(top, k, { user: true });
        if (r?.removed) stopped.push(k);
      }
      return { lanes: first.dependents, stopped };
    } finally {
      clearInterval(beat);
      await saveReconcile(top, id, null).catch(() => {});
    }
  });
  reconcileChains.set(top, run);
  try {
    return await run;
  } finally {
    if (reconcileChains.get(top) === run) reconcileChains.delete(top);
  }
}

/** Save a lane's owned resources (null = own everything). Validated against the recipe. */
export async function setLaneResources(root, laneOrPath, names) {
  const { top, cwd } = await resolveLaneTarget(root, laneOrPath);
  const manifest = await loadManifest(manifestPath(top));
  if (!usesResources(manifest)) throw new Error('The recipe has no valid resources.');
  const checked = await ownedResources(top, cwd, manifest, names);
  const active = isActiveLane(readReg(top), cwd);
  if (active) await resolveManifestSecrets(top, manifest);
  await setSelection(top, cwd, checked);
  notifyStatus(top, 'lane');
  // Running: start, repoint and stop now (the load state shows each step).
  if (active) await reconcile(top, { reason: 'selection', lane: cwd });
  return getSelection(top, cwd);
}

/**
 * Plan preview for the Start guide, starting nothing: `start` = instances that would start,
 * `reuse` = running instances the lane would use, `bindings` = resource → `{ key, source }`.
 */
export async function planLane(root, laneOrPath, { resources } = {}) {
  const { top, cwd, isPrimary } = await resolveLaneTarget(root, laneOrPath);
  const manifest = await loadManifest(manifestPath(top));
  if (!manifest?.resources) return { owned: null, start: [], reuse: [], bindings: {}, problems: [] };
  const problems = validateResources(manifest);
  if (problems.length) return { owned: null, start: [], reuse: [], bindings: {}, problems };
  const owned = resources != null
    ? checkSelection(manifest, resources)
    : checkSelection(manifest, savedSelection(manifest, top, cwd));
  const data = readReg(top);
  const slot = isPrimary ? 0 : (data.slots[cwd] ?? await pickFreeSlot(usedSlots(data), manifest, { checkFree: false }));
  const reserved = data.slots[baselineOwner(top)];
  // Not reserved yet: preview the slot the baseline would get.
  const baselineSlot = Number.isInteger(reserved) ? reserved : await pickFreeSlot(new Set([...usedSlots(data), slot]), manifest, { checkFree: false });
  const desired = planFrom(top, manifest, data, { path: cwd, slot, owned }, baselineSlot ?? -1);
  const bindings = desired.bindings[cwd] ?? {};
  const sourceOf = Object.fromEntries(Object.values(bindings).map((b) => [b.key, b.source]));
  const uses = new Set(desired.uses[cwd] ?? []);
  const start = [];
  const reuse = [];
  for (const step of diffState(desired, getInstances(top))) {
    if (step.op === 'stop' || !uses.has(step.key)) continue;
    const i = desired.instances[step.key];
    const expose = manifest.resources[i.resource].expose ?? [];
    const item = {
      key: i.key,
      resource: i.resource,
      owner: i.owner,
      slot: i.slot,
      source: sourceOf[i.key] ?? (i.shared ? 'shared' : 'baseline'),
      ports: Object.fromEntries(Object.entries(resolvePorts(manifest, i.slot)).filter(([n]) => expose.includes(n))),
    };
    (step.op === 'start' ? start : reuse).push(item);
  }
  const suggestion = resources == null && !isPrimary ? await suggestLaneResources(top, cwd) : null;
  return { owned, start, reuse, bindings, problems: [], ...(suggestion ? { suggestion } : {}) };
}

// ---- Reconciler: bring running instances in line with the plan, one repo at a time. ----

/**
 * The holder refreshes `updatedAt` every heartbeat while it holds the claim, even inside a long
 * readiness wait; a claim not refreshed for the stale time is abandoned (a live pid alone is not
 * enough: pids get reused). Env overrides are for tests.
 */
const reconcileHeartbeatMs = () => Number(process.env.PLENUM_RECONCILE_HEARTBEAT_MS) || 5_000;
const reconcileStaleMs = () => Number(process.env.PLENUM_RECONCILE_STALE_MS) || 45_000;
/** In-process chain per repo root; `registry.reconcile.lockedBy` keeps other processes out. */
const reconcileChains = new Map();

const liveReconcile = (r) => (r && alive(r.lockedBy) && Date.now() - (r.updatedAt ?? r.startedAt ?? 0) < reconcileStaleMs() ? r : null);
const isReadyRow = (r) => Boolean(r && (r.external || (alive(r.pid) && r.state === 'ready')));
const isActiveLane = (data, lane) => Boolean(data.active[lane]) && laneLive(data, lane);

/** The reconcile in progress (`{ id, startedAt, updatedAt, reason, lockedBy, steps }`), or null. Dead, cleanup and baseline-stop claims hide as null. */
export function getReconcileState(root) {
  const r = liveReconcile(readReg(absRoot(root)).reconcile);
  return r?.reason === 'cleanup' || r?.reason === 'baseline-stop' ? null : r;
}

/** Wait until both in-process reconcile/cleanup chains and any cross-process claim clear. */
async function waitForIdleReconcile(top) {
  for (;;) {
    const chain = reconcileChains.get(top);
    if (chain) {
      await chain.catch(() => {});
      continue;
    }
    if (!liveReconcile(readReg(top).reconcile)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** Wait until any cross-process reconcile/cleanup claim clears (caller is already serialized in-process). */
async function waitForRemoteReconcile(top) {
  while (liveReconcile(readReg(top).reconcile)) {
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** Forget adopted (external) instances whose probes no longer answer, so none pins a slot or a plan. */
async function dropGoneExternals(top) {
  const keys = Object.entries(readReg(top).instances).filter(([, r]) => r.external).map(([k]) => k);
  await Promise.all(keys.map((k) => instanceStatus(top, k)));
}

/**
 * Steps the reconciler applies: start, restart, and stops of instances a lane deselected or a lender
 * replaced (`redundant` ones are idle cleanup's). Each step lists the active lanes it serves. A failed
 * instance is retried only by a Start of a lane that uses it (`lane`); until then nothing that needs
 * it moves.
 */
function reconcilePlan(top, manifest, { lane = null, slot = null } = {}) {
  const desired = planFrom(top, manifest, readReg(top), null, slot);
  const actual = getInstances(top);
  const blocked = new Set();
  const steps = [];
  for (const s of diffState(desired, actual)) {
    if (s.op === 'stop' ? s.reason === 'redundant' : s.op !== 'start' && s.op !== 'restart') continue;
    const lanes = s.op !== 'stop' ? dependentsOf(desired, s.key) : s.reason === 'deselected' ? [instanceOwnerOf(s.key)] : [];
    const retry = Boolean(lane) && lanes.includes(lane);
    if ((s.op === 'start' && actual[s.key]?.state === 'failed' && !retry) || s.dependsOn.some((k) => blocked.has(k))) {
      blocked.add(s.key);
      continue;
    }
    steps.push({ ...s, lanes, resource: desired.instances[s.key]?.resource ?? actual[s.key]?.resource });
  }
  return { desired, steps };
}

function ownerLabel(top, trees, owner) {
  if (owner === top) return 'Protected';
  const t = trees.find((x) => x.path === owner);
  return String(t?.branch || path.basename(owner)).replace(/^refs\/heads\//, '');
}

/** Plain copy for the load state, e.g. "Restarting web on feat/a to use the new backend". */
function stepMessage(top, trees, desired, step) {
  const r = step.resource;
  const owner = instanceOwnerOf(step.key);
  const base = owner === baselineOwner(top);
  const where = ownerLabel(top, trees, owner);
  if (step.op === 'start') {
    if (desired.instances[step.key].shared) return `Starting ${r}`;
    return base ? `Starting a shared ${r}` : `Starting ${r} for ${where}`;
  }
  if (step.op === 'restart') {
    const was = readReg(top).instances[step.key]?.needs ?? {};
    const needs = desired.instances[step.key].needs;
    const moved = Object.keys(needs).filter((n) => was[n]?.key !== needs[n].key);
    const why = moved.length ? ` to use the new ${moved.join(' and ')}` : '';
    return base ? `Restarting the shared ${r}${why}` : `Restarting ${r} on ${where}${why}`;
  }
  if (step.reason === 'deselected') return `Stopping ${r} on ${where}: no longer selected`;
  const lender = Object.values(desired.bindings).map((b) => b[r]?.source).find((x) => x === 'protected' || x === 'baseline');
  const now = lender === 'protected' ? `Protected's ${r}` : `the shared ${r}`;
  return base ? `Stopping the shared ${r}: lanes now use ${now}` : `Stopping ${r} on ${where}: lanes now use ${now}`;
}

/**
 * When `lane` starts cold and borrows a Plenum-started baseline that no other active lane uses,
 * an out-of-date baseline is stopped first: its checkout is behind the base branch, or it runs
 * from the primary checkout (an earlier fallback, or a version before baseline checkouts). The
 * start that follows prepares the latest commit, so lanes started from the CLI or an agent pick
 * up new commits. Never runs for a lane that is already running. True when stopped.
 */
async function stopIdleStaleBaseline(top, plan, lane) {
  if (!lane) return false;
  const base = baselineOwner(top);
  const dir = canonicalPath(baselineTreeDir(top));
  if (Object.values(getInstances(top)).some((r) => r.owner === lane && r.running)) return false;
  if (!(plan.desired.uses?.[lane] ?? []).some((k) => instanceOwnerOf(k) === base)) return false;
  const rows = Object.entries(getInstances(top)).filter(([, r]) => r.owner === base && r.running);
  if (!rows.length || rows.some(([, r]) => r.external || r.startedBy !== 'plenum')) return false;
  const usedByOthers = Object.entries(plan.desired.uses ?? {})
    .some(([l, keys]) => l !== lane && keys.some((k) => instanceOwnerOf(k) === base));
  if (usedByOthers) return false;
  if (rows.every(([, r]) => r.cwd === dir) && !(await baselineBehind(top, dir))) return false;
  for (const [key] of rows) await stopInstance(top, key);
  return true;
}

/** True when the base branch has moved past the baseline checkout's commit (false when unknown). */
async function baselineBehind(top, dir) {
  try {
    const { name } = await teamBranch(top);
    const [head, tip] = await Promise.all([
      git(['rev-parse', 'HEAD'], dir),
      git(['rev-parse', '--verify', '--end-of-options', `refs/heads/${name}^{commit}`], top),
    ]);
    return head.trim() !== tip.trim();
  } catch {
    return false;
  }
}

/** The plan starts baseline instances and none of them runs yet: the only time its checkout moves. */
function baselineColdStart(top, plan) {
  const base = baselineOwner(top);
  if (!plan.steps.some((s) => s.op === 'start' && instanceOwnerOf(s.key) === base)) return false;
  return !Object.values(getInstances(top)).some((r) => r.owner === base && (r.running || r.external));
}

/**
 * Bring the baseline checkout to the base branch's last commit before its instances start.
 * On failure the baseline runs from the primary checkout, as before, and a notice says so.
 */
async function prepareBaselineTree(top, manifest, id, plan) {
  const slot = Object.values(plan.desired.instances).find((i) => i.owner === baselineOwner(top))?.slot;
  const resources = [...new Set(plan.steps.filter((s) => instanceOwnerOf(s.key) === baselineOwner(top)).map((s) => s.resource))];
  const name = resources.join(' · ') || 'baseline';
  const first = !fs.existsSync(path.join(baselineTreeDir(top), PREPARED_STAMP));
  await saveReconcile(top, id, [{ key: `${baselineOwner(top)}::checkout`, op: 'prepare', resource: name, lanes: [], state: 'running', message: `Preparing the shared ${name} from the last commit${first ? ' (runs setup the first time)' : ''}` }]);
  notifyStatus(top, 'reconcile');
  try {
    // Loaded here: ops.mjs imports this module.
    const { ensureBaselineTree } = await import('../git/ops.mjs');
    await ensureBaselineTree(top, manifest, { dir: baselineTreeDir(top), portSlot: slot });
  } catch (err) {
    // A failed hook's stderr can hold secrets: keep only "setup failed (exit N)".
    const line = String(err?.message || err).split('\n')[0];
    const reason = (line.match(/^\w+ failed \(exit [^)]*\)/)?.[0] ?? line).slice(0, 200);
    const where = baselineCwd(top) === absRoot(top) ? 'your main checkout, uncommitted edits included' : 'its last prepared commit';
    await withRepoLock(top, async () => {
      const data = readReg(top);
      // One fallback notice at a time, the latest.
      data.notices = [...(data.notices || []).filter((n) => n.kind !== 'baseline-fallback'), {
        id: crypto.randomUUID(),
        at: Date.now(),
        kind: 'baseline-fallback',
        resource: name,
        owner: baselineOwner(top),
        message: `The shared ${name} runs from ${where}: couldn’t prepare a clean copy (${reason}). Stop and start it to retry.`,
      }].slice(-MAX_NOTICES);
      writeReg(top, data);
    });
  }
}

/** Take the repo's reconcile slot (waits while another live process holds it). */
async function claimReconcile(top, id, reason) {
  for (;;) {
    let ok = false;
    await withRepoLock(top, async () => {
      const data = readReg(top);
      const cur = liveReconcile(data.reconcile);
      // Our own pid here is a leftover: in-process reconciles are chained.
      if (cur && cur.lockedBy !== process.pid) return;
      data.reconcile = { id, startedAt: Date.now(), updatedAt: Date.now(), reason, lockedBy: process.pid, steps: [] };
      writeReg(top, data);
      ok = true;
    });
    if (ok) return;
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function saveReconcile(top, id, steps) {
  await withRepoLock(top, async () => {
    const data = readReg(top);
    if (data.reconcile?.id !== id) return;
    if (steps === 'beat') data.reconcile = { ...data.reconcile, updatedAt: Date.now() };
    else if (steps) data.reconcile = { ...data.reconcile, updatedAt: Date.now(), steps: steps.map(({ key, op, resource, lanes, state, message }) => ({ key, op, resource, lanes, state, message })) };
    else data.reconcile = null;
    writeReg(top, data);
  });
}

/** Set (replacing one with the same code) or clear (`null`) a lane's notice. */
async function setLaneWarning(top, lane, warning) {
  await withRepoLock(top, async () => {
    const data = readReg(top);
    const list = (data.warnings[lane] ?? []).filter((w) => warning && w.code !== warning.code);
    if (warning) list.push(warning);
    if (list.length) data.warnings[lane] = list;
    else if (data.warnings[lane]) delete data.warnings[lane];
    else return;
    writeReg(top, data);
  });
  notifyStatus(top, 'lane');
}

/** "Couldn't switch to its own backend. Still using the shared backend." plus the error (log tail). */
function switchWarning(top, manifest, data, lane, inst, error) {
  const r = inst.resource;
  const phrase = (source) => ({ own: `its own ${r}`, baseline: `the shared ${r}`, protected: `Protected's ${r}`, shared: r }[source]);
  const to = inst.owner === lane ? phrase('own') : inst.owner === baselineOwner(top) ? `a shared ${r}` : phrase('protected');
  const now = wiredBindings(top, lane, data, planFrom(top, manifest, data))[r];
  const still = now && now.key !== inst.key ? ` Still using ${phrase(now.source)}.` : ' Still running as before.';
  return `Couldn't switch to ${to}.${still}\n${error}`;
}

/** Clear the failure row of active lanes whose every instance is ready again. */
async function clearRecovered(top, manifest) {
  const data = readReg(top);
  const failed = Object.keys(data.active).filter((l) => (data.lanes[l]?.state === 'failed' && !data.lanes[l].pid) || data.warnings[l]);
  if (!failed.length) return;
  const desired = planFrom(top, manifest, data);
  for (const l of failed) {
    // Everything the lane is meant to use (its own selection, nothing else) runs: clear the failure and notices.
    if (!desired.uses[l]?.length || !desired.uses[l].every((k) => isReadyRow(data.instances[k]))) continue;
    if (data.lanes[l]?.state === 'failed') await setLaneFailure(top, l, null, null);
    if (data.warnings[l]) await setLaneWarning(top, l, null);
  }
}

/**
 * After a reconcile: null when every instance `lane` uses is ready (waiting on ones still starting,
 * e.g. by another process), else the failure message.
 */
async function laneOutcome(top, manifest, lane, signal) {
  for (const k of planFrom(top, manifest, readReg(top)).uses[lane] ?? []) {
    if (alive(readReg(top).instances[k]?.pid)) await waitInstance(top, k, signal);
    const row = readReg(top).instances[k];
    if (isReadyRow(row)) continue;
    const r = row?.resource ?? resourceOf(k);
    return `${r} failed to start: ${row?.error || `${r} did not become ready`}`;
  }
  return null;
}

/**
 * Bring the running instances in line with the plan for the active lanes: start new instances
 * (each waited to ready, dependencies first) → restart dependents whose bindings changed → stop the
 * instances a lane deselected or a lender replaced. The step list is in the registry (`reconcile`)
 * before work begins and is updated per step (`notifyStatus(root, 'reconcile')`). One reconcile
 * per repo at a time across processes; a caller that waited plans again (often to nothing).
 * A failed step marks the lanes it serves failed (log tail), skips their remaining steps and
 * leaves their old bindings running. Never stops `user`-started instances a lane still owns, nor
 * external ones; `stale` (out-of-date external/unowned) is never applied.
 * `lane`/`token`/`started`: a Start's own lane (retries its failed instances; `token` aborts waits
 * of steps serving only that lane; `started` collects `[key, pid]` of instances spawned by starts).
 * Returns `{ id, reason, steps, failed: { lane: message }, thrown? }` (`steps: []` when nothing to do).
 */
export async function reconcile(root, opts = {}) {
  const { top, trees } = await resolveLanes(root);
  const prev = reconcileChains.get(top) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(() => reconcileOnce(top, trees, opts));
  reconcileChains.set(top, run);
  try {
    return await run;
  } finally {
    if (reconcileChains.get(top) === run) reconcileChains.delete(top);
  }
}

async function reconcileOnce(top, trees, { reason = 'change', lane = null, token = null, started = null }) {
  const none = { steps: [], failed: {}, warned: {} };
  const manifest = await loadManifest(manifestPath(top)).catch(() => null);
  if (!usesResources(manifest)) return none;
  await waitForRemoteReconcile(top);
  await dropGoneExternals(top);
  // Read-only first look: a matching state writes nothing.
  const initialPlan = reconcilePlan(top, manifest, { lane });
  if (!initialPlan.steps.length) {
    await clearRecovered(top, manifest);
    return none;
  }
  let secrets = initialPlan.steps.some((s) => s.op !== 'stop')
    ? await resolveManifestSecrets(top, manifest)
    : null;
  const id = crypto.randomUUID();
  await claimReconcile(top, id, reason);
  const beat = setInterval(() => { saveReconcile(top, id, 'beat').catch(() => {}); }, reconcileHeartbeatMs());
  beat.unref?.();
  let steps = [];
  let prepared = false;
  try {
    let plan = reconcilePlan(top, manifest, { lane });
    let slot = null;
    if (Object.values(plan.desired.instances).some((i) => i.owner === baselineOwner(top) && !(i.slot >= 1))) {
      slot = await ensureBaselineSlot(top, { manifest });
      plan = reconcilePlan(top, manifest, { lane, slot });
    }
    if (await stopIdleStaleBaseline(top, plan, lane)) plan = reconcilePlan(top, manifest, { lane, slot });
    if (baselineColdStart(top, plan)) {
      prepared = true;
      await prepareBaselineTree(top, manifest, id, plan);
      plan = reconcilePlan(top, manifest, { lane, slot });
    }
    steps = plan.steps.map((s) => ({ ...s, state: 'pending', message: stepMessage(top, trees, plan.desired, s) }));
    if (!steps.length) return none;
    if (secrets == null && steps.some((s) => s.op !== 'stop')) {
      secrets = await resolveManifestSecrets(top, manifest);
    }
    await saveReconcile(top, id, steps);
    notifyStatus(top, 'reconcile');
    const ctx = { top, id, manifest, desired: plan.desired, steps, trees, lane, token, started, secrets: secrets ?? {}, failed: {}, warned: {}, thrown: {}, spawned: [] };
    for (const step of steps) await applyStep(ctx, step);
    // A failed (or not switched) lane keeps nothing this reconcile started for it (its old instances stay).
    const failedLanes = [...Object.keys(ctx.failed), ...Object.keys(ctx.warned)];
    if (failedLanes.length) await stopKeys(top, ctx.spawned.filter(([k]) => failedLanes.includes(instanceOwnerOf(k))), { keepFailed: true });
    return {
      id, reason, steps: steps.map(({ key, op, resource, lanes, state, message }) => ({ key, op, resource, lanes, state, message })),
      failed: ctx.failed, warned: ctx.warned, ...(Object.keys(ctx.thrown).length ? { thrown: ctx.thrown } : {}),
    };
  } finally {
    clearInterval(beat);
    await saveReconcile(top, id, null).catch(() => {});
    if (steps.length) {
      await syncIdleTimestamps(top, manifest).catch(() => {});
      notifyStatus(top, 'reconcile');
    } else if (prepared) {
      notifyStatus(top, 'reconcile');
    }
    await clearRecovered(top, manifest).catch(() => {});
  }
}

async function applyStep(ctx, step) {
  const { top, id, manifest, desired, steps, failed } = ctx;
  const set = async (state, message) => {
    step.state = state;
    if (message) step.message = message;
    await saveReconcile(top, id, steps);
    notifyStatus(top, 'reconcile');
  };
  const skip = (why) => set('skipped', `Skipped (${why}): ${step.message}`);
  if (quitting) return skip('Plenum is quitting');
  // Stop pressed for a lane (any process clears `active`; this process's Start also aborts its token).
  const stopped = (l) => !readReg(top).active[l] || (l === ctx.lane && Boolean(ctx.token?.aborted));
  const data = readReg(top);
  const halted = (l) => Boolean(failed[l] || ctx.warned[l]);
  if (step.lanes.length && step.lanes.every(halted)) return skip('an earlier step for this lane failed');

  if (step.op === 'stop') {
    const row = data.instances[step.key];
    if (!row) return set('done');
    if (row.external) return skip('it is now run outside Plenum');
    if (step.reason === 'deselected' && !isActiveLane(data, step.lanes[0])) return skip('the lane was stopped');
    // Never pull an instance from under a running one (a failed or skipped repoint keeps the old binding).
    const user = Object.entries(data.instances).find(([k, r]) => k !== step.key && (r.external || alive(r.pid))
      && Object.values(r.needs ?? {}).some((n) => n.key === step.key));
    if (user) return skip(`${user[1].resource} on ${ownerLabel(top, ctx.trees, instanceOwnerOf(user[0]))} still uses it`);
    await set('running');
    const r = await killInstance(top, step.key, row);
    return set('done', r?.stopError ? `${step.message} (its stop command failed: ${r.stopError})` : null);
  }

  const live = () => step.lanes.filter((l) => !stopped(l));
  if (step.lanes.length && !step.lanes.some((l) => isActiveLane(data, l) && !stopped(l))) return skip('the lane was stopped');
  const inst = desired.instances[step.key];
  const signal = ctx.token && step.lanes.length === 1 && step.lanes[0] === ctx.lane ? ctx.token.signal : null;
  let killed = false;
  const fail = async (error, err = null) => {
    if (quitting) return skip('Plenum is quitting');
    const msg = `${inst.resource} failed to ${step.op}: ${error}`;
    for (const l of live()) {
      if (halted(l)) continue;
      const now = readReg(top);
      // Still running on its old binding (nothing of it was stopped): the switch failed, not the lane.
      const onOld = !killed && ownedEntries(now, l).some(([k, r]) => k !== step.key && (r.external || alive(r.pid))
        && !ctx.spawned.some(([sk]) => sk === k));
      if (onOld) {
        ctx.warned[l] = switchWarning(top, manifest, now, l, inst, error);
        await setLaneWarning(top, l, { code: 'switch-failed', message: ctx.warned[l] });
        continue;
      }
      failed[l] = msg;
      if (err) ctx.thrown[l] = err;
      await setLaneFailure(top, l, l === top ? 0 : (now.slots[l] ?? null), msg);
    }
    return set('failed', msg);
  };
  await set('running');
  // A dependency still starting (an earlier reconcile, another process) is waited for, not failed.
  for (const k of step.dependsOn) if (alive(readReg(top).instances[k]?.pid)) await waitInstance(top, k, signal);
  if (step.lanes.length && !live().length) return skip('the lane was stopped');
  const missing = step.dependsOn.filter((k) => !isReadyRow(readReg(top).instances[k]));
  if (missing.length) return fail(`${missing.map((k) => resourceOf(k)).join(', ')} is not running`);

  const before = readReg(top).instances[step.key];
  const startedBy = step.op === 'restart' && before
    ? (before.startedBy === 'user' ? 'user' : 'plenum')
    : (!inst.shared && Object.hasOwn(desired.bindings, inst.owner) ? 'user' : 'plenum');
  if (step.op === 'restart' && before && !before.external) {
    killed = true;
    await killInstance(top, step.key, before);
  }
  let spawned = null;
  const opts = { wait: true, signal, onSpawn: (pid) => { spawned = pid; } };
  const spec = instanceSpec(manifest, inst, startedBy, ctx.secrets);
  let s;
  try {
    s = await startInstance(top, spec, opts);
    // Only an adopted external that stopped answering is started again.
    if (!s && before?.external) s = await startInstance(top, spec, opts);
  } catch (err) {
    if (quitting) return skip('Plenum is quitting');
    return fail(err.message || String(err), err);
  } finally {
    if (spawned != null && step.op === 'start') {
      ctx.spawned.push([step.key, spawned]);
      ctx.started?.push([step.key, spawned]);
    }
  }
  if (quitting) return skip('Plenum is quitting'); // stopAll stopped what it started
  if (step.lanes.length && !live().length) {
    // Stopped meanwhile: nothing this step started stays for that lane.
    if (spawned != null && step.lanes.includes(inst.owner)) await stopKeys(top, [[step.key, spawned]]);
    return skip('the lane was stopped');
  }
  if (s?.state !== 'ready') return fail(s?.error || `${inst.resource} did not become ready`);
  return set('done');
}

/**
 * Spawn `command` detached (own process group) under the log tee; resolves once it has a pid.
 * The tee writes the values of `secretNames` (from `env`) as `[secret:NAME]`.
 */
async function spawnTee(logFile, command, cwd, env, secretNames = []) {
  refuseWhenQuitting();
  const tee = teeSpawnArgs(logFile, command, env, secretNames);
  const child = spawn(tee.file, tee.args, {
    shell: false,
    detached: true,
    cwd,
    env: tee.env,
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
  if (child.pid == null) throw new Error('spawn produced no pid');
  refuseWhenQuitting(child);
  return child;
}

/**
 * Spawn `command` detached with stdout/stderr appended straight to `logFile` (no wrapper process).
 * Resource instances use this: a Node log-tee per instance costs ~37 MB, more than sharing saves
 * on small services. Cost: instance log lines carry no HH:MM:SS stamp (one stamped start line).
 */
async function spawnLogged(logFile, command, cwd, env) {
  refuseWhenQuitting();
  const stamp = new Date().toTimeString().slice(0, 8);
  fs.appendFileSync(logFile, `${stamp} [plenum] $ ${command}\n`);
  const fd = fs.openSync(logFile, 'a');
  let child;
  try {
    const { ELECTRON_RUN_AS_NODE, ...cleanEnv } = env ?? {};
    child = spawnShellAsync(command, { cwd, env: cleanEnv, stdio: ['ignore', fd, fd], detached: true });
    await new Promise((resolve, reject) => {
      if (child.pid != null) { resolve(); return; }
      child.once('error', reject);
      child.once('spawn', resolve);
    });
  } finally {
    fs.closeSync(fd);
  }
  if (child.pid == null) throw new Error('spawn produced no pid');
  refuseWhenQuitting(child);
  return child;
}

/** Start warnings that stay on the lane as a notice until its next Start or Stop. */
export const laneNotices = (warnings) => (warnings ?? []).filter((w) => w.code === 'resources-invalid');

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
  notices = [],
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

  // Locked write (instance rows are written concurrently by other processes). Callers await
  // `written` before reading the lane back; `exited` queues its delete behind it.
  const written = withRepoLock(canonTop, async () => {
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
    // Lane notices from this Start (e.g. resources-invalid) replace the last Start's.
    const kept = (data.warnings[wtPath] ?? []).filter((w) => w.code !== 'resources-invalid');
    const next = [...kept, ...notices];
    if (next.length) data.warnings[wtPath] = next;
    else delete data.warnings[wtPath];
    writeReg(canonTop, data);
    writeLogMeta(canonTop, wtPath, { pid, startedAt, command });
  }).then(() => {
    if (hasReady && alive(pid)) startReadinessMonitor(canonTop, wtPath, pid, readyEntries, readyEnv);
    notifyStatus(canonTop, 'lane');
  });
  written.catch(() => {}); // surfaced to the caller that awaits it

  return {
    local,
    written,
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
      written.catch(() => {}).then(() => withRepoLock(canonTop, async () => {
        const cur = readReg(canonTop);
        if (cur.lanes[wtPath]?.pid === pid) {
          delete cur.lanes[wtPath];
          writeReg(canonTop, cur);
        }
      })).catch(() => {}).finally(() => notifyStatus(canonTop, 'lane'));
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
  const secrets = await readAvailableSecrets(top, manifest);
  const { env: laneReadyEnv, ctx, ports } = buildLaneEnv(manifest, slot, process.env, { secrets });
  const readyEntries = manifest?.ready?.length
    ? manifest.ready.map((r) => (typeof r === 'string' ? renderTemplate(r, ctx) : r))
    : Object.values(ports);
  if (!readyEntries.length) return proc;

  try {
    await waitForReady(readyEntries, {
      cwd,
      env: laneReadyEnv,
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
  if (prep.resourcePath) return upResources(prep, opts);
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
    const child = await spawnTee(logFile, command, cwd, env, Object.keys(prep.secrets || {}));

    reg = register(top, cwd, {
      pid: child.pid,
      command: displayCommand || command,
      urls,
      portSlot,
      readyEntries,
      readyEnv: env,
      child,
      notices: laneNotices(prep.warnings),
    });
    child.on('error', reg.exited);
    child.on('exit', reg.exited);
    child.unref();
    try {
      await reg.written;
    } catch (err) {
      await stopPidTree(child.pid).catch(() => {});
      throw err;
    }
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
 * Stopping Protected while other active lanes borrow from it returns
 * `{ needsConfirm: true, dependents }` unless `{ confirm: true }` is passed.
 */
export async function down(root, laneOrPath, opts = {}) {
  if (laneOrPath === 'shared') return sharedDown(root);
  const { top, cwd, laneIndex } = await resolveLaneTarget(root, laneOrPath);
  const resources = await downInstances(top, cwd, opts);
  if (resources?.needsConfirm) return resources;
  return (await downLegacy(top, cwd, laneIndex)) ?? resources;
}

/** Branch names (folder name as fallback) for lane paths, e.g. `down`'s `dependents`. */
export async function dependentLaneNames(root, paths) {
  const { trees } = await listWorktrees(root).catch(() => ({ trees: [] }));
  const branchOf = new Map(trees.map((t) => [canonicalPath(t.path), t.branch]));
  return paths.map((p) => branchOf.get(canonicalPath(p)) || path.basename(p));
}

/** Canonical paths of active non-Protected lanes currently borrowing any of Protected's own instances. */
function protectedDependents(top, manifest, data, ownedKeys) {
  const ownedSet = new Set(ownedKeys);
  const deps = new Set();
  if (usesResources(manifest)) {
    const desired = planFrom(top, manifest, data);
    for (const [k, inst] of Object.entries(desired.instances)) {
      if (inst.owner === top && !inst.shared) ownedSet.add(k);
    }
    for (const k of ownedSet) {
      for (const l of dependentsOf(desired, k)) {
        if (l !== top) deps.add(l);
      }
    }
  }
  const base = baselineOwner(top);
  for (const [ik, row] of Object.entries(data.instances)) {
    const owner = instanceOwnerOf(ik);
    if (owner === top || owner === base || !(row.external || alive(row.pid))) continue;
    if (Object.values(row.needs ?? {}).some((n) => ownedSet.has(n?.key))) {
      deps.add(owner);
    }
  }
  return [...deps].sort();
}

/**
 * Resource lane stop: only the lane's OWN instances stop (never borrowed, baseline, shared or
 * another lane's); adopted external ones are forgotten. Clears `active`. Null when the lane has
 * no resource state.
 */
async function downInstances(top, cwd, { confirm = false } = {}) {
  const starts = laneStarts.get(procKey(top, cwd));
  const data = readReg(top);
  if (!ownedEntries(data, cwd).length && !data.active[cwd] && !starts?.size) return null;
  const { error, ...before } = getProc(top, cwd) ?? { root: top, worktreePath: cwd, urls: {}, logs: { stdout: [], stderr: [] } };
  const wasActive = data.active[cwd];
  if (cwd === top && (wasActive || ownedEntries(data, top).length)) {
    // Protected may lend (protected: shared): confirm first, then move its borrowers to a
    // baseline before its instances stop. Never stop Protected if the migration fails.
    const manifest = loadManifestSync(top);
    const ownedKeys = ownedEntries(data, top).map(([k]) => k);
    const dependents = protectedDependents(top, manifest, data, ownedKeys);
    if (dependents.length > 0 && !confirm) {
      return { needsConfirm: true, dependents };
    }
    for (const t of starts ?? []) t.aborted = true;
    if (wasActive || dependents.length > 0) {
      if (wasActive) await setActive(top, cwd, false);
      let rec = null;
      let recErr = null;
      try {
        rec = await reconcile(top, { reason: 'down' });
      } catch (err) {
        recErr = err;
      }
      const nowData = readReg(top);
      const nowOwned = new Set(ownedEntries(nowData, top).map(([k]) => k));
      const base = baselineOwner(top);
      const stillBorrowing = Object.entries(nowData.instances).some(([ik, row]) => (
        instanceOwnerOf(ik) !== top
        && instanceOwnerOf(ik) !== base
        && (row.external || alive(row.pid))
        && Object.values(row.needs ?? {}).some((n) => nowOwned.has(n?.key))
      ));
      const failedMsgs = [
        ...(recErr ? [recErr.message || String(recErr)] : []),
        ...Object.values(rec?.failed || {}),
        ...Object.values(rec?.warned || {}),
        ...((rec?.steps || []).filter((s) => s.state === 'failed').map((s) => s.message)),
      ].filter(Boolean);
      if (recErr || failedMsgs.length > 0 || stillBorrowing) {
        if (wasActive) await setActive(top, cwd, wasActive);
        if (usesResources(manifest)) await clearRecovered(top, manifest).catch(() => {});
        notifyStatus(top, 'lane');
        const detail = failedMsgs[0] || 'a lane still depends on Protected';
        throw new Error(`Could not move borrowing lanes off Protected (${detail}); Protected was left running.`);
      }
    }
  } else {
    for (const t of starts ?? []) t.aborted = true;
  }
  const stopErrors = await stopOwned(top, cwd);
  await setActive(top, cwd, false);
  await syncIdleTimestamps(top).catch(() => {});
  if (readReg(top).warnings[cwd]) await setLaneWarning(top, cwd, null);
  notifyStatus(top, 'lane');
  return {
    ...before,
    pid: null,
    running: false,
    ready: false,
    state: 'stopped',
    ...(stopErrors.length ? { stopErrors } : {}),
  };
}

async function downLegacy(top, cwd, laneIndex) {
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
      delete cur.warnings[cwd];
      writeReg(top, cur);
    }
  });
  children.delete(key);
  notifyStatus(top, 'lane');
  return snapshot(stored, local, { running: false });
}

// ---- Resource instances: one detached process per (owner, resource), rows in `registry.instances`. ----

function instanceProcKey(root, key) {
  return `${root}#${key}`;
}

function instanceSnapshot(root, key, row, running) {
  const owner = row.owner ?? instanceOwnerOf(key);
  const snap = snapshot({
    root,
    laneIndex: null,
    worktreePath: owner,
    portSlot: row.slot ?? null,
    pid: row.pid ?? null,
    startedAt: row.startedAt,
    urls: row.urls ?? {},
    command: row.command ?? '',
    ready: row.ready,
    state: row.state,
    ...(row.error ? { error: row.error } : {}),
  }, null, { running });
  return {
    ...snap,
    key,
    resource: row.resource ?? resourceOf(key),
    owner,
    startedBy: row.startedBy ?? 'plenum',
    external: Boolean(row.external),
    ports: row.ports ?? {},
    envSig: row.envSig ?? '',
  };
}

/** Probe-free status (log readers); an external row reads as running. */
function instanceSnapshotSync(root, key) {
  const row = readReg(root).instances[key];
  return row ? instanceSnapshot(root, key, row, row.external ? true : alive(row.pid)) : null;
}

/** Locked update of an instance row still held by `pid`; `fn` returning null deletes it. */
async function updateInstance(root, key, pid, fn) {
  let changed = false;
  await withRepoLock(root, async () => {
    const data = readReg(root);
    const cur = data.instances[key];
    if (!cur || cur.external || cur.pid !== pid) return;
    const next = fn(cur);
    if (next === cur) return;
    if (next) data.instances[key] = next;
    else delete data.instances[key];
    writeReg(root, data);
    changed = true;
  });
  if (changed) notifyStatus(root, 'instance');
}

async function forgetExternal(root, key) {
  let removed = false;
  await withRepoLock(root, async () => {
    const data = readReg(root);
    if (data.instances[key]?.external) {
      delete data.instances[key];
      writeReg(root, data);
      removed = true;
    }
  });
  if (removed) notifyStatus(root, 'instance');
}

function instanceFailure(root, key, message) {
  const tail = tailLogLines(logPathFor(root, key), 12).lines.join('\n');
  return tail ? `${message}\n${tail}` : message;
}

/** starting → ready, or failed with the log tail (and the never-ready tree stopped so it frees its ports). */
function monitorInstance(root, key, pid, { readyEntries, cwd, env, timeoutMs = LANE_READY_TIMEOUT_MS }) {
  const mk = instanceProcKey(root, key);
  readinessMonitors.get(mk)?.abort.abort();
  const abort = new AbortController();
  let cmdExitCode = null;
  const promise = (async () => {
    try {
      await waitForReady(readyEntries, {
        cwd,
        env,
        timeoutMs,
        intervalMs: 400,
        signal: abort.signal,
        getExitCode: () => cmdExitCode ?? (alive(pid) ? null : 1),
        label: resourceOf(key),
      });
    } catch (err) {
      if (abort.signal.aborted) return false;
      if (alive(pid)) await stopPidTree(pid).catch(() => {});
      const error = instanceFailure(root, key, err.message);
      await updateInstance(root, key, pid, (r) => (r.stopping ? r : { ...r, pid: null, ready: false, state: 'failed', error }));
      return false;
    }
    if (abort.signal.aborted) return false;
    await updateInstance(root, key, pid, (r) => {
      if (r.stopping) return r;
      const { error, ...rest } = r;
      return { ...rest, ready: true, state: 'ready' };
    });
    return true;
  })().catch(() => false).finally(() => { // fire-and-forget callers: never an unhandled rejection

    if (readinessMonitors.get(mk)?.abort === abort) readinessMonitors.delete(mk);
  });
  readinessMonitors.set(mk, { abort, promise, root, setCommandExit(code) { cmdExitCode = code; } });
  return promise;
}

async function startInstanceOnce(root, key, spec, timeoutMs) {
  const manifest = await loadManifest(manifestPath(root)).catch(() => null);
  const shared = Boolean(spec.shared);
  const slot = shared ? 0 : (Number(spec.slot) || 0);
  // Only this resource's own exposed names: borrowed and shared ports belong to other instances.
  const expose = manifest?.resources?.[spec.resource]?.expose ?? [];
  const own = (o) => Object.fromEntries(Object.entries(o).filter(([n]) => expose.includes(n)));
  const ports = own(resolvePorts(manifest, slot));
  const urls = own(resolveUrls(manifest, slot));
  // Shared resources run like `sharedUp`: clean env at slot 0, never the caller's lane env.
  const secrets = spec.secrets !== undefined
    ? spec.secrets
    : await resolveManifestSecrets(root, manifest);
  const env = shared
    ? buildInstanceEnv(manifest, { ownerSlot: 0, secrets }, buildCleanSharedEnv({}, manifest, secrets)).env
    : (spec.env ?? process.env);
  const cwd = canonicalPath(spec.cwd || root);
  const readyEntries = Array.isArray(spec.readyEntries) ? spec.readyEntries.filter((e) => String(e ?? '').trim()) : [];
  const row = (extra) => ({
    resource: spec.resource,
    owner: canonicalPath(spec.owner || instanceOwnerOf(key)),
    slot,
    startedAt: Date.now(),
    command: spec.command ?? '',
    ports,
    urls,
    envSig: spec.envSig ?? '',
    cwd,
    ...(readyEntries.length ? { readyEntries } : {}),
    ...(spec.stop ? { stop: spec.stop } : {}),
    ...(spec.needs && Object.keys(spec.needs).length ? { needs: spec.needs } : {}),
    ...(shared ? { shared: true } : {}),
    ...extra,
  });
  const live = (r) => Boolean(r && (r.external || alive(r.pid)));
  if (live(readReg(root).instances[key])) return;
  refuseWhenQuitting();

  // Ready probes already answer: someone else runs it. Adopt as external, spawn nothing.
  if (readyEntries.length && (await checkAllReady(readyEntries, { cwd, env })).ok) {
    let adopted = false;
    await withRepoLock(root, async () => {
      const data = readReg(root);
      if (live(data.instances[key])) return;
      data.instances[key] = row({ pid: null, ready: true, state: 'ready', startedBy: 'user', external: true });
      writeReg(root, data);
      adopted = true;
    });
    if (adopted) notifyStatus(root, 'instance');
    return;
  }

  // Spawn under the registry lock: a second caller (any process) then sees the live row.
  const mk = instanceProcKey(root, key);
  let spawned = null;
  await withRepoLock(root, async () => {
    if (live(readReg(root).instances[key])) return;
    if (!spec.command) throw new Error(`resource "${spec.resource}" has no run command`);
    await assertPortsFree(ports, { offset: Number(manifest?.ports?.offset ?? 0), isPrimary: slot === 0 });
    if (process.platform === 'win32' && !findGitBash()) throw missingGitBashError();
    const child = await spawnLogged(resetLog(root, key), spec.command, cwd, env);
    const { pid } = child;
    const tracker = { pid, stopping: false, root, key };
    instanceChildren.set(mk, tracker);
    child.on('exit', (code) => {
      if (instanceChildren.get(mk) === tracker) instanceChildren.delete(mk);
      if (tracker.stopping) return;
      const exit = code ?? 1;
      const mon = readinessMonitors.get(mk);
      if (mon) { mon.setCommandExit(exit); return; }
      const error = instanceFailure(root, key, `${spec.resource} exited with code ${exit}`);
      updateInstance(root, key, pid, (r) => {
        if (r.stopping) return r;
        return exit === 0 ? null : { ...r, pid: null, ready: false, state: 'failed', error };
      }).catch(() => {});
    });
    child.on('error', () => { if (instanceChildren.get(mk) === tracker) instanceChildren.delete(mk); });
    child.unref();
    try {
      const data = readReg(root);
      data.instances[key] = row({
        pid,
        ready: !readyEntries.length,
        state: readyEntries.length ? 'starting' : 'ready',
        startedBy: spec.startedBy === 'user' ? 'user' : 'plenum',
      });
      writeReg(root, data);
      writeLogMeta(root, key, { pid, startedAt: data.instances[key].startedAt, command: spec.command });
    } catch (err) {
      // No row records it: stop it rather than leave an orphan holding the ports.
      tracker.stopping = true;
      await stopPidTree(pid).catch(() => {});
      throw err;
    }
    spawned = pid;
  });
  if (spawned == null) return null;
  notifyStatus(root, 'instance');
  if (readyEntries.length) monitorInstance(root, key, spawned, { readyEntries, cwd, env, timeoutMs }); // never rejects
  return spawned;
}

/**
 * Start (or adopt) one resource instance. `spec`: `{ key, resource, owner, cwd, slot, command,
 * readyEntries, stop?, env, envSig, startedBy, shared }` with templates already rendered.
 * Idempotent and single-flight per key across processes. `wait` awaits ready/failed (or `signal`).
 * `onSpawn(pid)` runs only when this call spawned the process.
 * Returns `instanceStatus` (state `failed` is returned, not thrown; PORT_IN_USE throws).
 */
export async function startInstance(top, spec, { wait = false, timeoutMs = LANE_READY_TIMEOUT_MS, signal = null, onSpawn = null } = {}) {
  const root = absRoot(top);
  const key = normInstanceKey(String(spec.key || instanceKey(spec.owner, spec.resource)));
  const mk = instanceProcKey(root, key);
  while (startingInstances.has(mk)) await startingInstances.get(mk).catch(() => {});
  const flight = startInstanceOnce(root, key, spec, timeoutMs);
  startingInstances.set(mk, flight);
  try {
    const pid = await flight;
    if (pid != null) onSpawn?.(pid); // only when THIS call spawned it
  } finally {
    if (startingInstances.get(mk) === flight) startingInstances.delete(mk);
  }
  if (wait) await waitInstance(root, key, signal);
  return instanceStatus(root, key);
}

/** Wait until instance `key` is ready or failed (any process may be starting it); `signal` wakes early. */
async function waitInstance(root, key, signal = null) {
  if (signal?.aborted) return;
  await instanceStatus(root, key); // adopts the monitor of a row another process is starting
  const mon = readinessMonitors.get(instanceProcKey(root, key))?.promise;
  // `signal` wakes this caller at once; the shared monitor keeps running for other callers.
  if (mon && signal) {
    let onAbort;
    await Promise.race([mon, new Promise((r) => { onAbort = r; signal.addEventListener('abort', r, { once: true }); })]);
    signal.removeEventListener('abort', onAbort);
  } else if (mon) await mon;
}

/**
 * `snapshot()` shape plus `key`, `resource`, `owner`, `startedBy`, `external`, `ports`, `envSig`.
 * External rows are re-probed; one whose probes no longer answer is dropped (returns null).
 */
export async function instanceStatus(top, key) {
  const root = absRoot(top);
  const k = normInstanceKey(String(key));
  const row = readReg(root).instances[k];
  if (!row) return null;
  if (row.external) {
    const entries = row.readyEntries ?? [];
    if (entries.length && (await checkAllReady(entries, { cwd: row.cwd || root, env: process.env })).ok) {
      return instanceSnapshot(root, k, row, true);
    }
    await forgetExternal(root, k);
    return null;
  }
  const running = alive(row.pid);
  if (running && row.state === 'starting' && row.readyEntries?.length && !readinessMonitors.has(instanceProcKey(root, k))) {
    // Started by a process that has since exited. ponytail: probes get process.env, not the instance env.
    monitorInstance(root, k, row.pid, { readyEntries: row.readyEntries, cwd: row.cwd || root, env: process.env });
  }
  return instanceSnapshot(root, k, row, running);
}

/** Stop an instance tree, drop its row, then run its `stop` command. No startedBy check (callers decide). */
async function killInstance(root, key, row) {
  const token = crypto.randomUUID();
  let claimedRow = null;
  await withRepoLock(root, async () => {
    const data = readReg(root);
    const cur = data.instances[key];
    if (!cur || cur.external) return;
    if (row?.pid != null && cur.pid !== row.pid) return;
    if (cur.stopping && (!cur.stopping.by || alive(cur.stopping.by))) return;
    data.instances[key] = { ...cur, stopping: { token, by: process.pid } };
    writeReg(root, data);
    claimedRow = data.instances[key];
  });
  if (!claimedRow) {
    return row ? { ...instanceSnapshot(root, key, { ...row, pid: null, state: 'stopped' }, false), removed: false } : null;
  }

  const mk = instanceProcKey(root, key);
  readinessMonitors.get(mk)?.abort.abort();
  const tracker = instanceChildren.get(mk);
  if (tracker?.pid === claimedRow.pid) tracker.stopping = true; // never a newer process of the same key
  if (claimedRow.pid) await stopPidTree(claimedRow.pid);
  let removed = false;
  await withRepoLock(root, async () => {
    const data = readReg(root);
    const cur = data.instances[key];
    if (cur && !cur.external && cur.stopping?.token === token && (cur.pid === claimedRow.pid || !alive(cur.pid))) {
      delete data.instances[key];
      writeReg(root, data);
      removed = true;
    }
  });
  notifyStatus(root, 'instance');
  let stopError;
  // Only the caller that removed the row runs `stop` (two concurrent stops run it once).
  if (claimedRow.stop && removed) {
    // The env the instance ran with (its slot and bindings), on a clean base.
    const manifest = await loadManifest(manifestPath(root)).catch(() => null);
    const secrets = await readAvailableSecrets(root, manifest);
    const env = buildInstanceEnv(manifest, { ownerSlot: claimedRow.slot ?? 0, bindings: claimedRow.needs, secrets }, buildCleanSharedEnv({}, manifest, secrets)).env;
    // The row is gone already: a failing `stop` is reported, not thrown.
    try {
      await runOnce(claimedRow.stop, claimedRow.cwd || root, env, `${claimedRow.resource}.stop`);
    } catch (err) {
      stopError = err.message || String(err);
    }
  }
  const snap = instanceSnapshot(root, key, { ...claimedRow, pid: null, state: 'stopped' }, false);
  return { ...snap, removed, ...(stopError ? { stopError } : {}) };
}

/**
 * Stop a Plenum-started instance. `startedBy: 'user'` → `{ refused: 'user-started' }` unless
 * `user: true` (the user asked for it); an external (adopted) instance is only forgotten →
 * `{ removed: true, external: true }`.
 */
export async function stopInstance(top, key, { user = false } = {}) {
  const root = absRoot(top);
  const k = normInstanceKey(String(key));
  let row = null;
  let outcome = null;
  await withRepoLock(root, async () => {
    const data = readReg(root);
    const cur = data.instances[k];
    if (!cur) { outcome = null; return; }
    if (cur.external) {
      delete data.instances[k];
      writeReg(root, data);
      outcome = { removed: true, external: true };
      return;
    }
    if (cur.startedBy === 'user' && !user) { outcome = { refused: 'user-started' }; return; }
    row = cur;
  });
  if (outcome?.external) {
    notifyStatus(root, 'instance');
    return outcome;
  }
  if (!row) return outcome;
  return killInstance(root, k, row);
}

/**
 * Run the lane's `test` command to completion. Does not touch the long-lived procs map.
 */
export async function test(root, laneOrPath, { timeoutMs = TEST_TIMEOUT_MS } = {}) {
  const { top, cwd, manifest, ctx, env, secrets } = await prepareLane(root, laneOrPath, { checkPrepared: true });
  const key = procKey(top, cwd);
  if (inflightTests.has(key)) throw new Error('test already in progress for this lane');

  if (!manifest?.test) throw new Error('lane.yaml has no test command');
  const fingerprintAfter = async () => {
    const [head, raw] = await Promise.all([
      git(['rev-parse', 'HEAD'], cwd).then((s) => s.trim()).catch(() => ''),
      git(['status', '--porcelain', '-uno'], cwd),
    ]);
    return trackedFingerprint(cwd, head, parseDirty(raw));
  };
  const run = withTestRecord(cwd, async () => {
    const result = await runCaptured(renderTemplate(String(manifest.test), ctx), cwd, env, timeoutMs, makeRedactor(secrets));
    lastTests.set(key, result);
    return result;
  }, fingerprintAfter);

  inflightTests.set(key, run);
  try {
    return await run;
  } finally {
    if (inflightTests.get(key) === run) inflightTests.delete(key);
  }
}

/**
 * Run a one-off shell `command` in the lane folder with the lane env and injected secrets.
 * Output comes back with secret values as `[secret:NAME]`. Never records a test result.
 */
export async function exec(root, laneOrPath, command, { timeoutMs = TEST_TIMEOUT_MS } = {}) {
  const cmd = String(command ?? '').trim();
  if (!cmd) throw new Error('command required');
  const { cwd, env, secrets } = await prepareLane(root, laneOrPath, { checkPrepared: true });
  return runCaptured(cmd, cwd, env, Math.min(timeoutMs, TEST_TIMEOUT_MS), makeRedactor(secrets));
}

/** Spawn `command` to completion; keep the last TEST_LOG_LINES lines, redacted whole (never per chunk). */
async function runCaptured(command, cwd, env, timeoutMs, redact) {
  const child = spawnShellAsync(command, {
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
  // Whole lines only: a value split across two chunks must still meet the redactor in one piece.
  const partial = { out: '', err: '' };
  const feed = (k) => (d) => {
    partial[k] += d;
    const nl = partial[k].lastIndexOf('\n');
    if (nl >= 0) {
      pushLog(log, redact(partial[k].slice(0, nl)), TEST_LOG_LINES);
      partial[k] = partial[k].slice(nl + 1);
    } else if (partial[k].length > 65536) {
      // Very long line: redact all of it, but emit only up to 4 KB before the end and keep the rest,
      // so a value under 4 KB that straddles the cut is still whole next time.
      const cut = partial[k].length - 4096;
      const hidden = redact(partial[k]);
      const keep = redact(partial[k].slice(cut));
      if (hidden.endsWith(keep)) {
        pushLog(log, hidden.slice(0, hidden.length - keep.length), TEST_LOG_LINES);
        partial[k] = partial[k].slice(cut);
      }
    }
  };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', feed('out'));
  child.stderr.on('data', feed('err'));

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
    // Let the pipes drain, but don't wait on a background process that kept them open.
    child.once('exit', (exitCode) => {
      const drained = setTimeout(() => finish(exitCode), 200);
      child.once('close', () => { clearTimeout(drained); finish(exitCode); });
    });
    child.once('error', () => finish(null));
  });
  for (const k of ['out', 'err']) if (partial[k]) pushLog(log, redact(partial[k]), TEST_LOG_LINES);

  return {
    ok: !timedOut && code === 0,
    code: timedOut ? null : code,
    at: Date.now(),
    log: log.slice(),
  };
}

/**
 * App quit: force-stop every process this runtime spawned (lanes, `shared`, resource instances —
 * any `startedBy`, mirroring lanes, which never outlive the app that started them) and drop their
 * rows under the registry lock. Processes other runtimes started (CLI `up`) keep running. Adopted
 * external instances are forgotten, never stopped. `starting` rows whose process is gone (their
 * monitor is aborted here) finish as failed. Signals go out synchronously; await for the writes.
 */
export async function stopAll() {
  quitting = true;
  const touched = new Map(); // root -> { lanes: [[wt, pid]], shared: bool, instances: [[key, pid]] }
  const at = (root) => {
    if (!touched.has(root)) touched.set(root, { lanes: [], shared: false, instances: [] });
    return touched.get(root);
  };
  for (const mon of readinessMonitors.values()) {
    try { mon.abort.abort(); } catch { /* ignore */ }
    if (mon.root) at(mon.root);
  }
  readinessMonitors.clear();
  const kill = (pid) => {
    if (process.platform === 'win32') {
      if (alive(pid)) killGroup(pid, 'SIGKILL');
    } else {
      const tree = collectProcessTree(pid);
      if (tree.pids.length || tree.pgids.length) killTargets(tree, 'SIGKILL');
    }
  };
  for (const local of children.values()) {
    kill(local.pid);
    if (local.laneIndex === 'shared') at(local.root).shared = true;
    else if (local.worktreePath) at(local.root).lanes.push([local.worktreePath, local.pid]);
  }
  children.clear();
  for (const t of instanceChildren.values()) {
    t.stopping = true;
    kill(t.pid);
    at(t.root).instances.push([t.key, t.pid]);
  }
  instanceChildren.clear();

  await Promise.all([...touched].map(([root, mine]) => withRepoLock(root, async () => {
    const data = readReg(root);
    if (mine.shared) data.shared = null;
    for (const [wt, pid] of mine.lanes) if (data.lanes[wt]?.pid === pid) delete data.lanes[wt];
    for (const [key, pid] of mine.instances) {
      if (data.instances[key]?.pid === pid) delete data.instances[key];
    }
    // Starts this runtime was running end with it; a lane stays active while any own row is live.
    for (const [p, v] of Object.entries(data.active)) if (isPlainObject(v) && v.starting === process.pid) delete data.active[p];
    for (const [key, row] of Object.entries(data.instances)) {
      if (row.external) delete data.instances[key];
      else if (row.state === 'starting' && !alive(row.pid)) {
        data.instances[key] = { ...row, pid: null, ready: false, state: 'failed', error: 'Stopped before it became ready (Plenum quit).' };
      }
    }
    pruneStaleActive(data);
    writeReg(root, data);
  }).catch(() => { /* best effort at quit */ })));
}

// ---- Idle cleanup & hints: auto-stop idle Plenum-started instances, hint on user/Protected ones. ----

const MAX_NOTICES = 20;
function envMs(name, fallback) {
  const raw = process.env[name];
  if (raw == null || String(raw).trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}
export const idleGraceMs = () => envMs('PLENUM_IDLE_GRACE_MS', 10 * 60 * 1000);
export const longRunningMs = () => envMs('PLENUM_LONG_RUNNING_MS', 8 * 60 * 60 * 1000);

function formatDuration(ms) {
  const sec = Math.max(1, Math.round(Math.max(0, ms) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.round(min / 60);
  return `${hr}h`;
}

/** Live instance keys transitively pinned by live user-started or external instances' `needs`. */
function pinnedByNonAutoStop(data) {
  const pinned = new Set();
  const queue = Object.entries(data.instances || {})
    .filter(([, r]) => (r.external || alive(r.pid)) && (r.external || r.startedBy === 'user'))
    .flatMap(([, r]) => Object.values(r.needs || {}).map((n) => n?.key).filter(Boolean));
  while (queue.length) {
    const dep = queue.pop();
    if (pinned.has(dep)) continue;
    pinned.add(dep);
    const row = data.instances[dep];
    if (row && (row.external || alive(row.pid))) {
      for (const n of Object.values(row.needs || {})) {
        if (n?.key) queue.push(n.key);
      }
    }
  }
  return pinned;
}

/** Update `idleSince` on live instances: clear when depended on, stamp `now` when newly idle. */
function applyIdleTimestamps(top, manifest, data, now = Date.now()) {
  if (!usesResources(manifest) || !Object.keys(data.instances || {}).length) return false;
  const desired = planFrom(top, manifest, data);
  const pinned = pinnedByNonAutoStop(data);
  let changed = false;
  for (const [k, row] of Object.entries(data.instances)) {
    if (!(row.external || alive(row.pid))) continue;
    const hasDep = dependentsOf(desired, k).length > 0 || pinned.has(k);
    if (hasDep) {
      if (row.idleSince != null) {
        delete row.idleSince;
        changed = true;
      }
    } else if (row.idleSince == null) {
      row.idleSince = now;
      changed = true;
    }
  }
  return changed;
}

async function syncIdleTimestamps(top, manifest = null) {
  const m = manifest ?? loadManifestSync(top);
  if (!usesResources(m)) return;
  if (!Object.keys(readReg(top).instances).length) return;
  await withRepoLock(top, async () => {
    const data = readReg(top);
    if (applyIdleTimestamps(top, m, data)) writeReg(top, data);
  });
}

function autoStopMessage(top, key, row, idleMs) {
  const resource = row.resource ?? resourceOf(key);
  const owner = row.owner ?? instanceOwnerOf(key);
  const dur = formatDuration(idleMs);
  const again = 'It starts again when a lane needs it.';
  if (owner === baselineOwner(top)) return `Stopped the shared ${resource} after ${dur} with no lanes using it. ${again}`;
  if (row.shared) return `Stopped ${resource} after ${dur} with no lanes using it. ${again}`;
  return `Stopped ${resource} on ${path.basename(owner)} after ${dur} with no lanes using it.`;
}

/** Sort instance keys in reverse dependency order so dependents stop before their dependencies. */
function reverseDepOrder(keys, instances) {
  const set = new Set(keys);
  const visited = new Set();
  const order = [];
  const visit = (k) => {
    if (visited.has(k) || !set.has(k)) return;
    visited.add(k);
    for (const [otherKey, row] of Object.entries(instances || {})) {
      if (otherKey === k || !set.has(otherKey)) continue;
      if (Object.values(row?.needs || {}).some((n) => n?.key === k)) visit(otherKey);
    }
    order.push(k);
  };
  for (const k of [...keys].sort()) visit(k);
  return order;
}

async function tryClaimCleanup(top, id) {
  let claimed = false;
  await withRepoLock(top, async () => {
    const data = readReg(top);
    if (liveReconcile(data.reconcile)) return;
    data.reconcile = { id, startedAt: Date.now(), updatedAt: Date.now(), reason: 'cleanup', lockedBy: process.pid, steps: [] };
    writeReg(top, data);
    claimed = true;
  });
  return claimed;
}

/**
 * Auto-stop `startedBy: 'plenum'` instances (never `user` or `external`) that have had no
 * active-lane dependents for `PLENUM_IDLE_GRACE_MS`. Records notices in `registry.notices`
 * (last 20) and notifies listeners (`reason: 'cleanup'`). No-op for legacy/invalid manifests.
 */
export async function cleanupTick(root) {
  const top = absRoot(root);
  const manifest = loadManifestSync(top);
  if (!usesResources(manifest)) return { stopped: [], notices: [] };
  const initial = readReg(top);
  if (!Object.keys(initial.instances).length) return { stopped: [], notices: [] };
  if (reconcileChains.has(top) || liveReconcile(initial.reconcile)) return { stopped: [], notices: [] };

  const run = (async () => {
    if (Object.values(readReg(top).instances).some((r) => r.external)) {
      await dropGoneExternals(top);
    }

    const grace = idleGraceMs();
    const now = Date.now();
    let candidateKeys = [];
    await withRepoLock(top, async () => {
      const data = readReg(top);
      if (liveReconcile(data.reconcile)) return;
      const beforeInst = JSON.stringify(data.instances);
      const beforeActive = JSON.stringify(data.active);
      pruneDeadRegistryEntries(data);
      applyIdleTimestamps(top, manifest, data, now);
      if (JSON.stringify(data.instances) !== beforeInst || JSON.stringify(data.active) !== beforeActive) {
        writeReg(top, data);
      }
      const desired = planFrom(top, manifest, data);
      const pinned = pinnedByNonAutoStop(data);
      const eligible = [];
      for (const [k, row] of Object.entries(data.instances)) {
        if (row.external || row.startedBy !== 'plenum' || !alive(row.pid)) continue;
        if (dependentsOf(desired, k).length > 0 || pinned.has(k)) continue;
        if (row.idleSince == null || now - row.idleSince < grace) continue;
        eligible.push(k);
      }
      candidateKeys = reverseDepOrder(eligible, data.instances);
    });
    if (!candidateKeys.length) return { stopped: [], notices: [] };

    const id = crypto.randomUUID();
    if (!(await tryClaimCleanup(top, id))) return { stopped: [], notices: [] };
    const beat = setInterval(() => { saveReconcile(top, id, 'beat').catch(() => {}); }, reconcileHeartbeatMs());
    beat.unref?.();

    const stopped = [];
    const newNotices = [];
    try {
      for (const k of candidateKeys) {
        let okToStop = false;
        let snapshotRow = null;
        await withRepoLock(top, async () => {
          const data = readReg(top);
          if (data.reconcile?.id !== id) return;
          const row = data.instances[k];
          if (!row || row.external || row.startedBy !== 'plenum' || !alive(row.pid)) return;
          const desired = planFrom(top, manifest, data);
          if (dependentsOf(desired, k).length > 0) return;
          if (row.idleSince == null || Date.now() - row.idleSince < grace) return;
          const stillNeeded = Object.entries(data.instances).some(([ok, orow]) => (
            ok !== k && (orow.external || alive(orow.pid))
            && Object.values(orow.needs || {}).some((n) => n?.key === k)
          ));
          if (stillNeeded) return;
          okToStop = true;
          snapshotRow = row;
        });
        if (!okToStop) continue;
        const res = await stopInstance(top, k);
        if (res?.removed) {
          stopped.push(k);
          const idleMs = Math.max(grace, Date.now() - (snapshotRow.idleSince ?? Date.now()));
          newNotices.push({
            id: crypto.randomUUID(),
            at: Date.now(),
            kind: 'auto-stop',
            key: k,
            resource: snapshotRow.resource ?? resourceOf(k),
            owner: snapshotRow.owner ?? instanceOwnerOf(k),
            message: autoStopMessage(top, k, snapshotRow, idleMs),
          });
        }
      }

      if (newNotices.length) {
        await withRepoLock(top, async () => {
          const data = readReg(top);
          data.notices = [...(data.notices || []), ...newNotices].slice(-MAX_NOTICES);
          writeReg(top, data);
        });
        notifyStatus(top, 'cleanup');
      }
      return { stopped, notices: newNotices };
    } finally {
      clearInterval(beat);
      await saveReconcile(top, id, null).catch(() => {});
    }
  })();

  reconcileChains.set(top, run);
  try {
    return await run;
  } finally {
    if (reconcileChains.get(top) === run) reconcileChains.delete(top);
  }
}

/** Recorded auto-stop notices (last 20, oldest to newest). */
export function getResourceNotices(root) {
  return readReg(absRoot(root)).notices.slice();
}

function hintOwnerLabel(top, owner) {
  if (owner === top) return 'Protected';
  if (owner === baselineOwner(top)) return 'shared';
  return path.basename(owner);
}

/**
 * Cleanup hints for `startedBy: 'user'` / Protected / external instances running longer than
 * `PLENUM_LONG_RUNNING_MS` or with no active dependents for `PLENUM_IDLE_GRACE_MS`.
 * Hints disappear when a dependent appears.
 */
export function getResourceHints(root) {
  const top = absRoot(root);
  const manifest = loadManifestSync(top);
  if (!usesResources(manifest)) return [];
  const data = readReg(top);
  const entries = Object.entries(data.instances || {});
  if (!entries.length) return [];

  const desired = planFrom(top, manifest, data);
  const now = Date.now();
  const grace = idleGraceMs();
  const longMs = longRunningMs();
  const hints = [];

  for (const [k, row] of entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const live = row.external || alive(row.pid);
    if (!live) continue;
    if (!row.external && row.startedBy !== 'user') continue;

    const owner = row.owner ?? instanceOwnerOf(k);
    const resource = row.resource ?? resourceOf(k);
    const deps = dependentsOf(desired, k);
    const otherDeps = deps.filter((l) => l !== owner);
    const startedAt = row.startedAt ?? now;
    const idleSince = row.idleSince ?? startedAt;
    const where = hintOwnerLabel(top, owner);

    if (deps.length === 0) {
      if (now - idleSince >= grace) {
        const dur = formatDuration(now - idleSince);
        const message = owner === baselineOwner(top)
          ? `Shared ${resource} has been idle for ${dur} (no active lanes use it)`
          : `${where}'s ${resource} has been idle for ${dur} (no active lanes use it)`;
        hints.push({
          key: k,
          kind: 'idle',
          resource,
          owner,
          startedBy: row.startedBy ?? 'user',
          external: Boolean(row.external),
          message,
          since: idleSince,
        });
      } else if (now - startedAt >= longMs) {
        const dur = formatDuration(now - startedAt);
        const message = owner === baselineOwner(top)
          ? `Shared ${resource} has been running for ${dur}`
          : `${where}'s ${resource} has been running for ${dur}`;
        hints.push({
          key: k,
          kind: 'long-running',
          resource,
          owner,
          startedBy: row.startedBy ?? 'user',
          external: Boolean(row.external),
          message,
          since: startedAt,
        });
      }
      continue;
    }

    if (otherDeps.length === 0 && now - startedAt >= longMs) {
      const dur = formatDuration(now - startedAt);
      const message = owner === top
        ? `Protected's ${resource} has been running for ${dur} with no other lanes using it`
        : `${where}'s ${resource} has been running for ${dur}`;
      hints.push({
        key: k,
        kind: 'long-running',
        resource,
        owner,
        startedBy: row.startedBy ?? 'user',
        external: Boolean(row.external),
        message,
        since: startedAt,
      });
    }
  }
  return hints;
}

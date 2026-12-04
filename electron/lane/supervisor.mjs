import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listWorktrees, resolvePortSlot } from '../git/board.mjs';
import { loadManifest, resolvePorts, renderTemplate } from './manifest.mjs';
import { driftError, listPendingMigrations, usesSharedData } from './drift.mjs';
import { manifestPath, runDir } from '../paths.mjs';
import { findGitBash, missingGitBashError, spawnShellAsync } from './shell.mjs';

const LOG_TEE = fileURLToPath(new URL('./log-tee.mjs', import.meta.url));

const LOG_LINES = 200;
const DISPLAY_LOG_LINES = 500;
const LOG_TAIL_BYTES = 512 * 1024;
const TEST_LOG_LINES = 50;
const TEST_TIMEOUT_MS = 10 * 60 * 1000;
const RUN_DIR = runDir();

/** In-process child handles (run logs live on disk — survive CLI exit). */
/** @type {Map<string, { child: import('node:child_process').ChildProcess, logs: { stdout: string[], stderr: string[] }, pid: number, root: string, laneIndex: number, command?: string }>} */
const children = new Map();
/** @type {Map<string, { ok: boolean, code: number|null, at: number, log: string[] }>} */
const lastTests = new Map();
/** @type {Map<string, Promise<{ ok: boolean, code: number|null, at: number, log: string[] }>>} */
const inflightTests = new Map();

function absRoot(root) {
  let abs = path.resolve(root);
  try { abs = fs.realpathSync(abs); } catch { /* keep resolved */ }
  return abs;
}

function procKey(root, laneIndex) {
  return `${absRoot(root)}#${laneIndex}`;
}

function rootHash(root) {
  return crypto.createHash('sha256').update(absRoot(root)).digest('hex').slice(0, 16);
}

/** Shared pid registry path for a repo root (CLI + Electron). */
export function registryPathFor(root) {
  return path.join(RUN_DIR, `${rootHash(root)}.json`);
}

/** Per-lane run log path (stdout+stderr merged; survives CLI exit via inherited FD). */
export function logPathFor(root, laneIndex) {
  return path.join(RUN_DIR, `${rootHash(root)}-${Number(laneIndex)}.log`);
}

function logMetaPath(root, laneIndex) {
  return path.join(RUN_DIR, `${rootHash(root)}-${Number(laneIndex)}.meta.json`);
}

function writeLogMeta(root, laneIndex, meta) {
  fs.mkdirSync(RUN_DIR, { recursive: true });
  fs.writeFileSync(logMetaPath(root, laneIndex), JSON.stringify(meta));
}

function readLogMeta(root, laneIndex) {
  try {
    const raw = JSON.parse(fs.readFileSync(logMetaPath(root, laneIndex), 'utf8'));
    if (raw && typeof raw === 'object') return raw;
  } catch { /* missing */ }
  return null;
}

/**
 * Tail last N lines from a log file without loading the whole file.
 * @param {string} file
 * @param {number} maxLines
 */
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

function readReg(root) {
  try {
    const data = JSON.parse(fs.readFileSync(registryPathFor(root), 'utf8'));
    if (data && data.lanes && typeof data.lanes === 'object') return data;
  } catch { /* missing / corrupt */ }
  return { root: absRoot(root), lanes: {} };
}

function writeReg(root, data) {
  // ponytail: rename for atomicity; flock if concurrent writers collide
  fs.mkdirSync(RUN_DIR, { recursive: true });
  const file = registryPathFor(root);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ root: absRoot(root), lanes: data.lanes }, null, 0));
  fs.renameSync(tmp, file);
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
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
  const isRunning = running ?? alive(stored.pid);
  return {
    root: stored.root,
    laneIndex: stored.laneIndex,
    pid: stored.pid,
    startedAt: stored.startedAt,
    urls: stored.urls ?? {},
    command: stored.command || local?.command || '',
    running: isRunning,
    // Run output lives in logPathFor; keep empty rings so board payloads stay light.
    logs: {
      stdout: local?.logs?.stdout?.slice() ?? [],
      stderr: local?.logs?.stderr?.slice() ?? [],
    },
  };
}

function getStored(root, laneIndex) {
  const data = readReg(root);
  const raw = data.lanes[String(laneIndex)];
  if (!raw?.pid) return { data, stored: null };
  return {
    data,
    stored: {
      root: data.root ?? absRoot(root),
      laneIndex: Number(laneIndex),
      pid: raw.pid,
      startedAt: raw.startedAt,
      urls: raw.urls ?? {},
      command: raw.command ?? '',
      hup: !!raw.hup,
    },
  };
}

function setStored(root, laneIndex, entry) {
  const data = readReg(root);
  data.lanes[String(laneIndex)] = {
    pid: entry.pid,
    startedAt: entry.startedAt,
    urls: entry.urls ?? {},
    command: entry.command ?? '',
    ...(entry.hup ? { hup: true } : {}),
  };
  writeReg(root, data);
}

function clearStored(root, laneIndex, pid = null) {
  const data = readReg(root);
  if (!(String(laneIndex) in data.lanes)) return;
  // A session that ended must not unregister a newer one started on the same lane.
  if (pid != null && data.lanes[String(laneIndex)]?.pid !== pid) return;
  delete data.lanes[String(laneIndex)];
  writeReg(root, data);
}

/** Process lookup for board / IPC / CLI. File registry is source of truth. */
export function getProc(root, laneIndex) {
  const key = procKey(root, laneIndex);
  const { data, stored } = getStored(root, laneIndex);
  if (!stored) {
    children.delete(key);
    return null;
  }
  const local = children.get(key);
  if (!alive(stored.pid)) {
    delete data.lanes[String(laneIndex)];
    writeReg(root, data);
    children.delete(key);
    return snapshot(stored, local, { running: false });
  }
  return snapshot(stored, local, { running: true });
}

/** Last one-shot test result for board / IPC. */
export function getLastTest(root, laneIndex) {
  return lastTests.get(procKey(root, laneIndex)) ?? null;
}

/**
 * Read the durable run log for a lane (file-backed; works after CLI `up` exits).
 * @param {string} root
 * @param {number} laneIndex
 * @param {{ maxLines?: number }} [opts]
 */
export function readLogs(root, laneIndex, { maxLines = DISPLAY_LOG_LINES } = {}) {
  const top = absRoot(root);
  const file = logPathFor(top, laneIndex);
  const { lines, truncated } = tailLogLines(file, maxLines);
  const proc = getProc(top, laneIndex);
  const meta = readLogMeta(top, laneIndex);
  return {
    running: proc?.running ?? false,
    pid: proc?.pid ?? meta?.pid ?? null,
    startedAt: proc?.startedAt ?? meta?.startedAt ?? null,
    command: proc?.command || meta?.command || '',
    lines,
    truncated,
  };
}

/**
 * Truncate the durable log in place (running child keeps writing to the same inode).
 * Meta (command / pid) is kept.
 * @param {string} root
 * @param {number} laneIndex
 */
export function clearLogs(root, laneIndex) {
  const top = absRoot(root);
  const file = logPathFor(top, laneIndex);
  fs.mkdirSync(RUN_DIR, { recursive: true });
  try {
    if (fs.existsSync(file)) fs.truncateSync(file, 0);
    else fs.writeFileSync(file, '');
  } catch (err) {
    throw new Error(`Couldn’t clear log: ${err.message || err}`);
  }
  return readLogs(top, laneIndex);
}

async function prepareLane(root, laneIndex, { includeIndex = null } = {}) {
  const { top, trees, paths } = await resolveLanes(root);
  const cwd = paths[laneIndex];
  if (!cwd) throw new Error(`lane ${laneIndex} not found`);

  const manifest = await loadManifest(manifestPath(paths[0]));
  const portSlot = resolvePortSlot(trees, manifest, laneIndex, { includeIndex });
  const ports = resolvePorts(manifest ?? { ports: { offset: 0, expose: {} } }, portSlot);
  const offset = (manifest?.ports?.offset ?? 0) * portSlot;
  const urls = Object.fromEntries(
    Object.entries(ports).map(([name, port]) => [name, `http://127.0.0.1:${port}`]),
  );
  const ctx = { offset, lane: portSlot, slot: portSlot, port: ports, ports };
  const env = {
    ...process.env,
    PLENUM_LANE: String(portSlot),
    PLENUM_OFFSET: String(offset),
  };
  for (const [k, v] of Object.entries(manifest?.env?.set ?? {})) {
    env[k] = renderTemplate(String(v), ctx);
  }
  return { top, cwd, manifest, ports, portSlot, offset, urls, ctx, env };
}

async function resolveLanes(root) {
  const { trees } = await listWorktrees(root);
  if (!trees.length) throw new Error(`${path.resolve(root)} is not a git repository.`);
  return { top: path.resolve(trees[0].path), trees, paths: trees.map((t) => t.path) };
}

function shQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

/** True when any other lane for this repo currently has a live registered process. */
export function hasOtherRunningLane(top, laneIndex) {
  const data = readReg(top);
  for (const [idx, entry] of Object.entries(data.lanes || {})) {
    if (Number(idx) === Number(laneIndex)) continue;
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
  // Linux shells (detached + shell:true) can leave child node processes alive if we
  // only signal the shell. Walk children first, then the process group, then the pid.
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
  // Interactive shells (app terminal sessions) ignore SIGTERM; a hangup ends them like closing a
  // terminal window. Only the session's shell gets it — CLI runners and their children keep plain SIGTERM.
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
 * Start the lane's `run` command. Idempotent if already running.
 * Throws Error with `code: 'DRIFT'` and `pending` when shared migrations are unapplied.
 * @param {string} root
 * @param {number} laneIndex
 * @param {{ force?: boolean }} [opts]  `force: true` skips the drift gate ("start anyway")
 */
/**
 * Everything before spawning a lane's run command: drift check, snapshots, rendered command.
 * Returns `{ existing }` instead when the lane is already running.
 */
export async function prepareUp(root, laneIndex, { force = false } = {}) {
  const prep = await prepareLane(root, laneIndex);
  const { top, cwd, manifest, ctx, env } = prep;
  const existing = getProc(top, laneIndex);
  if (existing?.running) return { existing };
  if (!manifest?.run) throw new Error('lane.yaml has no run command');

  if (!force && manifest.data?.migrations && usesSharedData(manifest)) {
    const pending = await listPendingMigrations({
      laneRoot: cwd,
      markerRoot: top,
      manifest,
    });
    if (pending.length) throw driftError(pending);
  }

  await runSnapshots(manifest, cwd, ctx, env);

  // Windows lane recipes assume a POSIX shell — require Git Bash up front.
  if (process.platform === 'win32' && !findGitBash()) throw missingGitBashError();

  const runCmd = renderTemplate(String(manifest.run), ctx);
  let command = runCmd;
  let displayCommand = runCmd;
  const sharedRaw = typeof manifest.shared === 'string' ? manifest.shared.trim() : '';
  if (sharedRaw && !hasOtherRunningLane(top, laneIndex)) {
    const sharedPorts = resolvePorts(manifest, 0);
    const sharedCtx = { offset: 0, lane: 0, slot: 0, port: sharedPorts, ports: sharedPorts };
    const sharedCmd = renderTemplate(sharedRaw, sharedCtx);
    command = `cd ${shQuote(top)} && ( ${sharedCmd}\n ) && cd ${shQuote(cwd)} && ( ${runCmd}\n )`;
    displayCommand = `${sharedCmd} → ${runCmd}`;
  }

  return { ...prep, command, displayCommand };
}

/** Fresh (truncated) run log for a new session. */
export function resetLog(top, laneIndex) {
  fs.mkdirSync(RUN_DIR, { recursive: true });
  const logFile = logPathFor(top, laneIndex);
  fs.writeFileSync(logFile, '');
  return logFile;
}

/**
 * Record a spawned run session in the shared pid registry (CLI, MCP and the app all read it).
 * `child` is optional: PTY sessions pass none, so `down` falls back to polling the pid.
 */
export function register(top, laneIndex, { pid, command, urls, child = null, hup = false }) {
  const key = procKey(top, laneIndex);
  const startedAt = Date.now();
  const local = {
    child,
    logs: { stdout: [], stderr: [] },
    pid,
    root: top,
    laneIndex,
    command,
  };
  children.set(key, local);
  setStored(top, laneIndex, { pid, startedAt, urls, command, hup });
  writeLogMeta(top, laneIndex, { pid, startedAt, command });
  return {
    local,
    snapshot: snapshot({ root: top, laneIndex, pid, startedAt, urls, command }, local, { running: true }),
    /** Call when the session ends on its own. */
    exited() {
      if (children.get(key) === local) children.delete(key);
      clearStored(top, laneIndex, pid);
    },
  };
}

export async function up(root, laneIndex, opts = {}) {
  const prep = await prepareUp(root, laneIndex, opts);
  if (prep.existing) return prep.existing;
  const { top, cwd, urls, env, command, displayCommand } = prep;

  // Durable timestamped log via log-tee (survives CLI `up` exit). Truncate only on new spawn.
  const logFile = resetLog(top, laneIndex);
  // In the app, execPath is Plenum itself: without RUN_AS_NODE it boots a second Plenum instead of log-tee.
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

  const reg = register(top, laneIndex, { pid: child.pid, command: displayCommand || command, urls, child });
  child.on('error', reg.exited);
  child.on('exit', reg.exited);
  // CLI must exit after up; unref so the child does not pin the event loop.
  child.unref();
  return reg.snapshot;
}

/**
 * Stop a running lane: SIGTERM, then SIGKILL after 5s.
 * Works cross-process via pid in the shared registry file.
 * @param {string} root
 * @param {number} laneIndex
 */
export async function down(root, laneIndex) {
  const { top } = await resolveLanes(root);
  const key = procKey(top, laneIndex);
  const { stored } = getStored(top, laneIndex);
  if (!stored) {
    children.delete(key);
    return null;
  }

  const local = children.get(key);
  const { pid } = stored;
  const tree = collectProcessTree(pid);
  const allPids = tree.pids.length ? tree.pids : [pid];
  if (!allPids.some(alive)) {
    clearStored(top, laneIndex);
    children.delete(key);
    return snapshot(stored, local, { running: false });
  }

  if (process.platform === 'win32') {
    killGroup(pid, 'SIGTERM', { hup: stored.hup });
  } else {
    killTargets(tree, 'SIGTERM', { hupPid: stored.hup ? pid : null });
  }

  await new Promise((resolve) => {
    const done = () => resolve();
    const anyAlive = () => allPids.some(alive);
    if (!anyAlive()) {
      done();
      return;
    }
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

  clearStored(top, laneIndex);
  children.delete(key);
  return snapshot(stored, local, { running: false });
}

/**
 * Run the lane's `test` command to completion. Does not touch the long-lived procs map.
 * @param {string} root
 * @param {number} laneIndex
 * @param {{ timeoutMs?: number }} [opts]
 */
export async function test(root, laneIndex, { timeoutMs = TEST_TIMEOUT_MS } = {}) {
  const key = procKey(root, laneIndex);
  if (inflightTests.has(key)) throw new Error('test already in progress for this lane');

  const run = (async () => {
    const { top, cwd, manifest, ctx, env } = await prepareLane(root, laneIndex);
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
      // ponytail: if kill doesn't reap, don't hang forever
      const forceDone = setTimeout(() => finish(null), timeoutMs + 2000);
      child.once('exit', (exitCode) => finish(exitCode));
      child.once('error', () => finish(null));
    });

    // Timeout is always a failure — Linux shells sometimes exit 0 after SIGKILL of a detached group.
    const result = {
      ok: !timedOut && code === 0,
      code: timedOut ? null : code,
      at: Date.now(),
      log: log.slice(),
    };
    lastTests.set(procKey(top, laneIndex), result);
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
  for (const local of children.values()) {
    if (process.platform === 'win32') {
      if (alive(local.pid)) killGroup(local.pid, 'SIGKILL');
    } else {
      const tree = collectProcessTree(local.pid);
      if (tree.pids.length || tree.pgids.length) killTargets(tree, 'SIGKILL');
    }
    clearStored(local.root, local.laneIndex);
  }
  children.clear();
}

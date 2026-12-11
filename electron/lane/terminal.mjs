/**
 * App-started lanes run inside a real terminal: an interactive shell in the worktree
 * with the run command typed into it. CLI / MCP keep the detached log-tee runner.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  canonicalPath,
  collectProcessTree,
  prepareUp,
  register,
  laneNotices,
  resetLog,
  resolveTargetSync,
  startsWithResources,
  up,
  waitUntilLaneReady,
} from './supervisor.mjs';
import { findGitBash, missingGitBashError } from './shell.mjs';
import { makeRedactor, redactorFromEnv } from './redact.mjs';

const RING_BYTES = 256 * 1024;
const require = createRequire(import.meta.url);

let ptyMod;
let ptyError = null;
/** node-pty, or null when the native module can't load (callers fall back to the detached runner). */
export function loadPty() {
  if (ptyMod !== undefined) return ptyMod;
  try {
    ptyMod = require('node-pty');
  } catch (err) {
    ptyMod = null;
    ptyError = err;
  }
  return ptyMod;
}
export function ptyLoadError() {
  return ptyError;
}

/** @type {Map<string, Session>} */
const sessions = new Map();
/** @type {Map<string, Promise<object>>} in-flight starts */
const starting = new Map();
let emit = () => {};

/** `(event, payload)` sink for term.data / term.exit (main.mjs sends them to the window). */
export function setEmitter(fn) {
  emit = typeof fn === 'function' ? fn : () => {};
}

function keyFor(root, laneOrPath) {
  const canonRoot = canonicalPath(root);
  const lanePath = resolveTargetSync(canonRoot, laneOrPath);
  return { key: `${canonRoot}#${lanePath}`, root: canonRoot, lanePath };
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** Terminal output → plain text for the log file agents read (CSI, OSC, other escapes, CR overwrites). */
export function stripAnsi(text) {
  return String(text)
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b[@-Z\\-_]/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

function shQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

/** The user's login shell (what Terminal.app opens), falling back to $SHELL. */
export function systemShell() {
  if (process.platform === 'win32') return findGitBash() || 'bash.exe';
  try {
    const sh = os.userInfo().shell;
    if (sh && fs.existsSync(sh)) return sh;
  } catch { /* no passwd entry */ }
  return process.env.SHELL || '/bin/zsh';
}

/** Shells a user can pick: /etc/shells entries that exist, login shell first. */
export function listShells() {
  const def = systemShell();
  let list = [];
  if (process.platform !== 'win32') {
    try {
      list = fs.readFileSync('/etc/shells', 'utf8').split('\n')
        .map((l) => l.trim())
        .filter((l) => l.startsWith('/') && fs.existsSync(l));
    } catch { /* none listed */ }
  }
  return { default: def, shells: [...new Set([def, ...list])] };
}

function shellSpec(file) {
  // `-l` resets PATH in Git Bash and drops Node (see shell.mjs).
  if (process.platform === 'win32') return { file, args: ['-i'] };
  return { file, args: ['-l', '-i'] };
}

class Session {
  constructor({ top, lanePath, laneIndex, pty, logFile, shellName, mode = 'run', onCommandExit = null, redact = (t) => t }) {
    this.top = canonicalPath(top);
    this.lanePath = lanePath;
    this.laneIndex = laneIndex;
    this.pty = pty;
    this.shellName = shellName;
    this.mode = mode;
    this.onCommandExit = onCommandExit;
    // The run log is what agents read (lane.logs, cat), so it is redacted; the live terminal stays raw for the user.
    this.redact = redact;
    this.ring = '';
    /** Total chars ever produced; `attach` hands out an offset so replay and live chunks never overlap. */
    this.offset = 0;
    this.pending = '';
    this.flushTimer = null;
    this.quietTimer = null;
    this.giveUpTimer = null;
    this.idlePollTimer = null;
    this.lineBuf = '';
    this.logEnded = false;
    // Plain shells (mode 'shell') keep no log: the lane's run log is for run output only.
    this.log = logFile ? fs.createWriteStream(logFile, { flags: 'a' }) : null;
    this.log?.on('error', () => { /* log file gone; the terminal keeps working */ });
    this.startedAt = Date.now();
    /** Set once the user types; an untouched shell can be replaced without asking. */
    this.typed = false;
    this.exit = null;
    this.stopping = false;
    this.destroyed = false;
  }

  endLog() {
    if (this.logEnded) return;
    this.logEnded = true;
    try { this.log?.end(); } catch { /* log gone */ }
  }

  push(data) {
    this.ring += data;
    if (this.ring.length > RING_BYTES) {
      const cut = this.ring.indexOf('\n', this.ring.length - RING_BYTES);
      this.ring = this.ring.slice(cut >= 0 ? cut + 1 : this.ring.length - RING_BYTES);
    }
    this.offset += data.length;
    this.pending += data;
    if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flush(), 16);
    this.tee(data);
  }

  flush() {
    clearTimeout(this.flushTimer);
    this.flushTimer = null;
    if (!this.pending) return;
    const data = this.pending;
    this.pending = '';
    emit('term.data', {
      root: this.top,
      lanePath: this.lanePath,
      laneIndex: this.laneIndex,
      data,
      offset: this.offset,
    });
  }

  tee(data) {
    if (!this.log) return;
    this.lineBuf += data;
    let nl;
    while ((nl = this.lineBuf.indexOf('\n')) >= 0) {
      let line = this.lineBuf.slice(0, nl).replace(/\r$/, '');
      this.lineBuf = this.lineBuf.slice(nl + 1);
      line = line.slice(line.lastIndexOf('\r') + 1);
      line = stripAnsi(line);
      try { this.log.write(`${stamp()} ${this.redact(line)}\n`); } catch { /* log gone */ }
    }
  }

  /** True when the shell itself is in the foreground: the run command ended or was Ctrl-C'd. */
  get idle() {
    try {
      const fg = String(this.pty.process || '');
      return !!fg && path.basename(fg).replace(/^-/, '').replace(/\.exe$/i, '') === this.shellName;
    } catch {
      return false;
    }
  }
}

/**
 * Start a lane in a terminal. Same checks as `supervisor.up` (ports, shared, drift, snapshots).
 * @returns {Promise<object>} supervisor snapshot
 */
export async function start(root, laneOrPath, opts = {}) {
  // Resource lanes run detached instances (one log per instance), never a PTY.
  if (await startsWithResources(root)) return up(root, laneOrPath, opts);
  const pty = loadPty();
  if (!pty) throw Object.assign(new Error(`Terminal unavailable: ${ptyError?.message || 'node-pty failed to load'}`), { code: 'NO_PTY' });

  const { key, root: canonRoot, lanePath } = keyFor(root, laneOrPath);
  if (starting.has(key)) return starting.get(key);
  // Checked before prepareUp so a refusal doesn't start shared services or claim ports first.
  const open = sessions.get(key);
  if (open && !open.exit && open.mode === 'shell') assertShellFree(open);
  const run = startSession(canonRoot, laneOrPath, lanePath, key, pty, opts);
  starting.set(key, run);
  try {
    return await run;
  } finally {
    starting.delete(key);
  }
}

/** Never kill something the user is running in their shell; an idle or untouched one is fine. */
function assertShellFree(s) {
  if (s.typed && !s.idle) {
    throw Object.assign(new Error('The lane’s terminal is busy. Finish or Ctrl-C what’s running there, then Start again.'), { code: 'TERM_BUSY' });
  }
}

async function startSession(canonRoot, laneOrPath, lanePath, key, pty, opts) {
  const prep = await prepareUp(canonRoot, laneOrPath, opts);
  // The recipe gained valid resources since `start` checked: finish through the instance path.
  if (prep.resourcePath) return up(canonRoot, laneOrPath, opts);
  if (prep.existing) {
    if (opts.wait && !prep.existing.ready) {
      return waitUntilLaneReady(canonRoot, lanePath, { timeoutMs: opts.timeoutMs });
    }
    return prep.existing;
  }
  const { top, cwd, laneIndex, portSlot, urls, env, command, displayCommand, readyEntries } = prep;
  const old = sessions.get(key);
  if (old && !old.exit) {
    if (old.mode === 'shell') {
      assertShellFree(old);
      old.flush();
      old.destroyed = true;
    }
    // node-pty on Windows throws when given a signal.
    try { if (process.platform === 'win32') old.pty.kill(); else old.pty.kill('SIGHUP'); } catch { /* gone */ }
  }

  const picked = opts.shellPath && fs.existsSync(opts.shellPath) ? opts.shellPath : systemShell();
  const shell = opts.shell || shellSpec(picked);
  const logFile = resetLog(top, cwd);
  const p = pty.spawn(shell.file, shell.args, {
    name: 'xterm-256color',
    cwd,
    cols: 120,
    rows: 24,
    env: { ...env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
  });
  let reg = null;
  const session = new Session({
    top,
    lanePath: cwd,
    laneIndex,
    pty: p,
    logFile,
    shellName: path.basename(shell.file).replace(/\.exe$/i, ''),
    mode: 'run',
    onCommandExit: (code) => reg?.commandExited?.(code),
    redact: makeRedactor(prep.secrets),
  });
  carryScrollback(key, old, session);
  session.command = displayCommand || command;
  sessions.set(key, session);

  reg = register(top, cwd, {
    pid: p.pid,
    command: displayCommand || command,
    urls,
    portSlot,
    readyEntries,
    readyEnv: env,
    hup: true,
    notices: laneNotices(prep.warnings),
  });

  let typed = false;
  const type = () => {
    if (typed || session.exit || session.destroyed) return;
    typed = true;
    clearTimeout(session.quietTimer);
    clearTimeout(session.giveUpTimer);
    p.write(`cd ${shQuote(cwd)} && ${command}\r`);
    if (readyEntries?.length) {
      const typedAt = Date.now();
      session.idlePollTimer = setInterval(() => {
        if (session.exit || session.destroyed) {
          clearInterval(session.idlePollTimer);
          return;
        }
        if (Date.now() - typedAt >= 300 && session.idle) {
          clearInterval(session.idlePollTimer);
          reg?.commandExited?.(1);
        }
      }, 250);
    }
  };
  session.giveUpTimer = setTimeout(type, 4000);
  p.onData((d) => {
    if (session.destroyed) return;
    session.push(d);
    if (!typed) {
      clearTimeout(session.quietTimer);
      session.quietTimer = setTimeout(type, 150);
    }
  });
  p.onExit(({ exitCode, signal }) => {
    clearTimeout(session.quietTimer);
    clearTimeout(session.giveUpTimer);
    clearInterval(session.idlePollTimer);
    if (session.lineBuf) session.tee('\n');
    session.exit = { code: exitCode, signal: signal || null };
    session.endLog();
    reg.exited(exitCode);
    if (session.destroyed) return;
    const label = session.stopping || signal ? 'stopped' : `exited ${exitCode}`;
    session.push(`\r\n\u001b[2m[${label}]\u001b[0m\r\n`);
    session.flush();
    if (sessions.get(key) !== session) return;
    emit('term.exit', {
      root: session.top,
      lanePath: session.lanePath,
      laneIndex: session.laneIndex,
      ...session.exit,
    });
  });

  // Listeners are attached first so no output or exit is missed while the registry write waits.
  try {
    await reg.written;
  } catch (err) {
    try { p.kill('SIGHUP'); } catch { /* gone */ }
    throw err;
  }

  if (opts.wait) {
    const snap = await waitUntilLaneReady(top, cwd, { timeoutMs: opts.timeoutMs });
    return prep.warnings?.length ? { ...snap, warnings: prep.warnings } : snap;
  }
  return { ...reg.snapshot, laneIndex, ...(prep.warnings?.length ? { warnings: prep.warnings } : {}) };
}

/**
 * Run a lane's one-shot `setup` command in a live interactive terminal.
 */
export async function runSetup(root, laneIndex, { cwd, env, command, shellPath, shell: shellOpt, onReady, secretNames = [] } = {}) {
  const pty = loadPty();
  if (!pty) throw Object.assign(new Error(`Terminal unavailable: ${ptyError?.message || 'node-pty failed to load'}`), { code: 'NO_PTY' });
  if (process.platform === 'win32' && !findGitBash()) throw missingGitBashError();

  const canonRoot = canonicalPath(root);
  const laneTarget = cwd ? canonicalPath(cwd) : resolveTargetSync(canonRoot, laneIndex);
  const key = `${canonRoot}#${laneTarget}`;
  const old = sessions.get(key);
  if (old) {
    old.destroyed = true;
    clearTimeout(old.quietTimer);
    clearTimeout(old.giveUpTimer);
    clearTimeout(old.flushTimer);
    if (!old.exit) try { old.pty.kill('SIGHUP'); } catch { /* gone */ }
    old.endLog();
  }

  const picked = shellPath && fs.existsSync(shellPath) ? shellPath : systemShell();
  const shell = shellOpt || shellSpec(picked);
  const logFile = resetLog(canonRoot, laneTarget);
  const p = pty.spawn(shell.file, shell.args, {
    name: 'xterm-256color',
    cwd,
    cols: 120,
    rows: 24,
    env: { ...env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
  });
  const session = new Session({
    top: canonRoot,
    lanePath: laneTarget,
    laneIndex: Number(laneIndex),
    pty: p,
    logFile,
    shellName: path.basename(shell.file).replace(/\.exe$/i, ''),
    mode: 'setup',
    redact: redactorFromEnv(env, secretNames),
  });
  session.command = command;
  sessions.set(key, session);
  try { onReady?.({ root: canonRoot, lanePath: laneTarget, laneIndex: Number(laneIndex) }); } catch { /* ignore */ }

  return new Promise((resolve, reject) => {
    let typed = false;
    const type = () => {
      if (typed || session.exit || session.destroyed) return;
      typed = true;
      clearTimeout(session.quietTimer);
      clearTimeout(session.giveUpTimer);
      p.write(`cd ${shQuote(cwd)} && ( ${command}\n ); exit $?\r`);
    };
    session.giveUpTimer = setTimeout(type, 4000);
    p.onData((d) => {
      if (session.destroyed) return;
      session.push(d);
      if (!typed) {
        clearTimeout(session.quietTimer);
        session.quietTimer = setTimeout(type, 150);
      }
    });
    p.onExit(({ exitCode, signal }) => {
      clearTimeout(session.quietTimer);
      clearTimeout(session.giveUpTimer);
      if (session.lineBuf) session.tee('\n');
      session.exit = { code: exitCode, signal: signal || null };
      session.endLog();
      if (!session.destroyed) {
        const ok = exitCode === 0 && !signal;
        const label = ok ? 'setup finished' : (session.stopping || signal ? 'setup stopped' : `setup failed (exit ${exitCode})`);
        session.push(`\r\n\u001b[2m[${label}]\u001b[0m\r\n`);
        session.flush();
        if (sessions.get(key) === session) {
          emit('term.exit', {
            root: session.top,
            lanePath: session.lanePath,
            laneIndex: Number(laneIndex),
            ...session.exit,
            mode: 'setup',
          });
        }
      }
      if (process.platform !== 'win32') {
        try { process.kill(-p.pid, 'SIGTERM'); } catch { /* gone */ }
        const tree = collectProcessTree(p.pid);
        for (const pg of tree.pgids) {
          try { process.kill(-pg, 'SIGTERM'); } catch { /* gone */ }
        }
        for (const pid of tree.pids) {
          if (pid !== p.pid) try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
        }
      }
      if (exitCode === 0 && !signal && !session.destroyed) resolve();
      else reject(new Error(session.destroyed ? 'setup cancelled' : `setup failed (exit ${exitCode ?? signal})`));
    });
  });
}

/** Scrollback left by sessions that were stopped, so the shell that follows keeps the history on screen. */
const leftovers = new Map();

/** Seed a new session with what the previous one (or a stopped one) printed. */
function carryScrollback(key, old, next) {
  const ring = old?.ring ?? leftovers.get(key);
  leftovers.delete(key);
  // Offsets only grow, even after Clear emptied the ring, or the drawer drops the new output as already seen.
  if (old) next.offset = old.offset;
  if (!ring) return;
  next.ring = ring;
  if (!old) next.offset = ring.length;
}

/**
 * A plain interactive shell in the worktree, for any lane or worktree, running or not.
 * No run command, no log, not registered: the lane stays stopped. Start replaces it.
 * Returns `attach()` for the live session (an existing one is reused).
 */
export function openShell(root, laneOrPath, opts = {}) {
  const { key, root: canonRoot, lanePath } = keyFor(root, laneOrPath);
  const cur = sessions.get(key);
  if (cur && !cur.exit) return attach(root, laneOrPath);
  // A shell that died right away (bad shell, broken rc): don't respawn it in a loop.
  if (cur?.mode === 'shell' && cur.exit && Date.now() - cur.startedAt < 1500) return attach(root, laneOrPath);
  if (lanePath === 'shared' || lanePath.startsWith('index:') || !fs.existsSync(lanePath)) {
    throw Object.assign(new Error('No worktree folder to open a terminal in.'), { code: 'NO_WORKTREE' });
  }
  const pty = loadPty();
  if (!pty) throw Object.assign(new Error(`Terminal unavailable: ${ptyError?.message || 'node-pty failed to load'}`), { code: 'NO_PTY' });
  if (process.platform === 'win32' && !findGitBash()) throw missingGitBashError();

  const picked = opts.shellPath && fs.existsSync(opts.shellPath) ? opts.shellPath : systemShell();
  const shell = opts.shell || shellSpec(picked);
  const p = pty.spawn(shell.file, shell.args, {
    name: 'xterm-256color',
    cwd: lanePath,
    cols: 120,
    rows: 24,
    env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
  });
  const idx = Number(opts.laneIndex);
  const session = new Session({
    top: canonRoot,
    lanePath,
    laneIndex: Number.isInteger(idx) ? idx : null,
    pty: p,
    logFile: null,
    shellName: path.basename(shell.file).replace(/\.exe$/i, ''),
    mode: 'shell',
  });
  carryScrollback(key, cur, session);
  sessions.set(key, session);
  p.onData((d) => {
    if (!session.destroyed) session.push(d);
  });
  p.onExit(({ exitCode, signal }) => {
    session.exit = { code: exitCode, signal: signal || null };
    if (session.destroyed) return;
    session.push(`\r\n\u001b[2m[exited ${exitCode}]\u001b[0m\r\n`);
    session.flush();
    if (sessions.get(key) !== session) return;
    emit('term.exit', { root: session.top, lanePath, laneIndex: session.laneIndex, ...session.exit, mode: 'shell' });
  });
  return attach(root, laneOrPath);
}

function sessionFor(root, laneOrPath) {
  const { key } = keyFor(root, laneOrPath);
  return sessions.get(key) || null;
}

/** Replay buffer + whether this app owns a live terminal for the lane. */
export function attach(top, laneOrPath) {
  const { root: canonRoot, lanePath, key } = keyFor(top, laneOrPath);
  const s = sessions.get(key);
  if (!s) {
    return { owned: false, live: false, buffer: '', offset: 0, idle: false, mode: null, root: canonRoot, lanePath };
  }
  s.flush();
  return {
    owned: true,
    live: !s.exit,
    buffer: s.ring,
    offset: s.offset,
    idle: !s.exit && s.idle,
    mode: s.mode,
    root: canonRoot,
    lanePath,
  };
}

export function write(top, laneOrPath, data) {
  const s = sessionFor(top, laneOrPath);
  if (!s || s.exit || typeof data !== 'string') return false;
  s.typed = true;
  s.pty.write(String(data));
  return true;
}

export function resize(top, laneOrPath, cols, rows) {
  const s = sessionFor(top, laneOrPath);
  const c = Math.floor(Number(cols));
  const r = Math.floor(Number(rows));
  if (!s || s.exit || !(c > 1 && r > 1 && c <= 2000 && r <= 1000)) return false;
  try { s.pty.resize(c, r); } catch { /* exited between check and resize */ }
  return true;
}

/** Stop was pressed: the exit that follows is a stop, not a crash. */
export function markStopping(root, laneOrPath) {
  const s = sessionFor(root, laneOrPath);
  if (s) s.stopping = true;
}

function destroySession(key, s, { keepScrollback = false } = {}) {
  if (!s) return false;
  // An exited session already printed its own [stopped] / [exited n] line.
  if (keepScrollback) leftovers.set(key, s.exit ? s.ring : `${s.ring}\r\n\u001b[2m[stopped]\u001b[0m\r\n`);
  s.stopping = true;
  s.destroyed = true;
  clearTimeout(s.quietTimer);
  clearTimeout(s.giveUpTimer);
  clearTimeout(s.flushTimer);
  clearInterval(s.idlePollTimer);
  s.pending = '';
  if (!s.exit) {
    if (process.platform !== 'win32') {
      const tree = collectProcessTree(s.pty.pid);
      for (const pg of tree.pgids) {
        try { process.kill(-pg, 'SIGTERM'); } catch { /* gone */ }
      }
      for (const pid of tree.pids) {
        if (pid !== s.pty.pid) try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
      }
    }
    try { s.pty.kill('SIGHUP'); } catch { /* already gone */ }
  }
  s.endLog();
  sessions.delete(key);
  emit('term.exit', {
    root: s.top,
    lanePath: s.lanePath,
    laneIndex: s.laneIndex,
    code: s.exit?.code ?? null,
    signal: s.exit?.signal ?? null,
    destroyed: true,
    ...(keepScrollback ? { stopped: true } : {}),
  });
  return true;
}

/**
 * Destroy a lane's terminal session by index or canonical path.
 * `keepScrollback` (Stop): the next shell opened there starts with this output on screen.
 */
export function destroy(root, laneOrPath, opts = {}) {
  const { key } = keyFor(root, laneOrPath);
  const s = sessions.get(key);
  // Stop ends a run, never a plain shell (one may already have replaced the run that just exited).
  if (opts.keepScrollback && s?.mode === 'shell') return false;
  return destroySession(key, s, opts);
}

/** Destroy every active terminal session on app quit (by key, never stale index). */
export function destroyAll() {
  for (const [key, s] of [...sessions.entries()]) {
    destroySession(key, s);
  }
}

/** Clear the replay buffer (the log file is truncated by supervisor.clearLogs). */
export function clear(top, laneOrPath) {
  const s = sessionFor(top, laneOrPath);
  if (s) s.ring = '';
}

/** Live / idle / exit state of the app-owned terminal for a lane, or null. */
export function status(top, laneOrPath) {
  const s = sessionFor(top, laneOrPath);
  if (!s) return null;
  return {
    live: !s.exit,
    idle: !s.exit && s.idle,
    exit: s.exit,
    command: s.command,
    mode: s.mode,
    root: s.top,
    lanePath: s.lanePath,
  };
}

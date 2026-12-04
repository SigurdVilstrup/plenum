/**
 * App-started lanes run inside a real terminal: an interactive shell in the worktree
 * with the run command typed into it. CLI / MCP keep the detached log-tee runner.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { collectProcessTree, prepareUp, register, resetLog } from './supervisor.mjs';
import { findGitBash, missingGitBashError } from './shell.mjs';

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

function keyFor(root, laneIndex) {
  let abs = path.resolve(String(root));
  try { abs = fs.realpathSync(abs); } catch { /* keep resolved */ }
  return `${abs}#${Number(laneIndex)}`;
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
  constructor({ top, laneIndex, pty, logFile, shellName, mode = 'run' }) {
    this.top = top;
    this.laneIndex = laneIndex;
    this.pty = pty;
    this.shellName = shellName;
    this.mode = mode;
    this.ring = '';
    /** Total chars ever produced; `attach` hands out an offset so replay and live chunks never overlap. */
    this.offset = 0;
    this.pending = '';
    this.flushTimer = null;
    this.quietTimer = null;
    this.giveUpTimer = null;
    this.lineBuf = '';
    this.logEnded = false;
    this.log = fs.createWriteStream(logFile, { flags: 'a' });
    this.log.on('error', () => { /* log file gone; the terminal keeps working */ });
    this.exit = null;
    this.stopping = false;
    this.destroyed = false;
  }

  endLog() {
    if (this.logEnded) return;
    this.logEnded = true;
    try { this.log.end(); } catch { /* log gone */ }
  }

  push(data) {
    this.ring += data;
    if (this.ring.length > RING_BYTES) {
      // Trim on a line boundary so replay doesn't start mid-escape sequence.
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
    emit('term.data', { root: this.top, laneIndex: this.laneIndex, data, offset: this.offset });
  }

  tee(data) {
    this.lineBuf += data;
    let nl;
    while ((nl = this.lineBuf.indexOf('\n')) >= 0) {
      let line = this.lineBuf.slice(0, nl).replace(/\r$/, '');
      this.lineBuf = this.lineBuf.slice(nl + 1);
      // `\r` mid-line means the terminal redrew it; the last segment is what was on screen.
      line = line.slice(line.lastIndexOf('\r') + 1);
      line = stripAnsi(line);
      try { this.log.write(`${stamp()} ${line}\n`); } catch { /* log gone */ }
    }
  }

  /** True when the shell itself is in the foreground: the run command ended or was Ctrl-C'd. */
  get idle() {
    try {
      const fg = String(this.pty.process || '');
      return !!fg && path.basename(fg).replace(/^-/, '') === this.shellName;
    } catch {
      return false;
    }
  }
}

/**
 * Start a lane in a terminal. Same checks as `supervisor.up` (drift, snapshots, already running).
 * @returns {Promise<object>} supervisor snapshot
 */
export async function start(root, laneIndex, opts = {}) {
  const pty = loadPty();
  if (!pty) throw Object.assign(new Error(`Terminal unavailable: ${ptyError?.message || 'node-pty failed to load'}`), { code: 'NO_PTY' });

  // Keyed by the caller's root (the tab), which is what attach / write / events use.
  const key = keyFor(root, laneIndex);
  // A double click must not spawn two shells: both would pass the "already running" check.
  if (starting.has(key)) return starting.get(key);
  const run = startSession(root, laneIndex, key, pty, opts);
  starting.set(key, run);
  try {
    return await run;
  } finally {
    starting.delete(key);
  }
}

async function startSession(root, laneIndex, key, pty, opts) {
  const prep = await prepareUp(root, laneIndex, opts);
  if (prep.existing) return prep.existing;
  const { top, cwd, urls, env, command, displayCommand } = prep;
  const old = sessions.get(key);
  if (old && !old.exit) old.pty.kill('SIGHUP');

  const picked = opts.shellPath && fs.existsSync(opts.shellPath) ? opts.shellPath : systemShell();
  const shell = opts.shell || shellSpec(picked);
  const logFile = resetLog(top, laneIndex);
  const p = pty.spawn(shell.file, shell.args, {
    name: 'xterm-256color',
    cwd,
    cols: 120,
    rows: 24,
    env: { ...env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
  });
  const session = new Session({
    top: path.resolve(String(root)),
    laneIndex: Number(laneIndex),
    pty: p,
    logFile,
    shellName: path.basename(shell.file).replace(/\.exe$/i, ''),
    mode: 'run',
  });
  session.command = displayCommand || command;
  sessions.set(key, session);

  const reg = register(top, laneIndex, { pid: p.pid, command: displayCommand || command, urls, hup: true });
  // Type the command once the shell has printed its prompt (output quiet for a moment). Typing
  // earlier makes the tty echo it before the prompt and the line editor echo it again after.
  // `cd` first: rc files that change directory must not move the lane's command.
  let typed = false;
  const type = () => {
    if (typed || session.exit || session.destroyed) return;
    typed = true;
    clearTimeout(session.quietTimer);
    clearTimeout(session.giveUpTimer);
    p.write(`cd ${shQuote(cwd)} && ${command}\r`);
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
    reg.exited();
    if (session.destroyed) return;
    // A hangup from Stop makes zsh/bash exit normally, so remember who ended it.
    const label = session.stopping || signal ? 'stopped' : `exited ${exitCode}`;
    session.push(`\r\n\u001b[2m[${label}]\u001b[0m\r\n`);
    session.flush();
    // A replaced session's exit is not news: the lane's current terminal is still running.
    if (sessions.get(key) !== session) return;
    emit('term.exit', { root: session.top, laneIndex: Number(laneIndex), ...session.exit });
  });

  return reg.snapshot;
}

/**
 * Run a lane's one-shot `setup` command in a live interactive terminal so the user can watch
 * progress, follow prompts (e.g. login), and click links. Exits the shell with the command status.
 */
export async function runSetup(root, laneIndex, { cwd, env, command, shellPath, shell: shellOpt, onReady } = {}) {
  const pty = loadPty();
  if (!pty) throw Object.assign(new Error(`Terminal unavailable: ${ptyError?.message || 'node-pty failed to load'}`), { code: 'NO_PTY' });
  if (process.platform === 'win32' && !findGitBash()) throw missingGitBashError();

  let top = path.resolve(String(root));
  try { top = fs.realpathSync(top); } catch { /* keep resolved */ }
  const key = keyFor(root, laneIndex);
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
  const logFile = resetLog(top, laneIndex);
  const p = pty.spawn(shell.file, shell.args, {
    name: 'xterm-256color',
    cwd,
    cols: 120,
    rows: 24,
    env: { ...env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
  });
  const session = new Session({
    top: path.resolve(String(root)),
    laneIndex: Number(laneIndex),
    pty: p,
    logFile,
    shellName: path.basename(shell.file).replace(/\.exe$/i, ''),
    mode: 'setup',
  });
  session.command = command;
  sessions.set(key, session);
  // Notify caller after registering so `term.attach` never races ahead of `sessions.set`.
  try { onReady?.(); } catch { /* ignore listener error */ }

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
          emit('term.exit', { root: session.top, laneIndex: Number(laneIndex), ...session.exit, mode: 'setup' });
        }
      }
      // Reap any stray setup grandchildren in the PTY process group before worktree rollback removes `cwd`.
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

function sessionFor(top, laneIndex) {
  return sessions.get(keyFor(top, laneIndex)) || null;
}

/** Replay buffer + whether this app owns a live terminal for the lane. */
export function attach(top, laneIndex) {
  const s = sessionFor(top, laneIndex);
  if (!s) return { owned: false, live: false, buffer: '', offset: 0, idle: false, mode: null };
  s.flush();
  return { owned: true, live: !s.exit, buffer: s.ring, offset: s.offset, idle: !s.exit && s.idle, mode: s.mode };
}

export function write(top, laneIndex, data) {
  const s = sessionFor(top, laneIndex);
  if (!s || s.exit || typeof data !== 'string') return false;
  s.pty.write(String(data));
  return true;
}

export function resize(top, laneIndex, cols, rows) {
  const s = sessionFor(top, laneIndex);
  const c = Math.floor(Number(cols));
  const r = Math.floor(Number(rows));
  // The tty driver takes 16-bit sizes; anything past a few thousand is a bad caller.
  if (!s || s.exit || !(c > 1 && r > 1 && c <= 2000 && r <= 1000)) return false;
  try { s.pty.resize(c, r); } catch { /* exited between check and resize */ }
  return true;
}

/** Stop was pressed: the exit that follows is a stop, not a crash. */
export function markStopping(root, laneIndex) {
  const s = sessionFor(root, laneIndex);
  if (s) s.stopping = true;
}

/** Destroy a lane's terminal session (kills PTY if still live, clears replay, notifies renderer). */
export function destroy(root, laneIndex) {
  const key = keyFor(root, laneIndex);
  const s = sessions.get(key);
  if (!s) return false;
  s.stopping = true;
  s.destroyed = true;
  clearTimeout(s.quietTimer);
  clearTimeout(s.giveUpTimer);
  clearTimeout(s.flushTimer);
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
    laneIndex: Number(laneIndex),
    code: s.exit?.code ?? null,
    signal: s.exit?.signal ?? null,
    destroyed: true,
  });
  return true;
}

/** Destroy every active terminal session on app quit. */
export function destroyAll() {
  for (const [, s] of [...sessions.entries()]) {
    destroy(s.top, s.laneIndex);
  }
}

/** Clear the replay buffer (the log file is truncated by supervisor.clearLogs). */
export function clear(top, laneIndex) {
  const s = sessionFor(top, laneIndex);
  if (s) s.ring = '';
}

/** Live / idle / exit state of the app-owned terminal for a lane, or null. */
export function status(top, laneIndex) {
  const s = sessionFor(top, laneIndex);
  if (!s) return null;
  return { live: !s.exit, idle: !s.exit && s.idle, exit: s.exit, command: s.command, mode: s.mode };
}

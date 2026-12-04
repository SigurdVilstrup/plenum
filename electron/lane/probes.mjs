import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import { spawnShellAsync } from './shell.mjs';

const CONNECT_OK = true;

function tryConnect(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host, port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(CONNECT_OK));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
  });
}

function tryBind(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      try { srv.close(); } catch { /* ignore */ }
      resolve(ok);
    };
    srv.once('error', (err) => {
      if (err && (err.code === 'EADDRINUSE' || err.code === 'EACCES')) finish(false);
      else finish(true);
    });
    try {
      srv.listen({ port, exclusive: true }, () => finish(true));
    } catch {
      finish(false);
    }
  });
}

/** True when nothing is listening on `port` (checks 127.0.0.1, ::1, and wildcard bind). */
export async function isPortFree(port, { timeoutMs = 150 } = {}) {
  const p = Number(port);
  if (!Number.isInteger(p) || p <= 0 || p > 65535) return false;
  const [v4, v6] = await Promise.all([
    tryConnect('127.0.0.1', p, timeoutMs),
    tryConnect('::1', p, timeoutMs),
  ]);
  if (v4 || v6) return false;
  return tryBind(p);
}

/**
 * Verify all computed lane ports are free before starting.
 * Throws `code: 'PORT_IN_USE'` with `conflicts`, `isPrimary`, `canReassign`.
 */
export async function assertPortsFree(portsMap, { offset = 0, isPrimary = false } = {}) {
  const entries = Object.entries(portsMap || {}).filter(([, p]) => Number.isInteger(Number(p)) && Number(p) > 0);
  if (!entries.length) return;
  const checks = await Promise.all(
    entries.map(async ([name, port]) => ({ name, port: Number(port), free: await isPortFree(port) })),
  );
  const conflicts = checks.filter((c) => !c.free).map(({ name, port }) => ({ name, port }));
  if (!conflicts.length) return;
  const list = conflicts.map((c) => `${c.name}:${c.port}`).join(', ');
  const err = new Error(`Port already in use: ${list}`);
  err.code = 'PORT_IN_USE';
  err.conflicts = conflicts;
  err.isPrimary = Boolean(isPrimary);
  err.canReassign = !isPrimary && Number(offset) > 0;
  throw err;
}

/** True when a local TCP server accepts connections on `port` (`127.0.0.1` or `::1`). */
export async function checkTcp(port, timeoutMs = 300) {
  const p = Number(port);
  if (!Number.isInteger(p) || p <= 0 || p > 65535) return false;
  const [v4, v6] = await Promise.all([
    tryConnect('127.0.0.1', p, timeoutMs),
    tryConnect('::1', p, timeoutMs),
  ]);
  return v4 || v6;
}

/** True when HTTP/HTTPS endpoint responds with status < 500 (accepts localhost dev certs). */
export function checkHttp(urlStr, timeoutMs = 1500) {
  return new Promise((resolve) => {
    let url;
    try {
      url = new URL(urlStr);
    } catch {
      resolve(false);
      return;
    }
    const mod = url.protocol === 'https:' ? https : http;
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      resolve(ok);
    };
    const req = mod.request(url, {
      method: 'GET',
      timeout: timeoutMs,
      rejectUnauthorized: false,
    }, (res) => {
      res.resume();
      finish((res.statusCode ?? 500) < 500);
    });
    req.on('timeout', () => {
      req.destroy();
      finish(false);
    });
    req.on('error', () => finish(false));
    req.end();
  });
}

/** True when a shell probe command exits 0. */
export function checkCommand(command, cwd, env, timeoutMs = 5000) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnShellAsync(String(command), {
        cwd,
        env,
        stdio: 'ignore',
      });
    } catch {
      resolve(false);
      return;
    }
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      finish(false);
    }, timeoutMs);
    child.once('error', () => finish(false));
    child.once('exit', (code) => finish(code === 0));
  });
}

export function classifyReadyEntry(entry) {
  if (typeof entry === 'number' && Number.isInteger(entry) && entry > 0 && entry <= 65535) {
    return { kind: 'port', port: entry, label: String(entry) };
  }
  const s = String(entry ?? '').trim();
  if (/^\d{1,5}$/.test(s)) {
    const p = Number(s);
    if (p > 0 && p <= 65535) return { kind: 'port', port: p, label: s };
  }
  if (/^https?:\/\//i.test(s)) {
    return { kind: 'url', url: s, label: s };
  }
  return { kind: 'cmd', cmd: s, label: s };
}

/**
 * Check a list of readiness entries (ports, http(s) URLs, or shell commands).
 * `fastTcpOnly: true` checks only numeric ports with a short timeout (non-blocking for board loads).
 */
export async function checkAllReady(entries, { cwd, env, fastTcpOnly = false, timeoutMs = 400 } = {}) {
  const list = Array.isArray(entries) ? entries.filter((x) => x != null && String(x).trim() !== '') : [];
  if (!list.length) return { ok: true, pending: [] };
  const specs = list.map(classifyReadyEntry);
  if (fastTcpOnly && specs.some((s) => s.kind !== 'port')) {
    return { ok: false, pending: specs.map((s) => s.label) };
  }
  const results = await Promise.all(specs.map(async (s) => {
    let ok = false;
    if (s.kind === 'port') ok = await checkTcp(s.port, fastTcpOnly ? 120 : timeoutMs);
    else if (s.kind === 'url') ok = await checkHttp(s.url, Math.max(timeoutMs, 1200));
    else if (s.cmd) ok = await checkCommand(s.cmd, cwd, env, Math.max(timeoutMs, 4000));
    return { label: s.label, ok };
  }));
  const pending = results.filter((r) => !r.ok).map((r) => r.label);
  return { ok: pending.length === 0, pending };
}

/**
 * Poll `entries` until all pass, process fails non-zero, or `timeoutMs` expires.
 */
export async function waitForReady(entries, {
  cwd,
  env,
  timeoutMs = 120_000,
  intervalMs = 400,
  getExitCode = () => null,
  label = 'service',
  signal = null,
} = {}) {
  const list = Array.isArray(entries) ? entries.filter((x) => x != null && String(x).trim() !== '') : [];
  if (!list.length) return { ok: true };
  const deadline = Date.now() + Math.max(500, Number(timeoutMs) || 120_000);
  let lastPending = list.map((x) => String(x));
  while (Date.now() <= deadline) {
    if (signal?.aborted) {
      const err = new Error(`${label} cancelled`);
      err.code = 'ABORTED';
      throw err;
    }
    const code = getExitCode();
    if (code != null && code !== 0) {
      const err = new Error(`${label} exited with code ${code} before becoming ready`);
      err.code = 'EXITED';
      err.exitCode = code;
      throw err;
    }
    const res = await checkAllReady(list, { cwd, env });
    if (res.ok) return { ok: true };
    lastPending = res.pending;
    if (Date.now() >= deadline) break;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  const err = new Error(`${label} timed out waiting for: ${lastPending.join(', ')}`);
  err.code = 'READY_TIMEOUT';
  err.pending = lastPending;
  throw err;
}

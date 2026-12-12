import { execFile } from 'node:child_process';
import { isPortFree } from './probes.mjs';

const PROBE_TIMEOUT_MS = 1800;
const STOP_WAIT_MS = 1500;
const POLL_MS = 50;
// Container/VM hypervisor sockets own forwarded ports; never signal those.
const VM_PROXY_RE = /^(?:com\.docker\.|docker-proxy|orbstack|limactl|gvproxy|vfkit|qemu|vpnkit|colima|podman)/i;

/** Normalize to unique TCP ports in 1..65535. */
export function normalizePorts(ports) {
  const out = [];
  const seen = new Set();
  for (const raw of ports || []) {
    const p = Number(raw);
    if (!Number.isInteger(p) || p < 1 || p > 65535 || seen.has(p)) continue;
    seen.add(p);
    out.push(p);
  }
  return out;
}

/** Parse `lsof -Fpc` into `{ pid, comm }` rows. */
export function parseLsofListeners(text) {
  const out = [];
  let cur = null;
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line) continue;
    const tag = line[0];
    const val = line.slice(1);
    if (tag === 'p') {
      const pid = Number(val);
      cur = Number.isInteger(pid) && pid > 1 ? { pid, comm: '' } : null;
      if (cur) out.push(cur);
    } else if (tag === 'c' && cur) {
      cur.comm = val;
    }
  }
  return out;
}

export function isVmProxyComm(comm) {
  return VM_PROXY_RE.test(String(comm || ''));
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

/** True when this process must never be signaled. */
export function isRefusedPid(pid, { selfPid = process.pid, parentPid = process.ppid } = {}) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 1) return true;
  if (n === Number(selfPid) || n === Number(parentPid)) return true;
  return false;
}

function execSafe(cmd, args, { timeout = PROBE_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { encoding: 'utf8', timeout, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err && err.code === 'ENOENT') {
        resolve({ ok: false, missing: true, stdout: '', stderr: String(stderr || '') });
        return;
      }
      // lsof exits 1 when nothing matches.
      resolve({ ok: true, missing: false, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

async function sleep(ms) {
  await new Promise((r) => setTimeout(r, ms));
}

/**
 * List local TCP listeners on `ports`.
 * @returns {{ supported: boolean, listeners: Array<{ port: number, pid: number, comm: string }> }}
 */
export async function listListeners(ports) {
  if (process.platform === 'win32') {
    return { supported: false, listeners: [] };
  }
  const list = normalizePorts(ports);
  if (!list.length) return { supported: true, listeners: [] };

  const perPort = await Promise.all(list.map(async (port) => {
    const res = await execSafe('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc']);
    if (res.missing) return { missing: true, entries: [] };
    return {
      missing: false,
      entries: parseLsofListeners(res.stdout).map((e) => ({ port, pid: e.pid, comm: e.comm || '' })),
    };
  }));

  if (perPort.some((r) => r.missing)) {
    return { supported: false, listeners: [] };
  }

  const listeners = [];
  const seen = new Set();
  for (const row of perPort) {
    for (const e of row.entries) {
      const key = `${e.port}:${e.pid}`;
      if (seen.has(key)) continue;
      seen.add(key);
      listeners.push(e);
    }
  }
  return { supported: true, listeners };
}

/**
 * Whether the port-conflict sheet should offer Force kill.
 * Supported + (unknown listeners OR at least one killable listener).
 */
export function canForceKill({ supported, listeners }) {
  if (!supported) return false;
  const rows = Array.isArray(listeners) ? listeners : [];
  if (!rows.length) return true;
  return rows.some((l) => !isRefusedPid(l.pid) && !isVmProxyComm(l.comm));
}

/**
 * Attach listener info onto PORT_IN_USE conflicts for the UI / IPC payload.
 */
export async function enrichPortConflicts(conflicts) {
  const rows = Array.isArray(conflicts) ? conflicts : [];
  const ports = rows.map((c) => c.port);
  const { supported, listeners } = await listListeners(ports);
  const byPort = new Map();
  for (const l of listeners) {
    if (!byPort.has(l.port)) byPort.set(l.port, []);
    byPort.get(l.port).push({ pid: l.pid, comm: l.comm });
  }
  return {
    conflicts: rows.map((c) => ({
      name: c.name,
      port: c.port,
      listeners: byPort.get(Number(c.port)) || [],
    })),
    canForceKill: canForceKill({ supported, listeners }),
    supported,
  };
}

async function waitUntilDead(pids, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!pids.some(alive)) return;
    await sleep(POLL_MS);
  }
}

/**
 * Force-kill local listeners on `ports`. Success means every port is free afterward.
 * @returns {{ ok: boolean, killed: number[], stillBusy: number[], conflicts?: object[], canForceKill?: boolean, message?: string }}
 */
export async function killListeners(ports) {
  const list = normalizePorts(ports);
  if (!list.length) {
    return { ok: true, killed: [], stillBusy: [] };
  }

  const { supported, listeners } = await listListeners(list);
  if (!supported) {
    return {
      ok: false,
      killed: [],
      stillBusy: list,
      message: 'Cannot inspect port listeners on this system.',
    };
  }

  const targets = [];
  const seen = new Set();
  for (const l of listeners) {
    if (isRefusedPid(l.pid) || isVmProxyComm(l.comm)) continue;
    if (seen.has(l.pid)) continue;
    seen.add(l.pid);
    targets.push(l.pid);
  }

  if (!targets.length) {
    const busy = [];
    for (const p of list) {
      if (!(await isPortFree(p))) busy.push(p);
    }
    if (!busy.length) {
      return { ok: true, killed: [], stillBusy: [] };
    }
    const enriched = await enrichPortConflicts(busy.map((port) => ({ name: String(port), port })));
    return {
      ok: false,
      killed: [],
      stillBusy: busy,
      ...enriched,
      message: busy.length === 1
        ? `Could not free port ${busy[0]}`
        : `Could not free ports ${busy.join(', ')}`,
    };
  }

  // Lazy: list/enrich stay free of the supervisor import graph.
  const { killGroup } = await import('./supervisor.mjs');
  for (const pid of targets) {
    killGroup(pid, 'SIGTERM');
  }
  await waitUntilDead(targets, STOP_WAIT_MS);
  for (const pid of targets) {
    if (alive(pid)) killGroup(pid, 'SIGKILL');
  }
  await waitUntilDead(targets, 400);

  const stillBusy = [];
  for (const p of list) {
    if (!(await isPortFree(p))) stillBusy.push(p);
  }

  if (stillBusy.length) {
    const enriched = await enrichPortConflicts(stillBusy.map((port) => ({ name: String(port), port })));
    return {
      ok: false,
      killed: targets,
      stillBusy,
      ...enriched,
      message: stillBusy.length === 1
        ? `Could not free port ${stillBusy[0]}`
        : `Could not free ports ${stillBusy.join(', ')}`,
    };
  }

  return { ok: true, killed: targets, stillBusy: [] };
}

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listWorktrees } from '../git/board.mjs';
import { manifestPath } from '../paths.mjs';
import { loadManifest, sharedConfig } from './manifest.mjs';
import {
  baselineOwner,
  canonicalPath,
  collectTreeFromMap as supervisorCollectTreeFromMap,
  getInstances,
  getLanes,
  getProc,
  sharedStatus,
} from './supervisor.mjs';

const PS_LINE_RE = /^\s*(\d+)\s+(\d+)\s+(\d+(?:\.\d+)?)\s+(\d+(?:[.,]\d+)?)(?:\s+([0-9:-]+))?(?:\s+(\S.*?))?\s*$/;
const PS_MAX_BUFFER = 16 * 1024 * 1024;
const PROBE_TIMEOUT_MS = 1800;
const COMPOSE_FILES = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'];
const LOCAL_HOSTS = new Set(['', 'localhost', '127.0.0.1', '::1', '0.0.0.0', 'host.docker.internal']);
// Container/VM hypervisor sockets own forwarded ports on macOS/Linux; never attribute VM RSS to one repo.
const VM_PROXY_RE = /^(?:com\.docker\.|docker-proxy|orbstack|limactl|gvproxy|vfkit|qemu|vpnkit|colima|podman)/i;
const COMPOSE_CMD_RE = /\bdocker(?:\s+|-)?compose\b/i;

const DOCKER_SIZE_UNITS = {
  b: 1,
  k: 1024,
  kib: 1024,
  kb: 1000,
  m: 1024 ** 2,
  mib: 1024 ** 2,
  mb: 1000 ** 2,
  g: 1024 ** 3,
  gib: 1024 ** 3,
  gb: 1000 ** 3,
  t: 1024 ** 4,
  tib: 1024 ** 4,
  tb: 1000 ** 4,
};

/** Default memory budget: 70% of physical system RAM. */
export function defaultBudgetBytes() {
  return Math.round(os.totalmem() * 0.7);
}

/** Parse POSIX `ps -o etime=` (`[[dd-]hh:]mm:ss`) into elapsed milliseconds, or null. */
export function parsePsEtime(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  let days = 0;
  let rest = text;
  const dash = text.indexOf('-');
  if (dash !== -1) {
    days = Number(text.slice(0, dash));
    rest = text.slice(dash + 1);
    if (!Number.isInteger(days) || days < 0) return null;
  }
  const parts = rest.split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  let secs = 0;
  if (parts.length === 3) secs = parts[0] * 3600 + parts[1] * 60 + parts[2];
  else if (parts.length === 2) secs = parts[0] * 60 + parts[1];
  else if (parts.length === 1) secs = parts[0];
  else return null;
  return Math.round((days * 86400 + secs) * 1000);
}

/** Parse Docker `stats` memory usage (`142.3MiB / 7.76GiB`) into bytes, or null. */
export function parseDockerSizeBytes(raw) {
  const usedPart = String(raw || '').split('/')[0].trim();
  const m = /^([\d.]+)\s*([a-zA-Z]+)$/.exec(usedPart);
  if (!m) return null;
  const val = Number(m[1]);
  const mult = DOCKER_SIZE_UNITS[m[2].toLowerCase()];
  if (!Number.isFinite(val) || !mult) return null;
  return Math.round(val * mult);
}

/**
 * Parse output of `ps -A -o pid=,ppid=,rss=,pcpu=[,etime=]` into process rows (RSS in bytes),
 * a parent-to-children PID adjacency map, and optional elapsed times.
 */
export function parsePsOutput(text) {
  const rows = new Map();
  const byParent = new Map();
  const etimes = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = PS_LINE_RE.exec(line);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    const rssKb = Number(m[3]);
    const cpuPercent = Number(m[4].replace(',', '.'));
    if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(ppid) || ppid < 0) continue;
    if (!Number.isFinite(rssKb) || !Number.isFinite(cpuPercent)) continue;
    rows.set(pid, {
      pid,
      ppid,
      rssBytes: Math.round(rssKb * 1024),
      cpuPercent,
      ...(m[6] ? { name: processName(m[6]) } : {}),
    });
    if (m[5]) {
      const etimeMs = parsePsEtime(m[5]);
      if (etimeMs != null) etimes.set(pid, etimeMs);
    }
    let kids = byParent.get(ppid);
    if (!kids) {
      kids = [];
      byParent.set(ppid, kids);
    }
    kids.push(pid);
  }
  return { rows, byParent, etimes };
}

/** Walk `rootPid` and all descendants from a `byParent` map, guarding cycles and `pid <= 1`. */
export function collectTreeFromMap(rootPid, byParent) {
  return supervisorCollectTreeFromMap(rootPid, byParent, {
    excludeSelf: Number(rootPid) !== process.pid,
  });
}

/** Short display name from `ps -o comm=` (a full path on macOS). Versioned installs (`…/claude/versions/2.1.3`) use the tool's folder. */
export function processName(comm) {
  const parts = String(comm || '').trim().split('/').filter(Boolean);
  const base = parts.at(-1) || '';
  if (/^\d+(?:\.\d+)+$/.test(base) && parts.at(-2) === 'versions' && parts.at(-3)) return parts.at(-3);
  return base;
}

/** Parse `lsof -Fpn -d cwd` output into a pid → working directory map. */
export function parseLsofCwd(text) {
  const out = new Map();
  let pid = null;
  for (const line of String(text || '').split(/\r?\n/)) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && Number.isInteger(pid) && pid > 1) out.set(pid, line.slice(1));
  }
  return out;
}

/** Longest lane path that contains `p` (lanes under `.worktrees/` sit inside Protected's folder). */
export function laneForPath(p, lanePaths) {
  const s = String(p || '');
  let best = null;
  for (const lp of lanePaths) {
    if ((s === lp || s.startsWith(lp + path.sep)) && (!best || lp.length > best.length)) best = lp;
  }
  return best;
}

/**
 * Never a lane's cost: Plenum's app, this process's helpers and git calls (dev Electron too), and
 * container VMs (their containers are measured on their own).
 */
const isPlenumApp = (row) => {
  const name = String(row?.name || '');
  return name === 'Plenum'
    || name.startsWith('Plenum Helper')
    || (row?.ppid === process.pid && (/ Helper\b/.test(name) || name === 'git'))
    || VM_PROXY_RE.test(name);
};

/**
 * Processes Plenum did not start but that work in a lane: console shells and what they run, servers an
 * agent started from its own shell, detached daemons. A process belongs to the lane its working directory
 * is in; one whose directory is outside every lane (a child that `cd`s to /tmp) inherits its nearest
 * ancestor's lane. Pids in `skip` (already counted), this process and Plenum's app stop the inheritance.
 * @returns {Map<string, { pids: number[], roots: number[] }>} roots = pids whose parent is in another lane
 */
export function attributeByCwd({ cwds, rows, lanePaths, skip = new Set(), isExcluded = isPlenumApp }) {
  const memo = new Map();
  const laneOf = (pid) => {
    const chain = [];
    let cur = pid;
    let lane = null;
    while (cur > 1) {
      if (memo.has(cur)) {
        lane = memo.get(cur);
        break;
      }
      chain.push(cur);
      const row = rows.get(cur);
      if (!row || skip.has(cur) || cur === process.pid || isExcluded(row)) break;
      const own = cwds.has(cur) ? laneForPath(cwds.get(cur), lanePaths) : null;
      if (own) {
        lane = own;
        break;
      }
      cur = row.ppid;
    }
    // Every pid walked below the stop point shares its answer.
    for (const c of chain) memo.set(c, lane);
    return lane;
  };
  const out = new Map();
  for (const [pid, row] of rows) {
    if (skip.has(pid) || pid === process.pid || isExcluded(row)) continue;
    const lane = laneOf(pid);
    if (!lane) continue;
    let entry = out.get(lane);
    if (!entry) {
      entry = { pids: [], roots: [] };
      out.set(lane, entry);
    }
    entry.pids.push(pid);
    if (laneOf(row.ppid) !== lane) entry.roots.push(pid);
  }
  return out;
}

/** Biggest process names in a pid set, e.g. `[{ name: 'node', count: 3, rssBytes }]`. */
export function topProcessNames(pids, rows, limit = 5) {
  const byName = new Map();
  for (const p of pids) {
    const row = rows.get(p);
    if (!row) continue;
    const name = row.name || String(p);
    const cur = byName.get(name) || { name, count: 0, rssBytes: 0 };
    cur.count += 1;
    cur.rssBytes += row.rssBytes;
    byName.set(name, cur);
  }
  return [...byName.values()].sort((a, b) => b.rssBytes - a.rssBytes || a.name.localeCompare(b.name)).slice(0, limit);
}

const COMPOSE_WORKDIR_LABEL = 'com.docker.compose.project.working_dir';
// Tools that start containers for a process (Aspire's DCP among them) may record that process's pid in a label.
const CREATOR_PID_LABEL_RE = /(?:creator|owner|parent).*(?:process|pid)|processid$/i;

/**
 * Tie running containers to lanes: Compose's working-dir label, a label naming a lane process's pid,
 * then a bind mount from inside the lane. Containers Compose probes already measured are skipped.
 * @param {{ id: string, name: string, labels: object, mounts: string[] }[]} containers
 * @returns {Map<string, typeof containers>}
 */
export function attributeContainers(containers, { lanePaths, laneOfPid, claimed = new Set() }) {
  const out = new Map();
  for (const c of containers) {
    if ([...claimed].some((id) => c.id.startsWith(id) || id.startsWith(c.id))) continue;
    const labels = c.labels || {};
    let lane = labels[COMPOSE_WORKDIR_LABEL] ? laneForPath(canonicalPath(labels[COMPOSE_WORKDIR_LABEL]), lanePaths) : null;
    if (!lane) {
      for (const [k, v] of Object.entries(labels)) {
        if (CREATOR_PID_LABEL_RE.test(k) && laneOfPid.has(Number(v))) {
          lane = laneOfPid.get(Number(v));
          break;
        }
      }
    }
    if (!lane) {
      for (const src of c.mounts || []) {
        lane = laneForPath(canonicalPath(src), lanePaths);
        if (lane) break;
      }
    }
    if (!lane) continue;
    if (!out.has(lane)) out.set(lane, []);
    out.get(lane).push(c);
  }
  return out;
}

async function readCwds() {
  const uid = typeof process.getuid === 'function' ? String(process.getuid()) : null;
  if (!uid) return new Map();
  const res = await execSafe('lsof', ['-nP', '-a', '-d', 'cwd', '-u', uid, '-Fpn'], { allowNonZero: true });
  return res.ok ? parseLsofCwd(res.stdout) : new Map();
}

async function readContainers() {
  const ps = await execSafe('docker', ['ps', '-q']);
  const ids = ps.ok ? [...new Set(ps.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean))] : [];
  if (!ids.length) return [];
  const res = await execSafe('docker', ['inspect', ...ids]);
  if (!res.ok) return [];
  try {
    return JSON.parse(res.stdout).map((c) => ({
      id: String(c.Id || '').slice(0, 12),
      name: String(c.Name || '').replace(/^\//, ''),
      labels: c.Config?.Labels || {},
      mounts: (c.Mounts || []).filter((m) => m.Type === 'bind' && m.Source).map((m) => m.Source),
      startedAt: Date.parse(c.State?.StartedAt) || null,
    }));
  } catch {
    return [];
  }
}

async function readContainerStats(ids) {
  // `--no-stream` waits for a second CPU sample, so it needs more than the usual probe timeout.
  const res = await execSafe('docker', ['stats', '--no-stream', '--format', '{{.ID}}\t{{.MemUsage}}\t{{.CPUPerc}}', ...ids], { timeout: 4000 });
  const out = new Map();
  if (!res.ok) return out;
  for (const line of res.stdout.split(/\r?\n/)) {
    const [id, mem, cpu] = line.trim().split('\t');
    const rssBytes = parseDockerSizeBytes(mem);
    if (!id || rssBytes == null) continue;
    const cpuPercent = parseFloat(String(cpu || '').replace('%', ''));
    out.set(id.slice(0, 12), { rssBytes, cpuPercent: Number.isFinite(cpuPercent) ? cpuPercent : 0 });
  }
  return out;
}

function execSafe(cmd, args, { cwd, timeout = PROBE_TIMEOUT_MS, allowNonZero = false } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, {
      cwd,
      encoding: 'utf8',
      timeout,
      maxBuffer: PS_MAX_BUFFER,
    }, (err, stdout) => {
      if (err) {
        if (allowNonZero && err.code !== 'ENOENT' && !err.killed) {
          resolve({ ok: true, stdout: String(stdout || '') });
          return;
        }
        resolve({ ok: false, stdout: '' });
        return;
      }
      resolve({ ok: true, stdout: String(stdout || '') });
    });
  });
}

async function readPsOutput() {
  const res = await execSafe('ps', ['-A', '-o', 'pid=,ppid=,rss=,pcpu=,etime=,comm='], { timeout: 5000 });
  return res.ok ? res.stdout : '';
}

function addPids(targetSet, pids, rows) {
  for (const p of pids) {
    if (rows.has(p)) targetSet.add(p);
  }
}

/** Extract local TCP port numbers from ready probes and port maps. */
export function extractPortsFromProbes(readyProbes = [], portsObj = null) {
  const ports = new Set();
  const addPort = (n) => {
    if (Number.isInteger(n) && n >= 1 && n <= 65535) ports.add(n);
  };
  if (portsObj && typeof portsObj === 'object') {
    for (const v of Object.values(portsObj)) addPort(Number(v));
  }
  for (const entry of readyProbes || []) {
    if (typeof entry === 'number') {
      addPort(entry);
      continue;
    }
    const text = String(entry || '').trim();
    if (!text) continue;
    if (/^\d+$/.test(text)) {
      addPort(Number(text));
      continue;
    }
    if (/^(?:https?|tcp):\/\//i.test(text)) {
      try {
        const u = new URL(text);
        if (!LOCAL_HOSTS.has(u.hostname.toLowerCase())) continue;
        if (u.port) addPort(Number(u.port));
        else if (u.protocol === 'http:') addPort(80);
        else if (u.protocol === 'https:') addPort(443);
      } catch { /* ignore malformed URL */ }
    }
  }
  return [...ports].sort((a, b) => a - b);
}

/** Parse `lsof -Fpc` output into `{ pid, comm }` records. */
export function parseLsofOutput(text) {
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

async function probeListeningPids(ports, opts = {}) {
  if (!ports.length) return { localPids: [], hasVmProxy: false };
  let entries = [];
  if (typeof opts.portPids === 'function') {
    entries = await opts.portPids(ports) || [];
  } else if (opts.portPids && typeof opts.portPids === 'object') {
    for (const p of ports) {
      for (const item of opts.portPids[p] || opts.portPids[String(p)] || []) entries.push(item);
    }
  } else if (typeof opts.psText === 'string') {
    return { localPids: [], hasVmProxy: false };
  } else {
    const res = await execSafe('lsof', ['-nP', `-iTCP:${ports.join(',')}`, '-sTCP:LISTEN', '-Fpc'], {
      allowNonZero: true,
    });
    if (res.ok && res.stdout) entries = parseLsofOutput(res.stdout);
  }
  const localPids = [];
  const seen = new Set();
  let hasVmProxy = false;
  for (const item of entries) {
    const pid = Number(item?.pid);
    if (!Number.isInteger(pid) || pid <= 1) continue;
    const comm = String(item?.comm || '');
    if (VM_PROXY_RE.test(comm)) {
      hasVmProxy = true;
      continue;
    }
    if (!seen.has(pid)) {
      seen.add(pid);
      localPids.push(pid);
    }
  }
  return { localPids, hasVmProxy };
}

function collectPortMatchedUsage(pids, { rows, byParent, etimes, allPids }) {
  let rssBytes = 0;
  let cpuSum = 0;
  let maxEtimeMs = null;
  const matchedRoots = [];
  const collected = [];
  for (const pid of pids) {
    if (!rows.has(pid) || allPids.has(pid)) continue;
    matchedRoots.push(pid);
    const e = etimes.get(pid);
    if (e != null && (maxEtimeMs == null || e > maxEtimeMs)) maxEtimeMs = e;
    for (const p of collectTreeFromMap(pid, byParent)) {
      if (allPids.has(p)) continue;
      const proc = rows.get(p);
      if (!proc) continue;
      allPids.add(p);
      collected.push(p);
      rssBytes += proc.rssBytes;
      cpuSum += proc.cpuPercent;
    }
  }
  return { matchedRoots, collected, rssBytes, cpuSum, maxEtimeMs };
}

function hasComposeFile(top) {
  return COMPOSE_FILES.some((f) => fs.existsSync(path.join(top, f)));
}

function tokenizeShell(text) {
  const tokens = [];
  const re = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(text || ''))) !== null) {
    tokens.push(m[1] ?? m[2] ?? m[3]);
  }
  return tokens;
}

function parseComposeContext(top, ...commands) {
  for (const raw of commands) {
    const cmd = String(raw || '').trim();
    if (!cmd || !COMPOSE_CMD_RE.test(cmd)) continue;
    let cwd = top;
    const segments = cmd.split(/\s*(?:&&|;|\|\|)\s*/);
    for (const seg of segments) {
      const toks = tokenizeShell(seg);
      if (toks[0] === 'cd' && toks[1]) {
        cwd = path.resolve(cwd, toks[1]);
        continue;
      }
      const idx = toks.findIndex((t, i) => t === 'docker-compose' || (t === 'docker' && toks[i + 1] === 'compose'));
      if (idx === -1) continue;
      const legacyBinary = toks[idx] === 'docker-compose';
      const args = [];
      for (let i = idx + (legacyBinary ? 1 : 2); i < toks.length; i += 1) {
        const t = toks[i];
        if (t === '-f' || t === '--file' || t === '-p' || t === '--project-name' || t === '--project-directory' || t === '--env-file') {
          if (toks[i + 1]) {
            args.push(t, toks[i + 1]);
            i += 1;
          }
        } else if (/^--(?:file|project-name|project-directory|env-file)=/.test(t)) {
          args.push(t);
        }
      }
      return { cwd, args, legacyBinary };
    }
  }
  return { cwd: top, args: [], legacyBinary: false };
}

async function probeDockerCompose(top, { command = '', stopCommand = '', at = Date.now(), opts = {} } = {}) {
  if (typeof opts.dockerStats === 'function') {
    return opts.dockerStats({ top, command, stopCommand, at });
  }
  if (typeof opts.psText === 'string') return null;

  const ctx = parseComposeContext(top, command, stopCommand);
  let psRes = await execSafe(ctx.legacyBinary ? 'docker-compose' : 'docker', [
    ...(ctx.legacyBinary ? [] : ['compose']),
    ...ctx.args,
    'ps',
    '-q',
  ], { cwd: ctx.cwd });
  if (!psRes.ok && !ctx.legacyBinary) {
    psRes = await execSafe('docker-compose', [...ctx.args, 'ps', '-q'], { cwd: ctx.cwd });
  }
  if (!psRes.ok) return null;

  const ids = [...new Set(psRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean))];
  if (!ids.length) return null;

  const [statsRes, inspectRes] = await Promise.all([
    execSafe('docker', ['stats', '--no-stream', '--no-trunc', '--format', '{{.MemUsage}}\t{{.CPUPerc}}', ...ids], { cwd: ctx.cwd }),
    execSafe('docker', ['inspect', '--format', '{{.State.StartedAt}}', ...ids], { cwd: ctx.cwd }),
  ]);
  if (!statsRes.ok) return null;

  let rssBytes = 0;
  let cpuSum = 0;
  let parsedRows = 0;
  for (const line of statsRes.stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [memStr, cpuStr] = trimmed.split('\t');
    const mem = parseDockerSizeBytes(memStr);
    if (mem == null) continue;
    parsedRows += 1;
    rssBytes += mem;
    const cpu = parseFloat(String(cpuStr || '').replace('%', '').trim());
    if (Number.isFinite(cpu)) cpuSum += cpu;
  }
  if (!parsedRows) return null;

  let earliestMs = null;
  if (inspectRes.ok) {
    for (const line of inspectRes.stdout.split(/\r?\n/)) {
      const ts = Date.parse(line.trim());
      if (Number.isFinite(ts) && ts > 0 && (earliestMs == null || ts < earliestMs)) {
        earliestMs = ts;
      }
    }
  }
  for (const id of ids) opts.claimedContainers?.add(id.slice(0, 12));
  return {
    rssBytes,
    cpuPercent: Math.round(cpuSum * 10) / 10,
    uptimeMs: earliestMs != null ? Math.max(0, at - earliestMs) : null,
    containerCount: ids.length,
  };
}

/**
 * Measure an external or detached service by probing listening ports (local native daemons)
 * and/or Docker Compose container stats. Never double-counts PIDs already in `allPids`.
 */
async function measureExternalService({
  top,
  command = '',
  stopCommand = '',
  readyProbes = [],
  portsObj = null,
  recordedUptime = null,
  at,
  rows,
  byParent,
  etimes,
  allPids,
  composeClaimed,
  opts,
}) {
  const isCompose = COMPOSE_CMD_RE.test(command) || COMPOSE_CMD_RE.test(stopCommand);
  const tryCompose = async () => {
    if (composeClaimed) return null;
    return probeDockerCompose(top, { command, stopCommand, at, opts });
  };

  if (isCompose) {
    const compose = await tryCompose();
    if (compose) {
      return {
        measured: true,
        rssBytes: compose.rssBytes,
        cpuPercent: compose.cpuPercent,
        uptimeMs: compose.uptimeMs ?? recordedUptime,
        pid: null,
        collectedPids: [],
        usedCompose: true,
        composeRssBytes: compose.rssBytes,
      };
    }
  }

  const ports = extractPortsFromProbes(readyProbes, portsObj);
  const { localPids, hasVmProxy } = await probeListeningPids(ports, opts);
  const matched = collectPortMatchedUsage(localPids, { rows, byParent, etimes, allPids });
  if (matched.collected.length > 0) {
    return {
      measured: true,
      rssBytes: matched.rssBytes,
      cpuPercent: Math.round(matched.cpuSum * 10) / 10,
      uptimeMs: recordedUptime ?? matched.maxEtimeMs,
      pid: matched.matchedRoots[0] ?? null,
      collectedPids: matched.collected,
      usedCompose: false,
      composeRssBytes: 0,
    };
  }

  if (!isCompose && hasVmProxy && hasComposeFile(top)) {
    const compose = await tryCompose();
    if (compose) {
      return {
        measured: true,
        rssBytes: compose.rssBytes,
        cpuPercent: compose.cpuPercent,
        uptimeMs: compose.uptimeMs ?? recordedUptime,
        pid: null,
        collectedPids: [],
        usedCompose: true,
        composeRssBytes: compose.rssBytes,
      };
    }
  }

  return {
    measured: false,
    rssBytes: null,
    cpuPercent: null,
    uptimeMs: recordedUptime,
    pid: null,
    collectedPids: [],
    usedCompose: false,
    composeRssBytes: 0,
  };
}

/**
 * Sample RSS, CPU%, and uptime across all running registered instances, legacy lanes, and
 * active Infrastructure (including external/detached services) for `root`.
 * Runs a single `ps` snapshot per call and deduplicates PIDs when computing `totalRssBytes`.
 */
export async function sampleUsage(root, opts = {}) {
  opts = { ...opts, claimedContainers: new Set() };
  const budgetBytes = Number.isFinite(opts.budgetBytes) && opts.budgetBytes > 0
    ? Math.round(opts.budgetBytes)
    : defaultBudgetBytes();
  const platform = opts.platform ?? process.platform;
  if (platform === 'win32') {
    return {
      at: Date.now(),
      unsupported: true,
      totalRssBytes: 0,
      budgetBytes,
      instances: [],
      lanes: [],
    };
  }

  let top = canonicalPath(root);
  let trees = [];
  try {
    const res = await listWorktrees(root);
    top = canonicalPath(res.top || root);
    trees = (res.trees || []).map((t, index) => {
      const wtPath = canonicalPath(t.path);
      return {
        path: wtPath,
        lane: t.branch || path.basename(wtPath),
        isPrimary: index === 0,
      };
    });
  } catch {
    // Allow synthetic non-git directories in unit tests.
  }
  const treeByPath = new Map(trees.map((t) => [t.path, t]));

  const manifest = opts.manifest !== undefined
    ? opts.manifest
    : await loadManifest(manifestPath(top)).catch(() => null);
  const shCfg = sharedConfig(manifest);

  const psText = typeof opts.psText === 'string' ? opts.psText : await readPsOutput();
  const at = Date.now();
  const { rows, byParent, etimes } = parsePsOutput(psText);

  const baseOwner = canonicalPath(baselineOwner(top));
  const allPids = new Set();
  const lanePids = new Map();
  const liveInstanceOwners = new Set();
  const instances = [];
  let extraRssBytes = 0;
  let composeClaimed = false;
  let hasSharedInstance = false;

  const regInstances = getInstances(top);
  for (const key of Object.keys(regInstances).sort()) {
    const row = regInstances[key];
    const pid = Number(row?.pid);
    const hasLivePid = Number.isInteger(pid) && pid > 1 && rows.has(pid);
    if (!hasLivePid && !row?.external) continue;

    const owner = row.owner ? canonicalPath(row.owner) : null;
    const shared = Boolean(row.shared);
    if (shared) hasSharedInstance = true;
    const isBaseline = owner === baseOwner;
    const wt = !shared && !isBaseline && owner ? treeByPath.get(owner) : null;
    const lane = shared || isBaseline ? null : (wt ? wt.lane : (owner ? path.basename(owner) : null));
    const resSpec = manifest?.resources?.[row.resource];
    const startedAt = Number(row.startedAt);
    const recordedUptime = Number.isFinite(startedAt) && startedAt > 0 ? Math.max(0, at - startedAt) : null;

    if (hasLivePid) {
      const treePids = collectTreeFromMap(pid, byParent);
      let rssBytes = 0;
      let cpuSum = 0;
      for (const p of treePids) {
        const proc = rows.get(p);
        if (!proc) continue;
        rssBytes += proc.rssBytes;
        cpuSum += proc.cpuPercent;
        allPids.add(p);
      }

      if (!composeClaimed && (COMPOSE_CMD_RE.test(resSpec?.run || '') || COMPOSE_CMD_RE.test(resSpec?.stop || ''))) {
        const compose = await probeDockerCompose(top, {
          command: resSpec?.run || '',
          stopCommand: resSpec?.stop || '',
          at,
          opts,
        });
        if (compose) {
          composeClaimed = true;
          extraRssBytes += compose.rssBytes;
          rssBytes += compose.rssBytes;
          cpuSum += compose.cpuPercent;
        }
      }

      if (!shared && !isBaseline && owner) {
        liveInstanceOwners.add(owner);
        let set = lanePids.get(owner);
        if (!set) {
          set = new Set();
          lanePids.set(owner, set);
        }
        addPids(set, treePids, rows);
      }

      instances.push({
        key,
        resource: row.resource,
        owner,
        lane,
        startedBy: row.startedBy ?? 'plenum',
        shared,
        pid,
        rssBytes,
        cpuPercent: Math.round(cpuSum * 10) / 10,
        uptimeMs: recordedUptime ?? etimes.get(pid) ?? 0,
      });
      continue;
    }

    // External (adopted) resource instance with no Plenum-owned PID: probe listening ports / compose.
    if (!shared && !isBaseline && owner) liveInstanceOwners.add(owner);
    const ext = await measureExternalService({
      top,
      command: resSpec?.run || '',
      stopCommand: resSpec?.stop || '',
      readyProbes: resSpec?.ready,
      portsObj: row.ports,
      recordedUptime,
      at,
      rows,
      byParent,
      etimes,
      allPids,
      composeClaimed,
      opts,
    });
    if (ext.usedCompose) {
      composeClaimed = true;
      extraRssBytes += ext.composeRssBytes;
    }
    if (ext.collectedPids.length && !shared && !isBaseline && owner) {
      let set = lanePids.get(owner);
      if (!set) {
        set = new Set();
        lanePids.set(owner, set);
      }
      addPids(set, ext.collectedPids, rows);
    }

    instances.push({
      key,
      resource: row.resource,
      owner,
      lane,
      startedBy: 'external',
      shared,
      external: true,
      measured: ext.measured,
      pid: ext.pid,
      rssBytes: ext.rssBytes,
      cpuPercent: ext.cpuPercent,
      uptimeMs: ext.uptimeMs,
    });
  }

  for (const [wtPath, row] of Object.entries(getLanes(top))) {
    const owner = canonicalPath(wtPath);
    if (liveInstanceOwners.has(owner)) continue;
    const pid = Number(row?.pid);
    if (!Number.isInteger(pid) || pid <= 1 || !rows.has(pid)) continue;
    const treePids = collectTreeFromMap(pid, byParent);
    let rssBytes = 0;
    let cpuSum = 0;
    for (const p of treePids) {
      const proc = rows.get(p);
      if (!proc) continue;
      rssBytes += proc.rssBytes;
      cpuSum += proc.cpuPercent;
      allPids.add(p);
    }
    let set = lanePids.get(owner);
    if (!set) {
      set = new Set();
      lanePids.set(owner, set);
    }
    addPids(set, treePids, rows);

    // Legacy `run` trees are not resource instances; still surface them on Resources.
    const wt = treeByPath.get(owner);
    const startedAt = Number(row.startedAt);
    const uptimeMs = Number.isFinite(startedAt) && startedAt > 0 ? Math.max(0, at - startedAt) : 0;
    instances.push({
      key: `__run__:${owner}`,
      resource: 'run',
      owner,
      lane: wt ? wt.lane : path.basename(owner),
      startedBy: 'plenum',
      shared: false,
      pid,
      rssBytes,
      cpuPercent: Math.round(cpuSum * 10) / 10,
      uptimeMs,
    });
  }

  const sharedProc = getProc(top, 'shared');
  const sharedPid = Number(sharedProc?.pid);
  if (!hasSharedInstance && Number.isInteger(sharedPid) && sharedPid > 1 && rows.has(sharedPid) && !allPids.has(sharedPid)) {
    hasSharedInstance = true;
    const treePids = collectTreeFromMap(sharedPid, byParent);
    let rssBytes = 0;
    let cpuSum = 0;
    for (const p of treePids) {
      const proc = rows.get(p);
      if (!proc) continue;
      rssBytes += proc.rssBytes;
      cpuSum += proc.cpuPercent;
      allPids.add(p);
    }
    if (!composeClaimed && (COMPOSE_CMD_RE.test(sharedProc.command || '') || COMPOSE_CMD_RE.test(shCfg?.stop || ''))) {
      const compose = await probeDockerCompose(top, {
        command: sharedProc.command || '',
        stopCommand: shCfg?.stop || '',
        at,
        opts,
      });
      if (compose) {
        composeClaimed = true;
        extraRssBytes += compose.rssBytes;
        rssBytes += compose.rssBytes;
        cpuSum += compose.cpuPercent;
      }
    }
    const startedAt = Number(sharedProc.startedAt);
    const uptimeMs = Number.isFinite(startedAt) && startedAt > 0 ? Math.max(0, at - startedAt) : 0;
    instances.push({
      key: '__shared__',
      resource: 'Infrastructure',
      owner: top,
      lane: null,
      startedBy: 'plenum',
      shared: true,
      pid: sharedPid,
      rssBytes,
      cpuPercent: Math.round(cpuSum * 10) / 10,
      uptimeMs,
    });
  }

  if (!hasSharedInstance) {
    const shStatus = opts.sharedStatus !== undefined
      ? opts.sharedStatus
      : (shCfg ? await sharedStatus(top, manifest, { probeExternal: opts.probeExternal ?? (typeof opts.psText !== 'string') }) : null);
    if (
      shStatus?.configured
      && (shStatus.running || shStatus.state === 'external' || shStatus.state === 'ready' || shStatus.state === 'starting')
    ) {
      const startedAt = Number(shStatus.startedAt);
      const recordedUptime = Number.isFinite(startedAt) && startedAt > 0 ? Math.max(0, at - startedAt) : null;
      const ext = await measureExternalService({
        top,
        command: shStatus.command || '',
        stopCommand: shStatus.stopCommand || '',
        readyProbes: shStatus.readyProbes,
        recordedUptime,
        at,
        rows,
        byParent,
        etimes,
        allPids,
        composeClaimed,
        opts,
      });
      if (ext.usedCompose) {
        composeClaimed = true;
        extraRssBytes += ext.composeRssBytes;
      }

      instances.push({
        key: '__shared__',
        resource: 'Infrastructure',
        owner: top,
        lane: null,
        startedBy: shStatus.external ? 'external' : 'plenum',
        shared: true,
        external: Boolean(shStatus.external),
        measured: ext.measured,
        pid: ext.pid,
        rssBytes: ext.rssBytes,
        cpuPercent: ext.cpuPercent,
        uptimeMs: ext.uptimeMs,
      });
    }
  }

  // Outside Plenum: processes working in a lane's folder, and containers tied to a lane.
  const laneExtra = new Map();
  const lanePaths = trees.map((t) => t.path);
  const testMode = typeof opts.psText === 'string';
  if (lanePaths.length && (!testMode || typeof opts.cwdText === 'string')) {
    const cwds = typeof opts.cwdText === 'string' ? parseLsofCwd(opts.cwdText) : await readCwds();
    const found = attributeByCwd({ cwds, rows, lanePaths, skip: allPids });
    for (const [wtPath, { pids, roots }] of found) {
      let rssBytes = 0;
      let cpuSum = 0;
      for (const p of pids) {
        rssBytes += rows.get(p).rssBytes;
        cpuSum += rows.get(p).cpuPercent;
        allPids.add(p);
      }
      if (!lanePids.has(wtPath)) lanePids.set(wtPath, new Set());
      addPids(lanePids.get(wtPath), pids, rows);
      const wt = treeByPath.get(wtPath);
      instances.push({
        key: `__outside__:${wtPath}`,
        resource: 'Other processes',
        kind: 'outside',
        owner: wtPath,
        lane: wt?.lane ?? path.basename(wtPath),
        startedBy: 'outside',
        shared: false,
        pid: roots[0],
        rssBytes,
        cpuPercent: Math.round(cpuSum * 10) / 10,
        uptimeMs: Math.max(0, ...roots.map((r) => etimes.get(r) ?? 0)),
        processes: topProcessNames(pids, rows),
      });
    }
  }
  if (lanePaths.length && (!testMode || Array.isArray(opts.containers))) {
    const containers = Array.isArray(opts.containers) ? opts.containers : await readContainers();
    const laneOfPid = new Map();
    for (const [wtPath, set] of lanePids) for (const p of set) laneOfPid.set(p, wtPath);
    const byLane = attributeContainers(containers, { lanePaths, laneOfPid, claimed: opts.claimedContainers });
    const ids = [...byLane.values()].flat().map((c) => c.id);
    const stats = !ids.length ? new Map() : (opts.containerStats instanceof Map ? opts.containerStats : await readContainerStats(ids));
    for (const [wtPath, list] of byLane) {
      let rssBytes = 0;
      let cpuSum = 0;
      let measured = false;
      for (const c of list) {
        const st = stats.get(c.id);
        if (!st) continue;
        measured = true;
        rssBytes += st.rssBytes;
        cpuSum += st.cpuPercent;
      }
      extraRssBytes += rssBytes;
      if (measured) laneExtra.set(wtPath, { rssBytes, cpuPercent: cpuSum });
      const wt = treeByPath.get(wtPath);
      const oldest = Math.min(...list.map((c) => c.startedAt || Infinity));
      instances.push({
        key: `__containers__:${wtPath}`,
        resource: 'Containers',
        kind: 'containers',
        owner: wtPath,
        lane: wt?.lane ?? path.basename(wtPath),
        startedBy: 'docker',
        shared: false,
        measured,
        pid: null,
        rssBytes: measured ? rssBytes : null,
        cpuPercent: measured ? Math.round(cpuSum * 10) / 10 : null,
        uptimeMs: Number.isFinite(oldest) ? Math.max(0, at - oldest) : null,
        processes: list.map((c) => ({ name: c.name, count: 1, rssBytes: stats.get(c.id)?.rssBytes ?? null })),
      });
    }
  }

  let totalRssBytes = extraRssBytes;
  for (const p of allPids) totalRssBytes += rows.get(p).rssBytes;

  const lanes = [];
  const seenLanes = new Set();
  const pushLane = (wtPath, meta) => {
    const pids = lanePids.get(wtPath) || new Set();
    const extra = laneExtra.get(wtPath);
    if (pids.size === 0 && !extra) return;
    seenLanes.add(wtPath);
    let rssBytes = extra?.rssBytes ?? 0;
    let cpuSum = extra?.cpuPercent ?? 0;
    for (const p of pids) {
      rssBytes += rows.get(p).rssBytes;
      cpuSum += rows.get(p).cpuPercent;
    }
    lanes.push({
      lane: meta?.lane || path.basename(wtPath),
      path: wtPath,
      isPrimary: Boolean(meta?.isPrimary),
      rssBytes,
      cpuPercent: Math.round(cpuSum * 10) / 10,
    });
  };
  for (const t of trees) pushLane(t.path, t);
  for (const owner of [...new Set([...lanePids.keys(), ...laneExtra.keys()])].sort()) {
    if (!seenLanes.has(owner)) pushLane(owner, null);
  }

  return {
    at,
    totalRssBytes,
    budgetBytes,
    instances,
    lanes,
  };
}

/**
 * Per-lane usage for agents and the CLI: what each lane costs, and where it comes from.
 * `sources[].kind`: run (lane run command), resource (a lane.yaml resource), outside (processes working
 * in the lane folder that Plenum did not start), containers (Docker containers tied to the lane).
 * `shared` holds shared services and Protected's baseline backend that lanes borrow; they count once there.
 */
export function laneUsageSummary(usage) {
  if (!usage || usage.unsupported) return { unsupported: true };
  const source = (i) => ({
    name: i.resource === 'run' ? 'run' : i.resource,
    kind: i.kind || (i.resource === 'run' ? 'run' : 'resource'),
    memoryBytes: i.rssBytes ?? null,
    cpuPercent: i.cpuPercent ?? null,
    ...(i.processes ? { processes: i.processes.map(({ name, count, rssBytes }) => ({ name, count, memoryBytes: rssBytes })) } : {}),
  });
  return {
    totalMemoryBytes: usage.totalRssBytes,
    budgetBytes: usage.budgetBytes,
    overBudget: usage.totalRssBytes > usage.budgetBytes,
    lanes: usage.lanes.map((l) => ({
      lane: l.lane,
      path: l.path,
      isPrimary: l.isPrimary,
      memoryBytes: l.rssBytes,
      cpuPercent: l.cpuPercent ?? null,
      sources: usage.instances.filter((i) => i.owner === l.path && !i.shared).map(source),
    })),
    shared: usage.instances.filter((i) => i.shared || !usage.lanes.some((l) => l.path === i.owner)).map(source),
  };
}

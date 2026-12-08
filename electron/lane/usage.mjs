import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { listWorktrees } from '../git/board.mjs';
import {
  baselineOwner,
  canonicalPath,
  collectTreeFromMap as supervisorCollectTreeFromMap,
  getInstances,
  getLanes,
  getProc,
} from './supervisor.mjs';

const PS_LINE_RE = /^\s*(\d+)\s+(\d+)\s+(\d+(?:\.\d+)?)\s+(\d+(?:[.,]\d+)?)\s*$/;
const PS_MAX_BUFFER = 16 * 1024 * 1024;

/** Default memory budget: 70% of physical system RAM. */
export function defaultBudgetBytes() {
  return Math.round(os.totalmem() * 0.7);
}

/**
 * Parse output of `ps -A -o pid=,ppid=,rss=,pcpu=` into process rows (RSS in bytes)
 * and a parent-to-children PID adjacency map. Ignores headers and malformed lines.
 */
export function parsePsOutput(text) {
  const rows = new Map();
  const byParent = new Map();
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
    });
    let kids = byParent.get(ppid);
    if (!kids) {
      kids = [];
      byParent.set(ppid, kids);
    }
    kids.push(pid);
  }
  return { rows, byParent };
}

/** Walk `rootPid` and all descendants from a `byParent` map, guarding cycles and `pid <= 1`. */
export function collectTreeFromMap(rootPid, byParent) {
  return supervisorCollectTreeFromMap(rootPid, byParent, {
    excludeSelf: Number(rootPid) !== process.pid,
  });
}

function readPsOutput() {
  return new Promise((resolve) => {
    execFile('ps', ['-A', '-o', 'pid=,ppid=,rss=,pcpu='], {
      encoding: 'utf8',
      maxBuffer: PS_MAX_BUFFER,
    }, (err, stdout) => {
      resolve(err ? '' : String(stdout || ''));
    });
  });
}

function addPids(targetSet, pids, rows) {
  for (const p of pids) {
    if (rows.has(p)) targetSet.add(p);
  }
}

/**
 * Sample RSS, CPU%, and uptime across all running registered instances and legacy lanes for `root`.
 * Legacy `shared` and `run` process trees are included as instances (Infrastructure / run) so the
 * Resources page never shows a memory total with an empty service list.
 * Runs a single `ps` snapshot per call and deduplicates PIDs when computing `totalRssBytes`.
 */
export async function sampleUsage(root, opts = {}) {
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

  const psText = typeof opts.psText === 'string' ? opts.psText : await readPsOutput();
  const at = Date.now();
  const { rows, byParent } = parsePsOutput(psText);

  const baseOwner = canonicalPath(baselineOwner(top));
  const allPids = new Set();
  const lanePids = new Map();
  const liveInstanceOwners = new Set();
  const instances = [];

  const regInstances = getInstances(top);
  for (const key of Object.keys(regInstances).sort()) {
    const row = regInstances[key];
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

    const owner = row.owner ? canonicalPath(row.owner) : null;
    const shared = Boolean(row.shared);
    const isBaseline = owner === baseOwner;
    const wt = !shared && !isBaseline && owner ? treeByPath.get(owner) : null;
    const lane = shared || isBaseline ? null : (wt ? wt.lane : (owner ? path.basename(owner) : null));

    if (!shared && !isBaseline && owner) {
      liveInstanceOwners.add(owner);
      let set = lanePids.get(owner);
      if (!set) {
        set = new Set();
        lanePids.set(owner, set);
      }
      addPids(set, treePids, rows);
    }

    const startedAt = Number(row.startedAt);
    const uptimeMs = Number.isFinite(startedAt) && startedAt > 0 ? Math.max(0, at - startedAt) : 0;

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
      uptimeMs,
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
  if (Number.isInteger(sharedPid) && sharedPid > 1 && rows.has(sharedPid) && !allPids.has(sharedPid)) {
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

  let totalRssBytes = 0;
  for (const p of allPids) totalRssBytes += rows.get(p).rssBytes;

  const lanes = [];
  const seenLanes = new Set();
  const pushLane = (wtPath, meta) => {
    const pids = lanePids.get(wtPath);
    if (!pids || pids.size === 0) return;
    seenLanes.add(wtPath);
    let rssBytes = 0;
    for (const p of pids) rssBytes += rows.get(p).rssBytes;
    lanes.push({
      lane: meta?.lane || path.basename(wtPath),
      path: wtPath,
      isPrimary: Boolean(meta?.isPrimary),
      rssBytes,
    });
  };
  for (const t of trees) pushLane(t.path, t);
  for (const owner of [...lanePids.keys()].sort()) {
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

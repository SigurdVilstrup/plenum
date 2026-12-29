import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { agentsHome } from './settings.mjs';

/**
 * Hand-off between the MCP process and the desktop app for "an agent asks the user to remove a lane".
 * The MCP side only creates and reads requests; only the app records the outcome.
 */
const ID = /^[0-9a-f-]{36}$/;
export const EXPIRY_MS = 30 * 60 * 1000;

export const approvalsDir = (home = agentsHome()) => path.join(home, 'approvals');
export const validId = (id) => typeof id === 'string' && ID.test(id);

/** Plain one-line text, at most 200 characters. */
export function sanitizeReason(s) {
  return String(s ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim().slice(0, 200);
}

function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function ensureDir(home) {
  const dir = approvalsDir(home);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

const defaultAlive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
};

/** Called by the app on launch; returns a function that removes the marker. */
export function markAppRunning({ home = agentsHome(), pid = process.pid, now = Date.now() } = {}) {
  const file = path.join(ensureDir(home), `app.${pid}.json`);
  writeAtomic(file, { pid, startedAt: now });
  return () => { try { fs.unlinkSync(file); } catch { /* already gone */ } };
}

/** True when a running app wrote a marker. Markers of dead processes are deleted. */
export function appRunning({ home = agentsHome(), isAlive = defaultAlive } = {}) {
  const dir = approvalsDir(home);
  let names;
  try { names = fs.readdirSync(dir); } catch { return false; }
  let live = false;
  for (const n of names) {
    if (!/^app\.\d+\.json$/.test(n)) continue;
    const pid = Number(n.split('.')[1]);
    if (isAlive(pid)) live = true;
    else { try { fs.unlinkSync(path.join(dir, n)); } catch { /* ignore */ } }
  }
  return live;
}

export function read(id, { home = agentsHome() } = {}) {
  if (!validId(id)) return null;
  try {
    const r = JSON.parse(fs.readFileSync(path.join(approvalsDir(home), `${id}.json`), 'utf8'));
    return r && r.id === id && r.kind === 'lane.remove' && Number.isFinite(r.createdAt) ? r : null;
  } catch { return null; }
}

export function list({ home = agentsHome() } = {}) {
  let names;
  try { names = fs.readdirSync(approvalsDir(home)); } catch { return []; }
  return names
    .filter((n) => n.endsWith('.json') && validId(n.slice(0, -5)))
    .map((n) => read(n.slice(0, -5), { home }))
    .filter(Boolean);
}

/** One pending request per lane path: a repeat call reuses it. */
export function createOrReuse({ root, path: lanePath, branch, head = '', reason }, { home = agentsHome(), now = Date.now() } = {}) {
  // A decline holds for a while: asking again in that time gets the same answer, not a new prompt.
  const existing = list({ home }).find((r) => r.path === lanePath && (
    (r.status === 'pending' && now - r.createdAt < EXPIRY_MS)
    || (r.status === 'dismissed' && now - (r.decidedAt || r.createdAt) < EXPIRY_MS)));
  if (existing) return existing;
  const req = {
    id: crypto.randomUUID(), kind: 'lane.remove', root, path: lanePath, branch, head,
    reason: sanitizeReason(reason), createdAt: now, status: 'pending',
  };
  writeAtomic(path.join(ensureDir(home), `${req.id}.json`), req);
  return req;
}

/** App only. Records the outcome of a pending request; returns the request or null. */
export function decide(id, status, { home = agentsHome(), now = Date.now() } = {}) {
  if (status !== 'removed' && status !== 'dismissed') return null;
  const req = read(id, { home });
  if (!req || req.status !== 'pending') return req;
  const next = { ...req, status, decidedAt: now };
  writeAtomic(path.join(approvalsDir(home), `${id}.json`), next);
  return next;
}

/** Poll until the request is decided or the timeout passes; returns the latest request state. */
export async function waitFor(id, { home = agentsHome(), timeoutMs = 45_000, intervalMs = 500 } = {}) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const r = read(id, { home });
    if (!r || r.status !== 'pending' || Date.now() >= end) return r;
    await new Promise((res) => setTimeout(res, Math.min(intervalMs, Math.max(1, end - Date.now()))));
  }
}

/** Decided requests stay a while so a waiting agent can read the answer. */
export const DECIDED_KEEP_MS = 5 * 60_000;

/** Delete answered requests once the agent has had time to read them, and anything past the expiry. */
export function prune({ home = agentsHome(), now = Date.now() } = {}) {
  const dir = approvalsDir(home);
  for (const r of list({ home })) {
    const keep = r.status === 'dismissed' ? EXPIRY_MS : r.status === 'removed' ? DECIDED_KEEP_MS : 0;
    const old = r.status === 'pending' ? now - r.createdAt >= EXPIRY_MS : now - (r.decidedAt || r.createdAt) >= keep;
    if (old) {
      try { fs.unlinkSync(path.join(dir, `${r.id}.json`)); } catch { /* ignore */ }
    }
  }
}

// Free account features: this Mac in your device list (with a running-lane count, never names)
// and your git conventions, synced across your Macs. Works for every signed-in account.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as account from './account.mjs';
import * as secrets from '../lane/secrets.mjs';
import { laneInstructionError, normalizeLanePolicy, writeLanePolicy } from '../agents/lane-policy.mjs';

const DEVICE_KEY = 'FREE_DEVICE';
const POLL_MS = 5 * 60_000;
const ACTIVITY_DEBOUNCE_MS = 3_000;

export const DEFAULT_CONVENTIONS = Object.freeze({
  branchPattern: '<type>/<topic>',
  branchTypes: 'feat, fix, chore', // what <type> may be; the first is the default
  commitStyle: 'any', // any | conventional
  styleCheck: 'warn', // warn | block | off
  secretCheck: 'block', // block | warn | off
  mergeMode: 'merge', // merge | squash | ff | no-commit
  pullDiverged: 'ask', // ask | rebase | merge
  trailers: '',
  agentTrailers: 'keep', // keep | remove | some
  agentTrailersKeep: [], // on some, agents whose credit lines stay
  newLane: '', // '' until picked | ask | branch | task | never | auto
  laneInstruction: '', // what agents follow on auto
});
const CHOICES = {
  commitStyle: ['any', 'conventional'],
  styleCheck: ['warn', 'block', 'off'],
  secretCheck: ['block', 'warn', 'off'],
  mergeMode: ['merge', 'squash', 'ff', 'no-commit'],
  pullDiverged: ['ask', 'rebase', 'merge'],
  agentTrailers: ['keep', 'remove', 'some'],
};

/** Why a branch pattern is unusable, or '' when it is fine. */
export function branchPatternError(p) {
  const s = String(p ?? '').trim();
  if (!s.includes('<topic>')) return 'Include <topic> where the lane name goes.';
  if (s.length > 100) return 'Keep it under 100 characters.';
  const probe = s.replaceAll('<topic>', 'x').replaceAll('<type>', 'x');
  if (/[\s~^:?*[\\]|\.\.|@\{|\/\/|^[-/.]|[/.]$|\.lock(\/|$)/.test(probe)) return 'That isn’t a valid git branch name.';
  return '';
}

const typeList = (t) => String(t ?? '').split(/[\s,]+/).filter(Boolean);

/** Why a branch type list is unusable, or ''. */
export function branchTypesError(t) {
  const list = typeList(t);
  if (!list.length) return 'Add at least one type, e.g. feat.';
  if (list.length > 12) return 'Up to 12 types.';
  if (list.some((x) => !/^[a-z0-9][a-z0-9-]{0,19}$/i.test(x))) return 'Use letters, digits and dashes, separated by commas.';
  return '';
}

/** The types a branch may start with, default first. */
export const branchTypes = (c) => typeList(c?.branchTypes ?? DEFAULT_CONVENTIONS.branchTypes);

/** The branch a new lane gets from the pattern. type must be one of branchTypes; omitted means the first. */
export function laneBranchName(c, topic, type) {
  const types = branchTypes(c);
  if (type && !types.includes(type)) throw new Error(`Unknown branch type "${type}". Use one of: ${types.join(', ')}.`);
  return (c?.branchPattern || DEFAULT_CONVENTIONS.branchPattern).replaceAll('<topic>', topic).replaceAll('<type>', type || types[0]);
}

/** Why trailers are unusable, or ''. One "Token: value" per line. */
export function trailersError(t) {
  const lines = String(t ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length > 10 || String(t ?? '').length > 1000) return 'Up to 10 trailers.';
  if (lines.some((l) => !/^[A-Za-z][A-Za-z0-9-]*: \S.*$/.test(l))) return 'Use one “Token: value” per line, e.g. Signed-off-by: Ada <ada@example.com>.';
  return '';
}

/** Known fields are checked; anything invalid falls back to the default. Fields a newer
 * Plenum added are kept as they are, so an older Mac doesn't wipe them when it saves. */
export function normalizeConventions(input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const out = { ...src, ...DEFAULT_CONVENTIONS, ...normalizeLanePolicy(src) };
  for (const [k, opts] of Object.entries(CHOICES)) if (opts.includes(src[k])) out[k] = src[k];
  if (typeof src.branchPattern === 'string' && !branchPatternError(src.branchPattern)) out.branchPattern = src.branchPattern.trim();
  if (typeof src.branchTypes === 'string' && !branchTypesError(src.branchTypes)) out.branchTypes = typeList(src.branchTypes).join(', ');
  if (typeof src.trailers === 'string' && !trailersError(src.trailers)) {
    out.trailers = src.trailers.split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
  }
  if (Array.isArray(src.agentTrailersKeep)) {
    out.agentTrailersKeep = [...new Set(src.agentTrailersKeep.filter((t) => typeof t === 'string' && t.length <= 40))].slice(0, 50);
  }
  return out;
}

let userId = null;
let deviceId = null;
let devices = null; // last list from the server
let offline = false;
let conv = { userId: null, data: { ...DEFAULT_CONVENTIONS }, version: 0, dirty: false };
let pollTimer = null;
let activityTimer = null;
let hooks = { notify: () => {}, onRemoved: () => {} };
let removedFired = false;

const cacheFile = () => path.join(account.teamDir(), 'conventions.json');

function saveCache() {
  try {
    fs.mkdirSync(account.teamDir(), { recursive: true });
    fs.writeFileSync(cacheFile(), JSON.stringify(conv));
  } catch (err) { console.error('conventions cache:', err); }
  savePolicy();
}

const agentFile = (dir) => path.join(dir, 'agent-conventions.json');

/** The lane rule and commit checks the MCP server applies; only the signed-in account's, none once signed out. */
function savePolicy() {
  try { writeLanePolicy(userId ? conv.data : null, account.teamDir()); } catch (err) { console.error('lane policy:', err); }
  try {
    const f = agentFile(account.teamDir());
    if (!userId) { fs.rmSync(f, { force: true }); return; }
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(`${f}.tmp`, JSON.stringify(conv.data), { mode: 0o600 });
    fs.renameSync(`${f}.tmp`, f);
  } catch (err) { console.error('agent conventions:', err); }
}

/** What agents' commits are checked against: the signed-in account's conventions, else the defaults. */
export function readAgentConventions(dir = account.teamDir()) {
  try { return normalizeConventions(JSON.parse(fs.readFileSync(agentFile(dir), 'utf8'))); } catch { return { ...DEFAULT_CONVENTIONS }; }
}

function loadCache(uid) {
  try {
    const c = JSON.parse(fs.readFileSync(cacheFile(), 'utf8'));
    // Another account's rules never apply to this one.
    if (c?.userId === uid) return { userId: uid, data: normalizeConventions(c.data), version: Number(c.version) || 0, dirty: !!c.dirty };
  } catch { /* none yet */ }
  return { userId: uid, data: { ...DEFAULT_CONVENTIONS }, version: 0, dirty: false };
}

export function deviceName() {
  let name = '';
  if (process.platform === 'darwin') {
    try { name = execFileSync('scutil', ['--get', 'ComputerName'], { encoding: 'utf8', timeout: 2000 }).trim(); } catch { /* fall back */ }
  }
  return (name || os.hostname() || 'Mac').slice(0, 64);
}

async function ensureDevice(uid) {
  const dir = account.teamDir();
  const raw = (await secrets.getMap(dir, [DEVICE_KEY]).catch(() => ({})))[DEVICE_KEY];
  let d = null;
  try { d = JSON.parse(raw); } catch { /* none */ }
  if (d?.userId === uid && d.id) return d.id;
  const id = crypto.randomUUID();
  await secrets.set(dir, DEVICE_KEY, JSON.stringify({ id, userId: uid }));
  return id;
}

/** New sign-in: this Mac gets a fresh device id, so a Mac removed earlier can come back. */
export async function forgetDevice() {
  await secrets.remove(account.teamDir(), DEVICE_KEY).catch(() => {});
}

async function rpc(name, args) {
  const res = await account.rest(`/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = String(data?.message || `Request failed (${res.status})`);
    throw Object.assign(new Error(msg.replace(/^[a-z_]+: /, '')), { status: res.status });
  }
  return data;
}

async function get(p) {
  const res = await account.rest(p);
  if (!res.ok) throw Object.assign(new Error(`Request failed (${res.status})`), { status: res.status });
  return res.json();
}

let countLanes = () => 0;

/** Called by the team host whenever the account is signed in. Safe to call repeatedly. */
export async function start(uid, h) {
  hooks = { ...hooks, ...h };
  if (h?.countLanes) countLanes = h.countLanes;
  if (!uid) return;
  if (uid !== userId) {
    userId = uid;
    deviceId = null;
    devices = null;
    removedFired = false;
    conv = loadCache(uid);
    savePolicy();
  }
  deviceId ??= await ensureDevice(uid);
  clearInterval(pollTimer);
  pollTimer = setInterval(() => sync().catch(() => {}), POLL_MS);
  pollTimer.unref?.();
  await sync().catch(() => {});
}

/** Signing out: take this Mac off the account's list so it doesn't linger there. */
export async function removeSelf() {
  if (!userId || !deviceId) return;
  await rpc('account_device_remove', { p_id: deviceId }).catch(() => {}); // offline: it shows as idle until removed
}

export function stop() {
  clearInterval(pollTimer);
  clearTimeout(activityTimer);
  pollTimer = null;
  userId = null;
  deviceId = null;
  devices = null;
  savePolicy();
}

async function sync() {
  if (!userId) return;
  try {
    await heartbeat();
    if (!userId) return; // removed
    await pullConventions();
    await refreshDevices();
    offline = false;
  } catch (err) {
    offline = true;
    throw err;
  } finally {
    hooks.notify('free');
  }
}

async function heartbeat() {
  const uid = userId;
  const r = await rpc('account_device_heartbeat', { p_id: deviceId, p_name: deviceName(), p_running: Math.min(999, countLanes()) });
  if (userId !== uid) return; // signed out or switched accounts meanwhile
  if (r === 'removed' && !removedFired) {
    removedFired = true;
    stop();
    await hooks.onRemoved();
  }
}

async function refreshDevices() {
  const uid = userId;
  const rows = await get('/rest/v1/account_devices?select=id,name,running_lanes,last_seen_at&removed_at=is.null&order=last_seen_at.desc');
  if (userId !== uid) return;
  devices = rows.map((r) => ({ id: r.id, name: r.name, runningLanes: r.running_lanes, lastSeenAt: r.last_seen_at }));
}

async function pullConventions() {
  if (conv.dirty) return pushConventions();
  const uid = userId;
  const rows = await get('/rest/v1/account_conventions?select=data,version');
  if (userId !== uid) return;
  const row = rows[0];
  if (conv.dirty) return pushConventions(); // edited while the request was out: this Mac's edit wins
  if (row && row.version !== conv.version) {
    conv = { userId, data: normalizeConventions(row.data), version: row.version, dirty: false };
    saveCache();
  }
}

async function pushConventions() {
  const sent = conv.data;
  const uid = userId;
  const v = await rpc('account_conventions_put', { p_data: sent });
  if (userId !== uid) return;
  // An edit made while this was in flight stays dirty and goes out next.
  conv = { ...conv, version: Number(v) || conv.version, dirty: conv.data !== sent };
  saveCache();
}

/** Lanes started or stopped: tell the server soon, batched. */
export function noteLaneActivity() {
  if (!userId) return;
  clearTimeout(activityTimer);
  activityTimer = setTimeout(() => {
    heartbeat().then(refreshDevices).then(() => { offline = false; }, () => { offline = true; }).finally(() => hooks.notify('free'));
  }, ACTIVITY_DEBOUNCE_MS);
  activityTimer.unref?.();
}

/** Devices for Settings → Account. This Mac always shows, with its live count, even offline. */
export async function listDevices({ refresh = false } = {}) {
  if (!userId) return null;
  if (refresh) await refreshDevices().then(() => { offline = false; }, () => { offline = true; });
  const here = { id: deviceId, name: deviceName(), runningLanes: countLanes(), lastSeenAt: new Date().toISOString(), current: true };
  const others = (devices || []).filter((d) => d.id !== deviceId).map((d) => ({ ...d, current: false }));
  return { devices: [here, ...others], offline, loaded: devices !== null };
}

export async function removeDevice(id) {
  if (!userId) throw new Error('Signed out.');
  if (id === deviceId) throw new Error('Use Sign out to remove this Mac.');
  await rpc('account_device_remove', { p_id: id });
  hooks.notify('free');
  return listDevices({ refresh: true });
}

/** The rules in effect, or null when signed out (then Plenum behaves as without an account). */
export function conventions() {
  return userId ? { ...conv.data } : null;
}

export async function setConventions(patch) {
  if (!userId) throw new Error('Sign in to save conventions.');
  const p = patch && typeof patch === 'object' ? patch : {};
  if ('branchPattern' in p && branchPatternError(p.branchPattern)) throw new Error(branchPatternError(p.branchPattern));
  if ('branchTypes' in p && branchTypesError(p.branchTypes)) throw new Error(branchTypesError(p.branchTypes));
  if ('trailers' in p && trailersError(p.trailers)) throw new Error(trailersError(p.trailers));
  if ('laneInstruction' in p && laneInstructionError(p.laneInstruction)) throw new Error(laneInstructionError(p.laneInstruction));
  conv = { ...conv, data: normalizeConventions({ ...conv.data, ...p }), dirty: true };
  saveCache();
  hooks.notify('free');
  // Saved on this Mac either way; sync catches up when back online.
  pushConventions().then(() => { offline = false; }, () => { offline = true; }).finally(() => hooks.notify('free'));
  return conventions();
}

export const isOffline = () => offline;

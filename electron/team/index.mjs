// Plenum Team host: account state, module lifecycle, and the fixed API the signed module gets.
// Everything Team-specific (vault, skills, UI) lives in the downloaded module.
import fs from 'node:fs';
import path from 'node:path';
import * as account from './account.mjs';
import * as free from './free.mjs';
import { lanePolicyText } from '../agents/lane-policy.mjs';
import { createCache, download, resolveBundle, importMain } from './loader.mjs';
import { API_MAJOR, SUPABASE_URL, SUPABASE_KEY } from './config.mjs';
import * as secrets from '../lane/secrets.mjs';
import { emailAvatarHash, listWorktrees } from '../git/board.mjs';
import { appendLiteralExcludes } from '../git/exclude.mjs';
import { git } from '../git/run.mjs';

const HOOK_TIMEOUT_MS = 15_000;
const MODULE_STORE_KEYS = ['TEAM_DEVICE', 'TEAM_USER_KEY', 'TEAM_RECOVERY_PENDING', 'TEAM_SYNC_BASE', 'TEAM_SKILLS', 'TEAM_ACCOUNT_USER'];
const ACCOUNT_USER_KEY = 'TEAM_ACCOUNT_USER';

let host = { listRoots: () => [], notify: () => {}, countLanes: () => 0 };
let acct = { signedIn: false };
let phase = 'signed-out'; // signed-out | inactive | loading | loaded | none | error
let error = null;
let offline = false;
let bundle = null;
let mod = null;
let handlers = new Map();
let prepareHooks = [];
let changeFns = [];
let lifecycleSeq = 0;
let starting = null;
const synced = new Map(); // canonical root -> Set of key names synced to the vault

/** main.mjs supplies open repo roots and a way to tell the renderer something changed. */
export function configure(h) { host = { ...host, ...h }; }

function withTimeout(p, ms, what) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${what} timed out`)), ms); })]).finally(() => clearTimeout(t));
}

function api(userId) {
  const teamRoot = account.teamDir();
  return Object.freeze({
    apiMajor: API_MAJOR,
    userId: userId ?? null,
    dataDir: path.join(teamRoot, 'data'),
    supabase: Object.freeze({ url: SUPABASE_URL, key: SUPABASE_KEY, accessToken: account.accessToken, rest: account.rest }),
    // Small encrypted key/value store for the module's own keys (device keys, sync state).
    store: Object.freeze({
      async get(k) { return (await secrets.getMap(teamRoot, [k]).catch(() => ({})))[k] ?? null; },
      set: (k, v) => secrets.set(teamRoot, k, v),
      remove: (k) => secrets.remove(teamRoot, k),
    }),
    repos: Object.freeze({
      async list() {
        return Promise.all(host.listRoots().map(async (root) => ({
          root,
          origin: await git(['remote', 'get-url', 'origin'], root).then((s) => s.trim()).catch(() => ''),
        })));
      },
    }),
    secrets: Object.freeze({
      listKeys: (root) => secrets.listKeys(root),
      getMap: (root, keys) => secrets.getMap(root, keys),
      set: (root, k, v) => secrets.set(root, k, v),
      remove: (root, k) => secrets.remove(root, k),
      onChange(fn) { changeFns.push(fn); },
      markSynced(root, keys) { synced.set(path.resolve(root), new Set(keys)); host.notify('secrets'); },
    }),
    lanes: Object.freeze({
      async list(root) {
        const { trees } = await listWorktrees(root);
        return trees.map((t, i) => ({ path: t.path, branch: t.branch, isProtected: i === 0 }));
      },
      onPrepare(fn) { prepareHooks.push(fn); },
      exclude: (laneRoot, rels) => appendLiteralExcludes(laneRoot, rels),
      trackedUnder: (laneRoot, prefixes = ['.claude/skills', '.agents/skills']) =>
        git(['ls-files', '--', ...prefixes], laneRoot).then((s) => s.split('\n').filter(Boolean)).catch(() => []),
    }),
    handle(method, fn) { handlers.set(String(method), fn); },
    notify(event) { host.notify(event); },
  });
}

async function unload() {
  try { await mod?.deactivate?.(); } catch (err) { console.error('team module deactivate:', err); }
  mod = null; bundle = null;
  handlers = new Map(); prepareHooks = []; changeFns = [];
  const hadSynced = synced.size > 0;
  synced.clear();
  if (hadSynced) host.notify('secrets');
}

async function purgeModuleStore() {
  const teamRoot = account.teamDir();
  for (const k of MODULE_STORE_KEYS) {
    await secrets.remove(teamRoot, k).catch(() => {});
  }
  try { fs.rmSync(path.join(teamRoot, 'data'), { recursive: true, force: true }); } catch { /* ignore */ }
}

export function status() {
  return {
    signedIn: !!acct.signedIn,
    userId: acct.userId ?? null,
    email: acct.email ?? null,
    avatarHash: acct.signedIn ? emailAvatarHash(acct.email) : '',
    active: acct.active ?? null,
    phase,
    offline,
    version: bundle?.version ?? null,
    error: error ? { code: error.code ?? null, message: error.message } : null,
    conventions: free.conventions(),
    lanePolicyText: lanePolicyText(free.conventions()),
  };
}

/** Free account features run for every signed-in account, active or not. */
function startFree() {
  if (!acct.signedIn || !acct.userId) { free.stop(); return; }
  free.start(acct.userId, {
    countLanes: () => host.countLanes(),
    notify: (event) => host.notify(event),
    onRemoved: async () => {
      await signOut();
      host.notify('removed');
    },
  }).catch((err) => console.error('account sync:', err));
}

async function doStart(seq) {
  const nextAcct = await account.status().catch(() => ({ signedIn: false }));
  if (seq !== lifecycleSeq) return status();
  acct = nextAcct;
  error = null;
  offline = !!acct.offline;
  startFree();
  if (!acct.signedIn) { await unload(); phase = 'signed-out'; return status(); }
  if (acct.active === false) { await unload(); phase = 'inactive'; return status(); }

  const teamRoot = account.teamDir();
  if (acct.userId) {
    const prevUser = (await secrets.getMap(teamRoot, [ACCOUNT_USER_KEY]).catch(() => ({})))[ACCOUNT_USER_KEY] ?? null;
    if (seq !== lifecycleSeq) return status();
    if (prevUser && prevUser !== acct.userId) {
      await unload();
      await purgeModuleStore();
    }
    if (prevUser !== acct.userId) {
      await secrets.set(teamRoot, ACCOUNT_USER_KEY, acct.userId).catch(() => {});
    }
  }

  if (mod) { phase = 'loaded'; return status(); } // new versions load on next launch
  phase = 'loading';
  host.notify('team');
  const r = await resolveBundle({
    cache: createCache(teamRoot),
    fetchLatest: () => (acct.active ? download(account.rest) : Promise.reject(new Error('offline'))),
  });
  if (seq !== lifecycleSeq) return status();
  offline = offline || r.offline;
  error = r.error;
  if (!r.bundle) { phase = error ? 'error' : 'none'; return status(); }
  try {
    const m = await importMain(r.bundle);
    if (seq !== lifecycleSeq) return status();
    bundle = r.bundle;
    mod = m;
    await withTimeout(Promise.resolve(m.activate(api(acct.userId))), HOOK_TIMEOUT_MS, 'Plenum Team start');
    if (seq !== lifecycleSeq) { await unload(); return status(); }
    phase = 'loaded';
  } catch (err) {
    console.error('team module activate:', err);
    await unload();
    error = { code: 'activate', message: 'Plenum Team failed to start. Nothing else was affected.' };
    phase = 'error';
  }
  return status();
}

/** Check the account, then load the newest verified module if allowed. Safe to call repeatedly. */
export async function start() {
  if (starting) return starting;
  const seq = lifecycleSeq;
  starting = doStart(seq).finally(() => { starting = null; });
  return starting;
}

export async function sendCode(email, invite, opts) { await account.sendCode(email, invite, opts); }
export async function createInvite() { return account.createInvite(); }
export function inviteLink(code) { return account.inviteLink(code); }
export async function verifyCode(email, code) {
  lifecycleSeq += 1;
  starting = null;
  await account.verifyCode(email, code);
  free.stop();
  await free.forgetDevice(); // a fresh sign-in is a fresh device, even on a Mac removed earlier
  return start();
}
export const upgradeUrl = () => account.upgradeUrl();

export async function signOut() {
  lifecycleSeq += 1;
  starting = null;
  await unload();
  await free.removeSelf();
  free.stop();
  // Keep the module's keys: they're tagged with the user id, and a different user signing in
  // purges them (start()). Deleting them here could lose a vault whose recovery key isn't saved.
  await account.signOut();
  acct = { signedIn: false };
  phase = 'signed-out';
  error = null;
  offline = false;
  host.notify('team');
  return status();
}

/** Renderer → module RPC. */
export async function call(method, args) {
  const fn = handlers.get(String(method));
  if (!fn) throw new Error('Plenum Team is not loaded.');
  return fn(args);
}

/** Verified renderer files, served by the plenum-mod: protocol. */
export function asset(name) {
  if (!bundle) return null;
  if (name === 'renderer.js') return { body: bundle.renderer ?? '', type: 'text/javascript' };
  if (name === 'panel.css') return { body: bundle.css ?? '', type: 'text/css' };
  return null;
}

/** Called by main.mjs after its secrets IPC handlers change a repo's local secrets. */
export function secretsChanged(root) {
  for (const fn of changeFns) Promise.resolve().then(() => fn({ root })).catch((err) => console.error('team secrets hook:', err));
}

/** Keys in this repo that the vault syncs (for the Secrets page). */
export function syncedKeys(root) { return [...(synced.get(path.resolve(root)) ?? [])]; }

/** Let the module place files (skills) into this repo's lanes. Never blocks or fails the caller. */
export async function prepare(root) {
  if (!prepareHooks.length || !root) return;
  for (const fn of prepareHooks) {
    await withTimeout(Promise.resolve().then(() => fn({ root })), HOOK_TIMEOUT_MS, 'Plenum Team lane hook')
      .catch((err) => console.error('team lane hook:', err));
  }
}

const preparedSeen = new Map(); // root -> marker mtime
/**
 * Repo watcher tick. Lanes made anywhere (app, CLI, MCP) touch .git/plenum-lane-prepared;
 * run lane hooks only when that marker moved, not on every git change.
 */
export function lanesMaybeChanged(root) {
  if (!prepareHooks.length || !root) return;
  let mtime = 0;
  try { mtime = fs.statSync(path.join(root, '.git', 'plenum-lane-prepared')).mtimeMs; } catch { /* no lanes yet */ }
  const key = path.resolve(root);
  if (preparedSeen.get(key) === mtime) return;
  preparedSeen.set(key, mtime);
  prepare(root);
}

export const devices = () => free.listDevices({ refresh: true });
export const removeDevice = (id) => free.removeDevice(String(id ?? ''));
export const conventions = () => free.conventions();
export const setConventions = (patch) => free.setConventions(patch);
export const noteLaneActivity = () => free.noteLaneActivity();

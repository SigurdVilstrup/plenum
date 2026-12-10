import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from '../git/run.mjs';
import { runHome } from '../paths.mjs';

/**
 * `lane.test` results, persisted so they survive restarts and runs from MCP / CLI.
 *
 * - trees: `<git common dir>|<tree>` → { ok, at }. A commit whose tree matches shows "tests passed".
 * - lanes: worktree path → { ok, at, fp }. The board compares `fp` (HEAD + tracked dirty files with
 *   mtime/size) against the lane's current state to say passed / failed / stale without touching git.
 *
 * Only tracked files count: untracked files never reach a commit's tree, and test runs that leave
 * coverage / cache files behind would otherwise read "stale" straight after a pass.
 */

const MAX_TREES = 500;
const MAX_LANES = 200;
const TREE_RE = /^[0-9a-f]{40,64}$/;
const storeFile = () => path.join(runHome(), 'test-trees.json');
// Keep the throwaway index from writing a shared split index or trusting a stale fsmonitor token.
const SAFE = ['-c', 'core.splitIndex=false', '-c', 'core.fsmonitor=false'];

function canon(p) {
  const abs = path.resolve(String(p || ''));
  try { return fs.realpathSync.native(abs); } catch { return abs; }
}

/** Realpath of the repo's common git dir (shared by every worktree of one repo). */
export async function commonDir(cwd) {
  const out = (await git(['rev-parse', '--git-common-dir'], cwd)).trim();
  return canon(path.resolve(cwd, out));
}

/**
 * Tree hash of the working copy's tracked files (index + unstaged edits), as `commit -a` would see it.
 * Works on a copy of the real index in the OS temp dir (never inside .git, which the board watches).
 * @returns {Promise<string|null>}
 */
export async function workingTreeHash(cwd) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-tree-'));
  const env = { GIT_INDEX_FILE: path.join(dir, 'index') };
  try {
    const real = path.resolve(cwd, (await git(['rev-parse', '--git-path', 'index'], cwd)).trim());
    if (!fs.existsSync(real)) return null;
    fs.copyFileSync(real, env.GIT_INDEX_FILE);
    await git([...SAFE, 'add', '-u'], cwd, env);
    const tree = (await git([...SAFE, 'write-tree'], cwd, env)).trim();
    return TREE_RE.test(tree) ? tree : null;
  } catch {
    return null; // e.g. unmerged index: no tree, no record
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Cheap identity of a lane's tracked state: HEAD plus every tracked dirty file with mtime and size.
 * @param {string} cwd worktree
 * @param {string} head HEAD sha
 * @param {Array<{ path: string, code: string }>} dirtyFiles porcelain entries (untracked are skipped)
 */
export function trackedFingerprint(cwd, head, dirtyFiles = []) {
  const parts = dirtyFiles
    .filter((f) => f && f.code !== '??' && f.path)
    .map((f) => {
      let st = 'gone';
      try {
        const s = fs.statSync(path.join(cwd, f.path));
        st = `${Math.floor(s.mtimeMs)}:${s.size}`;
      } catch { /* deleted */ }
      return `${f.path}|${f.code}|${st}`;
    })
    .sort();
  return [String(head || ''), ...parts].join('\n');
}

function readStore() {
  try {
    const data = JSON.parse(fs.readFileSync(storeFile(), 'utf8'));
    return {
      trees: data?.trees && typeof data.trees === 'object' ? data.trees : {},
      lanes: data?.lanes && typeof data.lanes === 'object' ? data.lanes : {},
    };
  } catch {
    return { trees: {}, lanes: {} };
  }
}

const newest = (obj, max) => Object.fromEntries(
  Object.entries(obj).sort((a, b) => (b[1]?.at || 0) - (a[1]?.at || 0)).slice(0, max),
);

/**
 * Remember a finished run. `tree` is what was tested (hashed before the run); `fp` is the lane's
 * fingerprint after it. ponytail: edits made during a run count as tested; per-run watcher if that bites.
 * ponytail: read-modify-write without a lock; app, MCP and CLI rarely finish a test in the same ms.
 */
export function recordTestRun({ cwd, common, tree, fp, ok, at = Date.now() }) {
  const store = readStore();
  if (common && TREE_RE.test(String(tree || ''))) store.trees[`${common}|${tree}`] = { ok: Boolean(ok), at };
  if (cwd) store.lanes[canon(cwd)] = { ok: Boolean(ok), at, fp: String(fp || '') };
  const file = storeFile();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ trees: newest(store.trees, MAX_TREES), lanes: newest(store.lanes, MAX_LANES) }));
    fs.renameSync(tmp, file);
  } catch { /* best effort: a missing record only hides a fact */ }
}

/** @returns {{ ok: boolean, at: number } | null} */
export function lookupTestTree(common, tree) {
  if (!common || !tree) return null;
  return readStore().trees[`${common}|${tree}`] ?? null;
}

/**
 * Hash, run, record. Wraps any test runner returning `{ ok }`; never fails the run on store errors.
 * @param {string} cwd
 * @param {() => Promise<{ ok: boolean, at?: number }>} run
 * @param {() => Promise<string>} fingerprintAfter
 */
export async function withTestRecord(cwd, run, fingerprintAfter) {
  const [tree, common] = await Promise.all([workingTreeHash(cwd), commonDir(cwd).catch(() => null)]);
  const result = await run();
  try {
    const fp = await fingerprintAfter();
    recordTestRun({ cwd, common, tree, fp, ok: result.ok, at: result.at });
  } catch { /* keep the run result */ }
  if (tree) result.tree = tree; // same object the caller cached, so lastTest carries the tree too
  return result;
}

/**
 * Board-side state for a lane, from the persisted record. No git calls.
 * @returns {'passed' | 'failed' | 'stale' | null} null when this worktree was never tested.
 */
export function laneTestState(cwd, head, dirtyFiles) {
  const rec = readStore().lanes[canon(cwd)];
  if (!rec) return null;
  if (rec.fp !== trackedFingerprint(cwd, head, dirtyFiles)) return 'stale';
  return rec.ok ? 'passed' : 'failed';
}

import path from 'node:path';
import fs from 'node:fs';
import { git } from './run.mjs';

/** In-memory pre-apply snapshots for stash conflict Abort (keyed by absolute cwd). */
const stashSnaps = new Map();

export function rememberStashSnap(cwd, snap) {
  const key = path.resolve(cwd);
  if (snap?.sha) stashSnaps.set(key, snap);
  else stashSnaps.delete(key);
}

export function takeStashSnap(cwd) {
  const key = path.resolve(cwd);
  const snap = stashSnaps.get(key) || null;
  stashSnaps.delete(key);
  return snap;
}

export function peekStashSnap(cwd) {
  return stashSnaps.get(path.resolve(cwd)) || null;
}

/** Worktrees paused on a conflicted `git merge --squash` (keyed by absolute cwd), since SQUASH_MSG has no MERGE_HEAD. */
const squashConflicts = new Set();

export function rememberSquashConflict(cwd, on) {
  const key = path.resolve(cwd);
  if (on) squashConflicts.add(key);
  else squashConflicts.delete(key);
}

export function peekSquashConflict(cwd) {
  return squashConflicts.has(path.resolve(cwd));
}

/** Stash commit sha made by a rebase that paused on conflicts (keyed by absolute cwd), so Abort can pop it back. */
const rebaseStashes = new Map();

export function rememberRebaseStash(cwd, sha) {
  rebaseStashes.set(path.resolve(cwd), sha);
}

async function popRebaseStash(cwd) {
  const key = path.resolve(cwd);
  const sha = rebaseStashes.get(key);
  rebaseStashes.delete(key);
  if (!sha) return;
  try {
    const list = await git(['stash', 'list', '--format=%gd %H'], cwd);
    const ref = list.split(/\n/).map((l) => l.split(' ')).find(([, h]) => h === sha)?.[0];
    // Abort restored the original HEAD, so this applies cleanly; if not, the entry stays for Pop stash.
    if (ref) await git(['stash', 'pop', ref], cwd);
  } catch { /* leave the stash in place */ }
}

export async function listConflicts(cwd) {
  try {
    const raw = await git(['diff', '--name-only', '--diff-filter=U'], cwd);
    return raw.split(/\n/).filter(Boolean);
  } catch {
    return [];
  }
}

async function gitDirAbs(cwd) {
  const gitDir = (await git(['rev-parse', '--git-dir'], cwd)).trim();
  return path.isAbsolute(gitDir) ? gitDir : path.join(cwd, gitDir);
}

/**
 * Precedence: rebase → merge → cherry-pick → revert → stash-unmerged.
 */
export async function detectOperation(cwd) {
  try {
    const abs = await gitDirAbs(cwd);
    if (fs.existsSync(path.join(abs, 'rebase-merge')) || fs.existsSync(path.join(abs, 'rebase-apply'))) {
      return 'rebase';
    }
    if (fs.existsSync(path.join(abs, 'MERGE_HEAD'))) return 'merge';
    if (fs.existsSync(path.join(abs, 'CHERRY_PICK_HEAD'))) return 'cherry-pick';
    if (fs.existsSync(path.join(abs, 'REVERT_HEAD'))) return 'revert';
    const conflicts = await listConflicts(cwd);
    if (fs.existsSync(path.join(abs, 'SQUASH_MSG')) && (conflicts.length || peekSquashConflict(cwd))) {
      return 'squash';
    }
    // Stash conflicts have no sequencer head — keep detecting while unmerged OR while a
    // pre-apply snap is still held (so Continue works after the last file is staged).
    if (conflicts.length || peekStashSnap(cwd)) return 'stash';
  } catch { /* ignore */ }
  return null;
}

export async function conflictStatusAt(cwd) {
  const conflicts = await listConflicts(cwd);
  const operation = await detectOperation(cwd);
  return {
    path: cwd,
    conflicts,
    operation,
    canSkip: operation === 'rebase' || operation === 'cherry-pick',
    stashSnap: operation === 'stash' ? Boolean(peekStashSnap(cwd)) : false,
  };
}

export async function conflictContinueAt(cwd) {
  const status = await conflictStatusAt(cwd);
  if (status.conflicts.length) throw new Error('Resolve and stage every conflicted file first.');
  const op = status.operation;
  try {
    if (op === 'rebase' || op === 'rebase-edit') {
      await git(['-c', 'core.editor=true', 'rebase', '--continue'], cwd);
      rebaseStashes.delete(path.resolve(cwd)); // rebase finished; stash stays for Pop stash
    } else if (op === 'merge' || op === 'squash') {
      await git(['-c', 'core.editor=true', 'commit', '--no-edit'], cwd);
      rememberSquashConflict(cwd, false);
    } else if (op === 'cherry-pick') {
      await git(['-c', 'core.editor=true', 'cherry-pick', '--continue'], cwd);
    } else if (op === 'revert') {
      await git(['-c', 'core.editor=true', 'revert', '--continue'], cwd);
    } else if (op === 'stash') {
      // Resolutions are already staged; clear unmerged state is enough (no sequencer).
      takeStashSnap(cwd);
    } else {
      throw new Error('No rebase, merge, cherry-pick, revert, or stash conflict in progress.');
    }
  } catch (e) {
    const again = await conflictStatusAt(cwd);
    if (again.conflicts.length || (again.operation && again.operation !== 'stash')) {
      const err = new Error(e.message || 'Conflict remains.');
      err.code = 'CONFLICT';
      err.conflictRoot = cwd;
      err.conflicts = again.conflicts;
      err.operation = again.operation;
      throw err;
    }
    if (op !== 'stash') throw e;
  }
  return conflictStatusAt(cwd);
}

export async function conflictAbortAt(cwd) {
  const status = await conflictStatusAt(cwd);
  const op = status.operation;
  if (op === 'rebase' || op === 'rebase-edit') {
    await git(['rebase', '--abort'], cwd);
    await popRebaseStash(cwd);
  } else if (op === 'merge') await git(['merge', '--abort'], cwd);
  else if (op === 'squash') {
    await git(['reset', '--merge'], cwd);
    try {
      const abs = await gitDirAbs(cwd);
      fs.rmSync(path.join(abs, 'SQUASH_MSG'), { force: true });
    } catch { /* ignore */ }
    rememberSquashConflict(cwd, false);
  } else if (op === 'cherry-pick') await git(['cherry-pick', '--abort'], cwd);
  else if (op === 'revert') await git(['revert', '--abort'], cwd);
  else if (op === 'stash') {
    const snap = takeStashSnap(cwd);
    if (!snap?.sha) throw new Error('No stash conflict snapshot to restore.');
    await git(['read-tree', '--reset', '-u', snap.sha], cwd);
    await git(['reset', '-q'], cwd);
  } else {
    throw new Error('No rebase, merge, cherry-pick, revert, or stash conflict in progress.');
  }
  return conflictStatusAt(cwd);
}

export async function conflictSkipAt(cwd) {
  const status = await conflictStatusAt(cwd);
  if (status.operation === 'rebase') await git(['rebase', '--skip'], cwd);
  else if (status.operation === 'cherry-pick') await git(['cherry-pick', '--skip'], cwd);
  else throw new Error('Skip is only available during rebase or cherry-pick.');
  const again = await conflictStatusAt(cwd);
  if (again.conflicts.length || again.operation) {
    const err = new Error('Conflict remains after skip.');
    err.code = 'CONFLICT';
    err.conflictRoot = cwd;
    err.conflicts = again.conflicts;
    err.operation = again.operation;
    throw err;
  }
  return again;
}

/** True when stderr/stdout looks like an in-progress conflict from pick/revert/merge/rebase/stash. */
export function isConflictError(err) {
  const msg = `${err?.message || ''} ${err?.stderr || ''}`;
  // Include `path '…' is unmerged` / `needs merge` / `could not write index` — raw git
  // wording that used to leak as toasts instead of opening the conflict walk (#200).
  return /conflict|could not apply|you need to resolve|unmerged paths|is unmerged|needs merge|could not write index|CONFLICT \(/i.test(msg);
}

export function conflictPayload(cwd, conflicts, operation) {
  const err = new Error('Conflict.');
  err.code = 'CONFLICT';
  err.conflictRoot = cwd;
  err.conflicts = conflicts;
  err.operation = operation;
  return err;
}

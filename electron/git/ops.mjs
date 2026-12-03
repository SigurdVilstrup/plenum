import path from 'node:path';
import fs from 'node:fs';
import { git, gitOk } from './run.mjs';
import { loadBoard, PREPARED_STAMP } from './board.mjs';
import { loadManifest, resolvePorts, renderTemplate } from '../lane/manifest.mjs';
import { down, getProc } from '../lane/supervisor.mjs';
import { spawnShellAsync } from '../lane/shell.mjs';
import { manifestPath } from '../paths.mjs';
import {
  listConflicts as listConflictsAt,
  conflictStatusAt,
  conflictContinueAt,
  conflictAbortAt,
  conflictSkipAt,
  rememberStashSnap,
  isConflictError,
  conflictPayload,
} from './conflict.mjs';
import * as undo from './undo.mjs';

function writePreparedStamp(lanePath) {
  const stamp = path.join(lanePath, PREPARED_STAMP);
  fs.mkdirSync(path.dirname(stamp), { recursive: true });
  fs.writeFileSync(stamp, `${new Date().toISOString()}\n`);
}

function assertLane(board, laneIndex) {
  const lane = board.lanes.find((l) => l.index === laneIndex);
  if (!lane) throw new Error('Lane not found.');
  if (lane.isPrimary) throw new Error('Protected checkout. Open this in a lane first.');
  return lane;
}

function assertFeatureName(name) {
  const feature = (name || '').trim().replace(/\s+/g, '-');
  if (!feature) throw new Error('Feature name required.');
  if (/[\/\\]/.test(feature) || feature.includes('..') || feature.startsWith('-')) {
    throw new Error('Feature name cannot contain path separators or "..".');
  }
  return feature;
}

/** `lanesFolder`: relative to the primary checkout, or absolute. */
export async function createLane(root, { name, branch, lanesFolder, existing = false, startPoint = null } = {}) {
  const board = await loadBoard(root);
  const primary = board.lanes[0];
  let branchName = (branch || '').trim();
  let feature;
  if (existing) {
    if (!branchName) throw new Error('Branch required.');
    // origin/foo → ensure local foo tracks it, then use foo
    if (branchName.startsWith('origin/')) {
      const local = branchName.slice('origin/'.length);
      if (!local) throw new Error('Invalid branch name.');
      if (!(await gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${local}`], primary.path))) {
        await git(['branch', '--track', local, branchName], primary.path);
      }
      branchName = local;
    }
    if (branchName.startsWith('-') || branchName.includes('..')) throw new Error('Invalid branch name.');
    if (board.lanes.some((l) => l.branch === branchName)) {
      throw new Error(`Branch ${branchName} already has a lane.`);
    }
    if (!(await gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`], primary.path))) {
      throw new Error(`Branch ${branchName} not found.`);
    }
    feature = assertFeatureName(name || branchName.split('/').pop());
  } else {
    feature = assertFeatureName(name);
    branchName = (branchName || `feat/${feature}`).trim();
    if (!branchName || branchName.startsWith('-') || branchName.includes('..')) {
      throw new Error('Invalid branch name.');
    }
  }
  const lanesDir = path.resolve(primary.path, String(lanesFolder || '').trim() || '.worktrees');
  if (lanesDir === path.resolve(primary.path)) throw new Error('Lanes folder cannot be the checkout itself.');
  const folder = path.join(lanesDir, feature);
  if (!folder.startsWith(lanesDir + path.sep)) throw new Error('Invalid lane folder.');
  if (fs.existsSync(folder)) throw new Error(`Folder already exists: ${folder}`);
  fs.mkdirSync(path.dirname(folder), { recursive: true });
  const exclude = path.join(primary.path, '.git', 'info', 'exclude');
  fs.mkdirSync(path.dirname(exclude), { recursive: true });
  const rel = path.relative(primary.path, lanesDir);
  const stamp = `${rel}/`;
  const excludeText = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
  // Only a folder inside the checkout needs hiding from `git status`.
  if (!rel.startsWith('..') && !path.isAbsolute(rel) && !excludeText.split(/\r?\n/).includes(stamp)) {
    fs.writeFileSync(exclude, `${excludeText}${excludeText && !excludeText.endsWith('\n') ? '\n' : ''}${stamp}\n`);
  }
  const base = String(startPoint || '').trim() || board.teamRef;
  if (existing) {
    await git(['worktree', 'add', folder, branchName], primary.path);
  } else {
    await git(['worktree', 'add', '-b', branchName, folder, base], primary.path);
  }

  try {
    const manifest = await loadManifest(manifestPath(primary.path));
    if (manifest) {
      for (const rel of manifest.env.copy) {
        const src = resolveContained(primary.path, rel, 'primary');
        const dest = resolveContained(folder, rel, 'lane');
        if (!fs.existsSync(src)) throw new Error(`env.copy source missing: ${rel}`);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(src, dest);
      }
      if (manifest.setup) {
        const after = await loadBoard(root);
        const lane = after.lanes.find((l) => path.resolve(l.path) === path.resolve(folder));
        const laneIndex = lane?.index ?? after.lanes.length - 1;
        const ports = resolvePorts(manifest, laneIndex);
        const offset = (manifest.ports?.offset ?? 0) * laneIndex;
        const ctx = { offset, lane: laneIndex, port: ports, ports };
        const env = {
          ...process.env,
          PLENUM_LANE: String(laneIndex),
          PLENUM_OFFSET: String(offset),
        };
        for (const [k, v] of Object.entries(manifest.env.set ?? {})) {
          env[k] = renderTemplate(String(v), ctx);
        }
        await runSetup(renderTemplate(String(manifest.setup), ctx), folder, env);
      }
      writePreparedStamp(folder);
    }
  } catch (err) {
    await git(['worktree', 'remove', '--force', folder], primary.path).catch(() => {});
    if (!existing) await git(['branch', '-D', branchName], primary.path).catch(() => {});
    throw err;
  }
  return loadBoard(root);
}

/** Resolve `rel` under `base`; reject absolute paths and `..` escapes. */
function resolveContained(base, rel, label) {
  if (path.isAbsolute(rel)) throw new Error(`env.copy path escapes ${label}: ${rel}`);
  const root = path.resolve(base);
  const resolved = path.resolve(base, rel);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error(`env.copy path escapes ${label}: ${rel}`);
  }
  return resolved;
}

function runSetup(command, cwd, env) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnShellAsync(command, {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      reject(err);
      return;
    }
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`setup failed (exit ${code}): ${stderr.trim() || '(no stderr)'}`));
    });
  });
}

export async function removeLane(root, laneIndex, { force = false } = {}) {
  // Mutate gate must use Full tier — Light/Medium never authorize `safe`.
  const board = await loadBoard(root, { tier: 'full' });
  const lane = board.lanes.find((l) => l.index === laneIndex);
  if (!lane) throw new Error('Lane not found.');
  if (lane.isPrimary) throw new Error('Can’t remove the protected checkout.');
  if (lane.readiness !== 'safe' && !force) {
    const reasons = [];
    if (lane.dirty) reasons.push(`${lane.dirty} uncommitted file(s)`);
    if (lane.readiness === 'unmerged') reasons.push('branch not safely merged into the team branch');
    else if (lane.readiness === 'working') reasons.push('working tree is dirty');
    throw new Error(`Not safe to remove: ${reasons.join('; ') || 'lane isn’t marked safe'}. Pass force to remove anyway.`);
  }
  // Auto-down if still running so worktree remove doesn't orphan processes/registry.
  if (getProc(board.root, laneIndex)?.running) {
    await down(board.root, laneIndex).catch(() => {});
  }
  const args = ['worktree', 'remove', lane.path];
  if (force || lane.readiness !== 'safe') args.push('--force');
  await git(args, board.root);
  return loadBoard(root);
}

function laneOrPrimary(board, laneIndex) {
  const lane = board.lanes.find((l) => l.index === laneIndex);
  if (!lane) throw new Error('Lane not found.');
  return lane;
}

function selectedDirtyPaths(lane, paths) {
  const requested = [...new Set((Array.isArray(paths) ? paths : []).map((p) => String(p || '')))];
  if (!requested.length) return [];
  const dirty = new Set((lane.dirtyFiles || []).map((f) => f.path));
  for (const file of requested) {
    if (!file || path.isAbsolute(file) || file.split(/[\\/]/).includes('..') || !dirty.has(file)) {
      throw new Error(`File is not a current uncommitted change: ${file || '(empty)'}`);
    }
  }
  return requested;
}

function dirtyHasUnstaged(code) {
  const c = String(code || '  ');
  if (c === '??' || c === '!') return true;
  return (c[1] || ' ') !== ' ';
}

function dirtyHasStaged(code) {
  const x = String(code || '  ')[0];
  return x !== ' ' && x !== '?';
}

/** Stage paths into the index. Empty/omitted paths → every file with an unstaged side. */
export async function stageLaneFiles(root, laneIndex, paths) {
  const board = await loadBoard(root);
  const lane = laneOrPrimary(board, laneIndex);
  const status = await conflictStatusAt(lane.path);
  if (status.operation) throw new Error(`Can’t stage while ${status.operation} is in progress. Resolve conflicts first.`);
  const dirty = lane.dirtyFiles || [];
  const selected = (paths == null || (Array.isArray(paths) && paths.length === 0))
    ? dirty.filter((f) => dirtyHasUnstaged(f.code)).map((f) => f.path)
    : selectedDirtyPaths(lane, paths);
  if (!selected.length) return board;
  await git(['add', '--', ...selected], lane.path);
  return loadBoard(root);
}

/** Unstage paths from the index. Empty/omitted paths → every file with a staged side. */
export async function unstageLaneFiles(root, laneIndex, paths) {
  const board = await loadBoard(root);
  const lane = laneOrPrimary(board, laneIndex);
  const status = await conflictStatusAt(lane.path);
  if (status.operation) throw new Error(`Can’t unstage while ${status.operation} is in progress. Resolve conflicts first.`);
  const dirty = lane.dirtyFiles || [];
  let selected = (paths == null || (Array.isArray(paths) && paths.length === 0))
    ? dirty.filter((f) => dirtyHasStaged(f.code)).map((f) => f.path)
    : selectedDirtyPaths(lane, paths);
  // Only paths that still have an index side — avoid noisy restore on pure worktree dirt.
  if (selected.length) {
    const staged = new Set(dirty.filter((f) => dirtyHasStaged(f.code)).map((f) => f.path));
    selected = selected.filter((p) => staged.has(p));
  }
  if (!selected.length) return board;
  await git(['restore', '--staged', '--', ...selected], lane.path);
  return loadBoard(root);
}

/**
 * Commit.
 * - `paths` omitted/null → stage all dirty then commit (graph WIP / tests).
 * - `paths` [] → commit the index only (changes panel with staging UI).
 * - `paths` […] → path-scoped add + commit.
 */
export async function commitLane(root, laneIndex, message, paths) {
  const board = await loadBoard(root);
  const lane = laneOrPrimary(board, laneIndex);
  const status = await conflictStatusAt(lane.path);
  if (status.operation) throw new Error(`Can’t commit while ${status.operation} is in progress. Resolve conflicts first.`);
  const msg = (message || '').trim();
  if (!msg) throw new Error('Commit message required.');
  if (paths === undefined || paths === null) {
    await git(['add', '-A'], lane.path);
    await git(['commit', '-m', msg], lane.path);
  } else if (!paths.length) {
    try {
      await git(['commit', '-m', msg], lane.path);
    } catch (e) {
      const text = e?.message || String(e);
      if (/nothing to commit|no changes added|nothing added to commit/i.test(text)) {
        throw new Error('Nothing staged to commit. Stage files with + first.');
      }
      throw e;
    }
  } else {
    const selected = selectedDirtyPaths(lane, paths);
    await git(['add', '--', ...selected], lane.path);
    await git(['commit', '-m', msg, '--', ...selected], lane.path);
  }
  return loadBoard(root);
}

export async function revertLaneChanges(root, laneIndex, paths) {
  const board = await loadBoard(root);
  const lane = laneOrPrimary(board, laneIndex);
  const selected = selectedDirtyPaths(lane, paths);
  if (!selected.length) throw new Error('Select at least one uncommitted file.');
  const tracked = selected.filter((file) => (lane.dirtyFiles || []).find((f) => f.path === file)?.code !== '??');
  const untracked = selected.filter((file) => (lane.dirtyFiles || []).find((f) => f.path === file)?.code === '??');
  if (tracked.length) await git(['restore', '--source=HEAD', '--staged', '--worktree', '--', ...tracked], lane.path);
  if (untracked.length) await git(['clean', '-f', '--', ...untracked], lane.path);
  return loadBoard(root);
}

/**
 * Push the lane tip to origin.
 * Default is a normal fast-forward push for every lane.
 * Opt into rewrite via `{ force: 'lease'|'force' }` or `{ forceWithLease: true }` (UI uses Settings forcePushMode).
 * Primary never force-pushes.
 */
export async function pushLane(root, laneIndex, opts = {}) {
  const board = await loadBoard(root);
  const lane = laneOrPrimary(board, laneIndex);
  const forceOpt = opts.forceWithLease === true ? 'lease' : opts?.force;
  const mode = normalizeForcePush(forceOpt);
  if (mode && lane.isPrimary) throw new Error('Protected primary never force-pushes.');
  // Never default feature lanes to lease — Push must stay a plain git push.
  const flags = forcePushFlags(mode, { defaultLease: false });
  try {
    await git(['push', ...flags, '-u', 'origin', 'HEAD'], lane.path);
  } catch (e) {
    try {
      await git(['push', ...flags], lane.path);
    } catch (e2) {
      throw annotatePushReject(e2, lane.branch || 'HEAD', { force: mode });
    }
  }
  return loadBoard(root);
}

/** Push every local branch (`git push --all`). Explicit sheet/palette only. */
export async function pushAllBranches(root, laneIndex) {
  const board = await loadBoard(root);
  const lane = laneOrPrimary(board, laneIndex);
  await git(['push', '--all'], lane.path);
  return loadBoard(root);
}

export async function pullLane(root, laneIndex, opts = {}) {
  const board = await loadBoard(root);
  const lane = laneOrPrimary(board, laneIndex);
  const ref = lane.isPrimary ? board.teamBranch : lane.branch;
  if (!ref) throw new Error('Can’t pull a detached HEAD.');
  const mode = String(opts?.mode || 'ff-only').toLowerCase();
  if (lane.isPrimary && mode !== 'ff-only') {
    throw new Error('Protected only fast-forwards. Create a lane, or reset to origin… from the diverge sheet.');
  }
  if (!['ff-only', 'rebase', 'merge'].includes(mode)) throw new Error('Invalid pull mode.');
  const onProgress = typeof opts?.onProgress === 'function' ? opts.onProgress : null;
  // Dirty trees auto-stash then pop so pull never dead-ends (#153), same idea as checkout (#136).
  let stashed = false;
  if (lane.dirty > 0) {
    onProgress?.('stash');
    await git(['stash', 'push', '-u', '-m', `plenum: pull ${ref}`], lane.path);
    stashed = true;
  }
  try {
    onProgress?.('pull');
    // Feature rebase/merge pulls the team tip into the current branch; ff-only
    // still tracks the lane's own upstream ref when present.
    const upstream = (mode === 'rebase' || mode === 'merge') && !lane.isPrimary
      ? board.teamBranch
      : ref;
    const pullArgs = mode === 'ff-only'
      ? ['pull', '--ff-only', 'origin', upstream]
      : mode === 'rebase'
        ? ['pull', '--rebase', 'origin', upstream]
        : ['pull', '--no-rebase', 'origin', upstream];
    await git(pullArgs, lane.path);
  } catch (e) {
    const msg = e?.message || String(e);
    if (/would be overwritten|local changes/i.test(msg)) {
      throw new Error('Can’t pull: uncommitted changes would be overwritten. Commit or stash first.');
    }
    const conflicts = await listConflictsAt(lane.path);
    if (conflicts.length || isConflictError(e)) {
      throw conflictPayload(lane.path, conflicts, mode === 'rebase' ? 'rebase' : 'merge');
    }
    if (lane.isPrimary) {
      throw new Error(`${msg}\nProtected only fast-forwards. Create a lane from here, or reset to origin…`);
    }
    throw new Error(`${msg}\nTry Pull with rebase, or Rebase onto…`);
  } finally {
    if (stashed) {
      onProgress?.('pop');
      try {
        const snap = await undo.snapshotLane(root, lane.index);
        rememberStashSnap(lane.path, snap);
        await git(['stash', 'pop', 'stash@{0}'], lane.path);
        rememberStashSnap(lane.path, null);
      } catch (e) {
        // Pull already landed. Keep snap so Abort can restore post-pull tree;
        // stash entry remains for Pop stash / conflict walk when pop conflicts.
        if (!(await listConflictsAt(lane.path)).length && !isConflictError(e)) {
          rememberStashSnap(lane.path, null);
        }
      }
    }
  }
  return loadBoard(root);
}

export async function rebaseLane(root, laneIndex, onto) {
  const board = await loadBoard(root);
  const lane = assertLane(board, laneIndex);
  const target = String(onto || '').trim() || board.teamRef;
  if (target.startsWith('-') || target.includes('..')) throw new Error('Invalid rebase target.');
  try {
    await git(['rebase', target], lane.path);
  } catch (e) {
    const conflicts = await listConflicts(lane.path);
    if (conflicts.length) {
      const err = new Error('Rebase paused on conflicts.');
      err.code = 'CONFLICT';
      err.conflicts = conflicts;
      err.operation = 'rebase';
      err.conflictRoot = lane.path;
      throw err;
    }
    throw e;
  }
  return loadBoard(root);
}

function assertBranchName(name, label = 'Branch') {
  const n = String(name || '').trim();
  if (!n) throw new Error(`${label} required.`);
  if (n.startsWith('-') || n.includes('..') || /\s/.test(n)) throw new Error(`Invalid ${String(label).toLowerCase()} name.`);
  return n;
}

/** Ensure local tracking branch exists for origin/foo; return local short name. */
async function ensureLocalBranch(cwd, branch) {
  let name = assertBranchName(branch);
  if (name.startsWith('origin/')) {
    const local = name.slice('origin/'.length);
    if (!local) throw new Error('Invalid branch name.');
    if (!(await gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${local}`], cwd))) {
      if (!(await gitOk(['show-ref', '--verify', '--quiet', `refs/remotes/${name}`], cwd))) {
        throw new Error(`Remote branch ${name} not found.`);
      }
      await git(['branch', '--track', local, name], cwd);
    }
    return local;
  }
  if (!(await gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${name}`], cwd))) {
    if (await gitOk(['show-ref', '--verify', '--quiet', `refs/remotes/origin/${name}`], cwd)) {
      await git(['branch', '--track', name, `origin/${name}`], cwd);
      return name;
    }
    throw new Error(`Branch ${name} not found.`);
  }
  return name;
}

/**
 * Fast-forward a local branch tip from origin without checking it out (#40).
 * Remote-only names (`origin/foo`) just refresh the remote-tracking tip via fetch.
 */
export async function updateBranchFromRemote(root, { branch } = {}) {
  const board = await loadBoard(root);
  let name = assertBranchName(branch);
  if (name.startsWith('origin/')) {
    const short = name.slice('origin/'.length);
    if (!short) throw new Error('Invalid branch name.');
    await git(['fetch', 'origin', short], board.root);
    return loadBoard(root);
  }
  const holder = board.lanes.find((l) => l.branch === name);
  if (holder) {
    throw new Error(`${name} is checked out in ${holder.isPrimary ? 'primary' : `lane ${holder.name}`}. Pull there instead.`);
  }
  if (!(await gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${name}`], board.root))) {
    throw new Error(`Local branch ${name} not found.`);
  }
  if (!(await gitOk(['show-ref', '--verify', '--quiet', `refs/remotes/origin/${name}`], board.root))) {
    throw new Error(`No origin/${name}. Fetch or set upstream first.`);
  }
  // `src:dst` without + is fast-forward only - refuses diverge.
  try {
    await git(['fetch', 'origin', `${name}:${name}`], board.root);
  } catch (e) {
    const msg = e?.message || String(e);
    if (/non-fast-forward|rejected|failed to update/i.test(msg)) {
      throw new Error(`${name} has diverged from origin/${name}. Check it out and pull or rebase.`);
    }
    throw e;
  }
  return loadBoard(root);
}

/** Push a local tip to origin (no checkout required). Sets upstream on first push. */
export async function pushBranchToRemote(root, { branch, force } = {}) {
  const board = await loadBoard(root);
  const name = assertBranchName(branch);
  if (name.startsWith('origin/')) throw new Error('That tip is already on origin. Nothing to push.');
  if (!(await gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${name}`], board.root))) {
    throw new Error(`Local branch ${name} not found.`);
  }
  const mode = normalizeForcePush(force);
  const flags = forcePushFlags(mode, { defaultLease: false });
  try {
    await git(['push', ...flags, '-u', 'origin', name], board.root);
  } catch (e) {
    throw annotatePushReject(e, name, { force: mode });
  }
  return loadBoard(root);
}

function normalizeForcePush(force) {
  if (force === true || force === 'force') return 'force';
  if (force === 'lease') return 'lease';
  return null;
}

function forcePushFlags(mode, { defaultLease = false } = {}) {
  if (mode === 'force') return ['--force'];
  if (mode === 'lease' || (!mode && defaultLease)) return ['--force-with-lease'];
  return [];
}

function annotatePushReject(err, name, { force } = {}) {
  const msg = err?.message || String(err);
  if (force === 'lease' && /stale info|remote.*(contain|have).*(work|commits)|fetch first|lease/i.test(msg)) {
    const e = new Error(`Force push with lease refused — origin moved for ${name}.`);
    e.code = 'FORCE_LEASE_REJECTED';
    e.cause = err;
    return e;
  }
  if (/non-fast-forward|rejected|stale info|failed to push|fetch first/i.test(msg)) {
    const e = new Error(
      `${name} was rejected by origin (non-fast-forward). Pull or force push.`,
    );
    e.code = 'PUSH_REJECTED';
    e.cause = err;
    return e;
  }
  return err;
}

/** Check out a branch in the chosen worktree (lane or primary). Open as lane is separate.
 * Dirty trees auto-stash then pop so a switch never dead-ends on uncommitted work (#136). */
export async function checkoutBranch(root, { branch, laneIndex = 0 } = {}) {
  const board = await loadBoard(root);
  const lane = board.lanes.find((l) => l.index === laneIndex);
  if (!lane) throw new Error('Lane not found.');
  const local = await ensureLocalBranch(board.root, branch);
  const holder = board.lanes.find((l) => l.branch === local);
  if (holder && holder.index !== lane.index) {
    throw new Error(`${local} is already checked out in ${holder.isPrimary ? 'primary' : `lane ${holder.name}`}. Select that worktree.`);
  }
  if (lane.branch === local) return board;
  let stashed = false;
  if (lane.dirty) {
    await git(['stash', 'push', '-u', '-m', `plenum: switch ${lane.branch} → ${local}`], lane.path);
    stashed = true;
  }
  await git(['checkout', local], lane.path);
  if (stashed) {
    try {
      const snap = await undo.snapshotLane(root, lane.index);
      rememberStashSnap(lane.path, snap);
      await git(['stash', 'pop', 'stash@{0}'], lane.path);
      rememberStashSnap(lane.path, null);
    } catch (e) {
      if (!(await listConflictsAt(lane.path)).length && !isConflictError(e)) {
        rememberStashSnap(lane.path, null);
      }
      // Checkout already landed. Leave the stash entry for Pop stash / conflict walk.
    }
  }
  return loadBoard(root);
}

export async function renameBranch(root, from, to) {
  const board = await loadBoard(root);
  const src = assertBranchName(from, 'Current branch');
  const dest = assertBranchName(to, 'New branch');
  if (src === board.teamBranch) throw new Error(`Cannot rename team branch ${board.teamBranch}.`);
  if (src === dest) return board;
  if (await gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${dest}`], board.root)) {
    throw new Error(`Branch ${dest} already exists.`);
  }
  // Rename works from any worktree; prefer primary path.
  await git(['branch', '-m', src, dest], board.root);
  return loadBoard(root);
}

export async function deleteBranch(root, name, { force = false, remote = false } = {}) {
  const board = await loadBoard(root);
  let ref = assertBranchName(name);
  if (remote || ref.startsWith('origin/')) {
    const short = ref.startsWith('origin/') ? ref.slice(7) : ref;
    if (short === board.teamBranch) throw new Error(`Cannot delete remote team branch ${short}.`);
    await git(['push', 'origin', '--delete', short], board.root);
    return loadBoard(root);
  }
  if (ref === board.teamBranch) throw new Error(`Cannot delete team branch ${ref}.`);
  const holder = board.lanes.find((l) => l.branch === ref);
  if (holder) throw new Error(`Branch ${ref} is checked out in ${holder.isPrimary ? 'primary' : `lane ${holder.name}`}.`);
  await git(['branch', force ? '-D' : '-d', ref], board.root);
  return loadBoard(root);
}

export async function mergeLaneIntoMain(root, laneIndex, { mode = 'merge', into } = {}) {
  const board = await loadBoard(root);
  const lane = assertLane(board, laneIndex);
  const targetName = String(into || '').trim() || board.teamBranch;
  let target = board.lanes.find((l) => l.branch === targetName || l.name === targetName);
  // Default Finish/merge into Protected’s checkout when the tip isn’t open elsewhere.
  if (!target && targetName === board.teamBranch) target = board.lanes[0];
  if (!target) {
    throw new Error(`No worktree checked out for ${targetName}. Open that branch first.`);
  }
  if (target.index === lane.index) throw new Error('Cannot merge a lane into itself.');
  if (target.dirty) throw new Error(`${targetName} has uncommitted work. Clean it before merging.`);
  if (lane.dirty) throw new Error('Lane has uncommitted work.');
  if (target.isPrimary && targetName === board.teamBranch && !target.onTeamBranch) {
    throw new Error(`Primary must be on ${board.teamBranch} before merging.`);
  }
  let args;
  if (mode === 'ff') {
    args = ['merge', '--ff-only', lane.branch];
  } else if (mode === 'squash') {
    args = ['merge', '--squash', lane.branch];
  } else if (mode === 'no-commit') {
    args = ['merge', '--no-commit', '--no-ff', lane.branch];
  } else {
    args = ['merge', '--no-ff', '-m', `Merge branch '${lane.branch}'`, lane.branch];
  }
  try {
    await git(args, target.path);
  } catch (e) {
    const conflicts = await listConflicts(target.path);
    if (conflicts.length) {
      const err = new Error(`Merge paused on conflicts in ${targetName}.`);
      err.code = 'CONFLICT';
      err.conflicts = conflicts;
      err.operation = 'merge';
      err.conflictRoot = target.path;
      throw err;
    }
    throw e;
  }
  return loadBoard(root);
}

/** Merge → stop → remove. `remove: false` keeps the worktree after merge. */
export async function finishLane(root, laneIndex, { mode = 'merge', into, remove = true } = {}) {
  const before = await loadBoard(root);
  const lane = before.lanes.find((l) => l.index === laneIndex);
  if (!lane) throw new Error('Lane not found.');
  const branch = lane.branch;
  const lanePath = lane.path;
  let board = await mergeLaneIntoMain(root, laneIndex, { mode, into });
  const still = board.lanes.find((l) => path.resolve(l.path) === path.resolve(lanePath) || l.branch === branch);
  const idx = still?.index ?? laneIndex;
  if (still && getProc(board.root, idx)?.running) {
    await down(board.root, idx).catch(() => {});
  }
  if (remove && still && !still.isPrimary) {
    board = await removeLane(root, still.index, { force: true });
  }
  return board;
}

/** Re-apply env.copy + setup for an existing worktree (Repair / Open as lane). */
export async function repairLane(root, laneIndex) {
  const board = await loadBoard(root);
  const lane = board.lanes.find((l) => l.index === laneIndex);
  if (!lane) throw new Error('Lane not found.');
  const primary = board.lanes[0];
  const manifest = await loadManifest(manifestPath(primary.path));
  if (!manifest) throw new Error('No .plenum/lane.yaml — run Lane setup first.');
  for (const rel of manifest.env.copy) {
    const src = resolveContained(primary.path, rel, 'primary');
    const dest = resolveContained(lane.path, rel, 'lane');
    if (!fs.existsSync(src)) throw new Error(`env.copy source missing: ${rel}`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
  if (manifest.setup) {
    const ports = resolvePorts(manifest, laneIndex);
    const offset = (manifest.ports?.offset ?? 0) * laneIndex;
    const ctx = { offset, lane: laneIndex, port: ports, ports };
    const env = {
      ...process.env,
      PLENUM_LANE: String(laneIndex),
      PLENUM_OFFSET: String(offset),
    };
    for (const [k, v] of Object.entries(manifest.env.set ?? {})) {
      env[k] = renderTemplate(String(v), ctx);
    }
    await runSetup(renderTemplate(String(manifest.setup), ctx), lane.path, env);
  }
  writePreparedStamp(lane.path);
  return loadBoard(root);
}

export async function listConflicts(cwd) {
  return listConflictsAt(cwd);
}

export { conflictStatusAt };

export async function conflictStatus(root, laneIndex, conflictRoot) {
  if (conflictRoot) return conflictStatusAt(path.resolve(conflictRoot));
  const board = await loadBoard(root);
  const lane = board.lanes.find((l) => l.index === laneIndex);
  if (!lane) throw new Error('Lane not found.');
  for (const candidate of [lane.path, board.lanes[0].path]) {
    const status = await conflictStatusAt(candidate);
    if (status.operation || status.conflicts.length) return status;
  }
  return conflictStatusAt(lane.path);
}

export async function conflictStage(root, laneIndex, file, conflictRoot) {
  const status = await conflictStatus(root, laneIndex, conflictRoot);
  await git(['add', '--', file], status.path);
  return conflictStatusAt(status.path);
}

export async function conflictContinue(root, laneIndex, conflictRoot) {
  const status = await conflictStatus(root, laneIndex, conflictRoot);
  try {
    await conflictContinueAt(status.path);
  } catch (e) {
    if (e.code === 'CONFLICT') {
      return {
        conflict: true,
        conflicts: e.conflicts || [],
        operation: e.operation,
        conflictRoot: status.path,
        path: status.path,
      };
    }
    const again = await conflictStatusAt(status.path);
    if (again.conflicts.length || again.operation) {
      return {
        conflict: true,
        conflicts: again.conflicts,
        operation: again.operation,
        conflictRoot: status.path,
        path: status.path,
      };
    }
    throw e;
  }
  return loadBoard(root);
}

export async function conflictAbort(root, laneIndex, conflictRoot) {
  const status = await conflictStatus(root, laneIndex, conflictRoot);
  await conflictAbortAt(status.path);
  return loadBoard(root);
}

export async function conflictSkip(root, laneIndex, conflictRoot) {
  const status = await conflictStatus(root, laneIndex, conflictRoot);
  try {
    await conflictSkipAt(status.path);
  } catch (e) {
    if (e.code === 'CONFLICT') {
      return {
        conflict: true,
        conflicts: e.conflicts || [],
        operation: e.operation,
        conflictRoot: status.path,
        path: status.path,
      };
    }
    throw e;
  }
  return loadBoard(root);
}

export async function stashLane(root, laneIndex) {
  const board = await loadBoard(root);
  const lane = laneOrPrimary(board, laneIndex);
  if (!lane.dirty) throw new Error('Nothing to stash.');
  await git(['stash', 'push', '-u', '-m', `plenum: ${lane.name}`], lane.path);
  return loadBoard(root);
}

async function applyStashRef(root, laneIndex, ref, { pop }) {
  const board = await loadBoard(root);
  const lane = laneOrPrimary(board, laneIndex);
  if (!board.stashCount) throw new Error(pop ? 'No stash to pop.' : 'No stash to apply.');
  const target = String(ref || 'stash@{0}').trim();
  if (!/^stash@\{\d+\}$/.test(target)) throw new Error('Invalid stash ref.');
  const snap = await undo.snapshotLane(root, lane.index);
  rememberStashSnap(lane.path, snap);
  try {
    await git(['stash', pop ? 'pop' : 'apply', target], lane.path);
  } catch (e) {
    if (isConflictError(e)) {
      const conflicts = await listConflictsAt(lane.path);
      throw conflictPayload(lane.path, conflicts, 'stash');
    }
    rememberStashSnap(lane.path, null);
    throw e;
  }
  rememberStashSnap(lane.path, null);
  return loadBoard(root);
}

export async function stashPopLane(root, laneIndex, ref = 'stash@{0}') {
  return applyStashRef(root, laneIndex, ref, { pop: true });
}

export async function stashApplyLane(root, laneIndex, ref = 'stash@{0}') {
  return applyStashRef(root, laneIndex, ref, { pop: false });
}

export async function stashDropLane(root, laneIndex, ref = 'stash@{0}') {
  const board = await loadBoard(root);
  laneOrPrimary(board, laneIndex);
  if (!board.stashCount) throw new Error('No stash to drop.');
  const target = String(ref || 'stash@{0}').trim();
  if (!/^stash@\{\d+\}$/.test(target)) throw new Error('Invalid stash ref.');
  await git(['stash', 'drop', target], board.lanes[0].path);
  return loadBoard(root);
}

export async function stashClearLane(root, laneIndex) {
  const board = await loadBoard(root);
  laneOrPrimary(board, laneIndex);
  if (!board.stashCount) throw new Error('No stash to clear.');
  await git(['stash', 'clear'], board.lanes[0].path);
  return loadBoard(root);
}

export async function stashShow(root, ref = 'stash@{0}') {
  const board = await loadBoard(root);
  const cwd = board.lanes[0]?.path || root;
  const target = String(ref || 'stash@{0}').trim();
  if (!/^stash@\{\d+\}$/.test(target)) throw new Error('Invalid stash ref.');
  let nameStatus = '';
  try { nameStatus = await git(['stash', 'show', '--name-status', '--include-untracked', target], cwd); } catch { /* empty */ }
  const files = nameStatus.split(/\n/).filter(Boolean).map((line) => {
    const tab = line.indexOf('\t');
    if (tab < 0) return null;
    return { code: line.slice(0, tab), path: line.slice(tab + 1) };
  }).filter(Boolean);
  return { ref: target, files };
}

const SHA_RE = /^[0-9a-f]{7,40}$/i;
const RESET_MODES = new Set(['soft', 'mixed', 'hard', 'merge', 'keep']);

function assertSha(sha) {
  const s = String(sha || '').trim();
  if (!SHA_RE.test(s)) throw new Error('Invalid commit id.');
  return s;
}

async function tipOnRemote(cwd, tip) {
  return Boolean((await git(['branch', '-r', '--contains', tip], cwd)).trim());
}

export async function amendLane(root, laneIndex, { message = '', noEdit = false } = {}) {
  const board = await loadBoard(root);
  const lane = laneOrPrimary(board, laneIndex);
  const tip = (await git(['rev-parse', 'HEAD'], lane.path)).trim();
  const published = await tipOnRemote(lane.path, tip);
  if (lane.isPrimary && published) {
    throw new Error('Protected tip is already on a remote. Revert commit… or create a lane instead of amending.');
  }
  if (noEdit) {
    await git(['commit', '--amend', '--no-edit'], lane.path);
  } else {
    const msg = String(message || '').trim();
    if (!msg) throw new Error('Amend message required.');
    await git(['commit', '--amend', '-m', msg], lane.path);
  }
  return loadBoard(root);
}

export async function resetLane(root, laneIndex, { sha, mode = 'mixed', ackHard = false } = {}) {
  const board = await loadBoard(root);
  const lane = laneOrPrimary(board, laneIndex);
  const target = assertSha(sha);
  const m = String(mode || 'mixed').toLowerCase();
  if (!RESET_MODES.has(m)) throw new Error('Invalid reset mode.');
  const tip = (await git(['rev-parse', 'HEAD'], lane.path)).trim();
  const published = await tipOnRemote(lane.path, tip);
  if (lane.isPrimary && m === 'hard') throw new Error('Protected checkout never hard-resets.');
  if (lane.isPrimary && published) {
    throw new Error('Protected tip is already on a remote. Revert commit… or create a lane instead of resetting.');
  }
  if (m === 'hard' && lane.dirty && !ackHard) {
    throw new Error('Hard reset with local changes needs confirmation.');
  }
  await undo.rememberReset(root, lane.index, { mode: m });
  await git(['reset', `--${m}`, target], lane.path);
  return loadBoard(root);
}

export async function revertCommitLane(root, laneIndex, sha) {
  const board = await loadBoard(root);
  const lane = laneOrPrimary(board, laneIndex);
  const target = assertSha(sha);
  try {
    await git(['-c', 'core.editor=true', 'revert', '--no-edit', target], lane.path);
  } catch (e) {
    const conflicts = await listConflictsAt(lane.path);
    if (conflicts.length || isConflictError(e)) {
      throw conflictPayload(lane.path, conflicts, 'revert');
    }
    throw e;
  }
  return loadBoard(root);
}

export async function cherryPickLane(root, laneIndex, sha) {
  const board = await loadBoard(root);
  const lane = laneOrPrimary(board, laneIndex);
  if (!lane.branch) throw new Error('Detach or create a branch before cherry-picking.');
  const target = assertSha(sha);
  try {
    await git(['cherry-pick', target], lane.path);
  } catch (e) {
    const conflicts = await listConflictsAt(lane.path);
    if (conflicts.length || isConflictError(e)) {
      throw conflictPayload(lane.path, conflicts, 'cherry-pick');
    }
    throw e;
  }
  return loadBoard(root);
}

export async function checkoutCommitLane(root, laneIndex, sha) {
  const board = await loadBoard(root);
  const lane = assertLane(board, laneIndex);
  const target = assertSha(sha);
  await git(['checkout', '--detach', target], lane.path);
  return loadBoard(root);
}

export async function branchAtCommit(root, laneIndex, { sha, name, checkout = true } = {}) {
  const board = await loadBoard(root);
  const lane = laneOrPrimary(board, laneIndex);
  const target = assertSha(sha);
  const branch = assertBranchName(name);
  await git(['branch', branch, target], lane.path);
  if (checkout) await git(['checkout', branch], lane.path);
  return loadBoard(root);
}

export async function copyBranchLane(root, laneIndex, { name, sha } = {}) {
  const board = await loadBoard(root);
  const lane = laneOrPrimary(board, laneIndex);
  const branch = assertBranchName(name);
  const tip = sha ? assertSha(sha) : (lane.head || (await git(['rev-parse', 'HEAD'], lane.path)).trim());
  await git(['branch', branch, tip], lane.path);
  return loadBoard(root);
}

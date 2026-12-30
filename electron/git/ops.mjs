import path from 'node:path';
import fs from 'node:fs';
import { git, gitOk } from './run.mjs';
import { listWorktrees, loadBoard, postRemoteBoard, postWorktreeBoard, PREPARED_STAMP, resolveLaneContext, resolveRepoContext, teamBranch } from './board.mjs';
import { buildLaneEnv, loadManifest, renderTemplate } from '../lane/manifest.mjs';
import { readAvailableSecrets } from '../lane/secrets.mjs';
import { down, ensurePortSlot, getProc, isPrereqDone, markPrereqDone, releasePortSlot } from '../lane/supervisor.mjs';
import { spawnShellAsync } from '../lane/shell.mjs';
import { manifestPath } from '../paths.mjs';
import {
  listConflicts as listConflictsAt,
  conflictStatusAt,
  conflictContinueAt,
  conflictAbortAt,
  conflictSkipAt,
  rememberStashSnap,
  rememberRebaseStash,
  rememberSquashConflict,
  isConflictError,
  conflictPayload,
  detectOperation,
} from './conflict.mjs';
import * as undo from './undo.mjs';

function writePreparedStamp(lanePath) {
  const stamp = path.join(lanePath, PREPARED_STAMP);
  fs.mkdirSync(path.dirname(stamp), { recursive: true });
  fs.writeFileSync(stamp, `${new Date().toISOString()}\n`);
}

function assertLaneObj(lane) {
  if (!lane) throw new Error('Lane not found.');
  if (lane.isPrimary) throw new Error('Protected checkout. Open this in a lane first.');
  return lane;
}

async function hasAnyDirty(cwd) {
  try {
    return Boolean((await git(['status', '--porcelain'], cwd)).trim());
  } catch {
    return false;
  }
}

async function hasAnyStash(cwd) {
  try {
    return Boolean((await git(['stash', 'list', '-n', '1'], cwd)).trim());
  } catch {
    return false;
  }
}

function assertFeatureName(name) {
  const feature = (name || '').trim().replace(/\s+/g, '-');
  if (!feature) throw new Error('Name required.');
  if (/[\/\\]/.test(feature) || feature.includes('..') || feature.startsWith('-')) {
    throw new Error('Name cannot contain path separators or "..".');
  }
  return feature;
}

/** `lanesFolder`: relative to the primary checkout, or absolute. */
function skipWorkingTreePath(rel, extraSkip = []) {
  const p = String(rel || '').replace(/\\/g, '/');
  if (!p || p === '.') return true;
  const parts = p.split('/');
  if (parts.includes('.git') || parts.includes('node_modules') || parts.includes('.worktrees')) return true;
  if (p === '.plenum/prepared') return true;
  return extraSkip.some((dir) => dir && (p === dir || p.startsWith(`${dir}/`)));
}

function parseStatusZ(text) {
  const parts = String(text || '').split('\0').filter((row) => row.length);
  const rows = [];
  for (let i = 0; i < parts.length; i++) {
    const row = parts[i];
    if (row.length < 3) continue;
    const code = row.slice(0, 2);
    const rest = row.slice(3);
    const renamed = code[0] === 'R' || code[0] === 'C' || code[1] === 'R' || code[1] === 'C';
    if (renamed) {
      rows.push({ code, oldPath: rest, path: parts[++i] || rest });
    } else {
      rows.push({ code, path: rest });
    }
  }
  return rows;
}

/**
 * Copy uncommitted files from Protected into a new lane.
 * A worktree starts from committed HEAD, so first-run wiring that is still dirty
 * would otherwise miss the test lane.
 */
export async function copyWorkingTree(src, dest, { skipDirs = [] } = {}) {
  const extraSkip = skipDirs.map((dir) => String(dir || '').replace(/\\/g, '/').replace(/\/+$/, '')).filter(Boolean);
  const raw = await git(['status', '--porcelain=v1', '-z', '-uall'], src);
  for (const row of parseStatusZ(raw)) {
    if (row.oldPath && !skipWorkingTreePath(row.oldPath, extraSkip)) {
      const old = containedLanePath(dest, row.oldPath);
      try { fs.rmSync(old, { force: true }); } catch { /* already gone */ }
    }
    if (!row.path || skipWorkingTreePath(row.path, extraSkip)) continue;
    const from = containedLanePath(src, row.path);
    const to = containedLanePath(dest, row.path);
    const deleted = row.code.includes('D') && !fs.existsSync(from);
    if (deleted) {
      try { fs.rmSync(to, { force: true, recursive: true }); } catch { /* already gone */ }
      continue;
    }
    if (!fs.existsSync(from)) continue;
    const st = fs.lstatSync(from);
    if (st.isDirectory()) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }
}

export async function createLane(root, { name, branch, lanesFolder, existing = false, startPoint = null, fromWorkingTree = false, onProgress, runSetup: runSetupHook } = {}) {
  const ctx = await resolveRepoContext(root, { needTeam: true });
  const primary = ctx.lanes[0];
  let branchName = (branch || '').trim();
  let feature;
  if (existing) {
    if (!branchName) throw new Error('Branch required.');
    // origin/foo → ensure local foo tracks it, then use foo
    if (branchName.startsWith('origin/')) {
      const local = branchName.slice('origin/'.length);
      if (!local || local.startsWith('-') || local.includes('..') || /\s/.test(local)) throw new Error('Invalid branch name.');
      if (!(await gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${local}`], primary.path))) {
        await git(['branch', '--track', local, branchName], primary.path);
      }
      branchName = local;
    }
    if (branchName.startsWith('-') || branchName.includes('..')) throw new Error('Invalid branch name.');
    if (ctx.lanes.some((l) => l.branch === branchName)) {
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
  const base = fromWorkingTree ? 'HEAD' : (String(startPoint || '').trim() || ctx.teamRef);
  if (startPoint && !fromWorkingTree && (base.startsWith('-') || base.includes('..') || /\s/.test(base))) {
    throw new Error('Invalid base ref.');
  }
  onProgress?.('Creating worktree…');
  if (existing) {
    await git(['worktree', 'add', folder, branchName], primary.path);
  } else {
    if (startPoint && !fromWorkingTree) {
      await git(['rev-parse', '--verify', '--end-of-options', `${base}^{commit}`], primary.path);
    }
    // --no-track: base is usually origin/main; tracking it would make the lane's ↑↓ mean "vs main", not "vs its own remote".
    await git(['worktree', 'add', '--no-track', '-b', branchName, folder, base], primary.path);
  }

  try {
    if (fromWorkingTree) {
      onProgress?.('Copying uncommitted files…');
      const skip = [];
      if (!rel.startsWith('..') && !path.isAbsolute(rel)) skip.push(rel.replace(/\\/g, '/'));
      await copyWorkingTree(primary.path, folder, { skipDirs: skip });
    }
    const manifest = await loadManifest(manifestPath(primary.path));
    if (manifest) {
      const { trees } = await listWorktrees(primary.path);
      const laneIndex = trees.findIndex((t) => path.resolve(t.path) === path.resolve(folder));
      const resolvedIdx = laneIndex >= 0 ? laneIndex : trees.length - 1;
      const portSlot = await ensurePortSlot(primary.path, folder, { trees, manifest, checkFree: true, strictSlots: true });
      await prepareWorktreeEnvAndSetup({
        primaryPath: primary.path,
        worktreePath: folder,
        laneIndex: resolvedIdx,
        label: branchName,
        portSlot,
        manifest,
        onProgress,
        runSetupHook,
      });
    }
  } catch (err) {
    await releasePortSlot(primary.path, folder).catch(() => {});
    let removed = false;
    try {
      await git(['worktree', 'remove', '--force', folder], primary.path);
      removed = true;
    } catch {
      try { fs.rmSync(folder, { recursive: true, force: true }); } catch { /* best effort */ }
    }
    if (!removed) await git(['worktree', 'prune'], primary.path).catch(() => {});
    if (!existing) await git(['branch', '-D', branchName], primary.path).catch(() => {});
    throw err;
  }
  // `createdPath` lets callers pick the new lane out of the board.
  return { ...(await loadBoard(root, { tier: 'local' })), createdPath: folder };
}

/**
 * The baseline's own checkout: a detached worktree at `dir` on the base branch's last commit,
 * prepared like a lane (env.copy, prereq, setup). Lanes that borrow the baseline then run
 * committed code, never the primary checkout's uncommitted edits. The stamp is written last
 * and removed before a move, so a half-prepared checkout is never used. Throws on failure.
 */
export async function ensureBaselineTree(top, manifest, { dir, portSlot, onProgress } = {}) {
  if (!Number.isInteger(portSlot)) throw new Error('Baseline port slot missing.');
  const { name } = await teamBranch(top);
  const rev = (await git(['rev-parse', '--verify', '--end-of-options', `refs/heads/${name}^{commit}`], top)).trim();
  if (!/^[0-9a-f]{40,64}$/.test(rev)) throw new Error(`No commit for ${name}.`);

  const parent = path.dirname(dir);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  fs.chmodSync(parent, 0o700);
  pruneOrphanBaselines(parent, dir);
  const real = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
  const listed = (await git(['worktree', 'list', '--porcelain'], top)).split('\n')
    .filter((l) => l.startsWith('worktree ')).map((l) => real(l.slice(9)));
  const st = fs.lstatSync(dir, { throwIfNoEntry: false });
  const ours = Boolean(st?.isDirectory()) && listed.includes(real(dir));
  if (!ours) {
    // Anything else at this path (a link, a stray folder) is not trusted: start over.
    if (st) fs.rmSync(dir, { recursive: true, force: true });
    await git(['worktree', 'prune'], top);
    onProgress?.('Creating the baseline checkout…');
    await git(['worktree', 'add', '--detach', dir, rev], top);
  }
  fs.chmodSync(dir, 0o700);

  const stamp = path.join(dir, PREPARED_STAMP);
  const head = (await git(['rev-parse', 'HEAD'], dir)).trim();
  if (head === rev && fs.existsSync(stamp)) return { cwd: dir, rev };
  fs.rmSync(stamp, { force: true });
  if (head !== rev) await git(['checkout', '--detach', '--force', rev], dir);
  await prepareWorktreeEnvAndSetup({
    primaryPath: top, worktreePath: dir, laneIndex: null, label: 'baseline', portSlot, manifest, onProgress, private: true,
  });
  return { cwd: dir, rev };
}

/**
 * Remove baseline checkouts whose repo is gone (deleted or moved), so they and their copied env
 * files don't pile up. A checkout without its `.git` file may be mid-create and is left alone,
 * and so is one whose repo's parent folder is missing (an unmounted drive, not a deleted repo).
 */
export function pruneOrphanBaselines(parent, keep = null) {
  let names = [];
  try { names = fs.readdirSync(parent); } catch { return; }
  for (const name of names) {
    const dir = path.join(parent, name);
    if (keep && path.resolve(dir) === path.resolve(keep)) continue;
    let gitdir;
    try { gitdir = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(path.join(dir, '.git'), 'utf8'))?.[1]?.trim(); } catch { continue; }
    if (!gitdir) continue;
    const meta = path.resolve(dir, gitdir); // <repo>/.git/worktrees/<name>
    if (fs.existsSync(meta) || !fs.existsSync(path.resolve(meta, '../../../..'))) continue;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Resolve a git status path under a lane folder. Absolute paths and `..` are rejected. */
function containedLanePath(base, rel) {
  if (!rel || path.isAbsolute(rel)) throw new Error('Working tree path escapes the lane.');
  const root = path.resolve(base);
  const resolved = path.resolve(base, rel);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error('Working tree path escapes the lane.');
  }
  return resolved;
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

/** `private`: copied files are readable by the current user only. */
async function prepareWorktreeEnvAndSetup({
  primaryPath,
  worktreePath,
  laneIndex,
  label,
  portSlot,
  manifest,
  onProgress,
  runSetupHook,
  private: ownerOnly = false,
}) {
  if (manifest.env.copy.length) onProgress?.('Copying env…');
  for (const rel of manifest.env.copy) {
    const src = resolveContained(primaryPath, rel, 'primary');
    const dest = resolveContained(worktreePath, rel, 'lane');
    if (!fs.existsSync(src)) throw new Error(`env.copy source missing: ${rel}`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    // Never copy through a link the checkout brought along, at the file or a folder above it.
    const realTree = fs.realpathSync(worktreePath);
    const realDir = fs.realpathSync(path.dirname(dest));
    if (realDir !== realTree && !realDir.startsWith(realTree + path.sep)) throw new Error(`env.copy path escapes lane: ${rel}`);
    if (fs.lstatSync(dest, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(dest);
    fs.copyFileSync(src, dest);
    if (ownerOnly) fs.chmodSync(dest, 0o600);
  }
  const secrets = await readAvailableSecrets(primaryPath, manifest);
  const { env, ctx: ctxVars } = buildLaneEnv(manifest, portSlot, process.env, { secrets });
  if (manifest.prereq && !isPrereqDone(primaryPath, manifest.prereq)) {
    const prereqCmd = renderTemplate(String(manifest.prereq), ctxVars);
    if (runSetupHook) {
      await runSetupHook(prereqCmd, worktreePath, env, { root: primaryPath, laneIndex, label, secretNames: Object.keys(secrets) });
    } else {
      onProgress?.('Running prerequisite…');
      await runSetup(prereqCmd, worktreePath, env, 'prereq');
    }
    await markPrereqDone(primaryPath, manifest.prereq);
  }
  if (manifest.setup) {
    const setupCmd = renderTemplate(String(manifest.setup), ctxVars);
    if (runSetupHook) {
      await runSetupHook(setupCmd, worktreePath, env, { root: primaryPath, laneIndex, label, secretNames: Object.keys(secrets) });
    } else {
      onProgress?.('Running setup…');
      await runSetup(setupCmd, worktreePath, env, 'setup');
    }
  }
  writePreparedStamp(worktreePath);
  // The stamp lives outside .git, so the repo watcher never sees it. Touch a file it does,
  // so an open board moves this worktree into Lanes even when the create came from MCP.
  try { fs.writeFileSync(path.join(primaryPath, '.git', 'plenum-lane-prepared'), `${Date.now()}\n`); } catch { /* best effort */ }
}

function runSetup(command, cwd, env, label = 'setup') {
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
      else reject(new Error(`${label} failed (exit ${code}): ${stderr.trim() || '(no stderr)'}`));
    });
  });
}

/**
 * `expectPath`: refuse unless the lane at `laneIndex` is still that folder.
 * `cleanOnly`: let git refuse when the folder has any changes or untracked files.
 */
export async function removeLane(root, laneIndex, { force = false, skipLoadBoard = false, expectPath = null, cleanOnly = false } = {}) {
  // Mutate gate must evaluate real `isPatchMerged` readiness (`local` or `full`).
  const ctx = force
    ? await resolveLaneContext(root, laneIndex)
    : await loadBoard(root, { tier: 'local' });
  const lane = force ? ctx.lane : ctx.lanes.find((l) => l.index === laneIndex);
  if (!lane) throw new Error('Lane not found.');
  if (lane.isPrimary) throw new Error('Can’t remove the protected checkout.');
  if (expectPath && lane.path !== expectPath) throw new Error('That lane changed. Nothing was removed.');
  if (!force && lane.readiness !== 'safe') {
    const reasons = [];
    if (lane.dirty) reasons.push(`${lane.dirty} uncommitted file(s)`);
    if (lane.readiness === 'unmerged') reasons.push('branch not safely merged into the team branch');
    else if (lane.readiness === 'working') reasons.push('working tree is dirty');
    throw new Error(`Not safe to remove: ${reasons.join('; ') || 'lane isn’t marked safe'}. Pass force to remove anyway.`);
  }
  // Auto-down if still running so worktree remove doesn't orphan processes/registry.
  if (getProc(ctx.root, lane.path)?.running) {
    await down(ctx.root, lane.path).catch(() => {});
  }
  const args = ['worktree', 'remove', lane.path];
  if (!cleanOnly && (force || lane.readiness !== 'safe')) args.push('--force');
  await git(args, ctx.root);
  await releasePortSlot(ctx.root, lane.path).catch(() => {});
  if (skipLoadBoard) return null;
  // `removedLane` lets callers say which lane went without returning the whole board.
  const removedLane = { index: lane.index, name: lane.name, branch: lane.branch, path: lane.path };
  return { ...(await loadBoard(root, { tier: 'local' })), removedLane };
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
  const { lane } = await resolveLaneContext(root, laneIndex, { needDirty: true });
  const status = await conflictStatusAt(lane.path);
  if (status.operation) throw new Error(`Can’t stage while ${status.operation} is in progress. Resolve conflicts first.`);
  const dirty = lane.dirtyFiles || [];
  const selected = (paths == null || (Array.isArray(paths) && paths.length === 0))
    ? dirty.filter((f) => dirtyHasUnstaged(f.code)).map((f) => f.path)
    : selectedDirtyPaths(lane, paths);
  if (!selected.length) return postWorktreeBoard(root, lane.path);
  await git(['add', '--', ...selected], lane.path);
  return postWorktreeBoard(root, lane.path);
}

/** Unstage paths from the index. Empty/omitted paths → every file with a staged side. */
export async function unstageLaneFiles(root, laneIndex, paths) {
  const { lane } = await resolveLaneContext(root, laneIndex, { needDirty: true });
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
  if (!selected.length) return postWorktreeBoard(root, lane.path, { hasDirtyHint: dirty.length > 0 ? true : null });
  await git(['restore', '--staged', '--', ...selected], lane.path);
  return postWorktreeBoard(root, lane.path);
}

/**
 * Commit.
 * - `paths` omitted/null → stage all dirty then commit (graph WIP / tests).
 * - `paths` [] → commit the index only (changes panel with staging UI).
 * - `paths` […] → path-scoped add + commit.
 */
export async function commitLane(root, laneIndex, message, paths) {
  const needDirty = Array.isArray(paths) && paths.length > 0;
  const { lane } = await resolveLaneContext(root, laneIndex, { needDirty });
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
  return loadBoard(root, { tier: 'local' });
}

export async function revertLaneChanges(root, laneIndex, paths) {
  const { lane } = await resolveLaneContext(root, laneIndex, { needDirty: true });
  const status = await conflictStatusAt(lane.path);
  if (status.operation) {
    throw new Error(`Can’t discard while ${status.operation} is in progress. Resolve conflicts first.`);
  }
  const selected = selectedDirtyPaths(lane, paths);
  if (!selected.length) throw new Error('Select at least one uncommitted file.');
  const tracked = selected.filter((file) => (lane.dirtyFiles || []).find((f) => f.path === file)?.code !== '??');
  const untracked = selected.filter((file) => (lane.dirtyFiles || []).find((f) => f.path === file)?.code === '??');
  if (tracked.length) await git(['restore', '--source=HEAD', '--staged', '--worktree', '--', ...tracked], lane.path);
  if (untracked.length) await git(['clean', '-f', '--', ...untracked], lane.path);
  return postWorktreeBoard(root, lane.path);
}

/**
 * Push the lane tip to origin.
 * Default is a normal fast-forward push for every lane.
 * Opt into rewrite via `{ force: 'lease'|'force' }` or `{ forceWithLease: true }` (UI uses Settings forcePushMode).
 * Primary never force-pushes.
 */
export async function pushLane(root, laneIndex, opts = {}) {
  const { lane } = await resolveLaneContext(root, laneIndex);
  const forceOpt = opts.forceWithLease === true ? 'lease' : opts?.force;
  const mode = normalizeForcePush(forceOpt);
  if (mode && lane.isPrimary) throw new Error('Protected primary never force-pushes.');
  const onProgress = typeof opts?.onProgress === 'function' ? opts.onProgress : null;
  onProgress?.('Pushing to origin…');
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
  return postRemoteBoard(root);
}

/** Push every local branch (`git push --all`). Explicit sheet/palette only. */
export async function pushAllBranches(root, laneIndex) {
  const { lane } = await resolveLaneContext(root, laneIndex);
  await git(['push', '--all'], lane.path);
  return postRemoteBoard(root);
}

export async function pullLane(root, laneIndex, opts = {}) {
  const ctx = await resolveLaneContext(root, laneIndex, { needDirty: true, needTeam: true });
  const { lane } = ctx;
  const ref = lane.isPrimary ? ctx.teamBranch : lane.branch;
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
      ? ctx.teamBranch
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
  return postRemoteBoard(root);
}

export async function rebaseLane(root, laneIndex, onto, opts = {}) {
  const ctx = await resolveLaneContext(root, laneIndex, { needTeam: true });
  const lane = assertLaneObj(ctx.lane);
  if (lane.detached || !lane.branch) throw new Error('Check out a branch on this lane before rebasing.');
  const target = String(onto || '').trim() || ctx.teamRef;
  if (target.startsWith('-') || target.includes('..') || /\s/.test(target)) throw new Error('Invalid rebase target.');
  // Already mid-rebase/merge: stashing would fail ("could not write index"), so resume the conflict walk instead.
  const inProgress = await detectOperation(lane.path);
  if (inProgress) throw conflictPayload(lane.path, await listConflictsAt(lane.path), inProgress);
  // Dirty trees auto-stash then pop, same as pull (#153) and checkout (#136).
  let stashed = false;
  if (await hasAnyDirty(lane.path)) {
    opts?.onProgress?.('Stashing…');
    await git(['stash', 'push', '-u', '-m', `plenum: rebase ${lane.branch}`], lane.path);
    stashed = true;
  }
  let paused = false;
  try {
    opts?.onProgress?.('Rebasing…');
    await git(['rebase', target], lane.path);
  } catch (e) {
    const conflicts = await listConflictsAt(lane.path);
    if (conflicts.length || isConflictError(e)) {
      // Abort pops the stash back (conflict.mjs); finishing the walk leaves it for Pop stash.
      paused = true;
      if (stashed) rememberRebaseStash(lane.path, (await git(['rev-parse', 'stash@{0}'], lane.path)).trim());
      throw conflictPayload(lane.path, conflicts, 'rebase');
    }
    throw e;
  } finally {
    if (stashed && !paused) {
      opts?.onProgress?.('Restoring stash…');
      try {
        const snap = await undo.snapshotLane(root, lane.index);
        rememberStashSnap(lane.path, snap);
        await git(['stash', 'pop', 'stash@{0}'], lane.path);
        rememberStashSnap(lane.path, null);
      } catch (e) {
        // Rebase landed. Keep the stash entry for Pop stash / conflict walk when pop conflicts.
        if (!(await listConflictsAt(lane.path)).length && !isConflictError(e)) rememberStashSnap(lane.path, null);
      }
    }
  }
  return loadBoard(root, { tier: 'local' });
}

/** Merge any local or remote-tracking branch into a non-primary lane's current branch. */
export async function mergeBranchIntoLane(root, laneIndex, branch, opts = {}) {
  const ctx = await resolveLaneContext(root, laneIndex);
  const lane = assertLaneObj(ctx.lane);
  if (lane.detached || !lane.branch) throw new Error('Check out a branch on this lane before merging.');
  const target = assertBranchName(branch);
  if (target === lane.branch) throw new Error('Cannot merge a branch into itself.');
  const active = await conflictStatusAt(lane.path);
  if (active?.operation || active?.conflicts?.length) {
    throw new Error('Resolve or abort the current conflict before merging.');
  }
  if (await hasAnyDirty(lane.path)) throw new Error('Lane has uncommitted work. Commit or stash before merging.');
  await git(['rev-parse', '--verify', '--end-of-options', `${target}^{commit}`], lane.path);
  opts?.onProgress?.('Merging…');
  try {
    await git(['-c', 'core.editor=true', 'merge', '--no-edit', target], lane.path);
  } catch (e) {
    const conflicts = await listConflictsAt(lane.path);
    if (conflicts.length || isConflictError(e)) {
      throw conflictPayload(lane.path, conflicts, 'merge');
    }
    throw e;
  }
  return loadBoard(root, { tier: 'local' });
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
  const ctx = await resolveRepoContext(root);
  let name = assertBranchName(branch);
  if (name.startsWith('origin/')) {
    const short = name.slice('origin/'.length);
    if (!short) throw new Error('Invalid branch name.');
    await git(['fetch', 'origin', short], ctx.root);
    return postRemoteBoard(root);
  }
  const holder = ctx.lanes.find((l) => l.branch === name);
  if (holder) {
    throw new Error(`${name} is checked out in ${holder.isPrimary ? 'primary' : `lane ${holder.name}`}. Pull there instead.`);
  }
  if (!(await gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${name}`], ctx.root))) {
    throw new Error(`Local branch ${name} not found.`);
  }
  if (!(await gitOk(['show-ref', '--verify', '--quiet', `refs/remotes/origin/${name}`], ctx.root))) {
    throw new Error(`No origin/${name}. Fetch or set upstream first.`);
  }
  // `src:dst` without + is fast-forward only - refuses diverge.
  try {
    await git(['fetch', 'origin', `${name}:${name}`], ctx.root);
  } catch (e) {
    const msg = e?.message || String(e);
    if (/non-fast-forward|rejected|failed to update/i.test(msg)) {
      throw new Error(`${name} has diverged from origin/${name}. Check it out and pull or rebase.`);
    }
    throw e;
  }
  return postRemoteBoard(root);
}

/** Push a local tip to origin (no checkout required). Sets upstream on first push. */
export async function pushBranchToRemote(root, { branch, force } = {}) {
  const ctx = await resolveRepoContext(root);
  const name = assertBranchName(branch);
  if (name.startsWith('origin/')) throw new Error('That tip is already on origin. Nothing to push.');
  if (!(await gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${name}`], ctx.root))) {
    throw new Error(`Local branch ${name} not found.`);
  }
  const mode = normalizeForcePush(force);
  const flags = forcePushFlags(mode, { defaultLease: false });
  try {
    await git(['push', ...flags, '-u', 'origin', name], ctx.root);
  } catch (e) {
    throw annotatePushReject(e, name, { force: mode });
  }
  return postRemoteBoard(root);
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
 * Dirty trees auto-stash then pop so a switch never dead-ends on uncommitted work (#136).
 * Mid-merge/rebase/etc. opens the conflict walk instead of dumping git stderr (#200). */
export async function checkoutBranch(root, { branch, laneIndex = 0, onProgress } = {}) {
  const ctx = await resolveLaneContext(root, laneIndex, { needDirty: true });
  const { lane } = ctx;
  const local = await ensureLocalBranch(ctx.root, branch);
  const holder = ctx.lanes.find((l) => l.branch === local);
  if (holder && holder.index !== lane.index) {
    throw new Error(`${local} is already checked out in ${holder.isPrimary ? 'primary' : `lane ${holder.name}`}. Select that worktree.`);
  }
  if (lane.branch === local) return loadBoard(root, { tier: 'local' });
  const paused = await detectOperation(lane.path);
  if (paused) throw conflictPayload(lane.path, await listConflictsAt(lane.path), paused);
  let stashed = false;
  if (lane.dirty) {
    onProgress?.('Stashing…');
    try {
      await git(['stash', 'push', '-u', '-m', `plenum: switch ${lane.branch} → ${local}`], lane.path);
    } catch (e) {
      const conflicts = await listConflictsAt(lane.path);
      if (conflicts.length || isConflictError(e)) {
        throw conflictPayload(lane.path, conflicts, (await detectOperation(lane.path)) || 'merge');
      }
      throw e;
    }
    stashed = true;
  }
  onProgress?.('Switching branch…');
  try {
    await git(['checkout', local], lane.path);
  } catch (e) {
    const conflicts = await listConflictsAt(lane.path);
    if (conflicts.length || isConflictError(e)) {
      throw conflictPayload(lane.path, conflicts, (await detectOperation(lane.path)) || 'merge');
    }
    throw e;
  }
  if (stashed) {
    onProgress?.('Restoring stash…');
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
  return loadBoard(root, { tier: 'local' });
}

export async function renameBranch(root, from, to) {
  const ctx = await resolveRepoContext(root, { needTeam: true });
  const src = assertBranchName(from, 'Current branch');
  const dest = assertBranchName(to, 'New branch');
  if (src === ctx.teamBranch) throw new Error(`Cannot rename team branch ${ctx.teamBranch}.`);
  if (src === dest) return loadBoard(root, { tier: 'local' });
  if (await gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${dest}`], ctx.root)) {
    throw new Error(`Branch ${dest} already exists.`);
  }
  // Rename works from any worktree; prefer primary path.
  await git(['branch', '-m', src, dest], ctx.root);
  return loadBoard(root, { tier: 'local' });
}

function resolveMergeTarget(ctx, into) {
  const targetName = String(into || '').trim() || ctx.teamBranch;
  let target = ctx.lanes.find((l) => l.branch === targetName || l.name === targetName);
  // Default Finish/merge into Protected’s checkout when the tip isn’t open elsewhere.
  if (!target && targetName === ctx.teamBranch) target = ctx.lanes[0];
  if (!target) {
    throw new Error(`No worktree checked out for ${targetName}. Open that branch first.`);
  }
  return { targetName, target };
}

export async function deleteBranch(root, name, { force = false, remote = false, into } = {}) {
  const ctx = await resolveRepoContext(root, { needTeam: true });
  const ref = assertBranchName(name);
  if (remote || ref.startsWith('origin/')) {
    const short = ref.startsWith('origin/') ? ref.slice(7) : ref;
    if (short === ctx.teamBranch) throw new Error(`Cannot delete remote team branch ${short}.`);
    await git(['push', 'origin', '--delete', short], ctx.root);
    return postRemoteBoard(root);
  }
  if (ref === ctx.teamBranch) throw new Error(`Cannot delete team branch ${ref}.`);
  const holder = ctx.lanes.find((l) => l.branch === ref);
  if (holder) throw new Error(`Branch ${ref} is checked out in ${holder.isPrimary ? 'primary' : `lane ${holder.name}`}.`);
  const cwd = into ? resolveMergeTarget(ctx, into).target.path : ctx.root;
  await git(['branch', force ? '-D' : '-d', ref], cwd);
  return loadBoard(root, { tier: 'local' });
}

/** rev: merge this commit of the lane instead of its branch tip (the one that was checked). */
export async function mergeLaneIntoMain(root, laneIndex, { mode = 'merge', into, rev, onProgress, skipLoadBoard = false } = {}) {
  const ctx = await resolveLaneContext(root, laneIndex, { needTeam: true });
  const lane = assertLaneObj(ctx.lane);
  const { targetName, target } = resolveMergeTarget(ctx, into);
  if (target.index === lane.index) throw new Error('Cannot merge a lane into itself.');
  const [targetDirty, laneDirty] = await Promise.all([
    hasAnyDirty(target.path),
    hasAnyDirty(lane.path),
  ]);
  if (targetDirty) throw new Error(`${targetName} has uncommitted work. Clean it before merging.`);
  if (laneDirty) throw new Error('Lane has uncommitted work.');
  if (target.isPrimary && targetName === ctx.teamBranch && target.branch !== ctx.teamBranch) {
    throw new Error(`Primary must be on ${ctx.teamBranch} before merging.`);
  }
  const src = rev || lane.branch;
  let args;
  if (mode === 'ff') {
    args = ['merge', '--ff-only', src];
  } else if (mode === 'squash') {
    args = ['merge', '--squash', src];
  } else if (mode === 'no-commit') {
    args = ['merge', '--no-commit', '--no-ff', src];
  } else {
    args = ['merge', '--no-ff', '-m', `Merge branch '${lane.branch}'`, src];
  }
  onProgress?.('Merging…');
  try {
    await git(args, target.path);
  } catch (e) {
    const conflicts = await listConflicts(target.path);
    if (conflicts.length) {
      const op = mode === 'squash' ? 'squash' : 'merge';
      if (mode === 'squash') rememberSquashConflict(target.path, true);
      const err = new Error(`Merge paused on conflicts in ${targetName}.`);
      err.code = 'CONFLICT';
      err.conflicts = conflicts;
      err.operation = op;
      err.conflictRoot = target.path;
      throw err;
    }
    throw e;
  }
  return skipLoadBoard ? null : loadBoard(root, { tier: 'local' });
}

function validateFinishCleanupArgs(teamBranch, branch, { remove = true, deleteBranch: delLocal = false, deleteRemote = false } = {}) {
  if (delLocal && !remove) {
    throw new Error('Cannot delete local branch while keeping the worktree.');
  }
  if ((delLocal || deleteRemote) && !branch) {
    throw new Error('Cannot delete branch for a detached lane.');
  }
  if (branch && (delLocal || deleteRemote)) {
    assertBranchName(branch, 'Branch');
  }
  if ((delLocal || deleteRemote) && branch === teamBranch) {
    throw new Error(`Cannot delete team branch ${teamBranch}.`);
  }
}

function isRemoteRefMissingError(err) {
  const msg = `${err?.message || ''} ${err?.stderr || ''}`;
  return /remote ref does not exist/i.test(msg);
}

/** Post-merge cleanup: stop → remove worktree → delete local branch → delete remote branch. */
export async function finishLaneCleanup(root, {
  lanePath,
  branch,
  into,
  mode = 'merge',
  remove = true,
  deleteBranch: delLocal = false,
  deleteRemote = false,
  onProgress,
  onStop,
  onDestroy,
} = {}) {
  const ctx = await resolveRepoContext(root, { needTeam: true });
  const still = ctx.lanes.find((l) =>
    (lanePath && path.resolve(l.path) === path.resolve(lanePath))
    || (branch && l.branch === branch));
  const laneBranch = still?.branch || branch || null;
  validateFinishCleanupArgs(ctx.teamBranch, laneBranch, { remove, deleteBranch: delLocal, deleteRemote });

  if (still && getProc(ctx.root, still.path)?.running) {
    onProgress?.('Stopping lane…');
    onStop?.(ctx.root, still.path);
    await down(ctx.root, still.path).catch(() => {});
    onDestroy?.(ctx.root, still.path);
  }
  if (remove && still && !still.isPrimary) {
    const removedPath = still.path;
    onProgress?.('Removing lane…');
    await removeLane(root, still.index, { force: true, skipLoadBoard: true });
    onDestroy?.(ctx.root, removedPath);
  }

  let after = ctx;
  if (delLocal && remove && laneBranch) {
    after = await resolveRepoContext(root, { needTeam: true });
    const holder = after.lanes.find((l) => l.branch === laneBranch);
    if (holder) {
      throw new Error(`Branch ${laneBranch} is still checked out in ${holder.isPrimary ? 'primary' : `lane ${holder.name}`}.`);
    }
    const localExists = await gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${laneBranch}`], after.root);
    if (localExists) {
      onProgress?.('Deleting local branch…');
      let cwd = after.root;
      if (into) {
        try {
          cwd = resolveMergeTarget(after, into).target.path;
        } catch {
          cwd = after.root;
        }
      }
      const forceDelete = mode === 'squash' || mode === 'no-commit';
      await git(['branch', forceDelete ? '-D' : '-d', laneBranch], cwd);
    }
  }

  const warnings = [];
  if (deleteRemote && laneBranch) {
    onProgress?.('Deleting remote branch…');
    try {
      await git(['push', 'origin', '--delete', laneBranch], after.root);
    } catch (err) {
      if (isRemoteRefMissingError(err)) {
        // Remote already deleted it; prune stale local remote-tracking ref if present.
        await git(['update-ref', '-d', `refs/remotes/origin/${laneBranch}`], after.root).catch(() => {});
      } else {
        const detail = (err?.message || String(err)).split(/\r?\n/)[0].trim();
        warnings.push(`could not delete origin/${laneBranch}${detail ? ` (${detail})` : ''}. You can delete it from Branches.`);
      }
    }
  }

  const board = deleteRemote
    ? await postRemoteBoard(root)
    : await loadBoard(root, { tier: 'local' });
  if (warnings.length) board.finishWarnings = warnings;
  return board;
}

/** Merge → stop → remove → optional local & remote branch delete. */
export async function finishLane(root, laneIndex, {
  mode = 'merge',
  into,
  rev,
  remove = true,
  deleteBranch: delLocal = false,
  deleteRemote = false,
  onProgress,
  onStop,
  onDestroy,
} = {}) {
  const ctx = await resolveLaneContext(root, laneIndex, { needTeam: true });
  const lane = assertLaneObj(ctx.lane);
  validateFinishCleanupArgs(ctx.teamBranch, lane.branch, { remove, deleteBranch: delLocal, deleteRemote });
  const branch = lane.branch;
  const lanePath = lane.path;
  await mergeLaneIntoMain(root, laneIndex, { mode, into, rev, onProgress, skipLoadBoard: true });
  return finishLaneCleanup(root, {
    lanePath,
    branch,
    into,
    mode,
    remove,
    deleteBranch: delLocal,
    deleteRemote,
    onProgress,
    onStop,
    onDestroy,
  });
}

/** Re-apply env.copy + prereq + setup for an existing worktree (Repair / Open as lane). */
export async function repairLane(root, laneIndex, { onProgress, runSetup: runSetupHook } = {}) {
  const ctx = await resolveLaneContext(root, laneIndex);
  const { lane, trees } = ctx;
  const primary = ctx.lanes[0];
  const manifest = await loadManifest(manifestPath(primary.path));
  if (!manifest) throw new Error('No .plenum/lane.yaml — run Lane setup first.');
  const portSlot = lane.isPrimary
    ? 0
    : await ensurePortSlot(primary.path, lane.path, { trees, manifest, checkFree: true, strictSlots: true });
  await prepareWorktreeEnvAndSetup({
    primaryPath: primary.path,
    worktreePath: lane.path,
    laneIndex,
    label: lane.name,
    portSlot,
    manifest,
    onProgress,
    runSetupHook,
  });
  return loadBoard(root, { tier: 'local' });
}

export async function listConflicts(cwd) {
  return listConflictsAt(cwd);
}

export { conflictStatusAt };

export async function conflictStatus(root, laneIndex, conflictRoot) {
  if (conflictRoot) return conflictStatusAt(path.resolve(conflictRoot));
  const ctx = await resolveLaneContext(root, laneIndex);
  const { lane } = ctx;
  for (const candidate of [lane.path, ctx.lanes[0].path]) {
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
  return loadBoard(root, { tier: 'local' });
}

export async function conflictAbort(root, laneIndex, conflictRoot) {
  const status = await conflictStatus(root, laneIndex, conflictRoot);
  await conflictAbortAt(status.path);
  return loadBoard(root, { tier: 'local' });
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
  return loadBoard(root, { tier: 'local' });
}

export async function stashLane(root, laneIndex) {
  const { lane } = await resolveLaneContext(root, laneIndex, { needDirty: true });
  if (!lane.dirty) throw new Error('Nothing to stash.');
  await git(['stash', 'push', '-u', '-m', `plenum: ${lane.name}`], lane.path);
  return postWorktreeBoard(root, lane.path);
}

async function applyStashRef(root, laneIndex, ref, { pop }) {
  const { lane } = await resolveLaneContext(root, laneIndex);
  if (!(await hasAnyStash(lane.path))) throw new Error(pop ? 'No stash to pop.' : 'No stash to apply.');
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
  return loadBoard(root, { tier: 'local' });
}

export async function stashPopLane(root, laneIndex, ref = 'stash@{0}') {
  return applyStashRef(root, laneIndex, ref, { pop: true });
}

export async function stashApplyLane(root, laneIndex, ref = 'stash@{0}') {
  return applyStashRef(root, laneIndex, ref, { pop: false });
}

export async function stashDropLane(root, laneIndex, ref = 'stash@{0}') {
  const ctx = await resolveLaneContext(root, laneIndex);
  if (!(await hasAnyStash(ctx.lanes[0].path))) throw new Error('No stash to drop.');
  const target = String(ref || 'stash@{0}').trim();
  if (!/^stash@\{\d+\}$/.test(target)) throw new Error('Invalid stash ref.');
  await git(['stash', 'drop', target], ctx.lanes[0].path);
  return loadBoard(root, { tier: 'light' });
}

export async function stashClearLane(root, laneIndex) {
  const ctx = await resolveLaneContext(root, laneIndex);
  if (!(await hasAnyStash(ctx.lanes[0].path))) throw new Error('No stash to clear.');
  await git(['stash', 'clear'], ctx.lanes[0].path);
  return loadBoard(root, { tier: 'light' });
}

export async function stashShow(root, ref = 'stash@{0}') {
  const ctx = await resolveRepoContext(root);
  const cwd = ctx.lanes[0]?.path || root;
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
  const { lane } = await resolveLaneContext(root, laneIndex);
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
  return loadBoard(root, { tier: 'local' });
}

export async function resetLane(root, laneIndex, { sha, mode = 'mixed', ackHard = false } = {}) {
  const m = String(mode || 'mixed').toLowerCase();
  const { lane } = await resolveLaneContext(root, laneIndex, { needDirty: m === 'hard' && !ackHard });
  const target = assertSha(sha);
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
  return loadBoard(root, { tier: 'local' });
}

export async function revertCommitLane(root, laneIndex, sha) {
  const { lane } = await resolveLaneContext(root, laneIndex);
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
  return loadBoard(root, { tier: 'local' });
}

export async function cherryPickLane(root, laneIndex, sha) {
  const { lane } = await resolveLaneContext(root, laneIndex);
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
  return loadBoard(root, { tier: 'local' });
}

export async function checkoutCommitLane(root, laneIndex, sha) {
  const { lane } = await resolveLaneContext(root, laneIndex);
  assertLaneObj(lane);
  const target = assertSha(sha);
  await git(['checkout', '--detach', target], lane.path);
  return loadBoard(root, { tier: 'local' });
}

async function resolveCommitRef(cwd, ref) {
  const raw = String(ref || '').trim();
  if (!raw || raw.startsWith('-') || raw.includes('..') || /\s/.test(raw)) {
    throw new Error('Invalid commit or branch ref.');
  }
  const sha = (await git(['rev-parse', '--verify', '--end-of-options', `${raw}^{commit}`], cwd)).trim();
  return assertSha(sha);
}

export async function branchAtCommit(root, laneIndex, { sha, name, checkout = true } = {}) {
  const { lane } = await resolveLaneContext(root, laneIndex);
  const target = await resolveCommitRef(lane.path, sha);
  const branch = assertBranchName(name);
  if (checkout && lane.isPrimary) {
    throw new Error('Protected checkout stays on the primary branch. Uncheck checkout or use a lane.');
  }
  if (checkout && (await hasAnyDirty(lane.path))) {
    throw new Error('Commit or stash local changes before checking out a new branch.');
  }
  await git(['branch', branch, target], lane.path);
  if (checkout) {
    try {
      await git(['checkout', branch], lane.path);
    } catch (e) {
      await git(['branch', '-D', branch], lane.path).catch(() => {});
      throw e;
    }
  }
  return loadBoard(root, { tier: 'local' });
}

export async function copyBranchLane(root, laneIndex, { name, sha } = {}) {
  const { lane } = await resolveLaneContext(root, laneIndex);
  const branch = assertBranchName(name);
  const tip = sha ? await resolveCommitRef(lane.path, sha) : (lane.head || (await git(['rev-parse', 'HEAD'], lane.path)).trim());
  await git(['branch', branch, tip], lane.path);
  return loadBoard(root, { tier: 'local' });
}

const PATCH_MAX_BYTES = 1_500_000;

export async function formatCommitPatch(root, sha) {
  const ctx = await resolveRepoContext(root);
  const cwd = ctx.lanes[0]?.path || root;
  const target = assertSha(sha);
  const patch = await git(['format-patch', '-1', target, '--stdout'], cwd);
  if (Buffer.byteLength(patch, 'utf8') > PATCH_MAX_BYTES) {
    throw new Error('Patch is larger than 1.5 MB; export via git format-patch in terminal.');
  }
  const subject = (await git(['log', '-1', '--format=%f', target], cwd)).trim()
    .replace(/[^a-z0-9._-]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const filename = `${target.slice(0, 7)}${subject ? `-${subject}` : ''}.patch`;
  return { patch, filename, empty: !patch.trim() };
}

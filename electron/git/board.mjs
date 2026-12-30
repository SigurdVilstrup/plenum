import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { git, gitOk } from './run.mjs';
import { agentCoauthor, agentCredit, toolName } from './commit-check.mjs';
import { loadManifest, resourceSummary } from '../lane/manifest.mjs';
import { laneStatus } from '../lane/status.mjs';
import { baselineOwner, baselineTreeDir, canonicalPath, getInstances, isBaselineTree, getProc, getLastTest, getResourceHints, getResourceNotices, getSelection, sharedStatus, syncBoardSlots } from '../lane/supervisor.mjs';
import { buildResourceTree } from './resource-tree.mjs';
import { commonDir, laneTestState, lookupTestTree } from '../lane/test-results.mjs';
import { assignColumns, insertRows } from './graph-columns.mjs';
import { BASELINE_KEY, LEGACY_TEAM_BRANCH_KEY, TEAM_BRANCH_KEY, manifestPath } from '../paths.mjs';
import { probeOrigin, originSummaryFromUrl } from './remote-health.mjs';
import { peekSquashConflict } from './conflict.mjs';
import { autoPullInfo, configuredBranches, followInfo } from './follow.mjs';
import { worktreeCreatedAt, ageHours } from './lane-age.mjs';

/** SHA-256 of trimmed lowercase email for Gravatar (empty if no email). */
export function emailAvatarHash(email) {
  const e = String(email || '').trim().toLowerCase();
  return e ? createHash('sha256').update(e).digest('hex') : '';
}

/** Marker written after createLane/repairLane applies setup + env.copy. */
export const PREPARED_STAMP = path.join('.plenum', 'prepared');

/** True when a worktree has been opened as a lane (stamp / env.copy), or is Protected. */
export function isLanePrepared(manifest, lanePath, isPrimary = false) {
  if (!manifest) return false;
  if (isPrimary) return true;
  const root = path.resolve(lanePath);
  const stamp = path.join(root, PREPARED_STAMP);
  if (fs.existsSync(stamp)) return true;
  const copies = (manifest.env?.copy || []).filter((rel) => typeof rel === 'string' && rel.trim());
  if (!copies.length) {
    // No env.copy and no stamp: treat as unprepared when setup exists (must Open as lane / Repair).
    return !manifest.setup;
  }
  for (const rel of copies) {
    const dest = path.resolve(lanePath, rel);
    if (!dest.startsWith(root + path.sep) && dest !== root) return false;
    if (!fs.existsSync(dest)) return false;
  }
  return true;
}

const CREDIT_KEY = /^(co-authored-by|made-with|generated-with|generated-by|assisted-by):/i;

/** The agent that authored a commit, or null for a person. Needs more than a name: a vendor or noreply
 * address, a [bot] account, or Aider's "(aider)" suffix, so a person called Devin stays a person. */
export function authorAgent(name, email) {
  const n = String(name || '').trim();
  const e = String(email || '').trim();
  if (/\(aider\)$/i.test(n)) return 'Aider';
  if (e) return agentCoauthor(`${n} <${e}>`);
  return /\[bot\]$/i.test(n) ? toolName(n) : null;
}

/** human | assisted (agent credit line) | agent (agent author) | mixed (agent author + human co-author).
 * Reads the same credit lines Plenum can strip, so stats and the strip setting agree. */
export function classifyAuthorship(name, email, body) {
  let agentTrailer = null;
  let humanTrailer = false;
  for (const line of String(body || '').split(/\r?\n/)) {
    const credit = agentCredit(line);
    if (credit) agentTrailer ||= credit;
    else if (CREDIT_KEY.test(line.trim())) humanTrailer = true;
  }
  const authorTool = authorAgent(name, email);
  if (authorTool && humanTrailer) return { kind: 'mixed', tool: authorTool };
  if (authorTool) return { kind: 'agent', tool: authorTool };
  if (agentTrailer) return { kind: 'assisted', tool: agentTrailer };
  return { kind: 'human', tool: null };
}

function parseWorktrees(text) {
  const out = [];
  let cur = null;
  const flush = () => {
    if (cur?.path) out.push(cur);
    cur = null;
  };
  for (const line of text.split('\n')) {
    if (!line) {
      flush();
      continue;
    }
    if (line.startsWith('worktree ')) {
      flush();
      cur = { path: line.slice(9), head: '', branch: null, bare: false, prunable: false };
    } else if (line === 'bare' && cur) {
      cur.bare = true;
    } else if ((line === 'prunable' || line.startsWith('prunable ')) && cur) {
      cur.prunable = true;
    } else if (line.startsWith('HEAD ') && cur) {
      cur.head = line.slice(5).trim();
    } else if (line.startsWith('branch ') && cur) {
      const ref = line.slice(7);
      cur.branch = ref.startsWith('refs/heads/') ? ref.slice(11) : ref;
    } else if (line === 'detached' && cur) {
      cur.branch = rebasingBranch(cur.path);
    }
  }
  flush();
  return out;
}

/** A rebase/merge/cherry-pick/revert left half-done in this worktree (pure fs, no spawn). */
function pausedOperation(worktreePath) {
  const gitDir = resolveGitDirFs(worktreePath);
  if (!gitDir) return null;
  const has = (f) => fs.existsSync(path.join(gitDir, f));
  if (has('rebase-merge') || has('rebase-apply')) return 'rebase';
  if (has('MERGE_HEAD')) return 'merge';
  if (has('SQUASH_MSG') && peekSquashConflict(worktreePath)) return 'squash';
  if (has('CHERRY_PICK_HEAD')) return 'cherry-pick';
  if (has('REVERT_HEAD')) return 'revert';
  return null;
}

/** Mid-rebase git detaches HEAD; the branch being rebased is still this lane's branch. */
function rebasingBranch(worktreePath) {
  const gitDir = resolveGitDirFs(worktreePath);
  if (!gitDir) return null;
  for (const dir of ['rebase-merge', 'rebase-apply']) {
    try {
      const ref = fs.readFileSync(path.join(gitDir, dir, 'head-name'), 'utf8').trim();
      if (ref.startsWith('refs/heads/')) return ref.slice(11);
    } catch { /* not this kind of rebase */ }
  }
  return null;
}

/** Resolve `.git` directory for a checkout or linked worktree via pure fs (no git spawn). */
export function resolveGitDirFs(worktreePath) {
  const gitPath = path.join(worktreePath, '.git');
  try {
    const st = fs.statSync(gitPath);
    if (st.isDirectory()) return gitPath;
    if (st.isFile()) {
      const raw = fs.readFileSync(gitPath, 'utf8');
      const m = raw.match(/gitdir:\s*(.+)/i);
      if (m) return path.resolve(worktreePath, m[1].trim());
    }
  } catch { /* missing */ }
  return null;
}

/** Resolve repo toplevel + porcelain worktrees (cheap allowlist for WIP file IPC). */
export async function listWorktrees(repoPath) {
  const opened = path.resolve(repoPath);
  if (!fs.existsSync(opened)) throw new Error(`Folder not found: ${opened}`);
  if (fs.existsSync(path.join(opened, '.git'))) {
    try {
      const realOpened = fs.realpathSync.native(opened);
      const trees = parseWorktrees(await git(['worktree', 'list', '--porcelain'], realOpened));
      if (trees.length && !trees[0].bare) {
        return { top: realOpened, trees: trees.filter(isLaneTree) };
      }
    } catch { /* fall back to rev-parse below */ }
  }
  const raw = await git(['rev-parse', '--is-inside-work-tree', '--show-toplevel'], opened);
  const lines = raw.trim().split(/\r?\n/);
  if (lines[0] !== 'true' || !lines[1]) throw new Error(`${opened} is not a git repository.`);
  const top = lines[1].trim();
  const trees = parseWorktrees(await git(['worktree', 'list', '--porcelain'], top));
  return { top, trees: trees.filter(isLaneTree) };
}

/** Worktrees the board shows: not bare, not prunable, not Plenum's own baseline checkout. */
function isLaneTree(t) {
  return !t.bare && !t.prunable && !isBaselineTree(t.path);
}

/**
 * Which commit the running baseline serves, when it runs from its own checkout:
 * `{ branch, rev, behind }` (`behind` = commits the base branch moved on since). Else `{}`.
 */
async function baselineCommit(top, branch, instances) {
  const dir = canonicalPath(baselineTreeDir(top));
  const owner = canonicalPath(baselineOwner(top));
  const rows = Object.values(instances).filter((r) => r.owner === owner && r.running && !r.external);
  if (!branch || !rows.length || !rows.every((r) => r.cwd === dir)) return {};
  try {
    const rev = (await git(['rev-parse', '--short', 'HEAD'], dir)).trim();
    const behind = await countRange(`HEAD..refs/heads/${branch}`, dir);
    return { branch, rev, behind };
  } catch {
    return {};
  }
}

/**
 * Port slot for a lane: Protected (0) is always 0; prepared non-primary lanes get 1, 2, 3…
 * so unprepared plain worktrees never consume port offsets. Unprepared targets never get 0.
 */
export function resolvePortSlot(trees, manifest, laneIndex, { includeIndex = null } = {}) {
  const idx = Number(laneIndex);
  if (idx <= 0) return 0;
  if (!manifest || !Array.isArray(trees) || !trees[idx]) return null;
  const targetPrepared = includeIndex === idx || isLanePrepared(manifest, trees[idx].path, false);
  if (!targetPrepared) return null;
  let slot = 0;
  for (let i = 1; i <= idx && i < trees.length; i += 1) {
    if (i === includeIndex || isLanePrepared(manifest, trees[i].path, false)) {
      slot += 1;
    }
  }
  return Math.max(1, slot);
}

/**
 * Lightweight pre-op repo context without running status/history/branches/probeOrigin.
 * Preserves full worktree list (`lanes`) for cross-lane validation.
 */
export async function resolveRepoContext(repoPath, { needTeam = false } = {}) {
  const opened = path.resolve(repoPath);
  const { top, trees } = await listWorktrees(opened);
  if (!trees.length) throw new Error(`${opened} is not a git repository.`);
  const lanes = trees.map((tree, index) => ({
    index,
    name: tree.branch ?? '(detached)',
    path: tree.path,
    branch: tree.branch,
    detached: !tree.branch,
    isPrimary: index === 0,
    head: tree.head,
  }));
  let team = null;
  let teamBranchSource = null;
  let teamRef = null;
  if (needTeam) {
    const info = await teamBranch(top);
    team = info.name;
    teamBranchSource = info.source;
    teamRef = await resolveTeamRef(team, top);
  }
  return {
    root: trees[0].path,
    top,
    trees,
    lanes,
    teamBranch: team,
    teamBranchSource,
    teamRef,
  };
}

/**
 * Lightweight pre-op lane context. Optionally reads dirtyFiles ONLY for the target lane.
 */
export async function resolveLaneContext(repoPath, laneIndex, {
  fallbackPrimary = false,
  needDirty = false,
  needTeam = false,
} = {}) {
  const ctx = await resolveRepoContext(repoPath, { needTeam });
  const lane = ctx.lanes.find((l) => l.index === laneIndex)
    || (fallbackPrimary ? ctx.lanes[0] : null);
  if (!lane) throw new Error('Lane not found.');
  if (needDirty) {
    try {
      lane.dirtyFiles = parseDirty(await git(['status', '--porcelain', '-uall'], lane.path));
    } catch {
      lane.dirtyFiles = [];
    }
    lane.dirty = lane.dirtyFiles.length;
  }
  return { ...ctx, lane };
}

/**
 * Post-mutation board reload for worktree-only ops (unstage / revert / stash / clean / hunk).
 * Uses `'light'` while dirty (>0), and `'local'` when clean (`dirty === 0`) so real `isPatchMerged`
 * readiness is computed without guessing `'safe'` and without network `ls-remote`.
 */
export async function postWorktreeBoard(root, lanePath, { hasDirtyHint = null } = {}) {
  if (hasDirtyHint === true) return loadBoard(root, { tier: 'light' });
  const raw = await git(['status', '--porcelain'], lanePath).catch(() => '');
  const clean = !String(raw || '').trim();
  return loadBoard(root, { tier: clean ? 'local' : 'light' });
}

/**
 * Post-mutation board reload after a successful remote git op (pull/push/fetch).
 * Skips redundant network `ls-remote --heads origin` (`tier: 'local'` + URL metadata).
 */
export async function postRemoteBoard(root, { historyLimit, originUrl = null } = {}) {
  const [board, url] = await Promise.all([
    loadBoard(root, { tier: 'local', historyLimit }),
    originUrl != null
      ? Promise.resolve(originUrl)
      : git(['remote', 'get-url', 'origin'], root).then((u) => u.trim()).catch(() => ''),
  ]);
  board.origin = originSummaryFromUrl(url, url ? 'ok' : 'none', url ? '' : 'No origin remote set.');
  return board;
}

/** Ensure cwd is a worktree of root — never call full loadBoard for this. */
export async function assertOpenWorktree(root, cwdArg) {
  const cwd = fs.realpathSync.native(path.resolve(String(cwdArg || root)));
  const { top, trees } = await listWorktrees(root);
  const rootAbs = fs.realpathSync.native(path.resolve(top));
  if (cwd === rootAbs || trees.some((t) => fs.realpathSync.native(path.resolve(t.path)) === cwd)) {
    return cwd;
  }
  throw new Error('Not an open worktree.');
}

async function mapPool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }
  const n = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: n }, () => worker()));
  return out;
}

async function branchExists(name, cwd) {
  if (!name) return false;
  return (await gitOk(['show-ref', '--verify', '--quiet', `refs/remotes/origin/${name}`], cwd))
    || gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${name}`], cwd);
}

async function detectTeamBranch(cwd) {
  try {
    const raw = (await git(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], cwd)).trim();
    if (raw) return raw.startsWith('origin/') ? raw.slice(7) : raw;
  } catch { /* fall through */ }
  for (const c of ['main', 'master', 'develop']) {
    if (await branchExists(c, cwd)) return c;
  }
  try {
    const h = (await git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd)).trim();
    return h === 'HEAD' ? 'main' : h;
  } catch {
    return 'main';
  }
}

/** Local `git config plenum.teamBranch` wins when the ref exists (legacy `overlook.teamBranch` ok). */
export async function teamBranch(cwd) {
  for (const key of [TEAM_BRANCH_KEY, LEGACY_TEAM_BRANCH_KEY]) {
    try {
      const override = (await git(['config', '--local', '--get', key], cwd)).trim();
      if (override && await branchExists(override, cwd)) {
        return { name: override, source: 'override' };
      }
    } catch { /* try next */ }
  }
  return { name: await detectTeamBranch(cwd), source: 'detected' };
}

export async function setTeamBranch(repoPath, name) {
  const cwd = path.resolve(repoPath);
  clearBoardRefCache(cwd);
  const branch = String(name || '').trim();
  if (!branch) {
    for (const key of [TEAM_BRANCH_KEY, LEGACY_TEAM_BRANCH_KEY]) {
      try { await git(['config', '--local', '--unset', key], cwd); } catch { /* none */ }
    }
    return loadBoard(cwd);
  }
  if (!/^[A-Za-z0-9._/-]+$/.test(branch)) throw new Error('Invalid branch name.');
  if (!(await branchExists(branch, cwd))) throw new Error(`Branch ${branch} not found locally or on origin.`);
  try { await git(['config', '--local', '--unset', LEGACY_TEAM_BRANCH_KEY], cwd); } catch { /* none */ }
  await git(['config', '--local', TEAM_BRANCH_KEY, branch], cwd);
  return loadBoard(cwd);
}

/** Extra comparison tips from local `git config plenum.baseline` (multi-valued). Team branch and missing refs drop out. */
async function baselines(cwd, team) {
  let raw = '';
  try { raw = await git(['config', '--local', '--get-all', BASELINE_KEY], cwd); } catch { return []; }
  const out = [];
  for (const name of new Set(raw.split(/\n/).map((s) => s.trim()).filter(Boolean))) {
    if (name === team || !(await branchExists(name, cwd))) continue;
    out.push({ name, ref: await resolveTeamRef(name, cwd) });
  }
  return out;
}

/** Replace the comparison baselines for this repo. Comparison only - no protected rules. */
export async function setBaselines(repoPath, names) {
  const cwd = path.resolve(repoPath);
  clearBoardRefCache(cwd);
  const list = [...new Set((Array.isArray(names) ? names : []).map((n) => String(n || '').trim()).filter(Boolean))];
  for (const name of list) {
    if (!/^[A-Za-z0-9._/-]+$/.test(name)) throw new Error('Invalid branch name.');
    if (!(await branchExists(name, cwd))) throw new Error(`Branch ${name} not found locally or on origin.`);
  }
  try { await git(['config', '--local', '--unset-all', BASELINE_KEY], cwd); } catch { /* none */ }
  for (const name of list) await git(['config', '--local', '--add', BASELINE_KEY, name], cwd);
  return loadBoard(cwd);
}

export async function resolveTeamRef(branch, cwd) {
  if (await gitOk(['show-ref', '--verify', '--quiet', `refs/remotes/origin/${branch}`], cwd)) {
    return `origin/${branch}`;
  }
  return branch;
}

async function countRange(range, cwd) {
  try {
    return parseInt((await git(['rev-list', '--count', range], cwd)).trim(), 10) || 0;
  } catch {
    return 0;
  }
}

async function leftRightCount(leftRef, rightRef, cwd) {
  try {
    const raw = await git(['rev-list', '--left-right', '--count', `${leftRef}...${rightRef}`], cwd);
    const [left, right] = raw.trim().split(/\s+/).map((n) => parseInt(n, 10) || 0);
    return { left, right };
  } catch {
    return { left: 0, right: 0 };
  }
}

/** Commits on HEAD not yet on origin/<branch> (Push affordance). Falls back to teamRef..HEAD before first push. */
async function countUnpushed(branch, teamRef, cwd) {
  if (!branch) return 0;
  if (await gitOk(['show-ref', '--verify', '--quiet', `refs/remotes/origin/${branch}`], cwd)) {
    return countRange(`origin/${branch}..HEAD`, cwd);
  }
  return countRange(`${teamRef}..HEAD`, cwd);
}

/** Parse `git status --porcelain` into path + XY code. */
export function parseDirty(text) {
  if (!text) return [];
  return text.split(/\n/).flatMap((line) => {
    const m = /^(..)\s(.*)$/.exec(line);
    if (!m) return [];
    let file = m[2];
    if (file.includes(' -> ')) file = file.slice(file.lastIndexOf(' -> ') + 4);
    if (file.startsWith('"') && file.endsWith('"')) file = file.slice(1, -1);
    return file ? [{ path: file, code: m[1] }] : [];
  });
}

export function parseNumstat(text) {
  const out = new Map();
  if (!text?.trim()) return out;
  for (const line of text.split(/\n/).filter(Boolean)) {
    const [a, d, ...rest] = line.split('\t');
    if (!rest.length) continue;
    let file = rest.join('\t');
    if (file.includes(' => ')) {
      // "src/{old => new}/x.js" keeps the full new path; "old.js => new.js" keeps the new name.
      file = file.includes('{')
        ? file.replace(/\{([^{}]*) => ([^{}]*)\}/, '$2').replace(/\/{2,}/g, '/').replace(/^\//, '')
        : file.split(' => ').pop();
    }
    const added = a === '-' ? 0 : Number(a) || 0;
    const deleted = d === '-' ? 0 : Number(d) || 0;
    out.set(file, { added, deleted });
  }
  return out;
}

const UNTRACKED_LINE_CAP = 512 * 1024;

async function countUntrackedLines(absPath) {
  try {
    const st = await fs.promises.stat(absPath);
    if (!st.isFile() || st.size === 0 || st.size > UNTRACKED_LINE_CAP) {
      return { added: 0, deleted: 0 };
    }
    const buf = await fs.promises.readFile(absPath);
    if (buf.includes(0)) return { added: 0, deleted: 0 };
    const raw = buf.toString('utf8');
    return { added: raw.length ? raw.split(/\n/).length : 0, deleted: 0 };
  } catch {
    return { added: 0, deleted: 0 };
  }
}

async function enrichDirtyFiles(cwd, files, { contentCounts = true } = {}) {
  if (!files.length) return files;
  let stats = new Map();
  if (files.some((f) => f.code !== '??')) {
    try {
      stats = parseNumstat(await git(['diff', '--numstat', 'HEAD'], cwd));
    } catch { /* empty or no HEAD */ }
  }
  return mapPool(files, 8, async (f) => {
    let s = stats.get(f.path);
    if (!s && f.code === '??' && contentCounts) {
      s = await countUntrackedLines(path.join(cwd, f.path));
    }
    return { ...f, added: s?.added ?? 0, deleted: s?.deleted ?? 0 };
  });
}

/**
 * Plain facts for the commit status bar: which branches contain it, whether the repo has a remote,
 * and a recorded lane.test result for exactly this commit's tree.
 */
export async function loadCommitFacts(repoPath, sha) {
  const cwd = path.resolve(repoPath);
  const id = String(sha || '').trim();
  if (!/^[0-9a-f]{7,40}$/i.test(id)) throw new Error('Invalid commit.');
  const [refsRaw, tree, remotes, common] = await Promise.all([
    git(['for-each-ref', '--contains', id, '--format=%(refname)', 'refs/heads', 'refs/remotes'], cwd),
    git(['rev-parse', `${id}^{tree}`], cwd).then((s) => s.trim()),
    git(['remote'], cwd).catch(() => ''),
    commonDir(cwd).catch(() => null),
  ]);
  return {
    sha: id,
    refs: refsRaw.split('\n').map((l) => l.trim()).filter(Boolean),
    hasRemote: Boolean(remotes.trim()),
    test: lookupTestTree(common, tree),
  };
}

/** Files changed in a commit, with +/- counts. */
export async function loadCommitChanges(repoPath, sha) {
  const cwd = path.resolve(repoPath);
  const id = String(sha || '').trim();
  if (!/^[0-9a-f]{7,40}$/i.test(id)) throw new Error('Invalid commit.');
  // %B last: a body can hold anything, so split only the first seven separators off.
  const metaRaw = (await git(['log', '-1', '--format=%H%x1f%h%x1f%s%x1f%an%x1f%ct%x1f%ae%x1f%T%x1f%B', id], cwd));
  const fields = metaRaw.split('\x1f');
  const [full, short, subject, author, ct, email, tree] = fields;
  const body = fields.slice(7).join('\x1f');
  if (!full) throw new Error('Invalid commit.');
  const authoredAt = parseInt(ct, 10) || 0;
  // name-status + numstat in parallel (git show drops numstat when both flags are set).
  // `git show --first-parent -m` scopes merge commits to parent 1 (unlike `diff-tree -m`, which
  // ignores `--first-parent` and emits diffs against every parent, inflating totals with upstream work).
  const [nsText, numText] = await Promise.all([
    git(['show', '--first-parent', '-m', '--format=', '--name-status', full], cwd).catch(() => ''),
    git(['show', '--first-parent', '-m', '--format=', '--numstat', full], cwd).catch(() => ''),
  ]);
  const statusMap = new Map();
  for (const line of String(nsText || '').split(/\n/).filter(Boolean)) {
    const [code, ...paths] = line.split('\t');
    let file = paths[paths.length - 1] || '';
    if (!file) continue;
    statusMap.set(file, code.startsWith('R') || code.startsWith('C') ? code[0] : code);
  }
  const stats = parseNumstat(numText);
  const paths = new Set([...statusMap.keys(), ...stats.keys()]);
  const files = [...paths].filter(Boolean).sort().map((file) => {
    const code = statusMap.get(file) || 'M';
    const s = stats.get(file) || { added: 0, deleted: 0 };
    return { path: file, code, added: s.added, deleted: s.deleted };
  });
  const { kind, tool } = classifyAuthorship(author, email, body);
  return {
    sha: full, short, subject, author, email, avatarHash: emailAvatarHash(email), kind, tool, tree,
    authoredAt, when: formatWhen(authoredAt), authoredAtUtc: formatWhenUtc(authoredAt), files,
  };
}

async function hasBranchReflogWork(branch, cwd) {
  try {
    const reflog = await git(['reflog', 'show', branch, '--format=%gs'], cwd);
    return reflog.split(/\n/).some((l) => /^(commit|rebase|merge|pull|cherry-pick|reset)/i.test(l));
  } catch {
    return false;
  }
}

/** Squash and rebase merges are caught by isTreeLanded.
 *  Empty cherry means "no unique commits" - that is both a fresh lane and a
 *  fully-merged one. Reflog must show real work before we call it merged. */
async function isPatchMerged(branch, teamRef, cwd, { ahead = null } = {}) {
  try {
    if (ahead === 0) return hasBranchReflogWork(branch, cwd);
    const raw = await git(['cherry', teamRef, branch], cwd);
    const lines = raw.split(/\n/).filter(Boolean);
    if (!lines.every((l) => l.startsWith('-'))) return false;
    if (lines.length > 0) return true;
    return hasBranchReflogWork(branch, cwd);
  } catch {
    return false;
  }
}

/** True when merging the branch into teamRef would change nothing (squash, rebase or edited merges). */
export async function isTreeLanded(branch, teamRef, cwd) {
  try {
    const out = await git(['merge-tree', '--write-tree', teamRef, branch], cwd);
    const tree = (await git(['rev-parse', `${teamRef}^{tree}`], cwd)).trim();
    return out.split(/\n/)[0].trim() === tree;
  } catch {
    return false;
  }
}

async function tipInfo(cwd) {
  try {
    const raw = await git(['log', '-1', '--format=%an%x1f%ae%x1f%b'], cwd);
    const [name, email, body = ''] = raw.split('\x1f');
    const who = classifyAuthorship(name, email, body);
    return { name, ...who };
  } catch {
    return null;
  }
}

/** Read refs/heads, refs/remotes/origin, and refs/tags once per loadBoard(). */
async function readRefSnapshot(cwd) {
  const raw = await git([
    'for-each-ref',
    'refs/heads',
    'refs/remotes/origin',
    'refs/tags',
    '--format=%(refname)%09%(objectname)%09%(upstream:short)%09%(upstream:track)%09%(symref)',
  ], cwd).catch(() => '');
  const locals = new Map();
  const remotes = new Map();
  const remoteRefNames = new Set();
  let originHead = '';
  let hasOriginHead = false;
  for (const line of String(raw || '').split(/\n/).filter(Boolean)) {
    const [refname, sha = '', upstream = '', track = '', symref = ''] = line.split('\t');
    if (!refname) continue;
    if (refname.startsWith('refs/heads/')) {
      const name = refname.slice('refs/heads/'.length);
      // A branch cut from origin/main inherits origin/main as upstream; that is a base, not its own remote.
      const foreign = upstream && upstream.slice(upstream.indexOf('/') + 1) !== name;
      const am = foreign ? null : /ahead (\d+)/.exec(track);
      const bm = foreign ? null : /behind (\d+)/.exec(track);
      const upstreamTrackKnown = foreign || !track || track === '[gone]' || Boolean(am || bm);
      locals.set(name, {
        sha,
        upstream: foreign ? '' : upstream,
        upstreamTrackKnown,
        upstreamAhead: am ? Number(am[1]) : 0,
        upstreamBehind: bm ? Number(bm[1]) : 0,
      });
    } else if (refname.startsWith('refs/remotes/origin/')) {
      const short = refname.slice('refs/remotes/origin/'.length);
      if (short === 'HEAD') {
        hasOriginHead = true;
        if (symref.startsWith('refs/remotes/origin/')) {
          originHead = symref.slice('refs/remotes/origin/'.length);
        }
        continue;
      }
      if (!short) continue;
      remotes.set(short, sha);
      remoteRefNames.add(`origin/${short}`);
    }
  }
  return { raw, locals, remotes, remoteRefNames, originHead, hasOriginHead };
}

/** Read relevant local git config entries in a single subprocess spawn. */
async function readLocalConfig(cwd) {
  const raw = await git(['config', '--local', '--list', '--null'], cwd).catch(() => '');
  let teamOverridePrimary = '';
  let teamOverrideLegacy = '';
  const baselines = [];
  const kPrimary = TEAM_BRANCH_KEY.toLowerCase();
  const kLegacy = LEGACY_TEAM_BRANCH_KEY.toLowerCase();
  const kBase = BASELINE_KEY.toLowerCase();
  for (const rec of String(raw || '').split('\0').filter(Boolean)) {
    const nl = rec.indexOf('\n');
    const key = (nl === -1 ? rec : rec.slice(0, nl)).trim().toLowerCase();
    const val = (nl === -1 ? '' : rec.slice(nl + 1)).trim();
    if (!key) continue;
    if (key === kPrimary) teamOverridePrimary = val;
    else if (key === kLegacy) teamOverrideLegacy = val;
    else if (key === kBase && val) baselines.push(val);
  }
  return { teamOverridePrimary, teamOverrideLegacy, baselines };
}

/** Batch ahead/behind for every refs/heads branch against `refs` in one git spawn (Git >= 2.36). */
async function readBatchedAheadBehind(cwd, refs) {
  const list = [...new Set((refs || []).filter(Boolean))];
  if (!list.length || !list.every((r) => !/[%()\s]/.test(r))) return null;
  const abFields = list.map((r) => `%(ahead-behind:${r})`).join('%09');
  try {
    const out = await git(['for-each-ref', 'refs/heads', `--format=%(refname:lstrip=2)%09${abFields}`], cwd);
    const byBranch = new Map();
    for (const line of String(out || '').split(/\n/).filter(Boolean)) {
      const parts = line.split('\t');
      const branch = parts[0];
      if (!branch) continue;
      const vsRef = new Map();
      for (let i = 0; i < list.length; i += 1) {
        const pair = String(parts[i + 1] || '').trim().split(/\s+/);
        if (pair.length < 2) return null;
        const ahead = parseInt(pair[0], 10);
        const behind = parseInt(pair[1], 10);
        if (!Number.isFinite(ahead) || !Number.isFinite(behind)) return null;
        vsRef.set(list[i], { ahead, behind });
      }
      byBranch.set(branch, vsRef);
    }
    return byBranch;
  } catch {
    return null;
  }
}

/** Batch commit authorship lookup for unique worktree HEAD SHAs in one git spawn. */
async function tipInfoBatch(cwd, trees) {
  const heads = [...new Set((trees || []).map((t) => t.head).filter((h) => h && /^[0-9a-f]{7,64}$/i.test(h)))];
  const map = new Map();
  if (!heads.length) return map;
  try {
    const raw = await git(['log', '--no-walk', '--format=%x1e%H%x1f%an%x1f%ae%x1f%b', ...heads], cwd);
    for (const rec of String(raw || '').split('\x1e').filter(Boolean)) {
      const [sha, name = '', email = '', body = ''] = rec.split('\x1f');
      if (!sha) continue;
      map.set(sha, { name, ...classifyAuthorship(name, email, body) });
    }
  } catch { /* fallback per-tree */ }
  return map;
}

const REF_CACHE_MAX = 24;
const refBoardCache = new Map(); // absRoot → { sig, abByBranch, tipBySha, branches, histBase, readiness }

/** Drop cached ref/history/branch computations for `root` (or all repos if omitted). */
export function clearBoardRefCache(root) {
  if (!root) {
    refBoardCache.clear();
    return;
  }
  const resolved = path.resolve(String(root));
  refBoardCache.delete(resolved);
  try {
    const real = fs.realpathSync.native(resolved);
    if (real !== resolved) refBoardCache.delete(real);
  } catch { /* deleted */ }
}

function reflogMtimeKey(commonGitDir, trees) {
  if (!commonGitDir) return '';
  return trees
    .filter((t) => t.branch)
    .map((t) => {
      try {
        const st = fs.statSync(path.join(commonGitDir, 'logs', 'refs', 'heads', t.branch));
        return `${t.branch}:${st.mtimeMs}:${st.size}`;
      } catch {
        return `${t.branch}:0`;
      }
    })
    .join(';');
}

async function shaSet(args, cwd) {
  try {
    const raw = await git(args, cwd);
    return new Set(raw.split(/\n/).filter(Boolean));
  } catch {
    return new Set();
  }
}

/** Absolute local date + time to the minute, one line (e.g. `9 Nov 14:22`). */
export function formatWhen(unix, now = Date.now()) {
  const at = Number(unix);
  if (!Number.isFinite(at) || at <= 0) return '';
  const d = new Date(at * 1000);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  const date = d.toLocaleDateString(undefined, sameYear
    ? { day: 'numeric', month: 'short' }
    : { day: 'numeric', month: 'short', year: 'numeric' });
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
  return `${date} ${time}`;
}

export function formatWhenUtc(unix) {
  const at = Number(unix);
  if (!Number.isFinite(at) || at <= 0) return '';
  return `${new Date(at * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')}`;
}

export function displayPath(p) {
  const home = os.homedir();
  if (p === home) return '~';
  if (p.startsWith(home + path.sep)) return '~' + p.slice(home.length);
  return p;
}

function folderLabel(treePath, primary, branch) {
  if (!branch) return displayPath(treePath);
  const primaryDir = path.dirname(primary);
  const obvious = [
    path.join(primary, '.worktrees', branch),
    path.join(primary, branch),
    path.join(primaryDir, branch),
  ];
  if (obvious.includes(treePath)) return null;
  if (treePath.startsWith(primaryDir + path.sep)) return treePath.slice(primaryDir.length + 1);
  return displayPath(treePath);
}

/** Parse `git log` %D decoration into graph ref pills. */
export function pills(decoration, team, primaryBranch, laneBranches) {
  if (!decoration?.trim()) return [];
  const parsed = [];
  for (const raw of decoration.split(',')) {
    let name = raw.trim();
    let tag = false;
    if (!name || name === 'HEAD' || name.endsWith('/HEAD')) continue;
    if (name.startsWith('HEAD -> ')) name = name.slice(8);
    if (name === 'HEAD' || name.endsWith('/HEAD')) continue;
    if (name.startsWith('tag: ')) {
      tag = true;
      name = name.slice(5);
    }
    const remote = name.startsWith('origin/');
    const local = !remote && !tag;
    parsed.push({
      name,
      primary: local && (name === team || name === primaryBranch),
      remote,
      tag,
      worktree: local && laneBranches.has(name) && name !== primaryBranch,
    });
  }
  // If local `main` is here, skip `origin/main` - same tip, one label is enough.
  const locals = new Set(parsed.filter((r) => !r.remote && !r.tag).map((r) => r.name));
  return parsed.filter((r) => {
    if (!r.remote) return true;
    const short = r.name.replace(/^origin\//, '');
    return !locals.has(short);
  });
}

/** All local + remote branches with where / vs-team / vs-upstream. */
export async function listBranches(cwd, lanes, team, teamRef, extra = [], { refSnap = null, abByBranch = null } = {}) {
  const byLane = new Map(lanes.filter((l) => l.branch).map((l) => [l.branch, l]));
  const snap = refSnap || await readRefSnapshot(cwd);
  const locals = new Map();
  for (const [name, info] of snap.locals) {
    const lane = byLane.get(name);
    locals.set(name, {
      name,
      short: name,
      remote: false,
      head: info.sha || '',
      // Tip of origin/<name> when the remote-only row is folded away below.
      remoteHead: snap.remotes.get(name) || '',
      upstream: info.upstream || '',
      upstreamAhead: info.upstreamAhead || 0,
      upstreamBehind: info.upstreamBehind || 0,
      hasLane: Boolean(lane),
      laneIndex: lane ? lane.index : null,
      operation: lane?.operation || null,
      isPrimary: Boolean(lane?.isPrimary),
      isTeam: name === team,
      hasRemote: snap.remotes.has(name),
      ahead: 0,
      behind: 0,
    });
  }

  // Prefer batched ahead/behind map from for-each-ref; fall back to leftRightCount on older git.
  await Promise.all([...locals.values()].map(async (b) => {
    if (!b.head) return;
    // Branch direction is about its configured remote when available. Team
    // comparison is a separate baseline used by the branch comparison UI.
    if (b.upstream) {
      b.ahead = b.upstreamAhead;
      b.behind = b.upstreamBehind;
    }
    const batchedTeam = abByBranch?.get(b.name)?.get(teamRef);
    if (b.upstream) {
      // Already populated from the upstream tracking counts above.
    } else if (batchedTeam) {
      b.ahead = batchedTeam.ahead;
      b.behind = batchedTeam.behind;
    } else {
      const { left: behind, right: ahead } = await leftRightCount(teamRef, b.name, cwd);
      b.ahead = ahead;
      b.behind = behind;
    }
    b.vs = {};
    await Promise.all(extra.map(async ({ name, ref }) => {
      const batchedExtra = abByBranch?.get(b.name)?.get(ref);
      if (batchedExtra) {
        b.vs[name] = { ahead: batchedExtra.ahead, behind: batchedExtra.behind };
        return;
      }
      try {
        const { left: bBehind, right: bAhead } = await leftRightCount(ref, b.name, cwd);
        b.vs[name] = { ahead: bAhead || 0, behind: bBehind || 0 };
      } catch { /* ref went away mid-read */ }
    }));
  }));

  const remotes = [];
  for (const [short, head] of snap.remotes) {
    if (locals.has(short)) {
      const local = locals.get(short);
      local.hasRemote = true;
      local.remoteHead = head || local.remoteHead || '';
      continue;
    }
    // Skip vs-team counts on remote-only tips - Remotes are a separate fold-out; chips live on locals.
    remotes.push({
      name: `origin/${short}`,
      short,
      remote: true,
      head: head || '',
      remoteHead: head || '',
      upstream: '',
      upstreamAhead: 0,
      upstreamBehind: 0,
      hasLane: false,
      laneIndex: null,
      isPrimary: false,
      isTeam: short === team,
      hasRemote: true,
      ahead: 0,
      behind: 0,
    });
  }

  return [...locals.values(), ...remotes].sort((a, b) => {
    if (a.isTeam !== b.isTeam) return a.isTeam ? -1 : 1;
    if (a.hasLane !== b.hasLane) return a.hasLane ? -1 : 1;
    if (a.remote !== b.remote) return a.remote ? 1 : -1;
    return a.name.localeCompare(b.name);
  });
}

async function historyBase(cwd, lanes, team, teamRef, { limit = 120, refSnap = null } = {}) {
  const format = '%x1e%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%s%x1f%b';
  const n = Math.max(50, Math.min(5000, Number(limit) || 120));
  const logArgs = ['log', '--date-order', '-n', String(n), '--branches'];
  if (teamRef) logArgs.push(teamRef);
  logArgs.push(`--pretty=format:${format}`);

  const snapPromise = refSnap ? Promise.resolve(refSnap) : readRefSnapshot(cwd);
  const [raw, snap] = await Promise.all([
    git(logArgs, cwd).catch(() => null),
    snapPromise,
  ]);
  if (raw == null) return { baseRows: [], scanned: 0 };

  const localHeads = new Set();
  for (const [, info] of snap.locals) {
    if (info.sha) localHeads.add(info.sha);
  }

  const heads = new Set([
    ...lanes.map((l) => String(l.head || '').trim()).filter(Boolean),
    ...localHeads,
  ]);
  const laneBranches = new Set(lanes.map((l) => l.branch).filter(Boolean));
  const primaryBranch = lanes[0]?.branch;
  const rows = [];
  const seen = new Set();

  const pushRecord = (record) => {
    const parts = record.split('\x1f');
    if (parts.length < 7) return;
    const [sha, parentsRaw, name, email, when, decoration, subject, body = ''] = parts;
    if (!sha || seen.has(sha)) return;
    seen.add(sha);
    const parents = parentsRaw ? parentsRaw.split(' ').filter(Boolean) : [];
    const who = classifyAuthorship(name, email, body);
    const refs = pills(decoration, team, primaryBranch, laneBranches);
    const tip = heads.has(sha) || refs.some((r) => !r.tag);
    const at = parseInt(when, 10) || 0;
    rows.push({
      id: sha,
      lane: 0,
      subject,
      author: name,
      email,
      avatarHash: emailAvatarHash(email),
      kind: who.kind,
      tool: who.tool,
      when: formatWhen(at),
      at,
      parents,
      isWIP: false,
      isMerge: parents.length > 1,
      isTip: tip,
      danger: false,
      refs,
    });
  };

  for (const record of raw.split('\x1e').filter(Boolean)) pushRecord(record);

  // Lane HEADs can fall outside `log -n N --branches` (old tip, many newer commits
  // elsewhere, or detached). Inject them so WIP edges / columns still resolve.
  const missing = [...heads].filter((h) => h && !seen.has(h));
  if (missing.length) {
    const before = rows.length;
    const extra = await git(['log', '--no-walk', `--pretty=format:${format}`, ...missing], cwd).catch(() => '');
    for (const record of String(extra || '').split('\x1e').filter(Boolean)) pushRecord(record);
    if (rows.length > before) insertRows(rows, rows.splice(before));
  }

  const cols = assignColumns(rows.map((r) => ({ id: r.id, parents: r.parents })));
  for (const row of rows) row.lane = cols.get(row.id) ?? row.lane;

  const unpushedBranches = [...new Set(lanes.map((l) => l.branch).filter((b) => b && snap.remoteRefNames.has(`origin/${b}`)))];
  const unpushedLists = await Promise.all(
    unpushedBranches.map((b) => (snap.remotes.get(b) === snap.locals.get(b)?.sha
      ? Promise.resolve(new Set())
      : shaSet(['rev-list', `origin/${b}..${b}`], cwd))),
  );
  const unpushedAll = new Set();
  for (const s of unpushedLists) for (const id of s) unpushedAll.add(id);
  for (const row of rows) {
    if (unpushedAll.has(row.id)) row.unpushed = true;
  }

  return { baseRows: rows, scanned: raw.split('\x1e').filter(Boolean).length };
}

function buildWipRows(lanes) {
  const wips = [];
  for (const lane of lanes) {
    const head = String(lane.head || '').trim();
    if (lane.dirty > 0 && head) {
      wips.push({
        id: `wip-${lane.index}`,
        lane: lane.index,
        laneName: lane.name,
        subject: 'Working tree',
        dirtyCount: lane.dirty,
        author: '',
        kind: 'human',
        tool: null,
        when: '',
        at: 0,
        parents: [head],
        isWIP: true,
        isMerge: false,
        isTip: false,
        danger: lane.isPrimary,
        // Prepared → lane mark; unprepared worktree → tree mark; primary stays blank in UI.
        prepared: Boolean(lane.prepared),
        refs: [],
      });
    }
  }
  return wips;
}

/**
 * @param {object} [opts]
 * @param {number} [opts.historyLimit]
 * @param {boolean} [opts.fetch]
 * @param {'light'|'medium'|'local'|'full'} [opts.tier]
 *   full = history + cherry + origin;
 *   local = history + cherry + full untracked counts, skips origin `ls-remote` unless `fetch: true`;
 *   medium = history + branches, skips cherry + origin;
 *   light = status/dirty/ahead/behind/stashes only (skips history, branches, cherry, origin, untracked line counts).
 *   Light/Medium never emit readiness `safe` — mutate paths must use local or full.
 */
export async function loadBoard(repoPath, { historyLimit = 120, fetch = false, tier = 'full' } = {}) {
  const tierName = (tier === 'light' || tier === 'medium' || tier === 'local') ? tier : 'full';
  const opened = path.resolve(repoPath);
  const { top, trees } = await listWorktrees(opened);
  if (!trees.length) throw new Error(`${opened} is not a git repository.`);

  // #81 the remote-tracking refs behind ↓ counts are only as fresh as the last fetch.
  // ponytail: offline/slow origin just skips the wait after 15s; the git process is left to finish on its own.
  if (fetch) {
    await Promise.race([
      git(['fetch', '--prune', '--quiet', 'origin'], top).catch(() => {}),
      new Promise((r) => setTimeout(r, 15000)),
    ]);
  }

  const hasHeadSha = trees.some((t) => t.head && /^[0-9a-f]{7,64}$/i.test(t.head) && !/^0+$/.test(t.head));
  const [refSnap, hasCommit, manifest, stashRaw, localCfg, optIns] = await Promise.all([
    readRefSnapshot(top),
    hasHeadSha ? Promise.resolve(true) : gitOk(['rev-parse', '--verify', '--quiet', 'HEAD'], top),
    loadManifest(manifestPath(trees[0].path)).catch(() => null),
    git(['stash', 'list', '--format=%gd%x1f%cr%x1f%s'], top).catch(() => ''),
    readLocalConfig(top),
    configuredBranches(top),
  ]);
  const followed = optIns.follow;
  const [slotMap, shared] = await Promise.all([
    syncBoardSlots(top, trees, manifest),
    sharedStatus(top, manifest, { probeExternal: true }),
  ]);
  const snapHas = (name) => Boolean(name) && (refSnap.remotes.has(name) || refSnap.locals.has(name));
  let teamInfo;
  const ov1 = localCfg.teamOverridePrimary;
  const ov2 = localCfg.teamOverrideLegacy;
  if (ov1 && snapHas(ov1)) teamInfo = { name: ov1, source: 'override' };
  else if (ov2 && snapHas(ov2)) teamInfo = { name: ov2, source: 'override' };
  else {
    let detected = refSnap.originHead || null;
    if (!detected && refSnap.hasOriginHead) {
      try {
        const raw = (await git(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], top)).trim();
        if (raw) detected = raw.startsWith('origin/') ? raw.slice(7) : raw;
      } catch { /* fall through */ }
    }
    if (!detected) detected = ['main', 'master', 'develop'].find((c) => snapHas(c)) || null;
    if (!detected) {
      try {
        const h = (await git(['rev-parse', '--abbrev-ref', 'HEAD'], top)).trim();
        detected = h === 'HEAD' ? 'main' : h;
      } catch { detected = 'main'; }
    }
    teamInfo = { name: detected, source: 'detected' };
  }
  const team = teamInfo.name;
  const teamBranchSource = teamInfo.source;
  const teamRef = refSnap.remotes.has(team) ? `origin/${team}` : team;
  const extraBaselines = [];
  for (const name of new Set(localCfg.baselines)) {
    if (name === team || !snapHas(name)) continue;
    extraBaselines.push({ name, ref: refSnap.remotes.has(name) ? `origin/${name}` : name });
  }

  const contentCounts = tierName === 'full' || tierName === 'local';
  const wantCherry = tierName === 'full' || tierName === 'local';
  const wantHistory = tierName !== 'light';
  const wantOrigin = tierName === 'full' || fetch;
  const limit = Math.max(50, Math.min(5000, Number(historyLimit) || 120));

  const absRoot = path.resolve(trees[0].path);
  const commonGitDir = resolveGitDirFs(trees[0].path);
  const baseSig = hasCommit
    ? createHash('sha256')
      .update(JSON.stringify({
        absRoot,
        team,
        teamRef,
        extraBaselines,
        trees: trees.map((t) => [t.index, t.branch || '', t.head || '', t.path]),
        raw: refSnap.raw,
      }))
      .digest('hex')
    : null;
  const fullSig = (hasCommit && tierName !== 'light')
    ? createHash('sha256')
      .update(JSON.stringify({
        baseSig,
        limit: wantHistory ? limit : 0,
        wantCherry,
        reflog: wantCherry ? reflogMtimeKey(commonGitDir, trees) : '',
      }))
      .digest('hex')
    : null;
  const cached = baseSig ? refBoardCache.get(absRoot) : null;
  const baseHit = Boolean(cached && cached.baseSig === baseSig);
  const fullHit = Boolean(baseHit && fullSig && cached.fullSig === fullSig);

  const cmpRefs = [teamRef, ...extraBaselines.map((e) => e.ref)];
  const [abByBranch, tipBySha] = (hasCommit && baseHit)
    ? [cached.abByBranch, cached.tipBySha]
    : hasCommit
      ? await Promise.all([readBatchedAheadBehind(top, cmpRefs), tipInfoBatch(top, trees)])
      : [null, new Map()];

  const readinessCache = (fullHit && cached.readiness) ? cached.readiness : new Map();
  const unpushedCache = (baseHit && cached.unpushedByIndex) ? cached.unpushedByIndex : new Map();

  const lanes = await mapPool(trees, 6, async (tree, index) => {
    const branch = tree.branch;
    const onTeam = branch === team;
    const hasGitmodules = fs.existsSync(path.join(tree.path, '.gitmodules'));
    const localInfo = branch ? refSnap.locals.get(branch) : null;
    const batchedAb = (hasCommit && tree.head && branch && localInfo?.sha === tree.head)
      ? abByBranch?.get(branch)?.get(teamRef)
      : null;
    const batchedTip = tree.head ? tipBySha.get(tree.head) : null;
    const cachedUnpushed = unpushedCache.has(index) ? unpushedCache.get(index) : null;
    const derivedUnpushed = cachedUnpushed != null
      ? cachedUnpushed
      : (!hasCommit || !tree.head || !branch)
        ? 0
        : refSnap.remotes.has(branch)
          ? (refSnap.remotes.get(branch) === tree.head
            ? 0
            : (localInfo?.upstream === `origin/${branch}` && localInfo.upstreamTrackKnown && localInfo.sha === tree.head)
              ? localInfo.upstreamAhead
              : null)
          : (batchedAb ? batchedAb.ahead : null);
    if (cachedUnpushed == null && derivedUnpushed != null) unpushedCache.set(index, derivedUnpushed);
    const [dirtyFiles, counts, unpushed, tip, submodules] = await Promise.all([
      git(['status', '--porcelain', '-uall'], tree.path)
        .then((raw) => enrichDirtyFiles(tree.path, parseDirty(raw), { contentCounts }))
        .catch(() => []),
      batchedAb
        ? Promise.resolve({ left: batchedAb.behind, right: batchedAb.ahead })
        : (hasCommit && tree.head)
          ? leftRightCount(teamRef, 'HEAD', tree.path)
          : Promise.resolve({ left: 0, right: 0 }),
      derivedUnpushed != null
        ? Promise.resolve(derivedUnpushed)
        : (refSnap.remotes.has(branch)
          ? countRange(`origin/${branch}..HEAD`, tree.path)
          : countRange(`${teamRef}..HEAD`, tree.path))
          .then((n) => { unpushedCache.set(index, n); return n; }),
      batchedTip
        ? Promise.resolve(batchedTip)
        : tree.head
          ? tipInfo(tree.path)
          : Promise.resolve(null),
      hasGitmodules
        ? git(['submodule', 'status'], tree.path)
          .then((raw) => {
            const sub = { total: 0, uninitialized: 0, dirty: 0 };
            for (const line of raw.split(/\n/).filter(Boolean)) {
              sub.total += 1;
              if (line.startsWith('-')) sub.uninitialized += 1;
              else if (line.startsWith('+')) sub.dirty += 1;
            }
            return sub;
          })
          .catch(() => ({ total: 0, uninitialized: 0, dirty: 0 }))
        : Promise.resolve({ total: 0, uninitialized: 0, dirty: 0 }),
    ]);
    const behind = counts.left;
    const ahead = counts.right;
    const dirty = dirtyFiles.length;
    let readiness;
    if (index === 0) {
      readiness = 'protected';
    } else if (dirty > 0) {
      readiness = 'working';
    } else if (!wantCherry) {
      // Never emit safe without cherry — UI may retain prior Full readiness for same head.
      readiness = 'pending';
    } else if (!branch || branch === team) {
      readiness = 'unmerged';
    } else if (readinessCache.has(branch)) {
      readiness = readinessCache.get(branch);
    } else {
      const trustedAhead = batchedAb != null ? ahead : null;
      const merged = await isPatchMerged(branch, team, tree.path, { ahead: teamRef === team ? trustedAhead : null })
        || (teamRef !== team && await isPatchMerged(branch, teamRef, tree.path, { ahead: trustedAhead }));
      const landed = merged || (ahead > 0
        && (await isTreeLanded(branch, team, tree.path)
          || (teamRef !== team && await isTreeLanded(branch, teamRef, tree.path))));
      readiness = landed ? 'safe' : 'unmerged';
      readinessCache.set(branch, readiness);
    }
    const detached = !branch;
    const prepared = isLanePrepared(manifest, tree.path, index === 0);
    const createdAt = index === 0 ? null : worktreeCreatedAt(tree.path);
    return {
      index,
      name: branch ?? '(detached)',
      path: tree.path,
      folder: index === 0 ? null : folderLabel(tree.path, trees[0].path, branch),
      branch,
      detached,
      operation: pausedOperation(tree.path),
      isPrimary: index === 0,
      behind,
      ahead,
      unpushed,
      dirty,
      dirtyFiles,
      submodules,
      onTeamBranch: onTeam,
      follow: index === 0 || onTeam ? null : followInfo(top, branch, followed),
      autoPull: autoPullInfo(top, branch, optIns.autoPull),
      longLived: Boolean(branch && optIns.longLived?.has(branch)),
      readiness,
      authorship: tip?.kind ?? 'human',
      tool: tip?.tool ?? null,
      authorName: tip?.name ?? '',
      head: tree.head,
      createdAt: createdAt ? createdAt.toISOString() : null,
      ageHours: ageHours(createdAt),
      testState: laneTestState(tree.path, tree.head, dirtyFiles),
      prepared,
      // Saved resource selection (null = owns everything), so a stopped lane's strip can show it.
      ...(manifest?.resources ? { selection: getSelection(top, tree.path) } : {}),
      ...laneStatus(manifest, index, getProc(top, tree.path), getLastTest(top, tree.path), {
        prepared,
        portSlot: (() => {
          let canon = path.resolve(tree.path);
          try { canon = fs.realpathSync.native(canon); } catch { /* keep resolved */ }
          if (slotMap.has(canon)) return slotMap.get(canon);
          return index === 0 ? 0 : null;
        })(),
      }),
    };
  });

  // Bisect state lives in each worktree's git dir (not only Protected's) — pure fs check.
  let bisecting = false;
  let bisectCwd = null;
  let bisectLaneIndex = null;
  for (let i = 0; i < trees.length; i += 1) {
    const tree = trees[i];
    const abs = resolveGitDirFs(tree.path);
    if (!abs) continue;
    if (fs.existsSync(path.join(abs, 'BISECT_LOG')) || fs.existsSync(path.join(abs, 'BISECT_START'))) {
      bisecting = true;
      bisectCwd = tree.path;
      bisectLaneIndex = i;
      break;
    }
  }

  const [branchesRaw, origin, histBase] = await Promise.all([
    tierName === 'light'
      ? Promise.resolve([])
      : (fullHit && cached.branches)
        ? Promise.resolve(cached.branches)
        : listBranches(top, lanes, team, teamRef, extraBaselines, { refSnap, abByBranch }).catch(() => []),
    wantOrigin
      ? probeOrigin(top).catch(() => ({ name: null, url: '', display: '', status: 'unknown', detail: '' }))
      : Promise.resolve({ name: null, url: '', display: '', status: 'unknown', detail: '' }),
    (!wantHistory || !hasCommit)
      ? Promise.resolve({ baseRows: [], scanned: 0 })
      : (fullHit && cached.histBase)
        ? Promise.resolve(cached.histBase)
        : historyBase(top, lanes, team, teamRef, { limit, refSnap }),
  ]);

  if (baseSig && (!baseHit || (fullSig && !fullHit))) {
    if (refBoardCache.size >= REF_CACHE_MAX) {
      const oldest = refBoardCache.keys().next().value;
      if (oldest) refBoardCache.delete(oldest);
    }
    refBoardCache.set(absRoot, {
      baseSig,
      fullSig: fullSig || (baseHit ? cached.fullSig : null),
      abByBranch,
      tipBySha,
      unpushedByIndex: unpushedCache,
      branches: tierName === 'light' ? (baseHit ? cached.branches : null) : branchesRaw,
      histBase: (!wantHistory || !hasCommit) ? (baseHit ? cached.histBase : null) : histBase,
      readiness: wantCherry ? readinessCache : (baseHit ? cached.readiness : new Map()),
    });
  }

  const branches = branchesRaw.map((b) => (b.vs ? { ...b, vs: { ...b.vs } } : { ...b }));
  const wips = wantHistory && hasCommit ? buildWipRows(lanes) : [];
  const baseRows = (bisecting && bisectCwd)
    ? histBase.baseRows.map((r) => ({ ...r }))
    : histBase.baseRows;
  const commits = wips.length ? [...wips, ...baseRows] : (baseRows === histBase.baseRows ? [...baseRows] : baseRows);
  const hist = { rows: commits, scanned: histBase.scanned };
  const historyHasMore = Boolean(wantHistory && hasCommit && hist.scanned >= limit && limit < 5000);
  const historyLimitUsed = limit;
  if (wantHistory && hasCommit && bisecting && bisectCwd) {
    try {
      const { listBisectMarks } = await import('./bisect.mjs');
      const marks = await listBisectMarks(bisectCwd);
      if (marks.size) {
        for (const row of commits) {
          const kinds = marks.get(String(row.id || '').toLowerCase())
            || marks.get(String(row.id || '').slice(0, 40).toLowerCase());
          // Full SHA match: also try prefix match against short keys.
          let hit = kinds;
          if (!hit) {
            for (const [sha, ks] of marks) {
              if (row.id?.startsWith(sha) || sha.startsWith(row.id)) {
                hit = ks;
                break;
              }
            }
          }
          if (!hit?.length) continue;
          row.refs = [
            ...(row.refs || []),
            ...hit.map((kind) => ({
              name: kind,
              bisect: kind,
              tag: false,
              remote: false,
              primary: false,
              worktree: false,
            })),
          ];
        }
      }
    } catch { /* bisect marks optional */ }
  }

  const stashes = String(stashRaw || '').split(/\n/).filter(Boolean).map((line) => {
    const parts = line.split(String.fromCharCode(0x1f));
    return { ref: parts[0] || '', age: parts[1] || '', subject: parts[2] || '' };
  });
  const stashCount = stashes.length;

  const services = manifest?.services
    ? Object.entries(manifest.services).map(([name, s]) => ({
      name,
      mode: s?.mode || 'shared',
    }))
    : [];

  const summary = manifest ? resourceSummary(manifest) : null;
  const instances = manifest?.resources ? getInstances(top) : {};
  const resourceTree = buildResourceTree({
    resources: manifest?.resources,
    valid: Boolean(summary?.resourcesValid),
    protectedMode: summary?.protected,
    baselineOwner: canonicalPath(baselineOwner(top)),
    lanes,
    instances,
  });
  if (resourceTree?.baseline) Object.assign(resourceTree.baseline, await baselineCommit(top, team, instances));

  return {
    repoName: path.basename(trees[0].path),
    root: trees[0].path,
    teamBranch: team,
    teamBranchSource,
    teamRef,
    baselines: extraBaselines,
    hasManifest: Boolean(manifest),
    shared,
    manifestSummary: manifest
      ? {
        run: manifest.run || '',
        test: manifest.test || '',
        offset: manifest.ports?.offset ?? 0,
        services,
        ...summary,
      }
      : null,
    resourceTree,
    ...(summary?.resourcesValid ? {
      resourceHints: getResourceHints(top),
      resourceNotices: getResourceNotices(top),
    } : {}),
    readAt: Date.now(),
    tier: tierName,
    stashCount,
    stashes,
    bisecting,
    bisectLaneIndex,
    historyLimit: historyLimitUsed,
    historyHasMore,
    origin,
    lanes,
    branches: tierName === 'light' ? undefined : branches,
    commits: wantHistory ? commits : undefined,
  };
}

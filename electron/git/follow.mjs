/**
 * Follow main: a lane whose branch has `branch.<name>.plenumFollow=true` fast-forwards to the team ref
 * after each fetch. A lane with its own commits is never merged or rebased on its own: it is flagged
 * as diverged (clean) or paused (would conflict) until the user pulls.
 */
import { git, gitOk } from './run.mjs';
import { resolveRepoContext } from './board.mjs';
import { detectOperation } from './conflict.mjs';

const KEY_RE = /^branch\.(.+)\.plenum(follow|autopull|longlived)$/i;
const OPT_IN = { follow: 'follow', autopull: 'autoPull', longlived: 'longLived' };
/** `${top}\0${branch}` → { state, count, files, message, tip }. In memory only: a restart retries once. */
const status = new Map();
/** Auto-pull's own memory: only "waiting" (local edits in the way), which refs can't tell us. */
const waiting = new Set();
const key = (top, branch) => `${top}\0${branch}`;

/** One config read for every branch opt-in: { follow, autoPull, longLived } as Sets of branch names. */
export async function configuredBranches(cwd) {
  const raw = await git(['config', '--local', '--get-regexp', '^branch\\..*\\.plenum(follow|autopull|longlived)$'], cwd).catch(() => '');
  const out = { follow: new Set(), autoPull: new Set(), longLived: new Set() };
  for (const line of raw.split(/\r?\n/)) {
    const [k, v] = line.trim().split(/\s+/, 2);
    const m = k && KEY_RE.exec(k);
    if (m && v === 'true') out[OPT_IN[m[2].toLowerCase()]].add(m[1]);
  }
  return out;
}

export async function followedBranches(cwd) {
  return (await configuredBranches(cwd)).follow;
}

/** Board shape for auto-pull: null when off. Ahead/behind/upstream come from live refs in the renderer. */
export function autoPullInfo(top, branch, autoPulled) {
  if (!branch || !autoPulled?.has(branch)) return null;
  return { waiting: waiting.has(key(top, branch)) };
}

/** Opt a lane's branch in or out of auto-pull. Protected and the team branch are welcome: that's where it matters most. */
export async function setAutoPull(root, laneIndex, on) {
  const ctx = await resolveRepoContext(root);
  const lane = ctx.lanes.find((l) => l.index === Number(laneIndex));
  if (!lane) throw new Error('Lane not found.');
  if (!lane.branch) throw new Error('Check out a branch on this lane first.');
  const k = `branch.${lane.branch}.plenumAutoPull`;
  waiting.delete(key(ctx.top, lane.branch));
  if (!on) {
    await git(['config', '--unset', k], ctx.top).catch(() => {});
    return [];
  }
  await git(['config', k, 'true'], ctx.top);
  // No fetch here: pulls whatever the last fetch already brought in.
  return autoPull(root, { only: lane.branch });
}

/** Mark a lane's branch long-lived (kept open on purpose, e.g. demo or staging) so old-lane reminders skip it. */
export async function setLongLived(root, laneIndex, on) {
  const ctx = await resolveRepoContext(root);
  const lane = ctx.lanes.find((l) => l.index === Number(laneIndex));
  if (!lane) throw new Error('Lane not found.');
  if (!lane.branch) throw new Error('Check out a branch on this lane first.');
  const k = `branch.${lane.branch}.plenumLongLived`;
  if (on) await git(['config', k, 'true'], ctx.top);
  else await git(['config', '--unset', k], ctx.top).catch(() => {});
}

/** Board shape for one lane: null when not following. */
export function followInfo(top, branch, followed) {
  if (!branch || !followed?.has(branch)) return null;
  const s = status.get(key(top, branch));
  return s ? { state: s.state, count: s.count, files: s.files, message: s.message } : { state: 'ok', count: 0, files: 0, message: '' };
}

export async function setFollow(root, laneIndex, on) {
  const ctx = await resolveRepoContext(root, { needTeam: true });
  const lane = ctx.lanes.find((l) => l.index === Number(laneIndex));
  if (!lane) throw new Error('Lane not found.');
  if (lane.isPrimary) throw new Error('Protected never follows main.');
  if (!lane.branch) throw new Error('Check out a branch on this lane first.');
  if (lane.branch === ctx.teamBranch) throw new Error(`This lane is on ${ctx.teamBranch} itself.`);
  const k = `branch.${lane.branch}.plenumFollow`;
  if (on) await git(['config', k, 'true'], ctx.top);
  else await git(['config', '--unset', k], ctx.top).catch(() => {});
  status.delete(key(ctx.top, lane.branch));
  return on ? syncFollowers(root, { only: lane.branch }) : [];
}

const BUSY_RE = /index\.lock|unable to create|another git process/i;

/** Fast-forward only. Anything that needs a merge or rebase is flagged, never done. */
async function pullTeam(lane, teamRef, tip, prev) {
  if (await detectOperation(lane.path)) return { state: 'busy' };
  const tracked = await git(['status', '--porcelain', '--untracked-files=no'], lane.path).catch(() => 'x');
  if (tracked.trim()) return { state: 'waiting' };
  const count = Number((await git(['rev-list', '--count', `HEAD..${teamRef}`], lane.path)).trim()) || 0;
  if (!count) return { state: 'ok' };
  if (!(await gitOk(['merge-base', '--is-ancestor', 'HEAD', teamRef], lane.path))) {
    if (prev?.tip === tip && (prev.state === 'diverged' || prev.state === 'paused')) return { ...prev, count };
    // The lane has its own commits. Dry-run in the object store only to say whether it would conflict.
    const dry = await git(['merge-tree', '--write-tree', '--name-only', '--no-messages', 'HEAD', teamRef], lane.path)
      .then(() => null)
      .catch((e) => e);
    if (!dry) return { state: 'diverged', count, tip };
    const [head, ...names] = dry.message.split(/\r?\n/);
    // Conflict output starts with the tree oid; anything else is git failing (e.g. older than 2.38).
    if (/^[0-9a-f]{40,64}$/.test(head.trim())) return { state: 'paused', count, files: names.filter(Boolean).length, tip };
    return { state: 'diverged', count, tip };
  }
  try {
    await git(['merge', '--ff-only', teamRef], lane.path);
    return { state: 'pulled', count };
  } catch (e) {
    if (BUSY_RE.test(e.message)) return { state: 'busy' };
    if (/would be overwritten|untracked working tree files/i.test(e.message)) return { state: 'waiting', count };
    return { state: 'error', count, message: String(e.message).split('\n')[0].slice(0, 200), tip };
  }
}

/**
 * Fast-forward every following lane that is strictly behind the team ref. Caller holds the board mutation lock.
 * Returns transitions worth telling the user about: pulled / diverged / paused / error.
 */
export async function syncFollowers(root, { only = null } = {}) {
  const ctx = await resolveRepoContext(root, { needTeam: true });
  if (!ctx.teamRef) return [];
  const followed = await followedBranches(ctx.top);
  if (!followed.size) return [];
  const tip = (await git(['rev-parse', '--verify', '--quiet', `${ctx.teamRef}^{commit}`], ctx.top).catch(() => '')).trim();
  if (!tip) return [];
  const events = [];
  for (const lane of ctx.lanes) {
    if (lane.isPrimary || !lane.branch || lane.branch === ctx.teamBranch || !followed.has(lane.branch)) continue;
    if (only && lane.branch !== only) continue;
    const k = key(ctx.top, lane.branch);
    const prev = status.get(k);
    const next = await pullTeam(lane, ctx.teamRef, tip, prev);
    // Waiting/busy keep the tip we already told the user about, so clearing them doesn't repeat the toast.
    const keep = next.state === 'waiting' || next.state === 'busy' ? { tip: prev?.tip } : {};
    status.set(k, { count: 0, files: 0, message: '', ...next, ...keep });
    const isNew = next.state === 'pulled' || (['diverged', 'paused', 'error'].includes(next.state) && prev?.tip !== tip);
    if (isNew) events.push({ laneIndex: lane.index, branch: lane.branch, team: ctx.teamBranch, ...next });
  }
  return events;
}

/**
 * Auto-pull (opt-in per branch): after a fetch, a checkout strictly behind its own upstream fast-forwards,
 * so nobody commits on top of a stale branch. Never merges; a checkout with unpushed commits, mid-operation,
 * or with local edits git would overwrite is left alone. Caller holds the board mutation lock.
 */
export async function autoPull(root, { only = null } = {}) {
  const ctx = await resolveRepoContext(root);
  const opted = (await configuredBranches(ctx.top)).autoPull;
  const events = [];
  for (const lane of ctx.lanes) {
    if (!lane.branch || !opted.has(lane.branch) || (only && lane.branch !== only)) continue;
    const k = key(ctx.top, lane.branch);
    const up = (await git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], lane.path).catch(() => '')).trim();
    // Only the branch's own remote copy: a lane cut from origin/main tracks it, and that's Follow main's job.
    if (!up.endsWith(`/${lane.branch}`)) { waiting.delete(k); continue; }
    const count = Number((await git(['rev-list', '--count', 'HEAD..@{u}'], lane.path).catch(() => '')).trim()) || 0;
    if (!count || !(await gitOk(['merge-base', '--is-ancestor', 'HEAD', '@{u}'], lane.path))) { waiting.delete(k); continue; }
    if (await detectOperation(lane.path)) { waiting.add(k); continue; }
    try {
      await git(['merge', '--ff-only', '--quiet', '@{u}'], lane.path);
      waiting.delete(k);
      events.push({ laneIndex: lane.index, branch: lane.branch, team: up, state: 'pulled', count });
    } catch {
      // Overlapping local edits or a busy index: try again after the next fetch.
      waiting.add(k);
    }
  }
  return events;
}

/** Tests only. */
export function resetFollowStatus() {
  status.clear();
  waiting.clear();
}

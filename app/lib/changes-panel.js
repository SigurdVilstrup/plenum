/**
 * Pure helpers for the right-hand changes panel (commit details + uncommitted).
 * Everything here is a plain lookup or string rule: no network, no DOM.
 */

/** `a/b/c.js` → `{ dir: 'a/b/', name: 'c.js' }`. */
export function splitPath(p) {
  const s = String(p || '');
  const i = s.lastIndexOf('/');
  return { dir: i < 0 ? '' : s.slice(0, i + 1), name: s.slice(i + 1) };
}

export { uncommittableReason, excludePatternFor } from '../../electron/git/uncommittable.mjs';

/**
 * Facts for the commit status bar from `git for-each-ref --contains` output and the board lanes.
 * @param {{ refs?: string[], lanes?: Array<{ name?: string, branch?: string, protected?: boolean }>, protectedBranch?: string }} input
 * @returns {{ branch: string, onProtected: boolean, pushed: boolean, lanesBehind: string[] }}
 */
export function deriveCommitFacts({ refs = [], lanes = [], protectedBranch = '' } = {}) {
  const local = refs.filter((r) => r.startsWith('refs/heads/')).map((r) => r.slice('refs/heads/'.length));
  const pushed = refs.some((r) => r.startsWith('refs/remotes/') && !r.endsWith('/HEAD'));
  const onProtected = Boolean(protectedBranch) && local.includes(protectedBranch);
  const branch = onProtected ? protectedBranch : (local[0] || '');
  const has = new Set(local);
  const lanesBehind = onProtected
    ? lanes.filter((l) => !l.protected && l.branch && l.branch !== protectedBranch && !has.has(l.branch)).map((l) => l.name || l.branch)
    : [];
  return { branch, onProtected, pushed, lanesBehind };
}

/**
 * The quiet check line under the commit message. Only failing checks; empty array means hide it.
 * @param {{ testState?: 'passed' | 'failed' | 'stale' | null, behind?: number }} input
 * @returns {Array<{ key: 'tests' | 'behind', label: string, tone: 'danger' | 'warn' }>}
 */
export function wipChecks({ testState = null, behind = 0 } = {}) {
  const out = [];
  if (testState === 'failed') out.push({ key: 'tests', label: 'Tests failing', tone: 'danger' });
  else if (testState === 'stale') out.push({ key: 'tests', label: 'Tests stale', tone: 'warn' });
  if (Number(behind) > 0) out.push({ key: 'behind', label: `${behind} behind`, tone: 'warn' });
  return out;
}

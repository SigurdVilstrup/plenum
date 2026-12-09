/** Graph Branch/Tag pill priority kinds (Settings → Graph). */

export const GRAPH_REF_PRIORITY_KINDS = Object.freeze([
  'current',
  'primary',
  'worktree',
  'driftedRemote',
  'tag',
  'local',
  'remote',
]);

const LEGACY_DEFAULT_GRAPH_REF_PRIORITY = Object.freeze([
  'tag',
  'current',
  'driftedRemote',
  'primary',
  'worktree',
  'local',
  'remote',
]);

export const GRAPH_REF_PRIORITY_LABELS = Object.freeze({
  tag: 'Tags',
  current: 'Current branch',
  driftedRemote: 'Tracking remote tip (when ahead/behind)',
  primary: 'Protected / team tip',
  worktree: 'Other lane tips',
  local: 'Other local branches',
  remote: 'Other remotes',
});

/** Default: current, protected, other lanes, drifted remote, tags, then the rest. */
export function defaultGraphRefPriority() {
  return [...GRAPH_REF_PRIORITY_KINDS];
}

/** True when prefs still match the pre-v4 tags-first shipping default. */
export function isLegacyDefaultGraphRefPriority(raw) {
  if (!Array.isArray(raw) || raw.length !== LEGACY_DEFAULT_GRAPH_REF_PRIORITY.length) return false;
  return LEGACY_DEFAULT_GRAPH_REF_PRIORITY.every((id, i) => raw[i] === id);
}

/** Canonical ordered unique known kinds; missing appended in default order. */
export function normalizeGraphRefPriority(raw) {
  const seen = new Set();
  const out = [];
  if (Array.isArray(raw)) {
    for (const id of raw) {
      if (!GRAPH_REF_PRIORITY_KINDS.includes(id) || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
  }
  for (const id of GRAPH_REF_PRIORITY_KINDS) {
    if (!seen.has(id)) out.push(id);
  }
  return out;
}

/**
 * Classify a ref for priority ranking.
 * @param {object} r
 * @param {{ currentBranch?: string|null, upstream?: string|null, upstreamAhead?: number, upstreamBehind?: number }} ctx
 */
export function refPriorityKind(r, ctx = {}) {
  if (!r) return 'local';
  if (r.tag) return 'tag';
  const current = ctx.currentBranch || null;
  const upstream = ctx.upstream || null;
  const ahead = Number(ctx.upstreamAhead) || 0;
  const behind = Number(ctx.upstreamBehind) || 0;
  const drifted = ahead > 0 || behind > 0;
  if (current && !r.remote && r.name === current) return 'current';
  if (r.remote && drifted && upstream && r.name === upstream) return 'driftedRemote';
  if (r.remote) return 'remote';
  if (r.primary) return 'primary';
  if (r.worktree) return 'worktree';
  return 'local';
}

export function refPriorityRank(r, priority, ctx = {}) {
  const order = normalizeGraphRefPriority(priority);
  const kind = refPriorityKind(r, ctx);
  const i = order.indexOf(kind);
  return i < 0 ? order.length : i;
}

/** Swap one kind one step; out-of-range is a no-op. */
export function moveGraphRefPriority(order, id, dir) {
  const list = normalizeGraphRefPriority(order);
  const i = list.indexOf(id);
  if (i < 0) return list;
  const j = i + (Number(dir) || 0);
  if (j < 0 || j >= list.length) return list;
  const next = list.slice();
  const tmp = next[i];
  next[i] = next[j];
  next[j] = tmp;
  return next;
}

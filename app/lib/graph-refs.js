/** Prefer high-priority pills in the Branch/Tag lane; extras collapse to +N when out of room. */

import {
  defaultGraphRefPriority,
  normalizeGraphRefPriority,
  refPriorityKind,
  refPriorityRank,
} from './graph-ref-priority.js';

export {
  GRAPH_REF_PRIORITY_KINDS,
  GRAPH_REF_PRIORITY_LABELS,
  defaultGraphRefPriority,
  normalizeGraphRefPriority,
  moveGraphRefPriority,
  refPriorityKind,
  refPriorityRank,
} from './graph-ref-priority.js';

/**
 * Estimate how many pills fit in the labels column.
 * ~88px per pill + gap; always at least 1.
 */
export function maxRefsForWidth(widthPx) {
  const w = Number(widthPx);
  if (!Number.isFinite(w) || w <= 0) return 2;
  return Math.max(1, Math.min(8, Math.floor((w - 12) / 88)));
}

/**
 * Sort refs by configurable priority; pin current; inject drifted upstream when needed.
 * @param {Array<object>} refs
 * @param {{
 *   max?: number,
 *   currentBranch?: string|null,
 *   upstream?: string|null,
 *   upstreamAhead?: number,
 *   upstreamBehind?: number,
 *   priority?: string[],
 * }} [opts]
 */
export function visibleRefs(refs, opts = {}) {
  const {
    max = 2,
    currentBranch = null,
    upstream = null,
    upstreamAhead = 0,
    upstreamBehind = 0,
    priority = defaultGraphRefPriority(),
  } = opts;
  const ahead = Number(upstreamAhead) || 0;
  const behind = Number(upstreamBehind) || 0;
  const drifted = ahead > 0 || behind > 0;
  const ctx = { currentBranch, upstream, upstreamAhead: ahead, upstreamBehind: behind };
  const order = normalizeGraphRefPriority(priority);

  let list = [...(refs || [])];
  // Lane-level ahead/behind only belongs on the tip that carries the current branch.
  const onCurrentTip = !!(currentBranch && list.some((r) => !r.tag && r.name === currentBranch));

  // Hard rule: never show a separate tracking-remote pill when tips match.
  // board.pills already drops same-tip origin/X; also strip sync upstream if present.
  if (upstream && !drifted) {
    list = list.filter((r) => !(r.remote && r.name === upstream));
  }

  // When drifted, ensure the tracking remote appears on the current tip only
  // (remote tip may be a different commit — do not paint drift on history rows).
  if (onCurrentTip && drifted && upstream && !list.some((r) => r.name === upstream)) {
    list.push({
      name: upstream,
      remote: true,
      tag: false,
      primary: false,
      worktree: false,
      driftAhead: ahead,
      driftBehind: behind,
    });
  } else if (onCurrentTip && drifted && upstream) {
    list = list.map((r) => (r.name === upstream
      ? { ...r, driftAhead: ahead, driftBehind: behind }
      : r));
  } else if (!onCurrentTip && upstream) {
    // Drop tracking remote + any stale drift counts on non-tip rows.
    list = list
      .filter((r) => !(r.remote && r.name === upstream))
      .map((r) => {
        if (r.driftAhead || r.driftBehind) {
          const { driftAhead: _a, driftBehind: _b, ...rest } = r;
          return rest;
        }
        return r;
      });
  }

  const ranked = list.slice().sort((a, b) => {
    const ra = refPriorityRank(a, order, ctx);
    const rb = refPriorityRank(b, order, ctx);
    if (ra !== rb) return ra - rb;
    return String(a.name).localeCompare(String(b.name));
  });

  // Force current into the visible set even if tags rank higher.
  const cur = currentBranch ? ranked.find((r) => r.name === currentBranch) : null;
  const rest = cur ? ranked.filter((r) => r !== cur) : ranked;
  const room = Math.max(1, Math.round(Number(max) || 1));
  let shown;
  if (cur) {
    shown = [cur, ...rest.slice(0, Math.max(0, room - 1))];
  } else {
    shown = rest.slice(0, room);
  }
  const overflow = Math.max(0, ranked.length - shown.length);
  return { shown, overflow, ranked };
}

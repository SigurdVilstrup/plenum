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
 * Sort refs by configurable priority; pin current; attach ↑↓ to current when drifted.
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
  const onCurrentTip = !!(currentBranch && list.some((r) => !r.tag && !r.remote && r.name === currentBranch));

  // Hard rule: never show a separate tracking-remote pill when tips match.
  // board.pills already drops same-tip origin/X; also strip sync upstream if present.
  if (upstream && !drifted) {
    list = list.filter((r) => !(r.remote && r.name === upstream));
  }

  // When drifted, leave origin/X on the commit git put it on (the remote tip).
  // Put ↑↓ on the current branch pill — never fake-glue the remote onto the local tip.
  if (onCurrentTip && drifted && currentBranch) {
    list = list.map((r) => (!r.tag && !r.remote && r.name === currentBranch
      ? { ...r, driftAhead: ahead, driftBehind: behind }
      : r));
  } else {
    // Drift counts are tip-only; strip any stale ones from other rows.
    list = list.map((r) => {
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

  // Force current + bisect marks into the visible set (facts beat overflow),
  // while keeping display order governed by `ranked` (Settings → Graph priority).
  const cur = currentBranch ? ranked.find((r) => !r.tag && !r.remote && r.name === currentBranch) : null;
  const bisects = ranked.filter((r) => r.bisect);
  const pinned = [];
  if (cur) pinned.push(cur);
  for (const b of bisects) {
    if (!pinned.includes(b)) pinned.push(b);
  }
  const rest = ranked.filter((r) => !pinned.includes(r));
  const room = Math.max(1, Math.round(Number(max) || 1));
  const keep = new Set([...pinned, ...rest.slice(0, Math.max(0, room - pinned.length))]);
  const shown = ranked.filter((r) => keep.has(r));
  const overflow = Math.max(0, ranked.length - shown.length);
  return { shown, overflow, ranked };
}

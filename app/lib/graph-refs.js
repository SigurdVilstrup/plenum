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

export const SHORT_REF_CHARS = 8;
export const MIN_PILL_WIDTH = 88;
const PILL_CHROME_PX = 29; // padding (5+6) + border (2) + icon (12) + gap (4)
const PILL_CHAR_PX = 6.8;
const PILL_GAP_PX = 4;
const OVERFLOW_BADGE_PX = 36; // +N pill + gap + stub

export function isShortRef(ref) {
  return String(ref?.name || '').length <= SHORT_REF_CHARS;
}

function driftPx(ref) {
  // per count: 5px lead (3px between counts) + 11px arrow + digits at ~6.6px
  const count = (n) => 4 + 11 + String(n).length * PILL_CHAR_PX;
  const ahead = Number(ref?.driftAhead) || 0;
  const behind = Number(ref?.driftBehind) || 0;
  const unpushed = Number(ref?.driftUnpushed) || 0;
  return Math.ceil((behind ? count(behind) : 0) + (ahead ? count(ahead) : 0) + (unpushed ? count(unpushed) : 0));
}

/** Estimated rendered pill width in px (11px mono + icon/padding chrome). */
export function estimateRefWidth(ref) {
  const nameLen = String(ref?.name || '').length;
  return PILL_CHROME_PX + Math.ceil(nameLen * PILL_CHAR_PX) + driftPx(ref);
}

/**
 * Minimum width a pill needs before extra pills collapse to +N.
 * Short refs (<= 8 chars, e.g. "main", "master") keep their full width.
 */
export function minRefWidth(ref) {
  const full = estimateRefWidth(ref);
  if (isShortRef(ref)) return full;
  return Math.min(full, MIN_PILL_WIDTH + driftPx(ref));
}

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
 *   labelsWidth?: number,
 *   currentBranch?: string|null,
 *   upstream?: string|null,
 *   upstreamAhead?: number,
 *   upstreamBehind?: number,
 *   unpushed?: number, commits on a branch with no remote copy yet (shown as a cloud count)
 *   priority?: string[],
 * }} [opts]
 */
export function visibleRefs(refs, opts = {}) {
  const {
    max = 2,
    labelsWidth = 0,
    currentBranch = null,
    upstream = null,
    upstreamAhead = 0,
    upstreamBehind = 0,
    unpushed = 0,
    priority = defaultGraphRefPriority(),
  } = opts;
  const noRemote = Number(unpushed) || 0;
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
  if (onCurrentTip && (drifted || noRemote) && currentBranch) {
    list = list.map((r) => (!r.tag && !r.remote && r.name === currentBranch
      ? { ...r, driftAhead: ahead, driftBehind: behind, driftUnpushed: noRemote }
      : r));
  } else {
    // Drift counts are tip-only; strip any stale ones from other rows.
    list = list.map((r) => {
      if (r.driftAhead || r.driftBehind || r.driftUnpushed) {
        const { driftAhead: _a, driftBehind: _b, driftUnpushed: _u, ...rest } = r;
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
  // while keeping display order governed by `ranked` (Settings → Appearance → Branch / Tag priority).
  const cur = currentBranch ? ranked.find((r) => !r.tag && !r.remote && r.name === currentBranch) : null;
  const bisects = ranked.filter((r) => r.bisect);
  const pinned = [];
  if (cur) pinned.push(cur);
  for (const b of bisects) {
    if (!pinned.includes(b)) pinned.push(b);
  }
  const rest = ranked.filter((r) => !pinned.includes(r));
  const widthBudget = Number(labelsWidth);
  let keep;
  if (Number.isFinite(widthBudget) && widthBudget > 0) {
    keep = new Set(pinned);
    if (!keep.size && rest.length) keep.add(rest[0]);
    const fits = (set) => {
      const items = ranked.filter((r) => set.has(r));
      const pillsW = items.reduce((sum, r) => sum + minRefWidth(r), 0)
        + Math.max(0, items.length - 1) * PILL_GAP_PX;
      const overflowW = items.length < ranked.length ? OVERFLOW_BADGE_PX : 0;
      return pillsW + overflowW <= widthBudget;
    };
    for (const candidate of rest) {
      if (keep.size >= 8) break;
      if (keep.has(candidate)) continue;
      const next = new Set(keep);
      next.add(candidate);
      if (!fits(next)) break;
      keep = next;
    }
  } else {
    const room = Math.max(1, Math.round(Number(max) || 1));
    keep = new Set([...pinned, ...rest.slice(0, Math.max(0, room - pinned.length))]);
  }
  const shown = ranked.filter((r) => keep.has(r));
  const overflow = Math.max(0, ranked.length - shown.length);
  return { shown, overflow, ranked };
}

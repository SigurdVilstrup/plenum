/** Graph “load older” gating — keep auto pages from silently filling to the hard cap. */

export const HISTORY_PAGE = 120;
/** One silent auto bump from the default window (120 → 240), then pause. */
export const HISTORY_SOFT_AUTO_CAP = 240;
export const HISTORY_HARD_CAP = 5000;

export function nextHistoryLimit(current, { hardCap = HISTORY_HARD_CAP, page = HISTORY_PAGE } = {}) {
  const cur = Math.max(page, Number(current) || page);
  return Math.min(hardCap, cur + page);
}

/**
 * Silent auto-load is allowed only while armed and under the soft cap.
 * Explicit “Load older” bypasses this (caller passes force).
 */
export function canAutoLoadOlder({
  historyHasMore,
  loadingOlder,
  historyLimit,
  autoArmed,
  softCap = HISTORY_SOFT_AUTO_CAP,
  page = HISTORY_PAGE,
} = {}) {
  if (!historyHasMore || loadingOlder || !autoArmed) return false;
  return (Number(historyLimit) || page) < softCap;
}

/**
 * Show a real control whenever more history exists but auto will not fire.
 * Ignore `loadingOlder` for element kind so a mid-load graph paint does not
 * demote a button to a dead `div` (spinner still goes on the button).
 */
export function shouldShowLoadOlderControl({
  historyHasMore,
  historyLimit,
  autoArmed,
  softCap = HISTORY_SOFT_AUTO_CAP,
  page = HISTORY_PAGE,
} = {}) {
  if (!historyHasMore) return false;
  return !canAutoLoadOlder({
    historyHasMore,
    loadingOlder: false,
    historyLimit,
    autoArmed,
    softCap,
    page,
  });
}

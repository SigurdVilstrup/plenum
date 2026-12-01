/** Persisted Staged / Unstaged pane heights inside the changes panel (#177). */

export const WIP_SECTION_HEIGHTS_KEY = 'plenum.wipSectionHeights';

export const WIP_SECTION_HEIGHT_DEFAULTS = Object.freeze({
  staged: 140,
  unstaged: 220,
});

export const WIP_SECTION_HEIGHT_MIN = 72;
export const WIP_SECTION_HEIGHT_MAX = 10_000;

export function clampWipSectionHeight(value, {
  min = WIP_SECTION_HEIGHT_MIN,
  max = WIP_SECTION_HEIGHT_MAX,
} = {}) {
  const n = Number(value);
  if (!Number.isFinite(n)) return WIP_SECTION_HEIGHT_DEFAULTS.staged;
  return Math.round(Math.min(max, Math.max(min, n)));
}

export function normalizeWipSectionHeights(raw) {
  const out = { ...WIP_SECTION_HEIGHT_DEFAULTS };
  if (!raw || typeof raw !== 'object') return out;
  for (const key of Object.keys(WIP_SECTION_HEIGHT_DEFAULTS)) {
    if (raw[key] != null) out[key] = clampWipSectionHeight(raw[key]);
  }
  return out;
}

export function readWipSectionHeights(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem?.(WIP_SECTION_HEIGHTS_KEY);
    return normalizeWipSectionHeights(raw ? JSON.parse(raw) : null);
  } catch {
    return { ...WIP_SECTION_HEIGHT_DEFAULTS };
  }
}

export function writeWipSectionHeights(heights, storage = globalThis.localStorage) {
  const next = normalizeWipSectionHeights(heights);
  try {
    storage?.setItem?.(WIP_SECTION_HEIGHTS_KEY, JSON.stringify(next));
  } catch { /* session only */ }
  return next;
}

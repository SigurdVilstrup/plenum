/** Selected-lane run strip: which optional controls sit on the strip vs the ⋯ menu. */

export const LANE_RUN_STRIP_IDS = Object.freeze([
  'test',
  'services',
  'frontendLinks',
  'terminal',
  'resources',
  'finish',
  'dataMode',
]);

/** Option B: Start (always) · Test · Services · ⋯ */
const DEFAULT_ON = new Set(['test', 'services']);

export const LANE_RUN_STRIP_META = Object.freeze({
  test: {
    label: 'Test',
    icon: 'flask',
    tip: 'Off moves Test into the ⋯ menu.',
  },
  services: {
    label: 'Services',
    icon: 'globe-simple',
    tip: 'Off moves the Services menu into ⋯.',
  },
  frontendLinks: {
    label: 'Frontend links',
    icon: 'browser',
    tip: 'Turning on places one open button per frontend URL on the strip. Off hides them (URLs stay in Services).',
  },
  terminal: {
    label: 'Terminal',
    icon: 'terminal-window',
    tip: 'Off moves Terminal into ⋯.',
  },
  resources: {
    label: 'Resources',
    icon: 'sliders-horizontal',
    tip: 'Off moves Resources… into ⋯ when the recipe has resources.',
  },
  finish: {
    label: 'Finish',
    icon: 'git-merge',
    tip: 'Off moves Finish into ⋯ when the lane is ahead and clean.',
  },
  dataMode: {
    label: 'Data mode',
    icon: 'database',
    tip: 'Shared/snapshot mark. Off hides it — it is not an action.',
  },
});

export function defaultLaneRunStrip() {
  return LANE_RUN_STRIP_IDS.map((id) => ({ id, on: DEFAULT_ON.has(id) }));
}

/** Known ids only; missing ids take Option B defaults (not “on”). */
export function normalizeLaneRunStrip(raw) {
  const byId = new Map();
  if (Array.isArray(raw)) {
    for (const row of raw) {
      const id = row && typeof row === 'object' ? row.id : null;
      if (!LANE_RUN_STRIP_IDS.includes(id) || byId.has(id)) continue;
      byId.set(id, { id, on: row.on !== false });
    }
  }
  return LANE_RUN_STRIP_IDS.map((id) => {
    if (byId.has(id)) return byId.get(id);
    return { id, on: DEFAULT_ON.has(id) };
  });
}

export function laneRunStripOn(prefsOrList, id) {
  const list = Array.isArray(prefsOrList)
    ? normalizeLaneRunStrip(prefsOrList)
    : normalizeLaneRunStrip(prefsOrList?.laneRunStrip);
  return Boolean(list.find((c) => c.id === id)?.on);
}

export function setLaneRunStripOn(raw, id, on) {
  if (!LANE_RUN_STRIP_IDS.includes(id)) return normalizeLaneRunStrip(raw);
  return normalizeLaneRunStrip(raw).map((c) => (c.id === id ? { id, on: Boolean(on) } : c));
}

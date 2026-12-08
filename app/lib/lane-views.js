/** Per-lane window chrome within a repo tab (WIP/commit pane, file pane, folds, draft). */

export function emptyLaneView() {
  return {
    changes: null,
    filePane: null,
    collapsedDirs: [],
    commitDraft: '',
  };
}

/**
 * @param {object} s live renderer fields for the active lane
 * @returns {{ changes: object|null, filePane: object|null, collapsedDirs: string[], commitDraft: string }}
 */
export function captureLaneView(s) {
  return {
    changes: s.changes ? { ...s.changes } : null,
    filePane: s.filePane ? { ...s.filePane } : null,
    collapsedDirs: [...(s.collapsedDirs instanceof Set ? s.collapsedDirs : s.collapsedDirs || [])],
    commitDraft: s.commitDraft || '',
  };
}

/** Apply a parked view onto live renderer fields (mutates `s`). */
export function applyLaneView(s, view) {
  const v = view || emptyLaneView();
  s.changes = v.changes ? { ...v.changes } : null;
  s.filePane = v.filePane ? { ...v.filePane } : null;
  s.collapsedDirs = new Set(v.collapsedDirs || []);
  s.commitDraft = v.commitDraft || '';
  return s;
}

/** Ensure `laneViews` is a Map; accept Map or plain object from warm chrome. */
export function asLaneViewsMap(laneViews) {
  if (laneViews instanceof Map) return laneViews;
  const map = new Map();
  if (!laneViews || typeof laneViews !== 'object') return map;
  for (const [k, v] of Object.entries(laneViews)) {
    const idx = Number(k);
    if (!Number.isFinite(idx) || !v || typeof v !== 'object') continue;
    map.set(idx, {
      changes: v.changes ? { ...v.changes } : null,
      filePane: v.filePane ? { ...v.filePane } : null,
      collapsedDirs: [...(v.collapsedDirs || [])],
      commitDraft: v.commitDraft || '',
    });
  }
  return map;
}

/** Plain object for warm-tab JSON chrome. */
export function serializeLaneViews(laneViews) {
  const map = asLaneViewsMap(laneViews);
  const out = {};
  for (const [idx, view] of map) {
    out[String(idx)] = {
      changes: view.changes ? { ...view.changes } : null,
      filePane: view.filePane ? { ...view.filePane } : null,
      collapsedDirs: [...(view.collapsedDirs || [])],
      commitDraft: view.commitDraft || '',
    };
  }
  return out;
}

/** Read a lane's parked draft without mutating the map. */
export function laneCommitDraft(laneViews, laneIndex, liveSelectedLane, liveDraft) {
  if (laneIndex === liveSelectedLane) return liveDraft || '';
  const parked = asLaneViewsMap(laneViews).get(laneIndex);
  return parked?.commitDraft || '';
}

/** Write draft for a lane: live field if selected, else map entry. */
export function setLaneCommitDraft(state, laneIndex, draft) {
  const text = draft || '';
  if (laneIndex === state.selectedLane) {
    state.commitDraft = text;
    return;
  }
  const map = asLaneViewsMap(state.laneViews);
  const prev = map.get(laneIndex) || emptyLaneView();
  map.set(laneIndex, { ...prev, commitDraft: text });
  state.laneViews = map;
}

/**
 * Park the current lane's live view, then apply the next lane's parked view.
 * @returns {boolean} true when the selected lane changed
 */
export function switchLaneView(state, nextLaneIndex) {
  const next = Number(nextLaneIndex);
  if (!Number.isFinite(next)) return false;
  const prev = state.selectedLane;
  if (prev === next) return false;

  const map = asLaneViewsMap(state.laneViews);
  map.set(prev, captureLaneView(state));
  applyLaneView(state, map.get(next) || emptyLaneView());
  state.laneViews = map;
  state.selectedLane = next;
  return true;
}

/** Sync the selected lane's live fields into `laneViews` (call before warm snapshot). */
export function syncSelectedIntoLaneViews(state) {
  const map = asLaneViewsMap(state.laneViews);
  map.set(state.selectedLane ?? 0, captureLaneView(state));
  state.laneViews = map;
  return map;
}

/** Drop a removed lane's parked view. */
export function dropLaneView(laneViews, laneIndex) {
  const map = asLaneViewsMap(laneViews);
  map.delete(Number(laneIndex));
  return map;
}

/** Replace one lane's parked view (e.g. after closeChanges / commit). */
export function putLaneView(laneViews, laneIndex, view) {
  const map = asLaneViewsMap(laneViews);
  map.set(Number(laneIndex), view ? {
    changes: view.changes ? { ...view.changes } : null,
    filePane: view.filePane ? { ...view.filePane } : null,
    collapsedDirs: [...(view.collapsedDirs || [])],
    commitDraft: view.commitDraft || '',
  } : emptyLaneView());
  return map;
}

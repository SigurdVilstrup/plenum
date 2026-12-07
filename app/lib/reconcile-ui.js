/**
 * Pure presentation helpers for live reconcile load state and lane notices (no DOM).
 */

/** Return the first non-empty trimmed line of a multi-line message. */
export function firstLine(msg) {
  const lines = String(msg ?? '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  return lines[0] || '';
}

/** Split a message into a single-line headline and any remaining log/error tail. */
export function splitMessageTail(msg) {
  const raw = String(msg ?? '').trim();
  if (!raw) return { headline: '', tail: '' };
  const lines = raw.split(/\r?\n/);
  const idx = lines.findIndex((l) => l.trim().length > 0);
  if (idx < 0) return { headline: '', tail: '' };
  const headline = lines[idx].trim();
  const tail = lines.slice(idx + 1).join('\n').trim();
  return { headline, tail };
}

/**
 * Build the view model for the inline reconcile progress block in the Lanes section.
 * Returns null when nothing is reconciling.
 */
export function reconcileProgressModel(rec) {
  if (!rec || !Array.isArray(rec.steps) || !rec.steps.length) return null;
  let doneCount = 0;
  const steps = rec.steps.map((s) => {
    const state = s?.state || 'pending';
    if (state === 'done' || state === 'failed' || state === 'skipped') doneCount += 1;
    const full = String(s?.message || '');
    return {
      key: String(s?.key || ''),
      op: s?.op || '',
      resource: s?.resource || '',
      state,
      headline: firstLine(full) || `${s?.op || 'Applying'} ${s?.resource || ''}`.trim(),
      title: full,
    };
  });
  return {
    id: rec.id || null,
    reason: rec.reason || 'change',
    title: 'Applying changes',
    doneCount,
    totalCount: steps.length,
    steps,
  };
}

/**
 * Summarize a finished reconcile (`prevRec` right before `reconcile.state` cleared to null)
 * using the refreshed `board`. Returns `{ text, kind }` or null when Start/Stop owns the toast.
 */
export function reconcileSettledNotice(prevRec, board) {
  if (!prevRec?.steps?.length) return null;
  const affectedPaths = new Set(prevRec.steps.flatMap((s) => (Array.isArray(s?.lanes) ? s.lanes : [])));
  const lanes = Array.isArray(board?.lanes) ? board.lanes : [];
  const matchingLanes = affectedPaths.size
    ? lanes.filter((l) => affectedPaths.has(l.path))
    : lanes;

  for (const lane of matchingLanes) {
    const sw = lane.warnings?.find((w) => w?.code === 'switch-failed');
    if (sw?.message) return { text: firstLine(sw.message), kind: 'warn' };
  }
  for (const lane of matchingLanes) {
    if (lane.state === 'failed' && lane.error) {
      return { text: `${lane.name}: ${firstLine(lane.error)}`, kind: 'bad' };
    }
  }
  const failedStep = prevRec.steps.find((s) => s?.state === 'failed');
  if (failedStep) {
    return { text: firstLine(failedStep.message) || 'Failed to apply changes', kind: 'bad' };
  }

  if (prevRec.reason === 'up' || prevRec.reason === 'down') return null;
  if (prevRec.reason === 'selection') {
    if (affectedPaths.size === 1) {
      const target = lanes.find((l) => affectedPaths.has(l.path));
      if (target?.name) return { text: `Updated resources for ${target.name}`, kind: 'ok' };
    }
    return { text: 'Updated resources', kind: 'ok' };
  }
  if (prevRec.reason === 'manifest') return { text: 'Applied recipe changes', kind: 'ok' };
  return { text: 'Updated running lanes', kind: 'ok' };
}

/**
 * Inline error and warning notices for a lane's run strip.
 * @returns {{ kind: 'bad' | 'warn', code: string, headline: string, tail: string, full: string }[]}
 */
export function laneNotices(lane) {
  if (!lane) return [];
  const out = [];
  if (lane.state === 'failed' && lane.error) {
    const { headline, tail } = splitMessageTail(lane.error);
    if (headline) out.push({ kind: 'bad', code: 'failed', headline, tail, full: String(lane.error) });
  }
  for (const w of lane.warnings || []) {
    if (!w?.message) continue;
    const { headline, tail } = splitMessageTail(w.message);
    if (headline) out.push({ kind: 'warn', code: w.code || 'warning', headline, tail, full: String(w.message) });
  }
  return out;
}

/**
 * Coalesce overlapping async refreshes per key (tab id).
 * Callers awaiting `run()` while an earlier pass is in flight resolve only after the trailing pass
 * completes, and pending flags are always drained/cleared even if `canContinue()` stops the loop.
 */
export function createRefreshCoalescer() {
  const inFlight = new Map();
  const pending = new Map();

  function clear(key) {
    pending.delete(key);
    inFlight.delete(key);
  }

  function run(key, fn, { loud = false, canContinue = null } = {}) {
    if (inFlight.has(key)) {
      pending.set(key, Boolean(pending.get(key)) || Boolean(loud));
      return inFlight.get(key);
    }
    const loopPromise = (async () => {
      let nextLoud = Boolean(loud);
      try {
        for (;;) {
          if (canContinue && !canContinue()) break;
          await fn({ loud: nextLoud });
          if (!pending.has(key)) break;
          nextLoud = Boolean(pending.get(key));
          pending.delete(key);
        }
      } finally {
        pending.delete(key);
        if (inFlight.get(key) === loopPromise) inFlight.delete(key);
      }
    })();
    inFlight.set(key, loopPromise);
    return loopPromise;
  }

  return {
    run,
    clear,
    hasPending: (key) => pending.has(key),
    isInFlight: (key) => inFlight.has(key),
  };
}

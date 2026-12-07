import { resolvePorts, resolveUrlKinds, resolveUrls } from './manifest.mjs';

/**
 * Pure UI fields for a board lane from manifest + index (+ optional process / lastTest).
 * Protected (index 0) is runnable when a manifest exists — same recipe, base ports.
 * Unprepared plain worktrees receive `portSlot: null` and `runnable: false` until opened as a lane.
 * @param {object|null} manifest
 * @param {number} laneIndex
 * @param {object|null} [proc]
 * @param {object|null} [lastTest]
 * @param {{ portSlot?: number|null, prepared?: boolean }} [opts]
 */
export function laneStatus(manifest, laneIndex, proc = null, lastTest = null, { portSlot = laneIndex, prepared = true } = {}) {
  if (!manifest) {
    return {
      runnable: false,
      running: Boolean(proc?.running),
      state: proc?.running ? 'ready' : (proc?.state === 'failed' ? 'failed' : 'stopped'),
      ready: Boolean(proc?.running),
      ...(proc?.error ? { error: proc.error } : {}),
      ...(proc?.warnings?.length ? { warnings: proc.warnings } : {}),
      ...(lastTest ? { lastTest } : {}),
    };
  }

  const hasPorts = Object.keys(manifest.ports?.expose ?? {}).length > 0;
  const hasSlot = portSlot != null && Number.isFinite(Number(portSlot));
  const slot = hasSlot ? Number(portSlot) : null;
  const isPrepared = laneIndex === 0 || prepared !== false;
  const runnable = Boolean(manifest) && isPrepared;
  const slotOverflow = isPrepared && laneIndex > 0 && !hasSlot;
  const computedPorts = hasSlot ? resolvePorts(manifest, slot) : {};
  const computedUrls = hasSlot ? resolveUrls(manifest, slot) : {};
  // While running, prefer the actual URLs/ports the process was started with.
  // Computed keys set the order (file order) and drop ports removed or hidden since the run started.
  const urls = proc?.running && proc?.urls && Object.keys(proc.urls).length
    ? (hasSlot
      ? Object.fromEntries(Object.entries(computedUrls).map(([name, url]) => [name, proc.urls[name] ?? url]))
      : { ...proc.urls })
    : computedUrls;
  const ports = { ...computedPorts };
  if (proc?.running && proc?.urls) {
    for (const [name, url] of Object.entries(proc.urls)) {
      try {
        const p = Number(new URL(url).port);
        if (Number.isFinite(p) && p > 0) ports[name] = p;
      } catch { /* keep computed port */ }
    }
  }
  const modes = Object.values(manifest.services ?? {}).map((s) => s?.mode);
  // ponytail: any snapshot wins the badge; mixed shared+snapshot needs a richer label later
  const dataMode = modes.some((m) => m === 'snapshot')
    ? 'snapshot'
    : modes.length === 0 || modes.some((m) => m === 'shared' || m == null)
      ? 'shared'
      : 'isolated';

  const running = Boolean(proc?.running);
  const state = proc?.state || (running ? (proc?.ready === false ? 'starting' : 'ready') : 'stopped');
  const ready = running ? (proc?.ready ?? state === 'ready') : false;

  return {
    runnable,
    offset: manifest.ports?.offset ?? 0,
    portSlot: slot,
    hasPorts,
    ports,
    urls,
    urlKinds: hasSlot ? resolveUrlKinds(manifest, slot) : {},
    dataMode,
    running,
    ready,
    state,
    ...(slotOverflow ? { slotOverflow: true } : {}),
    ...(proc?.error ? { error: proc.error } : {}),
    ...(proc?.resources ? { resources: proc.resources } : {}),
    ...(proc?.warnings?.length ? { warnings: proc.warnings } : {}),
    ...(lastTest ? { lastTest } : {}),
  };
}

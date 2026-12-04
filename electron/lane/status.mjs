import { resolvePorts } from './manifest.mjs';

/**
 * Pure UI fields for a board lane from manifest + index (+ optional process / lastTest).
 * Protected (index 0) is runnable when a manifest exists — same recipe, base ports.
 * @param {object|null} manifest
 * @param {number} laneIndex
 * @param {object|null} [proc]
 * @param {object|null} [lastTest]
 */
export function laneStatus(manifest, laneIndex, proc = null, lastTest = null, { portSlot = laneIndex } = {}) {
  const runnable = Boolean(manifest);
  if (!runnable) {
    return {
      runnable: false,
      running: Boolean(proc?.running),
      ...(lastTest ? { lastTest } : {}),
    };
  }

  const slot = Number.isFinite(Number(portSlot)) ? Number(portSlot) : laneIndex;
  const computedPorts = resolvePorts(manifest, slot);
  const computedUrls = Object.fromEntries(
    Object.entries(computedPorts).map(([name, port]) => [name, `http://127.0.0.1:${port}`]),
  );
  // While running, prefer the actual URLs/ports the process was started with.
  const urls = proc?.running && proc?.urls && Object.keys(proc.urls).length
    ? { ...computedUrls, ...proc.urls }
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

  return {
    runnable: true,
    offset: manifest.ports?.offset ?? 0,
    ports,
    urls,
    dataMode,
    running: Boolean(proc?.running),
    ...(lastTest ? { lastTest } : {}),
  };
}

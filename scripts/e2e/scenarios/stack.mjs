// Shared setup for the resource scenarios (not a scenario itself): Protected plus lanes with a selection.
import fs from 'node:fs';
import path from 'node:path';
import { REPO, addLane, buildRepo, fetchJson, portFor, registry, upLane } from '../lib.mjs';

export const PROTECTED_BANNER = 'Stack demo: protected checkout';
export const top = () => fs.realpathSync(REPO);
export const baselineSlot = () => registry()?.slots?.[path.join(top(), '.plenum', 'baseline')];
export const webStatus = (slot) => fetchJson(`http://127.0.0.1:${portFor('web', slot)}/status`);
export const whoami = (slot) => fetchJson(`http://127.0.0.1:${portFor('api', slot)}/whoami`);

/** Fresh resources repo, Protected up (full stack), then each lane `{ name, resources }` up with its banner. */
export async function startStack(lanes = [], { protectedUp = true } = {}) {
  buildRepo({ recipe: 'resources' });
  const out = { protected: protectedUp ? await upLane(REPO, { wait: true }) : null, lanes: {} };
  for (const l of lanes) out.lanes[l.name] = await startLane(l);
  return out;
}

export async function startLane({ name, resources, banner = `${name} lane banner`, wait = true }) {
  const lanePath = fs.realpathSync(await addLane(name, { banner }));
  const up = await upLane(lanePath, { ...(resources ? { resources } : {}), wait }).catch((err) => ({ error: err.message }));
  return { name, path: lanePath, banner, up, slot: up.portSlot };
}

/**
 * Run `fn` while sampling, every ~100 ms, the reconcile state from the registry (written by whichever
 * process runs it) plus `probes()` (HTTP bodies). Returns `{ result, samples: [{ t, reconcile, ...probes }] }`.
 */
export async function watchChange(fn, probes) {
  const samples = [];
  let running = true;
  const t0 = Date.now();
  const sample = async () => {
    const rec = registry()?.reconcile ?? null;
    const now = rec && { lockedBy: rec.lockedBy, reason: rec.reason, steps: rec.steps.map((s) => ({ op: s.op, resource: s.resource, state: s.state, message: String(s.message).split('\n')[0] })) };
    samples.push({ t: Date.now() - t0, reconcile: now, ...(await probes()) });
  };
  const loop = (async () => {
    while (running) {
      await sample();
      await new Promise((r) => setTimeout(r, 100));
    }
  })();
  try {
    return { result: await fn(), samples };
  } finally {
    running = false;
    await loop;
    await sample(); // the settled state after `fn`
  }
}

/** The step running in a sample, as "op resource" (or null). */
export const runningStep = (s) => {
  const r = s.reconcile?.steps.find((x) => x.state === 'running');
  return r ? `${r.op} ${r.resource}` : null;
};
/** The last step list seen (the full plan with final states, before the registry field was cleared). */
export const lastSteps = (samples) => samples.filter((s) => s.reconcile?.steps.length).at(-1)?.reconcile.steps ?? [];
/** Per step of the last plan seen: `{ op, resource, message, seen: [states observed across samples] }`. */
export const stepTrail = (samples) => lastSteps(samples).map((s, i) => ({
  op: s.op, resource: s.resource, message: s.message,
  seen: [...new Set(samples.map((x) => x.reconcile?.steps[i]?.state).filter(Boolean))],
}));

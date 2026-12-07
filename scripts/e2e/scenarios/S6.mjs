// S6 — Edit A's selection while running: own web → own backend + web (via `plenum up --with`), then back
// (the app's setLaneResources path). Reconcile load state is observed in the registry; A's web restarts and
// repoints; the old binding keeps serving until the new backend is ready; the end state matches S2.
import fs from 'node:fs';
import { REPO, instanceRows, record, registry, runCli, serviceProcs, sup, waitFor } from '../lib.mjs';
import { baselineSlot, runningStep, startStack, stepTrail, top, watchChange, webStatus, whoami } from './stack.mjs';

export const title = "Edit A's selection while running";

const READY_DELAY_MS = 2500;

export default async function S6() {
  const { lanes: { alpha: a } } = await startStack([{ name: 'alpha', resources: ['web'] }]);
  const bslot = baselineSlot();
  const before = { web: await webStatus(a.slot), baseline: await whoami(bslot), protected: await whoami(0) };
  let ok = record('S6', 'start: Protected up, A owns web and borrows the baseline backend (S2)', { before, laneSlot: a.slot, baselineSlot: bslot },
    a.up.state === 'ready' && before.web.body?.api?.slot === bslot && before.web.body?.api?.pid === before.baseline.body?.pid);
  const board = await runCli(['status', '--json', REPO]);
  const idxA = board.json.lanes.find((l) => fs.realpathSync(l.path) === a.path).index;
  const probes = async () => ({ web: await webStatus(a.slot), own: await whoami(a.slot), baseline: await whoami(bslot) });

  // Expand from the CLI (another process applies the steps; this one only reads the registry and HTTP).
  process.env.READY_DELAY_MS = String(READY_DELAY_MS); // A's own backend answers 2.5 s after it starts
  let expand;
  try {
    expand = await watchChange(async () => {
      const upP = runCli(['up', String(idxA), '--with', 'backend,web', '--wait', '--json', REPO]);
      // Mid-change, `plenum status` (another process again) shows the steps being applied.
      await waitFor(() => registry()?.reconcile?.steps?.some((x) => x.state === 'running'), { timeoutMs: 15_000, intervalMs: 50, label: 'a running step' });
      const json = await runCli(['status', '--json', REPO]);
      const human = await runCli(['status', REPO]);
      return { up: await upP, json, human };
    }, probes);
  } finally {
    delete process.env.READY_DELAY_MS;
  }
  const { result: { up, json: midJson, human: midHuman }, samples } = expand;
  ok = record('S6', 'plenum status during the change shows the load state (JSON reconcile steps and an "Applying changes" block)', {
    reconcile: midJson.json?.reconcile, human: midHuman.stdout,
  }, midJson.code === 0 && midJson.json?.reconcile?.steps?.length === 2 && midJson.json.reconcile.steps.some((x) => x.state === 'running')
    && /Applying changes:\n {4}\[(running|done)\] Starting backend for feat\/alpha/.test(midHuman.stdout)) && ok;
  const steps = stepTrail(samples);
  // Each step was seen running (or already done) in the registry; the field is cleared right after the last one.
  const trailOk = (trail, want) => JSON.stringify(trail.map((s) => [s.op, s.resource])) === JSON.stringify(want)
    && trail.every((s) => s.seen.includes('running') || s.seen.includes('done')) && trail.every((s) => !s.seen.includes('failed'));
  const holders = [...new Set(samples.map((s) => s.reconcile?.lockedBy).filter(Boolean))];
  ok = record('S6', 'load state in the registry: start A backend, then restart A web; applied by the CLI process, cleared when done', {
    code: up.code, stderr: up.stderr, steps, holders, harnessPid: process.pid, finalReconcile: samples.at(-1).reconcile,
  }, up.code === 0 && up.json?.state === 'ready' && trailOk(steps, [['start', 'backend'], ['restart', 'web']]) && steps[0].seen.includes('done')
    && /^Starting backend for feat\/alpha/.test(steps[0].message) && /^Restarting web on feat\/alpha to use the new backend/.test(steps[1].message)
    && holders.length === 1 && holders[0] !== process.pid && samples.at(-1).reconcile === null) && ok;

  // Old binding stays until the new backend is ready.
  const whileStarting = samples.filter((s) => runningStep(s) === 'start backend');
  const firstOwnReady = samples.findIndex((s) => s.own.status === 200);
  const firstRepointed = samples.findIndex((s) => s.web.status === 200 && s.web.body?.api?.slot === a.slot);
  const brokenApi = samples.filter((s) => s.web.status === 200 && s.web.body?.api?.error);
  const webDown = samples.filter((s) => s.web.status !== 200);
  ok = record('S6', "A's web keeps answering from the baseline backend while A's own backend starts; it repoints only after that backend is ready", {
    samplesWhileStarting: whileStarting.length,
    whileStarting: whileStarting.map((s) => ({ t: s.t, web: s.web.status, apiSlot: s.web.body?.api?.slot, own: s.own.status, baseline: s.baseline.status })),
    firstOwnReady: samples[firstOwnReady]?.t, firstRepointed: samples[firstRepointed]?.t,
    webDownDuring: webDown.map((s) => ({ t: s.t, step: runningStep(s) })), brokenApi: brokenApi.length,
  }, whileStarting.filter((s) => s.own.status !== 200).length >= 10
    && whileStarting.every((s) => s.web.status === 200 && s.web.body?.api?.slot === bslot && s.baseline.status === 200)
    && firstOwnReady >= 0 && firstRepointed > firstOwnReady && brokenApi.length === 0
    && webDown.every((s) => runningStep(s) === 'restart web' || runningStep(s) === null)) && ok;

  const after = { web: await webStatus(a.slot), own: await whoami(a.slot), baseline: await whoami(bslot), protected: await whoami(0) };
  const proc = sup.getProc(top(), a.path);
  const src = Object.fromEntries((proc?.resources || []).map((r) => [r.name, r.source]));
  ok = record('S6', "A's web restarted onto A's own backend (A's worktree, A's slot); baseline left running for cleanup; status says backend own", {
    before: before.web.body, after, proc: { state: proc?.state, resources: proc?.resources }, cliUp: up.json?.resources,
  }, after.web.body?.pid !== before.web.body?.pid && after.web.body?.api?.slot === a.slot && after.web.body?.api?.cwd === a.path
    && after.web.body?.api?.pid === after.own.body?.pid && after.baseline.body?.pid === before.baseline.body?.pid
    && after.protected.body?.pid === before.protected.body?.pid && proc?.state === 'ready' && src.backend === 'own' && src.web === 'own') && ok;

  // Back to web only through the app's path (setLaneResources): repoint first, then stop A's own backend.
  const ownPid = after.own.body?.pid;
  const narrow = await watchChange(() => sup.setLaneResources(REPO, a.path, ['web']), probes);
  const backSteps = stepTrail(narrow.samples);
  const repointedAt = narrow.samples.findIndex((s) => s.web.status === 200 && s.web.body?.api?.slot === bslot);
  const ownGoneAt = narrow.samples.findIndex((s) => s.own.status !== 200);
  ok = record('S6', "back to web only: A's web restarts onto the baseline, then A's own backend stops", {
    steps: backSteps, repointedAt: narrow.samples[repointedAt]?.t, ownGoneAt: narrow.samples[ownGoneAt]?.t,
    ownAliveWhenRepointed: narrow.samples[repointedAt]?.own.status,
  }, trailOk(backSteps, [['restart', 'web'], ['stop', 'backend']]) && backSteps[0].seen.includes('done')
    && /^Stopping backend on feat\/alpha: no longer selected/.test(backSteps[1].message)
    && repointedAt >= 0 && ownGoneAt >= 0 && repointedAt <= ownGoneAt) && ok;

  const end = { web: await webStatus(a.slot), baseline: await whoami(bslot), protected: await whoami(0), own: await whoami(a.slot) };
  const rows = instanceRows();
  const backends = serviceProcs('backend');
  const proc2 = sup.getProc(top(), a.path);
  const src2 = Object.fromEntries((proc2?.resources || []).map((r) => [r.name, r.source]));
  ok = record('S6', 'end state matches S2: A web → baseline backend (same pid as before), two backends, A backend row gone', {
    end, backends, instances: rows, proc: proc2?.resources, ownPidGone: !backends.some((b) => b.pid === ownPid),
  }, end.web.status === 200 && end.web.body?.api?.slot === bslot && end.web.body?.api?.pid === before.baseline.body?.pid
    && end.web.body?.banner === 'alpha lane banner' && end.own.status === 0 && backends.length === 2
    && !rows['.worktrees/alpha::backend'] && rows['.plenum/baseline::backend']?.startedBy === 'plenum'
    && rows['.worktrees/alpha::web']?.startedBy === 'user' && end.protected.body?.pid === before.protected.body?.pid
    && src2.backend === 'baseline' && src2.web === 'own' && proc2?.state === 'ready') && ok;
  return ok;
}

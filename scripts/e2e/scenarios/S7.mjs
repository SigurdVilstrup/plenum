// S7 — Protected may share ON/OFF, saved through Settings → Lane's writer (writeManifest) and applied with
// reconcile as the app does: ON repoints A and B onto Protected's backend (webs restarted) and only then
// stops the baseline; OFF starts the baseline again (old binding serving meanwhile) and repoints.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO, REPO_ROOT, instanceRows, manifest as man, portFor, record, serviceProcs, sup, isPortFree } from '../lib.mjs';
import { baselineSlot, lastSteps, runningStep, startStack, top, watchChange, webStatus, whoami } from './stack.mjs';

export const title = 'Protected may share ON / OFF';

const { writeManifest } = await import(pathToFileURL(path.join(REPO_ROOT, 'electron/lane/doctor.mjs')).href);

async function setProtected(on) {
  const m = await man.loadManifest(path.join(REPO, '.plenum/lane.yaml'));
  const { protected: _, ...rest } = m;
  await writeManifest(REPO, on ? { ...rest, protected: 'shared' } : rest);
  return sup.reconcile(REPO, { reason: 'manifest' });
}

export default async function S7() {
  const { protected: prot, lanes: { alpha: a, beta: b } } = await startStack([
    { name: 'alpha', resources: ['web'] },
    { name: 'beta', resources: ['web'] },
  ]);
  const bslot = baselineSlot();
  const before = { a: await webStatus(a.slot), b: await webStatus(b.slot), baseline: await whoami(bslot), protected: await whoami(0) };
  let ok = record('S7', 'start: Protected isolated; A and B borrow the baseline backend', { before }, prot.state === 'ready'
    && before.a.body?.api?.slot === bslot && before.b.body?.api?.slot === bslot && before.baseline.body?.pid !== before.protected.body?.pid);
  const probes = async () => ({ a: await webStatus(a.slot), b: await webStatus(b.slot), baseline: await whoami(bslot), protected: await whoami(0) });

  // ON
  const on = await watchChange(() => setProtected(true), probes);
  const onSteps = lastSteps(on.samples);
  const stopping = on.samples.filter((s) => runningStep(s) === 'stop backend');
  ok = record('S7', 'ON: no start; restart A web, restart B web, then stop the baseline backend (load state in the registry)', {
    result: on.result.steps.map((s) => ({ op: s.op, resource: s.resource, state: s.state, message: s.message })), seen: onSteps,
    manifest: (await man.loadManifest(path.join(REPO, '.plenum/lane.yaml'))).protected,
  }, JSON.stringify(on.result.steps.map((s) => [s.op, s.key.slice(s.key.lastIndexOf('/') + 1), s.state])) === JSON.stringify([
    ['restart', 'alpha::web', 'done'], ['restart', 'beta::web', 'done'], ['stop', 'baseline::backend', 'done']])
    && onSteps.length === 3 && /^Stopping the shared backend: lanes now use Protected's backend/.test(on.result.steps[2].message)) && ok;
  const afterOn = await probes();
  const firstBaseGone = on.samples.findIndex((s) => s.baseline.status !== 200);
  const bothMovedAt = on.samples.findIndex((s) => s.a.body?.api?.slot === 0 && s.b.body?.api?.slot === 0);
  ok = record('S7', "ON: /status of A and B shows Protected's backend; the baseline stopped only after both moved; Protected untouched", {
    afterOn, bothMovedAt: on.samples[bothMovedAt]?.t, firstBaseGone: on.samples[firstBaseGone]?.t, samplesWhileStopping: stopping.length,
    backends: serviceProcs('backend'), instances: instanceRows(),
  }, afterOn.a.body?.api?.pid === before.protected.body?.pid && afterOn.b.body?.api?.pid === before.protected.body?.pid
    && afterOn.a.body?.banner === 'alpha lane banner' && afterOn.b.body?.banner === 'beta lane banner'
    && afterOn.a.body?.pid !== before.a.body?.pid && afterOn.b.body?.pid !== before.b.body?.pid
    && afterOn.baseline.status === 0 && await isPortFree(portFor('api', bslot)) && !instanceRows()['.plenum/baseline::backend']
    && afterOn.protected.body?.pid === before.protected.body?.pid && serviceProcs('backend').length === 1
    && firstBaseGone >= 0 && bothMovedAt >= 0 && bothMovedAt <= firstBaseGone
    && on.samples.every((s) => !(s.a.status === 200 && s.a.body?.api?.error) && !(s.b.status === 200 && s.b.body?.api?.error))) && ok;
  const srcOn = (p) => Object.fromEntries((sup.getProc(top(), p)?.resources || []).map((r) => [r.name, r.source]));
  ok = record('S7', 'ON: status reports backend from Protected for A and B', { a: srcOn(a.path), b: srcOn(b.path) },
    srcOn(a.path).backend === 'protected' && srcOn(b.path).backend === 'protected') && ok;

  // OFF (the new baseline backend is slow to answer: A and B must keep using Protected's until it is ready)
  process.env.READY_DELAY_MS = '2000';
  let off;
  try {
    off = await watchChange(() => setProtected(false), probes);
  } finally {
    delete process.env.READY_DELAY_MS;
  }
  const bslot2 = baselineSlot();
  const whileStarting = off.samples.filter((s) => runningStep(s) === 'start backend');
  const offSteps = off.result.steps.map((s) => [s.op, s.key.slice(s.key.lastIndexOf('/') + 1), s.state]);
  ok = record('S7', 'OFF: start the baseline backend first, then restart A and B webs onto it', {
    steps: off.result.steps.map((s) => ({ op: s.op, resource: s.resource, state: s.state, message: s.message })), seen: lastSteps(off.samples), baselineSlot: bslot2,
  }, JSON.stringify(offSteps) === JSON.stringify([['start', 'baseline::backend', 'done'], ['restart', 'alpha::web', 'done'], ['restart', 'beta::web', 'done']])
    && /^Starting a shared backend/.test(off.result.steps[0].message)) && ok;
  const afterOff = { a: await webStatus(a.slot), b: await webStatus(b.slot), baseline: await whoami(bslot2), protected: await whoami(0) };
  ok = record('S7', "OFF: A and B kept answering from Protected's backend while the baseline started; now /status shows the baseline; Protected's backend never stopped", {
    whileStarting: whileStarting.map((s) => ({ t: s.t, a: s.a.body?.api?.slot, b: s.b.body?.api?.slot })), afterOff, backends: serviceProcs('backend'),
  }, whileStarting.length >= 8 && whileStarting.every((s) => s.a.status === 200 && s.a.body?.api?.slot === 0 && s.b.status === 200 && s.b.body?.api?.slot === 0)
    && afterOff.a.body?.api?.slot === bslot2 && afterOff.b.body?.api?.slot === bslot2 && afterOff.a.body?.api?.pid === afterOff.baseline.body?.pid
    && afterOff.a.body?.api?.cwd === top() && afterOff.protected.body?.pid === before.protected.body?.pid
    && serviceProcs('backend').length === 2 && instanceRows()['.plenum/baseline::backend']?.startedBy === 'plenum') && ok;
  return ok;
}

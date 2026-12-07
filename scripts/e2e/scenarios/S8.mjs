// S8 — Stop Protected while lanes borrow its backend (`protected: shared`): without confirmation
// nothing stops and `needsConfirm` lists the borrowing lanes; with confirmation a baseline
// backend starts, borrowers repoint to it first, and only then Protected stops.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO, REPO_ROOT, buildRepo, instanceRows, isPortFree, manifest as man, portFor, record, serviceProcs, sup, upLane } from '../lib.mjs';
import { baselineSlot, lastSteps, runningStep, startLane, top, watchChange, webStatus, whoami } from './stack.mjs';

export const title = 'Stop Protected while lanes borrow its backend';

const { writeManifest } = await import(pathToFileURL(path.join(REPO_ROOT, 'electron/lane/doctor.mjs')).href);

export default async function S8() {
  buildRepo({ recipe: 'resources' });
  const m = await man.loadManifest(path.join(REPO, '.plenum/lane.yaml'));
  await writeManifest(REPO, { ...m, protected: 'shared' });

  const prot = await upLane(REPO, { wait: true });
  const a = await startLane({ name: 'alpha', resources: ['web'] });
  const b = await startLane({ name: 'beta', resources: ['web'] });

  const before = {
    a: await webStatus(a.slot),
    b: await webStatus(b.slot),
    protApi: await whoami(0),
    protWeb: await webStatus(0),
    backends: serviceProcs('backend'),
    instances: instanceRows(),
  };
  let ok = record('S8', 'start: Protected shares its backend with A and B; single backend running', { before },
    prot.state === 'ready' && a.up.state === 'ready' && b.up.state === 'ready'
    && before.a.body?.api?.slot === 0 && before.b.body?.api?.slot === 0
    && before.a.body?.api?.pid === before.protApi.body?.pid
    && before.b.body?.api?.pid === before.protApi.body?.pid
    && before.backends.length === 1);

  // Without confirmation: refused with { needsConfirm: true, dependents }, nothing stops.
  const refused = await sup.down(REPO, 0);
  const afterRefusal = {
    a: await webStatus(a.slot),
    b: await webStatus(b.slot),
    protApi: await whoami(0),
    protWeb: await webStatus(0),
    backends: serviceProcs('backend'),
  };
  ok = record('S8', 'down(Protected) without confirm refuses with needsConfirm listing A and B; nothing stops', {
    refused, afterRefusal,
  }, refused?.needsConfirm === true
    && JSON.stringify(refused.dependents) === JSON.stringify([a.path, b.path].sort())
    && afterRefusal.protApi.status === 200 && afterRefusal.protApi.body?.pid === before.protApi.body?.pid
    && afterRefusal.protWeb.status === 200 && afterRefusal.protWeb.body?.pid === before.protWeb.body?.pid
    && afterRefusal.a.status === 200 && afterRefusal.a.body?.pid === before.a.body?.pid
    && afterRefusal.b.status === 200 && afterRefusal.b.body?.pid === before.b.body?.pid
    && afterRefusal.backends.length === 1) && ok;

  // With confirm: true (slow baseline start): A and B keep answering on Protected while baseline starts,
  // then A and B repoint onto the baseline, and only then Protected stops.
  const probes = async () => {
    const bslot = baselineSlot();
    return {
      a: await webStatus(a.slot),
      b: await webStatus(b.slot),
      protApi: await whoami(0),
      baseline: bslot ? await whoami(bslot) : { status: 0 },
    };
  };
  process.env.READY_DELAY_MS = '1500';
  let confirmed;
  try {
    confirmed = await watchChange(() => sup.down(REPO, 0, { confirm: true }), probes);
  } finally {
    delete process.env.READY_DELAY_MS;
  }

  const bslot = baselineSlot();
  const steps = lastSteps(confirmed.samples);
  const whileStarting = confirmed.samples.filter((s) => runningStep(s) === 'start backend');
  const firstProtGone = confirmed.samples.findIndex((s) => s.protApi.status !== 200);
  const bothMovedAt = confirmed.samples.findIndex((s) => bslot && s.a.body?.api?.slot === bslot && s.b.body?.api?.slot === bslot);
  const afterConfirm = {
    a: await webStatus(a.slot),
    b: await webStatus(b.slot),
    protApi: await whoami(0),
    protWeb: await webStatus(0),
    baseline: await whoami(bslot),
    protApiFree: await isPortFree(portFor('api', 0)),
    protWebFree: await isPortFree(portFor('web', 0)),
    backends: serviceProcs('backend'),
    instances: instanceRows(),
  };

  ok = record('S8', 'down(Protected, { confirm: true }): starts baseline, moves A & B onto it while keeping them up, then stops Protected', {
    result: confirmed.result,
    steps,
    whileStartingCount: whileStarting.length,
    bothMovedAt: confirmed.samples[bothMovedAt]?.t,
    firstProtGone: confirmed.samples[firstProtGone]?.t,
    afterConfirm,
  }, confirmed.result?.state === 'stopped'
    && steps.length === 3
    && steps.map((s) => s.op).join(',') === 'start,restart,restart'
    && whileStarting.length >= 4
    && whileStarting.every((s) => s.a.status === 200 && s.a.body?.api?.slot === 0 && s.b.status === 200 && s.b.body?.api?.slot === 0)
    && bothMovedAt >= 0 && firstProtGone >= 0 && bothMovedAt <= firstProtGone
    && afterConfirm.protApi.status === 0 && afterConfirm.protWeb.status === 0
    && afterConfirm.protApiFree && afterConfirm.protWebFree
    && afterConfirm.a.status === 200 && afterConfirm.a.body?.api?.slot === bslot
    && afterConfirm.b.status === 200 && afterConfirm.b.body?.api?.slot === bslot
    && afterConfirm.a.body?.api?.pid === afterConfirm.baseline.body?.pid
    && afterConfirm.b.body?.api?.pid === afterConfirm.baseline.body?.pid
    && afterConfirm.a.body?.api?.cwd === top()
    && afterConfirm.backends.length === 1
    && afterConfirm.instances['.plenum/baseline::backend']?.startedBy === 'plenum'
    && Boolean(afterConfirm.instances['protected::infra'])
    && confirmed.samples.every((s) => !(s.a.status === 200 && s.a.body?.api?.error) && !(s.b.status === 200 && s.b.body?.api?.error))) && ok;

  return ok;
}

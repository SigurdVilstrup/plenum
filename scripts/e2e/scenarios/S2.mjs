// S2 — Lane A owns web only (Protected isolated): a baseline backend at the reserved slot serves A, not Protected's.
import { instanceRows, logTail, portFor, record, serviceProcs, sup } from '../lib.mjs';
import { PROTECTED_BANNER, baselineSlot, startLane, startStack, top, webStatus, whoami } from './stack.mjs';

export const title = 'Lane A owns web only (Protected isolated)';

export default async function S2() {
  const { protected: prot } = await startStack();
  let ok = record('S2', 'Protected up with the full stack', { up: prot }, prot.state === 'ready');
  const protBackend = await whoami(0);

  const a = await startLane({ name: 'alpha', resources: ['web'] });
  const bslot = baselineSlot();
  const status = await webStatus(a.slot);
  const protAfter = await whoami(0);
  const baseline = await whoami(bslot);
  const rows = instanceRows();
  const backends = serviceProcs('backend');
  ok = record('S2', "A's web shows A's banner and talks to the baseline backend (primary checkout, reserved slot)", {
    up: a.up, laneSlot: a.slot, baselineSlot: bslot, status, baselineWhoami: baseline, log: logTail(`${a.path}::web`),
  }, a.up.state === 'ready' && Number.isInteger(bslot) && bslot !== 0 && bslot !== a.slot
    && status.status === 200 && status.body.slot === a.slot && status.body.banner === 'alpha lane banner'
    && status.body.cwd === a.path && status.body.api?.cwd === top() && status.body.api?.slot === bslot
    && status.body.api?.pid === baseline.body?.pid && status.body.api?.dbPort === 4600) && ok;
  ok = record('S2', "the baseline backend is not Protected's; Protected's backend is untouched", {
    protectedBefore: protBackend.body, protectedAfter: protAfter.body, baseline: baseline.body, protectedWeb: (await webStatus(0)).body,
  }, protAfter.body?.pid === protBackend.body?.pid && protAfter.body?.slot === 0 && baseline.body?.pid !== protAfter.body?.pid
    && (await webStatus(0)).body?.banner === PROTECTED_BANNER) && ok;
  const baseRow = Object.entries(rows).find(([k]) => k === '.plenum/baseline::backend')?.[1];
  ok = record('S2', 'two backend processes total; the baseline row is Plenum-started at the reserved slot', {
    backends, instances: rows,
  }, backends.length === 2 && baseRow?.slot === bslot && baseRow?.startedBy === 'plenum'
    && rows['.worktrees/alpha::web']?.startedBy === 'user' && !rows['.worktrees/alpha::backend']) && ok;
  const proc = sup.getProc(top(), a.path);
  const src = Object.fromEntries((proc?.resources || []).map((r) => [r.name, r.source]));
  ok = record('S2', "A's status: web own, backend from the baseline, infra shared", { proc }, proc?.state === 'ready'
    && src.web === 'own' && src.backend === 'baseline' && src.infra === 'shared'
    && proc.urls?.api === `http://localhost:${portFor('api', bslot)}`) && ok;
  return ok;
}

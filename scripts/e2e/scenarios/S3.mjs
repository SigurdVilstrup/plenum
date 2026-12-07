// S3 — Lane B owns web only: it reuses the baseline backend A already uses (same pid, no new backend process).
import { instanceRows, record, serviceProcs } from '../lib.mjs';
import { baselineSlot, startLane, startStack, webStatus, whoami } from './stack.mjs';

export const title = 'Lane B owns web only (reuses the baseline backend)';

export default async function S3() {
  const { lanes: { alpha: a } } = await startStack([{ name: 'alpha', resources: ['web'] }]);
  const bslot = baselineSlot();
  const baseBefore = await whoami(bslot);
  const backendsBefore = serviceProcs('backend').map((r) => r.pid).sort();
  let ok = record('S3', 'Protected + A (web only) running with a baseline backend', {
    a: a.up, baselineSlot: bslot, baseline: baseBefore.body, backends: backendsBefore,
  }, a.up.state === 'ready' && baseBefore.status === 200 && backendsBefore.length === 2);

  const b = await startLane({ name: 'beta', resources: ['web'] });
  const statusB = await webStatus(b.slot);
  const statusA = await webStatus(a.slot);
  const baseAfter = await whoami(bslot);
  const backendsAfter = serviceProcs('backend').map((r) => r.pid).sort();
  ok = record('S3', "B's web shows B's banner and uses the same baseline backend pid as A", {
    b: b.up, statusB, statusA, baselineAfter: baseAfter.body,
  }, b.up.state === 'ready' && statusB.status === 200 && statusB.body.banner === 'beta lane banner' && statusB.body.slot === b.slot
    && statusB.body.api?.pid === baseBefore.body?.pid && statusA.body.api?.pid === baseBefore.body?.pid
    && baseAfter.body?.pid === baseBefore.body?.pid) && ok;
  const rows = instanceRows();
  ok = record('S3', 'no new backend process; still one baseline backend row', {
    backendsBefore, backendsAfter, ps: serviceProcs('backend'), instances: rows,
  }, JSON.stringify(backendsAfter) === JSON.stringify(backendsBefore)
    && Object.keys(rows).filter((k) => k.endsWith('::backend')).length === 2 && !rows['.worktrees/beta::backend']) && ok;
  return ok;
}

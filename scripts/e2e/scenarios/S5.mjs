// S5 — Lane C owns backend + web: its own backend at C's slot serves C's web; A and B (web only) are unchanged.
import { instanceRows, record, serviceProcs, sup } from '../lib.mjs';
import { baselineSlot, startLane, startStack, top, webStatus, whoami } from './stack.mjs';

export const title = 'Lane C owns backend + web';

export default async function S5() {
  const { lanes: { alpha: a, beta: b } } = await startStack([
    { name: 'alpha', resources: ['web'] },
    { name: 'beta', resources: ['web'] },
  ]);
  const bslot = baselineSlot();
  const before = { a: await webStatus(a.slot), b: await webStatus(b.slot), baseline: await whoami(bslot), protected: await whoami(0) };
  let ok = record('S5', 'Protected, A and B running; A and B borrow the baseline backend', { before }, a.up.state === 'ready' && b.up.state === 'ready'
    && before.a.body?.api?.slot === bslot && before.b.body?.api?.slot === bslot);

  const c = await startLane({ name: 'gamma', resources: ['backend', 'web'] });
  const statusC = await webStatus(c.slot);
  const backendC = await whoami(c.slot);
  ok = record('S5', "C's own backend runs from C's worktree at C's slot and serves C's web", {
    up: c.up, statusC, backendC: backendC.body, proc: sup.getProc(top(), c.path),
  }, c.up.state === 'ready' && statusC.status === 200 && statusC.body.banner === 'gamma lane banner'
    && statusC.body.api?.slot === c.slot && statusC.body.api?.cwd === c.path && statusC.body.api?.pid === backendC.body?.pid
    && statusC.body.api?.dbPort === 4600) && ok;
  const after = { a: await webStatus(a.slot), b: await webStatus(b.slot), baseline: await whoami(bslot), protected: await whoami(0) };
  ok = record('S5', 'A and B unchanged (same web and backend pids, still the baseline)', { before, after }, ['a', 'b'].every((k) => after[k].body?.pid === before[k].body?.pid
    && after[k].body?.api?.pid === before[k].body?.api?.pid && after[k].body?.api?.slot === bslot)
    && after.baseline.body?.pid === before.baseline.body?.pid && after.protected.body?.pid === before.protected.body?.pid) && ok;
  const rows = instanceRows();
  ok = record('S5', 'three backends: Protected, baseline and C', { ps: serviceProcs('backend'), instances: rows }, serviceProcs('backend').length === 3
    && rows['.worktrees/gamma::backend']?.slot === c.slot && rows['.worktrees/gamma::backend']?.startedBy === 'user') && ok;
  return ok;
}

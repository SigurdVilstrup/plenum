// S9 — Cleanup: after A and B stop, the Plenum-started baseline backend stops after the
// (test-shortened) grace and a notice is recorded; Protected (user-started) is never
// auto-stopped and yields long-running hints.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO, REPO_ROOT, instanceRows, isPortFree, portFor, record, registry, serviceProcs, sup } from '../lib.mjs';
import { baselineSlot, startStack, top, webStatus, whoami } from './stack.mjs';

export const title = 'Cleanup of idle baseline instances';

const { loadBoard } = await import(pathToFileURL(path.join(REPO_ROOT, 'electron/git/board.mjs')).href);

export default async function S9() {
  const prevGrace = process.env.PLENUM_IDLE_GRACE_MS;
  const prevLong = process.env.PLENUM_LONG_RUNNING_MS;
  process.env.PLENUM_IDLE_GRACE_MS = '3000';
  process.env.PLENUM_LONG_RUNNING_MS = '5000';
  try {
    const { protected: prot, lanes: { alpha: a, beta: b } } = await startStack([
      { name: 'alpha', resources: ['web'] },
      { name: 'beta', resources: ['web'] },
    ]);
    const bslot = baselineSlot();
    const rowsBefore = instanceRows();
    const protBackendPid = rowsBefore['protected::backend']?.pid;
    const protWebPid = rowsBefore['protected::web']?.pid;
    const protStartedAt = rowsBefore['protected::backend']?.startedAt ?? Date.now();
    const baseKey = path.join(top(), '.plenum', 'baseline') + '::backend';
    let ok = record('S9', 'Protected (user-started) and A/B borrowing Plenum baseline backend are ready', {
      prot, a: a.up, b: b.up, baselineSlot: bslot, backends: serviceProcs('backend'), instances: rowsBefore,
    }, prot.state === 'ready' && a.up.state === 'ready' && b.up.state === 'ready'
      && serviceProcs('backend').length === 2
      && rowsBefore['.plenum/baseline::backend']?.startedBy === 'plenum'
      && rowsBefore['protected::backend']?.startedBy === 'user');

    // Stop A and B: baseline loses its last dependent now; must NOT stop before the 3s grace.
    await sup.down(REPO, a.path);
    await sup.down(REPO, b.path);
    const immediate = await sup.cleanupTick(REPO);
    const baseImmediate = await whoami(bslot);
    ok = record('S9', 'immediately after A and B stop, baseline backend stays alive during grace', {
      immediate, baseImmediate, backends: serviceProcs('backend'),
    }, immediate.stopped.length === 0 && baseImmediate.status === 200 && serviceProcs('backend').length === 2) && ok;

    // Wait past PLENUM_IDLE_GRACE_MS (3s) -> baseline backend stops and records a notice.
    await new Promise((r) => setTimeout(r, 3300));
    const afterGrace = await sup.cleanupTick(REPO);
    const baseGone = await whoami(bslot);
    const basePortFree = await isPortFree(portFor('api', bslot));
    const protAfterGrace = await whoami(0);
    const notices = registry()?.notices || [];
    ok = record('S9', 'after grace, Plenum-started baseline backend stops and a notice is recorded; Protected + infra stay', {
      afterGrace, baseGone, basePortFree, protAfterGrace, notices,
      backends: serviceProcs('backend'), instances: instanceRows(),
    }, afterGrace.stopped.includes(baseKey)
      && baseGone.status === 0 && basePortFree === true
      && serviceProcs('backend').length === 1
      && protAfterGrace.status === 200 && protAfterGrace.body?.pid === protBackendPid
      && Boolean(instanceRows()['protected::infra'])
      && notices.some((n) => n.kind === 'auto-stop' && n.key === baseKey && /backend/i.test(n.message))) && ok;

    // Wait past PLENUM_LONG_RUNNING_MS (5s since Protected started) -> Protected still never stops, hints appear.
    const remaining = Math.max(0, 5300 - (Date.now() - protStartedAt));
    if (remaining > 0) await new Promise((r) => setTimeout(r, remaining));
    const afterLong = await sup.cleanupTick(REPO);
    const hints = sup.getResourceHints(REPO);
    const board = await loadBoard(REPO, { tier: 'light' });
    const protWebAfter = await webStatus(0);
    const rowsAfterLong = instanceRows();
    ok = record('S9', 'past long-running threshold: Protected is never auto-stopped and yields hints on board', {
      afterLong, hints, boardHints: board.resourceHints, boardNotices: board.resourceNotices,
      protWebAfter, instances: rowsAfterLong,
    }, afterLong.stopped.length === 0
      && rowsAfterLong['protected::backend']?.pid === protBackendPid
      && rowsAfterLong['protected::web']?.pid === protWebPid
      && protWebAfter.status === 200
      && hints.some((h) => h.key === `${top()}::backend` && h.kind === 'long-running' && h.message && Number.isFinite(h.since))
      && hints.some((h) => h.key === `${top()}::web` && h.kind === 'long-running' && h.message && Number.isFinite(h.since))
      && Array.isArray(board.resourceHints) && board.resourceHints.length >= 2
      && Array.isArray(board.resourceNotices) && board.resourceNotices.length >= 1) && ok;

    return ok;
  } finally {
    if (prevGrace == null) delete process.env.PLENUM_IDLE_GRACE_MS;
    else process.env.PLENUM_IDLE_GRACE_MS = prevGrace;
    if (prevLong == null) delete process.env.PLENUM_LONG_RUNNING_MS;
    else process.env.PLENUM_LONG_RUNNING_MS = prevLong;
  }
}

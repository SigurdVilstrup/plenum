// S10 — A resource whose command exits non-zero: the lane is failed with the log tail, nothing of it is left
// running, its ports are free, and the other lanes keep running untouched.
import fs from 'node:fs';
import path from 'node:path';
import { busyPorts, fixtureProcs, git, portFor, record, registry, sup, upLane } from '../lib.mjs';
import { startLane, startStack, top, webStatus } from './stack.mjs';

export const title = 'Failure leaves the lane failed, no orphans';

export default async function S10() {
  const { lanes: { alpha: a } } = await startStack([{ name: 'alpha', resources: ['web'] }]);
  const before = { protected: await webStatus(0), a: await webStatus(a.slot) };
  let ok = record('S10', 'Protected and A (web only) running', { before }, before.protected.status === 200 && before.a.status === 200);

  // Lane D commits a backend that crashes on start, and owns backend + web.
  const d = await startLane({ name: 'delta', resources: ['web'] }); // creates the lane (web only works)
  await sup.down(top(), d.path);
  const file = path.join(d.path, 'services/backend.mjs');
  fs.writeFileSync(file, `console.error('delta backend: cannot open config (exit 7)');\nprocess.exit(7);\n${fs.readFileSync(file, 'utf8')}`);
  git(d.path, 'commit', '-qam', 'break the backend');
  const up = await upLane(d.path, { resources: ['backend', 'web'] }).catch((err) => ({ thrown: err.message }));
  const proc = sup.getProc(top(), d.path);
  ok = record('S10', 'lane D is failed with the backend log tail', { up, proc }, up.state === 'failed' && up.running === false
    && /backend/.test(up.error || '') && /cannot open config \(exit 7\)/.test(up.error || '')
    && proc?.state === 'failed' && /cannot open config/.test(proc?.error || '')) && ok;
  const dProcs = fixtureProcs().filter((r) => r.cwd.startsWith(d.path));
  const dBusy = await busyPorts([portFor('api', d.slot), portFor('web', d.slot)]);
  ok = record('S10', "no process of D is left and D's ports are free", { dProcs, dBusy, instances: registry()?.instances, active: registry()?.active }, !dProcs.length && !dBusy.length
    // Only the failed backend row is kept (no process) so the lane reads failed with the log tail.
    && Object.entries(registry()?.instances || {}).filter(([k]) => k.startsWith(`${d.path}::`)).every(([, r]) => r.state === 'failed' && r.pid == null)
    && !registry()?.active?.[d.path]) && ok;
  const after = { protected: await webStatus(0), a: await webStatus(a.slot) };
  ok = record('S10', 'other lanes unaffected (same pids, still answering)', { before, after }, ['protected', 'a'].every((k) => after[k].status === 200
    && after[k].body?.pid === before[k].body?.pid && after[k].body?.api?.pid === before[k].body?.api?.pid)) && ok;

  // With wait the failure is thrown (CLI / MCP `--wait`); stop clears the failure.
  const waited = await upLane(d.path, { resources: ['backend', 'web'], wait: true }).then((r) => ({ returned: r }), (err) => ({ thrown: err.message }));
  await sup.down(top(), d.path);
  const cleared = sup.getProc(top(), d.path);
  ok = record('S10', 'up --wait throws the failure; down clears it', { waited, afterDown: cleared }, /cannot open config/.test(waited.thrown || '') && cleared === null) && ok;
  return ok;
}

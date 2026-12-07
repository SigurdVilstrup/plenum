// S12 — Hand-edited bad manifest (cycle): Start falls back to `run` with warning `resources-invalid`, the
// lane runs, and the problem is reported where Settings reads it (getManifest().problems).
// Note: the fallback `run` (all.mjs) gets PLENUM_PORT_DB = 4600 + 10 × slot on a lane and the recipe has no
// top-level shared db, so /health may answer 503; the scenario asserts the lane runs and the warning only.
import fs from 'node:fs';
import path from 'node:path';
import { REPO, buildRepo, git, instanceRows, manifest, record, sup, upLane, waitFor } from '../lib.mjs';
import { startLane, top, webStatus } from './stack.mjs';

export const title = 'Hand-edited bad manifest (cycle) falls back to run';

export default async function S12() {
  buildRepo({ recipe: 'resources' });
  const file = path.join(REPO, '.plenum/lane.yaml');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('    needs: [infra]\n', '    needs: [infra, web]\n'));
  git(REPO, 'commit', '-qam', 'hand edit: backend needs web');
  const info = await manifest.getManifest(REPO);
  let ok = record('S12', 'Settings reads the cycle as a problem', { problems: info.problems }, info.problems.some((p) => /dependency cycle/.test(p)));

  const prot = await upLane(REPO, {}).catch((err) => ({ error: err.message }));
  const warn = (r) => (r.warnings || []).find((w) => w.code === 'resources-invalid');
  const status = await waitFor(async () => { const s = await webStatus(0); return s.status === 200 ? s : null; }, { timeoutMs: 20_000, label: 'Protected web' }).catch((e) => ({ error: e.message }));
  ok = record('S12', 'Protected starts with `run` and warning resources-invalid', { up: prot, status, instances: instanceRows() }, prot.running === true
    && prot.command === 'node services/all.mjs' && /cycle/.test(warn(prot)?.message || '') && status.status === 200
    && status.body?.api?.slot === 0 && !Object.keys(instanceRows()).length) && ok;

  const a = await startLane({ name: 'alpha', wait: false });
  const lane = await waitFor(async () => { const s = await webStatus(a.slot); return s.status === 200 ? s : null; }, { timeoutMs: 20_000, label: 'lane web' }).catch((e) => ({ error: e.message }));
  ok = record('S12', 'a lane also runs through `run` with the warning', { up: a.up, status: lane, proc: sup.getProc(top(), a.path) }, a.up.running === true && /cycle/.test(warn(a.up)?.message || '')
    && lane.status === 200 && lane.body?.banner === 'alpha lane banner' && lane.body?.slot === a.slot && sup.getProc(top(), a.path)?.running === true) && ok;
  return ok;
}

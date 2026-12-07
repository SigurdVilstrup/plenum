// S13 — Races: two lanes that need the same baseline backend start at the same time, one from the CLI (its saved
// selection) and one from the library: exactly one baseline backend starts and both lanes use it.
import { execFileSync } from 'node:child_process';
import { REPO, instanceRows, record, runCli, serviceProcs, sup, trackRegistry, upLane } from '../lib.mjs';
import { baselineSlot, startStack, top, webStatus } from './stack.mjs';
import { addLane } from '../lib.mjs';
import fs from 'node:fs';

export const title = 'Races: concurrent starts share one baseline backend';

const laneIndexOf = (p) => execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: REPO, encoding: 'utf8' })
  .split('\n').filter((l) => l.startsWith('worktree ')).map((l) => fs.realpathSync(l.slice(9))).indexOf(p);

export default async function S13() {
  await startStack([], { protectedUp: false });
  const a = fs.realpathSync(await addLane('alpha', { banner: 'alpha lane banner' }));
  const b = fs.realpathSync(await addLane('beta', { banner: 'beta lane banner' }));
  await sup.setLaneResources(top(), a, ['web']); // the CLI starts A with its saved selection
  const idxA = laneIndexOf(a);

  const [cli, lib] = await Promise.all([
    runCli(['up', String(idxA), REPO, '--wait']),
    upLane(b, { resources: ['web'], wait: true }).catch((err) => ({ error: err.message })),
  ]);
  trackRegistry();
  const pa = sup.getProc(top(), a);
  const pb = sup.getProc(top(), b);
  let ok = record('S13', 'both lanes ready (CLI and library started together)', {
    cli: { code: cli.code, json: cli.json, stderr: cli.stderr.slice(-2000) }, lib, a: pa, b: pb,
  }, cli.code === 0 && pa?.state === 'ready' && lib.state === 'ready' && pb?.state === 'ready');

  const bslot = baselineSlot();
  const sa = await webStatus(pa?.portSlot);
  const sb = await webStatus(pb?.portSlot);
  const rows = instanceRows();
  ok = record('S13', 'exactly one backend process and one baseline backend row; both lanes use it', {
    backends: serviceProcs('backend'), dbs: serviceProcs('db'), instances: rows, statusA: sa, statusB: sb, baselineSlot: bslot,
  }, serviceProcs('backend').length === 1 && serviceProcs('db').length === 1
    && Object.keys(rows).filter((k) => k.endsWith('::backend')).join() === '.plenum/baseline::backend'
    && sa.body?.api?.pid === serviceProcs('backend')[0]?.pid && sb.body?.api?.pid === serviceProcs('backend')[0]?.pid
    && sa.body?.api?.slot === bslot && sb.body?.banner === 'beta lane banner' && sa.body?.banner === 'alpha lane banner') && ok;
  return ok;
}

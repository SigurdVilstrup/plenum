// S4 — Memory: Protected + 3 web-only lanes + infra (resources) vs the control, Protected + 3 full legacy stacks
// (+ the shared db). Every fixture process counts, Plenum's log-tee wrappers included; RSS from real `ps`.
import {
  REPO, addLane, buildRepo, cleanup, fixtureProcs, noteCommand, record, sumRss, sup, trackRegistry, upLane,
} from '../lib.mjs';
import { startStack } from './stack.mjs';

export const title = 'Memory: web-only lanes vs full legacy stacks';

const LANES = ['alpha', 'beta', 'gamma'];
const settle = () => new Promise((r) => setTimeout(r, 1500));
const mb = (kb) => Math.round(kb / 1024);
const rowsOf = (procs) => procs.map(({ pid, ppid, rssKb, command }) => ({ pid, ppid, rssMb: +(rssKb / 1024).toFixed(1), command }));
const split = (procs) => ({
  services: sumRss(procs.filter((r) => !/log-tee\.mjs/.test(r.command))),
  wrappers: sumRss(procs.filter((r) => /log-tee\.mjs/.test(r.command))),
});

export default async function S4() {
  // Resources: Protected owns everything; each lane owns web only and borrows the baseline backend.
  const res = await startStack(LANES.map((name) => ({ name, resources: ['web'] })));
  const allReady = res.protected?.state === 'ready' && LANES.every((n) => res.lanes[n].up.state === 'ready');
  await settle();
  const resProcs = fixtureProcs();
  const resKb = sumRss(resProcs);

  const mid = await cleanup();
  if (!mid.ok) return record('S4', 'cleanup between the two measurements', mid, false);

  // Control: legacy recipe, shared db + four full stacks.
  buildRepo({ recipe: 'legacy' });
  noteCommand('supervisor.sharedUp(repo)');
  await sup.sharedUp(REPO);
  trackRegistry();
  const ctl = [await upLane(REPO, { wait: true })];
  for (const n of LANES) ctl.push(await upLane(await addLane(n, { banner: `${n} lane banner` }), { wait: true }));
  const ctlReady = ctl.every((p) => p.state === 'ready');
  await settle();
  const ctlProcs = fixtureProcs();
  const ctlKb = sumRss(ctlProcs);

  const saving = ctlKb ? 1 - resKb / ctlKb : 0;
  const evidence = {
    resourcesMb: mb(resKb),
    controlMb: mb(ctlKb),
    savingPct: +(saving * 100).toFixed(1),
    resourcesSplitMb: Object.fromEntries(Object.entries(split(resProcs)).map(([k, v]) => [k, mb(v)])),
    controlSplitMb: Object.fromEntries(Object.entries(split(ctlProcs)).map(([k, v]) => [k, mb(v)])),
    resourcesProcesses: resProcs.length,
    controlProcesses: ctlProcs.length,
    resourcesRows: rowsOf(resProcs),
    controlRows: rowsOf(ctlProcs),
  };
  console.log(`S4 memory: resources ${evidence.resourcesMb} MB vs control ${evidence.controlMb} MB (${evidence.savingPct}% less)`);
  let ok = record('S4', 'both layouts started and ready', { resources: allReady, control: ctlReady }, allReady && ctlReady);
  ok = record('S4', 'Protected + 3 web-only lanes + infra uses at least 25 % less RSS than Protected + 3 full stacks', evidence, saving >= 0.25) && ok;
  return ok;
}

// S0 — legacy recipe (`run` only): lane up/down and `shared` up/down behave as today.
import net from 'node:net';
import {
  REPO, addLane, buildRepo, busyPorts, fetchJson, fixtureProcs, logTail, noteCommand, portFor, psRows, record, registry, sumRss, sup, trackRegistry, treeRows, waitFor,
} from '../lib.mjs';

export const title = 'Legacy recipe (run only), lane up/down, shared up/down';

const dbPing = (port) => new Promise((resolve) => {
  const s = net.connect(port, '127.0.0.1', () => s.write('PING\n'));
  const done = (v) => { s.destroy(); resolve(v); };
  s.setTimeout(1000, () => done(null));
  s.once('data', (d) => done(String(d).trim()));
  s.once('error', () => done(null));
});

// Service processes in a tree; the log-tee wrapper's own command line also names the run command, so skip it.
const services = (rows) => {
  const own = rows.filter((r) => !/log-tee\.mjs/.test(r.command));
  const of = (f) => own.filter((r) => new RegExp(`services/${f}\\.mjs`).test(r.command)).map((r) => r.pid);
  return { all: of('all'), backend: of('backend'), web: of('web') };
};

export default async function S0() {
  buildRepo({ recipe: 'legacy' });
  const lanes = [
    { name: 'protected', path: REPO, banner: 'Stack demo: protected checkout' },
    { name: 'alpha', path: await addLane('alpha', { banner: 'alpha lane banner' }), banner: 'alpha lane banner' },
    { name: 'beta', path: await addLane('beta', { banner: 'beta lane banner' }), banner: 'beta lane banner' },
  ];
  let ok = true;

  // shared up
  noteCommand('supervisor.sharedUp(repo)');
  const shared = await sup.sharedUp(REPO);
  trackRegistry();
  const sharedProc = sup.getProc(REPO, 'shared');
  const pong = await dbPing(portFor('db', 0));
  const dbProcs = fixtureProcs().filter((r) => /services\/db\.mjs/.test(r.command) && !/log-tee\.mjs/.test(r.command));
  ok = record('S0', 'shared up starts the db once on 4600', {
    sharedStatus: shared, sharedProc, dbPing: pong, ps: treeRows(sharedProc?.pid), dbProcs, log: logTail('shared'),
  }, sharedProc?.running && pong === 'PONG' && dbProcs.length === 1 && treeRows(sharedProc.pid).some((r) => r.pid === dbProcs[0].pid)) && ok;

  // lanes up
  for (const l of lanes) {
    noteCommand(`supervisor.up(repo, ${l.name}, { wait: true })`);
    l.up = await sup.up(REPO, l.path, { wait: true }).catch((err) => ({ error: err.message }));
    trackRegistry();
  }
  const roots = new Set();
  for (const l of lanes) {
    const proc = sup.getProc(REPO, l.path);
    const slot = proc?.portSlot;
    const ports = { api: portFor('api', slot ?? 0), web: portFor('web', slot ?? 0) };
    const status = await fetchJson(`http://127.0.0.1:${ports.web}/status`);
    const health = await fetchJson(`http://127.0.0.1:${ports.api}/health`);
    const tree = proc?.pid ? treeRows(proc.pid) : [];
    const svc = services(tree);
    l.tree = tree;
    roots.add(proc?.pid);
    const pass = Boolean(proc?.running) && Number.isInteger(slot) && (l.path !== REPO || slot === 0)
      && status.status === 200 && health.status === 200
      && status.body.slot === slot && status.body.api?.slot === slot
      && status.body.banner === l.banner && status.body.api?.dbPort === portFor('db', 0)
      && svc.all.length === 1 && svc.backend.length === 1 && svc.web.length === 1
      && svc.web[0] === status.body.pid && svc.backend[0] === status.body.api.pid;
    ok = record('S0', `${l.name}: one process tree, ports ${ports.api}/${ports.web} = base + 10 × slot ${slot}`, {
      up: l.up, proc, ports, status, health, ps: tree, memory: { lane: l.name, treeRssMb: Math.round(sumRss(tree) / 1024) }, log: logTail(l.path),
    }, pass) && ok;
  }
  ok = record('S0', 'every lane has its own process tree', { roots: [...roots] }, roots.size === lanes.length && !roots.has(undefined)) && ok;
  const dbAfterLanes = fixtureProcs().filter((r) => /services\/db\.mjs/.test(r.command) && !/log-tee\.mjs/.test(r.command));
  ok = record('S0', 'still exactly one db process with three lanes up', { dbProcs: dbAfterLanes }, dbAfterLanes.length === 1 && dbAfterLanes[0].pid === dbProcs[0]?.pid) && ok;

  const reg = registry();
  ok = record('S0', 'registry has no instances key', { registry: reg }, reg && !Object.hasOwn(reg, 'instances')) && ok;

  // lanes down: their trees are gone and ports are free; shared keeps running
  for (const l of lanes) {
    noteCommand(`supervisor.down(repo, ${l.name})`);
    await sup.down(REPO, l.path);
  }
  const lanePids = lanes.flatMap((l) => l.tree.map((r) => r.pid));
  const leftover = await waitFor(() => (psRows(lanePids).length ? null : []), { timeoutMs: 8000, label: 'lane trees to exit' }).catch(() => psRows(lanePids));
  const laneBusy = await busyPorts([0, 1, 2].flatMap((s) => [portFor('api', s), portFor('web', s)]));
  const pongAfter = await dbPing(portFor('db', 0));
  ok = record('S0', 'lane down stops each tree and frees its ports; shared keeps running', {
    leftover, busyPorts: laneBusy, dbPingAfterLaneDown: pongAfter, registry: registry(),
  }, !leftover.length && !laneBusy.length && pongAfter === 'PONG') && ok;

  // shared down
  noteCommand('supervisor.sharedDown(repo)');
  const sharedPids = treeRows(sharedProc?.pid).map((r) => r.pid);
  await sup.sharedDown(REPO);
  const sharedLeft = await waitFor(() => (psRows(sharedPids).length ? null : []), { timeoutMs: 8000, label: 'shared to exit' }).catch(() => psRows(sharedPids));
  const dbBusy = await busyPorts([portFor('db', 0)]);
  ok = record('S0', 'shared down stops the db and frees 4600', {
    sharedPids, leftover: sharedLeft, busyPorts: dbBusy, registry: registry(),
  }, !sharedLeft.length && !dbBusy.length && !registry()?.shared) && ok;
  return ok;
}

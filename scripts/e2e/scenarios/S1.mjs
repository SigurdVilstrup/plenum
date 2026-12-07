// S1 — Protected starts the full stack (isolated): infra, backend, web instances at slot 0; Protected restarts
// while the shared infra is still up (its db port 4600 is in ports.expose, yet Start must not refuse it).
import net from 'node:net';
import {
  REPO, buildRepo, busyPorts, fetchJson, instanceRows, logTail, portFor, record, registry, serviceProcs, sup, upLane, waitFor,
} from '../lib.mjs';

export const title = 'Protected starts the full stack (isolated)';

export const dbPing = (port) => new Promise((resolve) => {
  const s = net.connect(port, '127.0.0.1', () => s.write('PING\n'));
  const done = (v) => { s.destroy(); resolve(v); };
  s.setTimeout(1000, () => done(null));
  s.once('data', (d) => done(String(d).trim()));
  s.once('error', () => done(null));
});

export default async function S1() {
  buildRepo({ recipe: 'resources' });
  let ok = true;

  const up = await upLane(REPO, { wait: true }).catch((err) => ({ error: err.message }));
  const rows = instanceRows();
  const status = await fetchJson(`http://127.0.0.1:${portFor('web', 0)}/status`);
  const health = await fetchJson(`http://127.0.0.1:${portFor('api', 0)}/health`);
  const want = ['protected::infra', 'protected::backend', 'protected::web'];
  ok = record('S1', 'Protected up: infra, backend and web instances at slot 0, all ready', {
    up, instances: rows, proc: sup.getProc(REPO, REPO),
  }, up.state === 'ready' && want.every((k) => rows[k]?.slot === 0 && rows[k]?.state === 'ready' && rows[k]?.envSig)
    && Object.keys(rows).length === 3 && rows['protected::infra'].shared === true
    && rows['protected::backend'].startedBy === 'user' && rows['protected::infra'].startedBy === 'plenum') && ok;
  ok = record('S1', 'GET web:4602/status chains to the slot-0 backend (api.slot == 0) and the db answers', {
    status, health, ps: { db: serviceProcs('db'), backend: serviceProcs('backend'), web: serviceProcs('web') },
  }, status.status === 200 && status.body.slot === 0 && status.body.api?.slot === 0 && status.body.api?.dbPort === 4600
    && health.status === 200 && health.body.db === true
    && serviceProcs('db').length === 1 && serviceProcs('backend').length === 1 && serviceProcs('web').length === 1) && ok;
  const proc = sup.getProc(REPO, REPO);
  const sources = Object.fromEntries((proc?.resources || []).map((r) => [r.name, r.source]));
  ok = record('S1', 'lane status lists every resource with its source', { resources: proc?.resources }, sources.infra === 'shared' && sources.backend === 'own' && sources.web === 'own') && ok;

  // Stop Protected: its own backend and web stop; the shared infra keeps running.
  const dbPid = serviceProcs('db')[0]?.pid;
  await sup.down(REPO, REPO);
  const busy = await waitFor(async () => ((await busyPorts([portFor('api', 0), portFor('web', 0)])).length ? null : []), { timeoutMs: 8000 }).catch(() => busyPorts([portFor('api', 0), portFor('web', 0)]));
  const pong = await dbPing(portFor('db', 0));
  ok = record('S1', 'Protected down stops backend and web, leaves the shared infra', {
    busyPorts: busy, dbPing: pong, instances: instanceRows(), active: registry()?.active ?? null,
  }, !busy.length && pong === 'PONG' && Object.keys(instanceRows()).join() === 'protected::infra' && !registry()?.active) && ok;

  // Start again while infra (4600) is up: no PORT_IN_USE for the shared port; infra is reused, not restarted.
  const again = await upLane(REPO, { wait: true }).catch((err) => ({ error: err.message, code: err.code }));
  const status2 = await fetchJson(`http://127.0.0.1:${portFor('web', 0)}/status`);
  ok = record('S1', 'Protected starts again while infra is already running (same db pid)', {
    up: again, status: status2, dbPids: serviceProcs('db').map((r) => r.pid), dbPidBefore: dbPid, log: logTail(`${REPO}::backend`),
  }, again.state === 'ready' && status2.status === 200 && status2.body.api?.slot === 0
    && serviceProcs('db').length === 1 && serviceProcs('db')[0].pid === dbPid) && ok;
  return ok;
}

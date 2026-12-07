// S11 — CLI and MCP: `plenum up <lane> --with web`, `plenum status`, `plenum down`, and over stdio MCP
// `lane.up {resources}` / `lane.status` show per-resource instance, source and state; MCP rejects `force`;
// an unknown resource name is rejected with the valid list; the lane's web reaches the baseline backend over HTTP.
import fs from 'node:fs';
import { REPO, instanceRows, mcpCall, record, runCli, serviceProcs, sup } from '../lib.mjs';
import { addLane } from '../lib.mjs';
import { baselineSlot, startStack, top, webStatus, whoami } from './stack.mjs';

export const title = 'CLI and MCP start partial stacks';

const sources = (resources) => Object.fromEntries((resources || []).map((r) => [r.name, r.source]));

export default async function S11() {
  const { protected: prot } = await startStack([]);
  const alpha = fs.realpathSync(await addLane('alpha', { banner: 'alpha lane banner' }));
  const beta = fs.realpathSync(await addLane('beta', { banner: 'beta lane banner' }));
  const board = await runCli(['status', '--json', REPO]);
  const idx = (p) => board.json.lanes.find((l) => fs.realpathSync(l.path) === p).index;
  const [idxA, idxB] = [idx(alpha), idx(beta)];
  let ok = record('S11', 'Protected up with the full stack; two lanes exist', { up: prot, alpha: idxA, beta: idxB }, prot.state === 'ready' && idxA > 0 && idxB > 0);

  // CLI: an unknown name is an error that lists the valid ones, and starts nothing.
  const bad = await runCli(['up', String(idxA), '--with', 'web,nope', REPO]);
  ok = record('S11', 'plenum up --with <unknown> fails and lists the valid names', { code: bad.code, stderr: bad.stderr }, bad.code !== 0
    && /unknown resource "nope" \(known: infra, backend, web\)/.test(bad.stderr) && !sup.getProc(top(), alpha)?.running) && ok;

  // CLI: `up <lane> --with web` (comma list; repeated --with is the same set).
  const up = await runCli(['up', String(idxA), '--with', 'web', '--wait', '--json', REPO]);
  const bslot = baselineSlot();
  const a = up.json;
  const webA = await webStatus(a?.portSlot);
  const baseline = await whoami(bslot);
  ok = record('S11', 'plenum up --with web: web own, backend from the baseline, infra shared; web reaches the baseline backend over HTTP', {
    code: up.code, stderr: up.stderr, up: a, webStatus: webA, baselineWhoami: baseline.body, baselineSlot: bslot,
  }, up.code === 0 && a?.state === 'ready' && Number.isInteger(bslot) && bslot !== 0
    && JSON.stringify(sources(a.resources)) === JSON.stringify({ infra: 'shared', backend: 'baseline', web: 'own' })
    && webA.status === 200 && webA.body.banner === 'alpha lane banner' && webA.body.cwd === alpha
    && webA.body.api?.pid === baseline.body?.pid && webA.body.api?.slot === bslot && webA.body.api?.cwd === top()) && ok;

  // CLI: `plenum status` (human) prints the "web own · backend from baseline" line under the lane.
  const status = await runCli(['status', REPO]);
  const laneLine = status.stdout.split('\n').findIndex((l) => l.includes('feat/alpha'));
  const detail = status.stdout.split('\n')[laneLine + 1] || '';
  ok = record('S11', 'plenum status shows where each of the lane\'s resources comes from', { stdout: status.stdout, line: detail }, status.code === 0
    && laneLine > 0 && detail.trim() === 'infra shared · backend from baseline · web own') && ok;

  // MCP: lane.up {resources:['web']} for the second lane; lane.status shows resources and instances.
  const mup = await mcpCall('lane.up', { lane: idxB, resources: ['web'], wait: true });
  const webB = await webStatus(mup.data?.portSlot);
  ok = record('S11', 'MCP lane.up {resources:["web"]} starts only web; its web uses the same baseline backend', {
    up: mup.data, isError: mup.isError, webStatus: webB, backends: serviceProcs('backend'),
  }, !mup.isError && mup.data?.state === 'ready' && sources(mup.data.resources).web === 'own'
    && sources(mup.data.resources).backend === 'baseline' && webB.body?.banner === 'beta lane banner'
    && webB.body?.api?.pid === baseline.body?.pid && serviceProcs('backend').length === 2) && ok;

  const mst = await mcpCall('lane.status', {});
  const laneOf = (name) => mst.data?.lanes?.find((l) => l.name === name);
  const inst = (r, o) => mst.data?.instances?.find((i) => i.resource === r && i.owner === o);
  ok = record('S11', 'MCP lane.status: per-lane resources {name, source, state} and top-level instances {resource, owner, startedBy, state}', {
    lanes: mst.data?.lanes?.map((l) => ({ name: l.name, resources: l.resources })), instances: mst.data?.instances, registry: instanceRows(),
  }, !mst.isError
    && JSON.stringify(laneOf('feat/beta')?.resources) === JSON.stringify([
      { name: 'infra', source: 'shared', state: 'ready' }, { name: 'backend', source: 'baseline', state: 'ready' }, { name: 'web', source: 'own', state: 'ready' }])
    && inst('backend', 'baseline')?.startedBy === 'plenum' && inst('backend', 'baseline')?.state === 'ready'
    && inst('backend', 'protected')?.startedBy === 'user' && inst('web', 'feat/alpha')?.startedBy === 'user'
    && inst('web', 'feat/beta')?.state === 'ready' && inst('infra', 'shared')?.state === 'ready'
    && mst.data.instances.every((i) => Object.keys(i).sort().join() === 'owner,resource,startedBy,state')) && ok;

  // MCP: force is refused, unknown and non-list resources are rejected with the valid list.
  const forced = await mcpCall('lane.up', { lane: idxB, resources: ['web'], force: true });
  const unknown = await mcpCall('lane.up', { lane: idxB, resources: ['web', 'nope'] });
  const notList = await mcpCall('lane.up', { lane: idxB, resources: 'web' });
  ok = record('S11', 'MCP refuses force and rejects unknown or non-list resources', {
    forced: forced.data, unknown: unknown.data, notList: notList.data,
  }, forced.isError && /^Refused: agents can't start a lane with force/.test(forced.data)
    && unknown.isError && /unknown resource "nope" \(known: infra, backend, web\)/.test(unknown.data)
    && notList.isError && /resources must be a list of resource names/.test(notList.data)) && ok;

  // CLI down, then MCP down; the stopped lane's own web is gone and the baseline backend keeps serving the other.
  const down = await runCli(['down', String(idxA), '--json', REPO]);
  const webAfter = await webStatus(a?.portSlot);
  const webBStill = await webStatus(mup.data?.portSlot);
  ok = record('S11', 'plenum down stops the lane\'s own web only', { code: down.code, down: down.json, webAfter, webBStill }, down.code === 0
    && webAfter.status === 0 && webBStill.status === 200 && webBStill.body?.api?.pid === baseline.body?.pid) && ok;

  // MCP: changing a running lane's resource set works under `run` without force.
  const expand = await mcpCall('lane.up', { lane: idxB, resources: ['backend', 'web'], wait: true });
  const betaBackend = await whoami(mup.data?.portSlot);
  ok = record('S11', 'MCP lane.up updates a running lane\'s resource set without force', {
    expand: expand.data, isError: expand.isError, betaBackend: betaBackend.body,
  }, !expand.isError && expand.data?.state === 'ready'
    && JSON.stringify(sources(expand.data.resources)) === JSON.stringify({ infra: 'shared', backend: 'own', web: 'own' })
    && betaBackend.status === 200 && betaBackend.body?.cwd === beta && betaBackend.body?.slot === mup.data?.portSlot) && ok;

  const mdown = await mcpCall('lane.down', { lane: idxB });
  const webBAfter = await webStatus(mup.data?.portSlot);
  const apiBAfter = await whoami(mup.data?.portSlot);
  ok = record('S11', 'MCP lane.down stops the other lane', { down: mdown.data, webAfter: webBAfter, apiAfter: apiBAfter }, !mdown.isError
    && webBAfter.status === 0 && apiBAfter.status === 0) && ok;
  return ok;
}

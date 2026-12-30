import { HOME } from '../test-home.mjs';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { toolNames, handleMessage, callTool, approvalWait, compactBoardStatus, instanceSummary, instructions, INSTRUCTIONS } from './server.mjs';
import { writeLanePolicy } from '../agents/lane-policy.mjs';
import { setAgentSettings, defaultAgentSettings } from '../agents/settings.mjs';
import * as approvals from '../agents/approvals.mjs';
import * as supervisor from '../lane/supervisor.mjs';

const resetSettings = () => setAgentSettings(defaultAgentSettings(), HOME);

const callMsg = (name, args) =>
  handleMessage({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: args } });

test('tools/call returns isError with the refusal when a setting is off', async () => {
  try {
    setAgentSettings({ create: false }, HOME);
    const res = await callMsg('lane.create', { name: 'x', path: '/nonexistent' });
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /^Refused: creating lanes is turned off for agents\./);
  } finally {
    resetSettings();
  }
});

test('a flipped setting applies to the next call without a restart', async () => {
  try {
    setAgentSettings({ create: false }, HOME);
    const off = await callMsg('lane.create', { name: 'x', path: '/nonexistent' });
    assert.match(off.result.content[0].text, /^Refused:/);

    setAgentSettings({ create: true }, HOME);
    const on = await callMsg('lane.create', { name: 'x', path: '/nonexistent' });
    assert.equal(on.result.isError, true);
    assert.doesNotMatch(on.result.content[0].text, /^Refused:/);
  } finally {
    resetSettings();
  }
});

test('switched-off tools stay in tools/list', async () => {
  try {
    setAgentSettings({ run: false, create: false, remove: 'never' }, HOME);
    const res = await handleMessage({ jsonrpc: '2.0', id: 10, method: 'tools/list' });
    assert.equal(res.result.tools.length, 16);
    assert.deepEqual(res.result.tools.map((t) => t.name), toolNames());
  } finally {
    resetSettings();
  }
});

test('tools/list returns the 16 PRODUCT tool names', async () => {
  const names = toolNames();
  assert.deepEqual(names, [
    'repo.doctor',
    'lane.create',
    'lane.up',
    'lane.down',
    'lane.test',
    'lane.exec',
    'lane.status',
    'lane.remove',
    'lane.finish',
    'lane.logs',
    'shared.status',
    'shared.up',
    'shared.down',
    'shared.logs',
    'secrets.get',
    'manifest.reference',
  ]);

  const res = await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(res.error, undefined);
  assert.deepEqual(res.result.tools.map((t) => t.name), names);
});

test('initialize advertises tools capability', async () => {
  const res = await handleMessage({
    jsonrpc: '2.0',
    id: 0,
    method: 'initialize',
    params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' } },
  });
  assert.equal(res.result.serverInfo.name, 'plenum');
  assert.ok(res.result.capabilities.tools);
  assert.match(res.result.instructions, /lane\.exec/);
  assert.match(res.result.instructions, /Never ask the user to paste a secret/);
});

test("instructions add the user's lane rule only when one is set", () => {
  const dir = path.join(HOME, 'team');
  assert.equal(instructions(dir), INSTRUCTIONS);
  writeLanePolicy({ newLane: 'never' }, dir);
  assert.match(instructions(dir), /\n\nLanes: .*Don't call lane\.create/);
  fs.writeFileSync(path.join(dir, 'lane-policy.json'), 'not json');
  assert.equal(instructions(dir), INSTRUCTIONS);
  writeLanePolicy(null, dir);
});

test('lane.exec injects secrets by name and every result shows [secret:NAME]; gated by run', async () => {
  const { setDefaultKeyProviderForTests, set: setSecret } = await import('../lane/secrets.mjs');
  let masterKey = Buffer.alloc(32, 6);
  const prevHome = process.env.HOME;
  process.env.HOME = HOME;
  setDefaultKeyProviderForTests({
    async readMasterKey() { return masterKey; },
    async createMasterKey(k) { masterKey = Buffer.from(k); return { created: true }; },
  });
  const r = resourceRepo([
    'version: 1',
    'run: node -e "console.log(\'boot \' + process.env.TEST_PASSWORD); setInterval(()=>{},1000)"',
    'test: node -e "process.exit(0)"',
    'env:',
    '  from:',
    '    - TEST_PASSWORD',
    'ports:',
    '  offset: 10',
    '  expose: {}',
    '',
  ].join('\n'));
  try {
    await setSecret(r.root, 'TEST_PASSWORD', 'correct-horse-battery');
    const ex = await callMsg('lane.exec', { path: r.wt, lane: 1, command: 'echo "login with $TEST_PASSWORD"' });
    assert.equal(ex.result.isError, undefined, ex.result.content[0].text);
    const out = JSON.parse(ex.result.content[0].text);
    assert.equal(out.ok, true);
    assert.ok(out.log.includes('login with [secret:TEST_PASSWORD]'));
    assert.equal(ex.result.content[0].text.includes('correct-horse-battery'), false);

    // The choke point also covers errors that quote a value.
    const bad = await callMsg('lane.exec', { path: r.root, lane: 99, command: 'true' });
    assert.equal(bad.result.isError, true);

    setAgentSettings({ run: false }, HOME);
    const off = await callMsg('lane.exec', { path: r.root, lane: 1, command: 'true' });
    assert.match(off.result.content[0].text, /^Refused: starting, stopping, testing and running commands/);
  } finally {
    setDefaultKeyProviderForTests(null);
    process.env.HOME = prevHome;
    resetSettings();
    await r.rm();
  }
});

test('redactorFor hides stored values for a lane worktree path and is identity without a store', async () => {
  const { redactorFor } = await import('./server.mjs');
  const { setDefaultKeyProviderForTests, set: setSecret } = await import('../lane/secrets.mjs');
  let masterKey = Buffer.alloc(32, 7);
  const prevHome = process.env.HOME;
  process.env.HOME = HOME;
  setDefaultKeyProviderForTests({
    async readMasterKey() { return masterKey; },
    async createMasterKey(k) { masterKey = Buffer.from(k); return { created: true }; },
  });
  const r = resourceRepo(['version: 1', 'run: "true"', 'ports:', '  offset: 10', '  expose: {}', ''].join('\n'));
  try {
    assert.equal((await redactorFor({ path: r.root }))('plain-value-123'), 'plain-value-123');
    await setSecret(r.root, 'STRIPE_KEY', 'sk_test_abcdef');
    assert.equal((await redactorFor({ path: r.wt }))('key=sk_test_abcdef'), 'key=[secret:STRIPE_KEY]');
    await setSecret(r.root, 'STRIPE_KEY', 'sk_test_changed');
    assert.equal((await redactorFor({ path: r.root }))('sk_test_changed'), '[secret:STRIPE_KEY]');
  } finally {
    setDefaultKeyProviderForTests(null);
    process.env.HOME = prevHome;
    await r.rm();
  }
});

test('tools/call repo.doctor on a fixture', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-mcp-'));
  try {
    execFileSync('git', ['init', '-b', 'main', root], { stdio: 'pipe' });
    execFileSync('git', ['config', 'user.email', 't@e.com'], { cwd: root, stdio: 'pipe' });
    execFileSync('git', ['config', 'user.name', 'T'], { cwd: root, stdio: 'pipe' });
    execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: root, stdio: 'pipe' });
    fs.writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ name: 'fix', scripts: { dev: 'vite', test: 'node --test' } }) + '\n',
    );
    fs.writeFileSync(path.join(root, 'README'), 'x\n');
    execFileSync('git', ['add', '.'], { cwd: root, stdio: 'pipe' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: root, stdio: 'pipe' });

    const res = await handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'repo.doctor', arguments: { path: root } },
    });
    assert.equal(res.error, undefined);
    assert.equal(res.result.isError, undefined);
    const body = JSON.parse(res.result.content[0].text);
    assert.ok(Array.isArray(body.findings));
    assert.ok(typeof body.proposedYaml === 'string');
    assert.match(body.proposedYaml, /run:/);
    assert.ok(typeof body.agentPrompt === 'string');
    assert.match(body.agentPrompt, /Plenum lane wiring/);
    assert.match(body.agentPrompt, /without Plenum/);

    const direct = await callTool('repo.doctor', { path: root });
    assert.equal(direct.content[0].type, 'text');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('tools/list repo.doctor description steers agents to agentPrompt', async () => {
  const res = await handleMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/list',
    params: {},
  });
  const doctorTool = res.result.tools.find((t) => t.name === 'repo.doctor');
  assert.ok(doctorTool);
  assert.match(doctorTool.description, /agentPrompt/);
  assert.match(doctorTool.description, /Always read agentPrompt|follow the prompt/i);
});

function doctorFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-mcp-'));
  const git = (...a) => execFileSync('git', a, { cwd: root, stdio: 'pipe' });
  git('init', '-b', 'main');
  git('config', 'user.email', 't@e.com');
  git('config', 'user.name', 'T');
  git('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'fix', scripts: { dev: 'vite', test: 'node --test' } }) + '\n',
  );
  fs.writeFileSync(path.join(root, 'README'), 'x\n');
  git('add', '.');
  git('commit', '-m', 'init');
  return root;
}

test('repo.doctor write is refused by default', async () => {
  const root = doctorFixture();
  try {
    const res = await callMsg('repo.doctor', { path: root, write: true });
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /^Refused: writing lane setup is turned off/);
    assert.equal(fs.existsSync(path.join(root, '.plenum', 'lane.yaml')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('repo.doctor write creates lane.yaml when allowed and none exists', async () => {
  const root = doctorFixture();
  try {
    setAgentSettings({ writeSetup: 'allow' }, HOME);
    const res = await callMsg('repo.doctor', { path: root, write: true });
    assert.equal(res.result.isError, undefined);
    const body = JSON.parse(res.result.content[0].text);
    assert.ok(body.written.endsWith(path.join('.plenum', 'lane.yaml')));
    assert.ok(path.isAbsolute(body.written));
    assert.ok(fs.existsSync(body.written));
  } finally {
    resetSettings();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('repo.doctor write never replaces an existing lane.yaml', async () => {
  const root = doctorFixture();
  try {
    setAgentSettings({ writeSetup: 'allow' }, HOME);
    const file = path.join(root, '.plenum', 'lane.yaml');
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, '# user wrote this\n');
    const res = await callMsg('repo.doctor', { path: root, write: true });
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /^Refused: this repo already has lane setup\./);
    assert.equal(fs.readFileSync(file, 'utf8'), '# user wrote this\n');
  } finally {
    resetSettings();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('manifest.reference returns schema and env vars; lane.status is compact by default', async () => {
  const refRes = await callMsg('manifest.reference', {});
  assert.equal(refRes.result.isError, undefined);
  const ref = JSON.parse(refRes.result.content[0].text);
  assert.equal(ref.version, 1);
  assert.ok(ref.autoEnv['PLENUM_PORT_<NAME>']);

  const root = doctorFixture();
  try {
    fs.mkdirSync(path.join(root, '.plenum'));
    fs.writeFileSync(
      path.join(root, '.plenum', 'lane.yaml'),
      'version: 1\nrun: node -e "console.log(1)"\nports:\n  offset: 100\n  expose:\n    web:\n      port: 5001\n',
    );
    const compactRes = await callMsg('lane.status', { path: root });
    const compact = JSON.parse(compactRes.result.content[0].text);
    assert.equal(compact.commits, undefined);
    assert.equal(compact.branches, undefined);
    assert.equal(compact.lanes[0].ports.web, 5001);

    const detailRes = await callMsg('lane.status', { path: root, detail: true });
    const detail = JSON.parse(detailRes.result.content[0].text);
    assert.ok(Array.isArray(detail.commits));
    assert.ok(Array.isArray(detail.branches));

    const logsRes = await callMsg('lane.logs', { path: root, lane: 0, lines: 50 });
    assert.equal(logsRes.result.isError, undefined);
    const shStatusRes = await callMsg('shared.status', { path: root });
    assert.equal(shStatusRes.result.isError, undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const RES_MANIFEST = [
  'version: 1', 'run: node -e "1"', 'ports:', '  offset: 10', '  expose:', '    api: 4801', '    web: 4802',
  'resources:', '  backend:', '    run: node -e "setInterval(()=>{},1000)"', '    expose: [api]',
  '  web:', '    run: node -e "setInterval(()=>{},1000)"', '    needs: [backend]', '    expose: [web]', '',
].join('\n');

function resourceRepo(manifest = RES_MANIFEST) {
  const root = doctorFixture();
  const wt = `${root}-wt`;
  execFileSync('git', ['worktree', 'add', '-b', 'feat/one', wt], { cwd: root, stdio: 'pipe' });
  fs.mkdirSync(path.join(root, '.plenum'));
  fs.writeFileSync(path.join(root, '.plenum', 'lane.yaml'), manifest);
  return {
    root,
    wt,
    async rm() {
      await supervisor.down(root, 1).catch(() => {});
      await supervisor.down(root, 0).catch(() => {});
      for (const k of Object.keys(supervisor.getInstances(root))) await supervisor.stopInstance(root, k).catch(() => {});
      fs.rmSync(supervisor.registryPathFor(root), { force: true });
      fs.rmSync(supervisor.baselineTreeDir(root), { recursive: true, force: true });
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(wt, { recursive: true, force: true });
    },
  };
}

test('lane.up takes resources: a list of names', async () => {
  const res = await handleMessage({ jsonrpc: '2.0', id: 11, method: 'tools/list' });
  const up = res.result.tools.find((t) => t.name === 'lane.up');
  assert.ok(up.inputSchema.properties.resources.oneOf, 'resources is a name list or "suggested"');
  assert.match(up.description, /suggested/);
  assert.ok(up.inputSchema.properties.force, 'force stays in the schema (always refused)');
  assert.match(up.description, /resources/);
});

test('lane.up rejects resources that are not a list, unknown names (with the valid ones), and empty lists', async () => {
  const r = resourceRepo();
  try {
    const text = async (resources) => {
      const out = await callMsg('lane.up', { path: r.root, lane: 1, resources });
      assert.equal(out.result.isError, true);
      return out.result.content[0].text;
    };
    assert.match(await text('web'), /resources must be a list of resource names/);
    assert.match(await text(null), /resources must be a list of resource names/);
    assert.match(await text([3]), /resources must be a list of resource names/);
    assert.match(await text(['suggested', 'web']), /cannot mix "suggested"/);
    assert.match(await text(['web', 'nope']), /unknown resource "nope" \(known: backend, web\)/);
    assert.match(await text([]), /at least one resource/);
  } finally {
    await r.rm();
  }
});

test('lane.up resources on a recipe without resources is an error, not ignored', async () => {
  const r = resourceRepo('version: 1\nrun: node -e "1"\nports:\n  offset: 10\n  expose:\n    web: 4802\n');
  try {
    const out = await callMsg('lane.up', { path: r.root, lane: 1, resources: ['web'] });
    assert.equal(out.result.isError, true);
    assert.match(out.result.content[0].text, /declares no resources/);
  } finally {
    await r.rm();
  }
});

test('lane.up resources stays under the run permission and force is still refused', async () => {
  const r = resourceRepo();
  try {
    const forced = await callMsg('lane.up', { path: r.root, lane: 1, resources: ['web'], force: true });
    assert.equal(forced.result.isError, true);
    assert.match(forced.result.content[0].text, /^Refused: agents can't start a lane with force/);
    setAgentSettings({ run: false }, HOME);
    const off = await callMsg('lane.up', { path: r.root, lane: 1, resources: ['web'] });
    assert.match(off.result.content[0].text, /^Refused: starting, stopping, testing and running commands in lanes is turned off/);
    // run on: the call gets past the permission gate (and fails on the unknown name instead).
    setAgentSettings({ run: true }, HOME);
    const on = await callMsg('lane.up', { path: r.root, lane: 1, resources: ['nope'] });
    assert.doesNotMatch(on.result.content[0].text, /^Refused/);
  } finally {
    resetSettings();
    await r.rm();
  }
});

test('lane.up can change a running lane resource set under run permission without force', async () => {
  const base = 24000 + Math.floor(Math.random() * 12000);
  const r = resourceRepo([
    'version: 1', 'run: node -e "1"', 'ports:', '  offset: 10', '  expose:', `    api: ${base}`, `    web: ${base + 1}`,
    'resources:',
    '  backend:', '    run: node -e "setInterval(()=>{},1000)"', '    expose: [api]',
    '  web:', '    run: node -e "setInterval(()=>{},1000)"', '    needs: [backend]', '    expose: [web]', '',
  ].join('\n'));
  try {
    const first = await callMsg('lane.up', { path: r.root, lane: 1, resources: ['backend', 'web'], wait: true });
    assert.equal(first.result.isError, undefined, first.result.content[0].text);
    // Narrowing a running lane to ['web'] without wait or force still starts the missing baseline backend.
    const narrowed = await callMsg('lane.up', { path: r.root, lane: 1, resources: ['web'] });
    assert.equal(narrowed.result.isError, undefined, narrowed.result.content[0].text);
    const st = JSON.parse((await callMsg('lane.status', { path: r.root })).result.content[0].text);
    assert.deepEqual(st.lanes[1].resources, [
      { name: 'backend', source: 'baseline', state: 'ready' },
      { name: 'web', source: 'own', state: 'ready' },
    ]);
    assert.ok(st.instances.some((i) => i.resource === 'backend' && i.owner === 'baseline' && i.startedBy === 'plenum'));
  } finally {
    await r.rm();
  }
});

test('compactBoardStatus adds per-lane resources and top-level instances only when the repo declares resources', () => {
  const lane = { index: 1, name: 'feat/one', path: '/r/.worktrees/one', running: true, state: 'ready' };
  const withRes = {
    ...lane,
    resources: [
      { name: 'backend', source: 'baseline', instance: '/r/.plenum/baseline::backend', state: 'ready', url: 'http://localhost:4811' },
      { name: 'web', source: 'own', instance: '/r/.worktrees/one::web', state: 'starting' },
    ],
  };
  const instances = [{ resource: 'web', owner: 'feat/one', startedBy: 'user', state: 'starting' }];
  const on = compactBoardStatus({ manifestSummary: { resources: ['backend', 'web'] }, lanes: [withRes] }, instances);
  assert.deepEqual(on.lanes[0].resources, [
    { name: 'backend', source: 'baseline', state: 'ready' },
    { name: 'web', source: 'own', state: 'starting' },
  ]);
  assert.deepEqual(on.instances, instances);

  // Declared but nothing running: an empty list, so an agent can tell "no instances" from "no resources".
  assert.deepEqual(compactBoardStatus({ manifestSummary: { resources: ['web'] }, lanes: [lane] }, []).instances, []);
  assert.equal('resources' in compactBoardStatus({ manifestSummary: { resources: ['web'] }, lanes: [lane] }, []).lanes[0], false);

  // No resources declared: the legacy shape, key for key.
  const legacy = compactBoardStatus({ manifestSummary: { resources: [] }, lanes: [lane] }, []);
  assert.equal('instances' in legacy, false);
  assert.equal('resources' in legacy.lanes[0], false);
  assert.equal('instances' in compactBoardStatus({ manifestSummary: null, lanes: [lane] }), false);
});

test('instanceSummary names the owner (protected, baseline, shared or the lane) and the state', () => {
  const root = fs.realpathSync(os.tmpdir());
  const lanePath = path.join(root, 'wt-one');
  const rows = {
    [`${root}::backend`]: { resource: 'backend', startedBy: 'user', running: true, state: 'ready' },
    [`${root}::infra`]: { resource: 'infra', startedBy: 'plenum', shared: true, running: true, state: 'ready' },
    [`${path.join(root, '.plenum', 'baseline')}::backend`]: { resource: 'backend', startedBy: 'plenum', running: true, ready: true },
    [`${lanePath}::web`]: { resource: 'web', startedBy: 'user', running: true, state: 'starting' },
    [`${lanePath}::cache`]: { resource: 'cache', startedBy: 'plenum', running: false, state: 'failed' },
  };
  const out = instanceSummary(root, rows, [{ path: lanePath, name: 'feat/one' }]);
  assert.deepEqual(out.map((i) => [i.resource, i.owner, i.startedBy, i.state]).sort(), [
    ['backend', 'baseline', 'plenum', 'ready'],
    ['backend', 'protected', 'user', 'ready'],
    ['cache', 'feat/one', 'plenum', 'failed'],
    ['infra', 'shared', 'plenum', 'ready'],
    ['web', 'feat/one', 'user', 'starting'],
  ]);
});

test('lane.status on a repo with resources lists instances: [] when nothing runs; legacy repos have none', async () => {
  const r = resourceRepo();
  try {
    const status = JSON.parse((await callMsg('lane.status', { path: r.root })).result.content[0].text);
    assert.deepEqual(status.instances, []);
    assert.equal('resources' in status.lanes[1], false);
    assert.deepEqual(status.lanes[1].suggestedResources, ['backend', 'web']);
    fs.mkdirSync(path.join(r.wt, 'web'), { recursive: true });
    fs.writeFileSync(path.join(r.wt, 'web', 'page.txt'), 'hi\n');
    const after = JSON.parse((await callMsg('lane.status', { path: r.root })).result.content[0].text);
    assert.deepEqual(after.lanes[1].suggestedResources, ['web']);
  } finally {
    await r.rm();
  }
  const legacy = resourceRepo('version: 1\nrun: node -e "1"\nports:\n  offset: 10\n  expose:\n    web: 4802\n');
  try {
    const status = JSON.parse((await callMsg('lane.status', { path: legacy.root })).result.content[0].text);
    assert.equal('instances' in status, false);
  } finally {
    await legacy.rm();
  }
});

test('lane.up resources suggested applies the current mapping and can be reapplied after more files change', async () => {
  const base = 25000 + Math.floor(Math.random() * 8000);
  const r = resourceRepo([
    'version: 1', 'run: node -e "1"', 'ports:', '  offset: 10', '  expose:', `    api: ${base}`, `    web: ${base + 1}`,
    'resources:',
    '  backend:', '    run: node -e "setInterval(()=>{},1000)"', '    expose: [api]',
    '  web:', '    run: node -e "setInterval(()=>{},1000)"', '    needs: [backend]', '    expose: [web]', '',
  ].join('\n'));
  try {
    fs.mkdirSync(path.join(r.wt, 'web'), { recursive: true });
    fs.writeFileSync(path.join(r.wt, 'web', 'page.txt'), 'hi\n');
    const first = await callMsg('lane.up', { path: r.root, lane: 1, resources: 'suggested', wait: true });
    assert.equal(first.result.isError, undefined, first.result.content[0].text);
    const started = JSON.parse((await callMsg('lane.status', { path: r.root })).result.content[0].text);
    assert.deepEqual(started.lanes[1].selection, ['web']);
    fs.mkdirSync(path.join(r.wt, 'backend'), { recursive: true });
    fs.writeFileSync(path.join(r.wt, 'backend', 'api.txt'), 'more\n');
    const later = JSON.parse((await callMsg('lane.status', { path: r.root })).result.content[0].text);
    assert.deepEqual([...later.lanes[1].suggestedResources].sort(), ['backend', 'web']);
    const again = await callMsg('lane.up', { path: r.root, lane: 1, resources: 'suggested', wait: true });
    assert.equal(again.result.isError, undefined, again.result.content[0].text);
    const applied = JSON.parse((await callMsg('lane.status', { path: r.root })).result.content[0].text);
    assert.deepEqual([...applied.lanes[1].selection].sort(), ['backend', 'web']);
  } finally {
    await r.rm();
  }
});

test('lane.down on Protected while a lane borrows its backend returns an error naming the lane and never bypasses confirmation', async () => {
  const base = 24000 + Math.floor(Math.random() * 12000);
  const r = resourceRepo([
    'version: 1', 'run: node -e "1"', 'protected: shared', 'ports:', '  offset: 10', '  expose:', `    api: ${base}`, `    web: ${base + 1}`,
    'resources:',
    '  backend:', '    run: node -e "setInterval(()=>{},1000)"', '    expose: [api]',
    '  web:', '    run: node -e "setInterval(()=>{},1000)"', '    needs: [backend]', '    expose: [web]', '',
  ].join('\n'));
  try {
    const prot = await callMsg('lane.up', { path: r.root, lane: 0, wait: true });
    assert.equal(prot.result.isError, undefined, prot.result.content[0].text);
    const lane = await callMsg('lane.up', { path: r.root, lane: 1, resources: ['web'], wait: true });
    assert.equal(lane.result.isError, undefined, lane.result.content[0].text);

    const before = supervisor.getInstances(r.root);
    const protBackendPid = before[supervisor.instanceKey(r.root, 'backend')].pid;

    // Even with confirm: true in MCP args, MCP must refuse and name the borrowing lane.
    const res = await callMsg('lane.down', { path: r.root, lane: 0, confirm: true });
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /^Can't stop Protected while feat\/one use its backend\. Ask the user to stop it from the Plenum board, which moves those lanes to a shared backend first, or stop the lanes with lane\.down\./);
    assert.equal(supervisor.getInstances(r.root)[supervisor.instanceKey(r.root, 'backend')]?.pid, protBackendPid);
    assert.equal(supervisor.getProc(r.root, 0)?.running, true);
    assert.equal(supervisor.getProc(r.root, 1)?.running, true);
  } finally {
    await r.rm();
  }
});

test('lane.status lists each lane\'s warnings (code and message); lane.up names the warnings it can return', async () => {
  const lane = { index: 1, name: 'feat/one', running: true, state: 'ready' };
  const warned = { ...lane, warnings: [{ code: 'switch-failed', message: "Couldn't switch to its own backend.\nboom", extra: 1 }] };
  const out = compactBoardStatus({ manifestSummary: null, lanes: [warned, lane] });
  assert.deepEqual(out.lanes[0].warnings, [{ code: 'switch-failed', message: "Couldn't switch to its own backend.\nboom" }]);
  assert.equal('warnings' in out.lanes[1], false);
  const res = await handleMessage({ jsonrpc: '2.0', id: 12, method: 'tools/list' });
  const up = res.result.tools.find((t) => t.name === 'lane.up');
  assert.match(up.description, /switch-failed/);
  assert.match(up.description, /resources-invalid/);
});

test('manifest.reference documents env.from; doctor/up never leak values; secrets.get is gated', async () => {
  const { setDefaultKeyProviderForTests, set: setSecret } = await import('../lane/secrets.mjs');
  let masterKey = Buffer.alloc(32, 5);
  const prevHome = process.env.HOME;
  process.env.HOME = HOME;
  setDefaultKeyProviderForTests({
    async readMasterKey() { return masterKey; },
    async createMasterKey(k) { masterKey = Buffer.from(k); return { created: true }; },
  });

  const r = resourceRepo([
    'version: 1',
    'run: node -e "setInterval(()=>{},1000)"',
    'test: node -e "process.exit(0)"',
    'env:',
    '  from:',
    '    - API_TOKEN',
    '    - MISSING_TOKEN',
    'ports:',
    '  offset: 10',
    '  expose: {}',
    '',
  ].join('\n'));
  try {
    assert.equal(toolNames().includes('secrets.get'), true);
    const refRes = await callMsg('manifest.reference', {});
    const refJson = JSON.parse(refRes.result.content[0].text);
    assert.ok('env.from' in refJson.keys);
    assert.match(refJson.keys['env.from'], /secrets\.get|Expose secret values/);

    await setSecret(r.root, 'API_TOKEN', 'mcp-hidden-secret-value');
    const docRes = await callMsg('repo.doctor', { path: r.root });
    const docText = docRes.result.content[0].text;
    assert.match(docText, /MISSING_TOKEN/);
    assert.equal(docText.includes('mcp-hidden-secret-value'), false);

    const upRes = await callMsg('lane.up', { path: r.root, lane: 1 });
    assert.equal(upRes.result.isError, true);
    assert.match(upRes.result.content[0].text, /MISSING_TOKEN/);
    assert.equal(upRes.result.content[0].text.includes('mcp-hidden-secret-value'), false);

    const testRes = await callMsg('lane.test', { path: r.root, lane: 1 });
    assert.equal(testRes.result.isError, true);
    assert.match(testRes.result.content[0].text, /MISSING_TOKEN/);

    const denied = await callMsg('secrets.get', { path: r.root, key: 'API_TOKEN' });
    assert.equal(denied.result.isError, true);
    assert.match(denied.result.content[0].text, /reading secrets is turned off/);
    assert.equal(denied.result.content[0].text.includes('mcp-hidden-secret-value'), false);

    setAgentSettings({ readSecrets: 'allow' }, HOME);
    const noKey = await callMsg('secrets.get', { path: r.root });
    assert.equal(noKey.result.isError, true);
    assert.match(noKey.result.content[0].text, /requires key or keys/);

    const undeclared = await callMsg('secrets.get', { path: r.root, key: 'OTHER_SECRET' });
    assert.equal(undeclared.result.isError, true);
    assert.match(undeclared.result.content[0].text, /not listed in env\.from/);
    assert.equal(undeclared.result.content[0].text.includes('mcp-hidden-secret-value'), false);

    await setSecret(r.root, 'OTHER_SECRET', 'should-not-leak');
    const stillUndeclared = await callMsg('secrets.get', { path: r.root, key: 'OTHER_SECRET' });
    assert.equal(stillUndeclared.result.isError, true);
    assert.equal(stillUndeclared.result.content[0].text.includes('should-not-leak'), false);

    const locked = await callMsg('secrets.get', { path: r.root, key: 'API_TOKEN' });
    assert.equal(locked.result.isError, true);
    assert.match(locked.result.content[0].text, /can't read API_TOKEN.*Settings → Secrets/);
    assert.equal(locked.result.content[0].text.includes('mcp-hidden-secret-value'), false);
    const { setAgentAccess } = await import('../lane/secrets.mjs');
    await setAgentAccess(r.root, 'API_TOKEN', true);

    const ok = await callMsg('secrets.get', { path: r.root, key: 'API_TOKEN' });
    assert.equal(ok.result.isError, undefined);
    const payload = JSON.parse(ok.result.content[0].text);
    assert.deepEqual(payload, { API_TOKEN: 'mcp-hidden-secret-value' });

    const viaWt = await callMsg('secrets.get', { path: r.wt, key: 'API_TOKEN' });
    assert.equal(viaWt.result.isError, undefined);
    assert.deepEqual(JSON.parse(viaWt.result.content[0].text), { API_TOKEN: 'mcp-hidden-secret-value' });

    const missing = await callMsg('secrets.get', { path: r.root, keys: ['MISSING_TOKEN'] });
    assert.equal(missing.result.isError, true);
    assert.match(missing.result.content[0].text, /MISSING_TOKEN/);
  } finally {
    setDefaultKeyProviderForTests(null);
    process.env.HOME = prevHome;
    resetSettings();
    await r.rm();
  }
});

test('prompts: setup lists a features argument and points at repo.doctor', async () => {
  const init = await handleMessage({ jsonrpc: '2.0', id: 30, method: 'initialize', params: {} });
  assert.ok(init.result.capabilities.prompts);
  const list = await handleMessage({ jsonrpc: '2.0', id: 31, method: 'prompts/list' });
  const setup = list.result.prompts.find((p) => p.name === 'setup');
  assert.equal(setup.arguments[0].name, 'features');

  const get = await handleMessage({ jsonrpc: '2.0', id: 32, method: 'prompts/get', params: { name: 'setup', arguments: { features: 'secrets, shared' } } });
  assert.match(get.result.messages[0].content.text, /repo\.doctor with features \["ports","shared","secrets"\]/);
  const bare = await handleMessage({ jsonrpc: '2.0', id: 33, method: 'prompts/get', params: { name: 'setup', arguments: {} } });
  assert.match(bare.result.messages[0].content.text, /without features/);
  const bad = await handleMessage({ jsonrpc: '2.0', id: 34, method: 'prompts/get', params: { name: 'setup', arguments: { features: 'oauth' } } });
  assert.match(bad.error.message, /Unknown setup feature "oauth"/);
  const unknown = await handleMessage({ jsonrpc: '2.0', id: 35, method: 'prompts/get', params: { name: 'nope' } });
  assert.equal(unknown.error.code, -32602);
});

test('tools/list repo.doctor offers a features enum', async () => {
  const res = await handleMessage({ jsonrpc: '2.0', id: 36, method: 'tools/list' });
  const t = res.result.tools.find((x) => x.name === 'repo.doctor');
  assert.deepEqual(t.inputSchema.properties.features.items.enum, ['ports', 'shared', 'resources', 'secrets', 'data', 'origins']);
});

/** Repo with a lane `feat/x` (index 1) that has one commit touching `file`. */
const REAL_HOME = process.env.HOME;
after(async () => {
  process.env.HOME = REAL_HOME;
  (await import('../lane/secrets.mjs')).setDefaultKeyProviderForTests(null);
});

async function finishFixture(file = 'feature.txt', content = 'lane\n') {
  // Private home and key store: conventions and secrets never come from the real ones.
  process.env.HOME = HOME;
  fs.rmSync(path.join(HOME, '.plenum', 'team'), { recursive: true, force: true });
  const masterKey = Buffer.alloc(32, 7);
  (await import('../lane/secrets.mjs')).setDefaultKeyProviderForTests({
    async readMasterKey() { return masterKey; },
    async createMasterKey() { return { created: true }; },
  });
  const root = doctorFixture();
  const sh = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString();
  const created = await callMsg('lane.create', { path: root, name: 'x' });
  assert.equal(created.result.isError, undefined, created.result.content?.[0].text);
  const createdBody = JSON.parse(created.result.content[0].text);
  assert.equal(createdBody.lanes, undefined, 'lane.create returns only the new lane, not the board');
  assert.equal(createdBody.branch, 'feat/x');
  assert.ok(fs.existsSync(createdBody.path));
  const board = JSON.parse((await callMsg('lane.status', { path: root })).result.content[0].text);
  const lane = board.lanes.find((l) => !l.isPrimary);
  fs.writeFileSync(path.join(lane.path, file), content);
  sh(lane.path, 'add', '.');
  sh(lane.path, 'commit', '-m', 'lane work');
  return { root, lane, sh };
}

test('lane.finish squash commits on main and removes the lane', async () => {
  const { root, lane, sh } = await finishFixture();
  try {
    setAgentSettings({ merge: 'allow' }, HOME);
    const res = await callMsg('lane.finish', { path: root, lane: lane.index, message: 'feat: add feature' });
    assert.equal(res.result.isError, undefined, res.result.content?.[0].text);
    assert.equal(JSON.parse(res.result.content[0].text).commits, undefined, 'lane.finish returns the compact board');
    assert.equal(sh(root, 'log', '-1', '--format=%s').trim(), 'feat: add feature');
    assert.ok(fs.existsSync(path.join(root, 'feature.txt')));
    assert.equal(fs.existsSync(lane.path), false);
    assert.equal(sh(root, 'branch', '--list', lane.branch).trim(), '');
    assert.equal(sh(root, 'remote').trim(), '');
  } finally {
    resetSettings();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('lane.finish squash without message is refused before merging', async () => {
  const { root, lane, sh } = await finishFixture();
  try {
    setAgentSettings({ merge: 'allow' }, HOME);
    const head = sh(root, 'rev-parse', 'HEAD');
    const res = await callMsg('lane.finish', { path: root, lane: lane.index });
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /message/i);
    assert.equal(sh(root, 'rev-parse', 'HEAD'), head);
    assert.equal(sh(root, 'status', '--porcelain').trim(), '');
    assert.ok(fs.existsSync(lane.path));
  } finally {
    resetSettings();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('lane.finish merge mode merges and removes the lane', async () => {
  const { root, lane, sh } = await finishFixture();
  try {
    setAgentSettings({ merge: 'allow', mergeCommits: 'allow' }, HOME);
    const res = await callMsg('lane.finish', { path: root, lane: lane.index, mode: 'merge' });
    assert.equal(res.result.isError, undefined, res.result.content?.[0].text);
    assert.match(sh(root, 'log', '-1', '--format=%s'), /^Merge branch/);
    assert.equal(fs.existsSync(lane.path), false);
  } finally {
    resetSettings();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('lane.finish on conflict leaves main clean and keeps the lane', async () => {
  const { root, lane, sh } = await finishFixture('README');
  try {
    setAgentSettings({ merge: 'allow' }, HOME);
    fs.writeFileSync(path.join(root, 'README'), 'main change\n');
    sh(root, 'commit', '-am', 'main edit');
    const res = await callMsg('lane.finish', { path: root, lane: lane.index, message: 'feat: x' });
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /board/);
    assert.equal(sh(root, 'status', '--porcelain').trim(), '');
    assert.ok(fs.existsSync(lane.path));
  } finally {
    resetSettings();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('lane.status includes ageHours and landed', async () => {
  const { root, lane } = await finishFixture();
  try {
    const board = JSON.parse((await callMsg('lane.status', { path: root })).result.content[0].text);
    const l = board.lanes.find((x) => x.index === lane.index);
    assert.ok('ageHours' in l);
    assert.equal(l.landed, false);
    execFileSync('git', ['merge', '--ff-only', lane.branch], { cwd: root, stdio: 'pipe' });
    const after = JSON.parse((await callMsg('lane.status', { path: root })).result.content[0].text);
    assert.equal(after.lanes.find((x) => x.index === lane.index).landed, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('lane.finish on an already squash-merged lane removes it without a new commit', async () => {
  const { root, lane, sh } = await finishFixture();
  try {
    setAgentSettings({ merge: 'allow' }, HOME);
    sh(root, 'merge', '--squash', lane.branch);
    sh(root, 'commit', '-m', 'manual squash');
    const head = sh(root, 'rev-parse', 'HEAD');
    const res = await callMsg('lane.finish', { path: root, lane: lane.index, message: 'feat: again' });
    assert.equal(res.result.isError, undefined, res.result.content?.[0].text);
    assert.match(res.result.content[0].text, /"alreadyMerged": true/);
    assert.equal(sh(root, 'rev-parse', 'HEAD'), head);
    assert.equal(fs.existsSync(lane.path), false);
    assert.equal(sh(root, 'branch', '--list', lane.branch).trim(), '');
  } finally {
    resetSettings();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const setConventions = (data) => {
  fs.mkdirSync(path.join(HOME, '.plenum', 'team'), { recursive: true });
  fs.writeFileSync(path.join(HOME, '.plenum', 'team', 'agent-conventions.json'), JSON.stringify(data));
};
const SECRET = 'sk-test-0123456789abcdef';

test('lane.finish refuses a squash that contains a stored secret value when the team blocks secrets', async () => {
  const { root, lane, sh } = await finishFixture('creds.txt', `token=${SECRET}\n`);
  try {
    setAgentSettings({ merge: 'allow' }, HOME);
    await (await import('../lane/secrets.mjs')).set(root, 'API_TOKEN', SECRET);
    setConventions({ secretCheck: 'block' });
    const head = sh(root, 'rev-parse', 'HEAD');
    const res = await callMsg('lane.finish', { path: root, lane: lane.index, message: 'feat: add creds' });
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /secret/);
    assert.match(res.result.content[0].text, /board/);
    assert.equal(res.result.content[0].text.includes(SECRET), false);
    assert.equal(sh(root, 'rev-parse', 'HEAD'), head);
    assert.equal(sh(root, 'status', '--porcelain').trim(), '');
    assert.ok(fs.existsSync(lane.path));
  } finally {
    resetSettings();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('lane.finish refuses a stored secret value when given the lane path', async () => {
  const { root, lane, sh } = await finishFixture('creds.txt', `token=${SECRET}\n`);
  try {
    setAgentSettings({ merge: 'allow' }, HOME);
    await (await import('../lane/secrets.mjs')).set(root, 'API_TOKEN', SECRET);
    setConventions({ secretCheck: 'block' });
    const head = sh(root, 'rev-parse', 'HEAD');
    const res = await callMsg('lane.finish', { path: lane.path, lane: lane.index, message: 'feat: add creds' });
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /secret/);
    assert.equal(sh(root, 'rev-parse', 'HEAD'), head);
    assert.ok(fs.existsSync(lane.path));
  } finally {
    resetSettings();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('lane.finish merge mode also refuses a stored secret value in the lane', async () => {
  const { root, lane, sh } = await finishFixture('creds.txt', `token=${SECRET}\n`);
  try {
    setAgentSettings({ merge: 'allow', mergeCommits: 'allow' }, HOME);
    await (await import('../lane/secrets.mjs')).set(root, 'API_TOKEN', SECRET);
    setConventions({ secretCheck: 'block' });
    const head = sh(root, 'rev-parse', 'HEAD');
    const res = await callMsg('lane.finish', { path: root, lane: lane.index, mode: 'merge' });
    assert.equal(res.result.isError, true);
    assert.equal(sh(root, 'rev-parse', 'HEAD'), head);
    assert.ok(fs.existsSync(lane.path));
  } finally {
    resetSettings();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('lane.finish merge mode refuses a secret added in one lane commit and removed in the next', async () => {
  const { root, lane, sh } = await finishFixture('creds.txt', `token=${SECRET}\n`);
  try {
    fs.writeFileSync(path.join(lane.path, 'creds.txt'), 'token=\n');
    sh(lane.path, 'commit', '-am', 'remove token');
    setAgentSettings({ merge: 'allow', mergeCommits: 'allow' }, HOME);
    await (await import('../lane/secrets.mjs')).set(root, 'API_TOKEN', SECRET);
    setConventions({ secretCheck: 'block' });
    const head = sh(root, 'rev-parse', 'HEAD');
    const res = await callMsg('lane.finish', { path: root, lane: lane.index, mode: 'merge' });
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /secret/);
    assert.equal(res.result.content[0].text.includes(SECRET), false);
    assert.equal(sh(root, 'rev-parse', 'HEAD'), head);
    assert.ok(fs.existsSync(lane.path));
  } finally {
    resetSettings();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('lane.finish merge mode refuses a two-line secret whose lines come from two lane commits', async () => {
  const MULTI = 'line-one-abcdef\nline-two-123456';
  const { root, lane, sh } = await finishFixture('key.pem', 'line-one-abcdef\n');
  try {
    fs.writeFileSync(path.join(lane.path, 'key.pem'), 'line-one-abcdef\nline-two-123456\n');
    sh(lane.path, 'commit', '-am', 'second line');
    setAgentSettings({ merge: 'allow', mergeCommits: 'allow' }, HOME);
    await (await import('../lane/secrets.mjs')).set(root, 'PEM', MULTI);
    setConventions({ secretCheck: 'block' });
    const head = sh(root, 'rev-parse', 'HEAD');
    const res = await callMsg('lane.finish', { path: root, lane: lane.index, mode: 'merge' });
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /secret/);
    assert.equal(res.result.content[0].text.includes('line-one-abcdef'), false);
    assert.equal(sh(root, 'rev-parse', 'HEAD'), head);
    assert.ok(fs.existsSync(lane.path));
  } finally {
    resetSettings();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('lane.finish merge mode refuses a secret that is only in a lane commit message', async () => {
  const { root, lane, sh } = await finishFixture();
  try {
    sh(lane.path, 'commit', '--allow-empty', '-m', `use ${SECRET}`);
    setAgentSettings({ merge: 'allow', mergeCommits: 'allow' }, HOME);
    await (await import('../lane/secrets.mjs')).set(root, 'API_TOKEN', SECRET);
    setConventions({ secretCheck: 'block' });
    const head = sh(root, 'rev-parse', 'HEAD');
    const res = await callMsg('lane.finish', { path: root, lane: lane.index, mode: 'merge' });
    assert.equal(res.result.isError, true);
    assert.equal(res.result.content[0].text.includes(SECRET), false);
    assert.equal(sh(root, 'rev-parse', 'HEAD'), head);
    assert.ok(fs.existsSync(lane.path));
  } finally {
    resetSettings();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('lane.finish ignores a conventions cache the signed-in account did not save', async () => {
  const { root, lane, sh } = await finishFixture('creds.txt', `token=${SECRET}\n`);
  try {
    setAgentSettings({ merge: 'allow' }, HOME);
    await (await import('../lane/secrets.mjs')).set(root, 'API_TOKEN', SECRET);
    // Another account's synced cache turns the check off, but nobody is signed in: defaults apply.
    fs.mkdirSync(path.join(HOME, '.plenum', 'team'), { recursive: true });
    fs.writeFileSync(path.join(HOME, '.plenum', 'team', 'conventions.json'), JSON.stringify({ userId: 'someone-else', data: { secretCheck: 'off' } }));
    const head = sh(root, 'rev-parse', 'HEAD');
    const res = await callMsg('lane.finish', { path: root, lane: lane.index, message: 'feat: add creds' });
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /secret/);
    assert.equal(sh(root, 'rev-parse', 'HEAD'), head);
  } finally {
    resetSettings();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('lane.finish with secretCheck warn proceeds and lists the warning without the value', async () => {
  const { root, lane } = await finishFixture('creds.txt', `token=${SECRET}\n`);
  try {
    setAgentSettings({ merge: 'allow' }, HOME);
    await (await import('../lane/secrets.mjs')).set(root, 'API_TOKEN', SECRET);
    setConventions({ secretCheck: 'warn' });
    const res = await callMsg('lane.finish', { path: root, lane: lane.index, message: 'feat: add creds' });
    assert.equal(res.result.isError, undefined, res.result.content?.[0].text);
    const text = res.result.content[0].text;
    assert.equal(text.includes(SECRET), false);
    const out = JSON.parse(text);
    assert.deepEqual(out.checkWarnings, [{ kind: 'secret', hits: [{ key: 'API_TOKEN', where: 'creds.txt' }] }]);
    assert.equal(fs.existsSync(lane.path), false);
  } finally {
    resetSettings();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('lane.finish keeps a lane that changed after the merge and says the team branch has the merge', async () => {
  const { root, lane, sh } = await finishFixture();
  try {
    setAgentSettings({ merge: 'allow' }, HOME);
    // The squash commit's hook adds a commit to the lane, as a concurrent edit would.
    const hook = path.join(root, '.git', 'hooks', 'pre-commit');
    fs.writeFileSync(hook, `#!/bin/sh\nunset GIT_DIR GIT_INDEX_FILE GIT_WORK_TREE\ngit -C '${lane.path}' commit --no-verify --allow-empty -q -m late\n`, { mode: 0o755 });
    const res = await callMsg('lane.finish', { path: root, lane: lane.index, message: 'feat: add feature' });
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /already has the merge.*lane changed.*board/);
    assert.equal(sh(root, 'log', '-1', '--format=%s').trim(), 'feat: add feature');
    assert.ok(fs.existsSync(lane.path));
    assert.notEqual(sh(root, 'branch', '--list', lane.branch).trim(), '');
  } finally {
    resetSettings();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('lane.remove force never removes an unmerged lane itself', async () => {
  const { root, lane } = await finishFixture();
  const prevWait = { ...approvalWait };
  Object.assign(approvalWait, { timeoutMs: 3000, intervalMs: 10 });
  const clear = () => fs.rmSync(path.join(HOME, 'approvals'), { recursive: true, force: true });
  try {
    // No app running: refused, nothing removed.
    let res = await callMsg('lane.remove', { path: root, lane: lane.index, force: true });
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /Ask the user to remove this lane from the Plenum board/);
    assert.ok(fs.existsSync(lane.path));

    // App running, user dismisses: still on disk.
    const stop = approvals.markAppRunning({ home: HOME });
    const decider = setInterval(() => {
      for (const r of approvals.list({ home: HOME })) {
        if (r.status === 'pending') {
          assert.equal(r.reason, 'merged upstream');
          approvals.decide(r.id, 'dismissed', { home: HOME });
        }
      }
    }, 10);
    res = await callMsg('lane.remove', { path: root, lane: lane.index, force: true, reason: 'merged\nupstream' });
    clearInterval(decider);
    assert.equal(res.result.isError, undefined, res.result.content?.[0].text);
    assert.match(res.result.content[0].text, /user declined/);
    assert.ok(fs.existsSync(lane.path));

    // Asking again right after a decline gets the decline, not a new prompt.
    res = await callMsg('lane.remove', { path: root, lane: lane.index, force: true });
    assert.match(res.result.content[0].text, /user declined/);
    approvals.prune({ home: HOME, now: Date.now() + approvals.EXPIRY_MS });

    // App running, nobody answers: reports pending, lane stays.
    approvalWait.timeoutMs = 60;
    res = await callMsg('lane.remove', { path: root, lane: lane.index, force: true });
    assert.match(res.result.content[0].text, /Asked the user in Plenum/);
    assert.ok(fs.existsSync(lane.path));

    // Marked removed while the lane is still there: not reported as removed.
    const pending = approvals.list({ home: HOME }).find((r) => r.status === 'pending');
    approvals.decide(pending.id, 'removed', { home: HOME });
    res = await callMsg('lane.remove', { path: root, lane: lane.index, force: true });
    assert.match(res.result.content[0].text, /Asked the user in Plenum/);
    assert.ok(fs.existsSync(lane.path));
    stop();
  } finally {
    Object.assign(approvalWait, prevWait);
    clear();
    resetSettings();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('lane.create and lane.remove answer with the lane, not the board', async () => {
  const root = doctorFixture();
  try {
    const created = JSON.parse((await callMsg('lane.create', { path: root, name: 'small' })).result.content[0].text);
    assert.equal(created.lanes, undefined);
    assert.equal(created.branch, 'feat/small');
    assert.equal(typeof created.index, 'number');
    assert.ok('prepared' in created && 'readiness' in created);

    // Land the lane's work on main so it's safe to remove.
    const sh = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' });
    fs.writeFileSync(path.join(created.path, 'f.txt'), 'x\n');
    sh(created.path, 'add', '.');
    sh(created.path, 'commit', '-m', 'lane work');
    sh(root, 'merge', '--ff-only', 'feat/small');

    const res = await callMsg('lane.remove', { path: root, lane: created.index });
    assert.equal(res.result.isError, undefined, res.result.content[0].text);
    const body = JSON.parse(res.result.content[0].text);
    assert.equal(body.removed, true);
    assert.deepEqual(body.lane, { index: created.index, name: created.name, branch: 'feat/small', path: created.path });
    assert.deepEqual(Object.keys(body.lanes[0]).sort(), ['branch', 'index', 'name']);
    assert.ok(!body.lanes.some((l) => l.branch === 'feat/small'));
    assert.equal(body.manifestSummary, undefined);
    assert.ok(!fs.existsSync(created.path));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('lane.create names the branch from the pattern and type', async () => {
  process.env.HOME = HOME;
  const team = path.join(HOME, '.plenum', 'team');
  fs.mkdirSync(team, { recursive: true });
  fs.writeFileSync(path.join(team, 'agent-conventions.json'), JSON.stringify({ branchPattern: '<type>/<topic>', branchTypes: 'feat, fix' }));
  try {
    const root = doctorFixture();
    const bad = await callMsg('lane.create', { path: root, name: 'a', type: 'chore' });
    assert.match(bad.result.content[0].text, /Use one of: feat, fix/);
    const res = await callMsg('lane.create', { path: root, name: 'b', type: 'fix' });
    assert.equal(res.result.isError, undefined, res.result.content?.[0].text);
    const branches = execFileSync('git', ['branch', '--list', 'fix/b'], { cwd: root }).toString();
    assert.match(branches, /fix\/b/);
  } finally {
    fs.rmSync(team, { recursive: true, force: true });
  }
});

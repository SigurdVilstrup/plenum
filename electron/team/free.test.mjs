import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as account from './account.mjs';
import * as free from './free.mjs';
import { setDefaultKeyProviderForTests } from '../lane/secrets.mjs';
import { readLanePolicy } from '../agents/lane-policy.mjs';

const prevHome = process.env.HOME;
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-free-test-'));

before(() => {
  process.env.HOME = tmpHome;
  let key = null;
  setDefaultKeyProviderForTests({ readMasterKey: async () => key, createMasterKey: async (k) => { key = k; return { created: true }; } });
});
after(() => {
  free.stop();
  setDefaultKeyProviderForTests(null);
  process.env.HOME = prevHome;
  fs.rmSync(tmpHome, { recursive: true, force: true });
});

const res = (status, obj) => ({ ok: status < 300, status, json: async () => obj });

/** A fake server: one account, its devices and conventions row. */
function server() {
  const s = { online: true, removed: new Set(), devices: new Map(), conv: null, puts: 0 };
  account._setFetch(async (url, init = {}) => {
    if (url.endsWith('/auth/v1/verify')) {
      return res(200, { access_token: 't', refresh_token: 'r', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'user-a', email: 'a@x.com' } });
    }
    if (!s.online) throw new Error('ENOTFOUND');
    const body = init.body ? JSON.parse(init.body) : null;
    if (url.includes('/rpc/account_device_heartbeat')) {
      if (s.removed.has(body.p_id)) return res(200, 'removed');
      s.devices.set(body.p_id, { id: body.p_id, name: body.p_name, running_lanes: body.p_running, last_seen_at: new Date().toISOString() });
      return res(200, 'ok');
    }
    if (url.includes('/rpc/account_device_remove')) { s.removed.add(body.p_id); s.devices.delete(body.p_id); return res(200, null); }
    if (url.includes('/rpc/account_conventions_put')) { s.puts += 1; s.conv = { data: body.p_data, version: (s.conv?.version || 0) + 1 }; return res(200, s.conv.version); }
    if (url.includes('/rest/v1/account_devices')) return res(200, [...s.devices.values()]);
    if (url.includes('/rest/v1/account_conventions')) return res(200, s.conv ? [s.conv] : []);
    throw new Error(`unexpected ${url}`);
  });
  return s;
}

test('registers this Mac with a lane count, syncs conventions, survives offline edits', async () => {
  const s = server();
  s.conv = { data: { branchPattern: 'sv/<topic>', mergeMode: 'squash' }, version: 3 };
  await account.verifyCode('a@x.com', '12345678');
  let removed = 0;
  await free.start('user-a', { countLanes: () => 2, notify: () => {}, onRemoved: () => { removed += 1; } });

  const list = await free.listDevices();
  assert.equal(list.devices[0].current, true);
  assert.equal(list.devices[0].runningLanes, 2);
  assert.equal([...s.devices.values()][0].running_lanes, 2);
  assert.equal(free.conventions().branchPattern, 'sv/<topic>', 'pulled from the account');
  assert.equal(free.conventions().secretCheck, 'block', 'defaults fill the rest');

  s.online = false;
  await free.setConventions({ commitStyle: 'conventional' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(free.conventions().commitStyle, 'conventional', 'saved on this Mac while offline');
  await assert.rejects(free.setConventions({ branchPattern: 'nope' }), /<topic>/);

  s.online = true;
  s.devices.set('other', { id: 'other', name: 'Home Mac', running_lanes: 0, last_seen_at: new Date().toISOString() });
  await free.start('user-a', {});
  assert.equal(s.conv.data.commitStyle, 'conventional', 'offline edit pushed on reconnect');
  assert.equal(s.conv.version, 4);

  await free.removeDevice('other');
  assert.equal((await free.listDevices()).devices.length, 1);
  await assert.rejects(free.removeDevice((await free.listDevices()).devices[0].id), /Sign out/);

  // Another Mac removes this one: the next check-in signs out.
  for (const id of s.devices.keys()) s.removed.add(id);
  await free.start('user-a', {});
  assert.equal(removed, 1);
  assert.equal(free.conventions(), null, 'nothing applies once signed out');
  assert.equal(readLanePolicy(account.teamDir()), null, 'agents stop getting the lane rule once signed out');
});

test('lane rule syncs, reaches the MCP file, and fields from newer Macs survive a save', async () => {
  const s = server();
  s.conv = { data: { newLane: 'branch', fromNewerMac: 'keep me' }, version: 1 };
  free.stop();
  await account.verifyCode('a@x.com', '12345678');
  await free.start('user-a', { countLanes: () => 0 });
  assert.equal(free.conventions().newLane, 'branch');
  assert.deepEqual(readLanePolicy(account.teamDir()), { newLane: 'branch', laneInstruction: '' });
  assert.equal(free.readAgentConventions().newLane, 'branch', 'agents get the signed-in account\'s rules');

  await free.setConventions({ newLane: 'auto', laneInstruction: '  Lane per feature.  ' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(s.conv.data.laneInstruction, 'Lane per feature.');
  assert.equal(s.conv.data.fromNewerMac, 'keep me', 'unknown fields are not wiped');
  assert.equal(readLanePolicy(account.teamDir()).newLane, 'auto');
  await assert.rejects(free.setConventions({ laneInstruction: 'x'.repeat(1001) }), /1,000/);
  assert.equal(free.normalizeConventions({ newLane: 'nope' }).newLane, '', 'unknown choice falls back to unset');
  free.stop();
  assert.equal(fs.existsSync(path.join(account.teamDir(), 'agent-conventions.json')), false, 'signing out removes the agents\' copy');
  assert.deepEqual(free.readAgentConventions(), { ...free.DEFAULT_CONVENTIONS });
});

test("another account's cached conventions are never applied", async () => {
  const s = server();
  s.conv = null;
  free.stop();
  assert.equal(JSON.parse(fs.readFileSync(path.join(account.teamDir(), 'conventions.json'), 'utf8')).data.newLane, 'auto', 'user-a\'s cache is still on disk');
  await free.start('user-b', { countLanes: () => 0 });
  assert.equal(free.conventions().branchPattern, '<type>/<topic>');
  assert.equal(free.readAgentConventions().newLane, '', 'agents never get user-a\'s rules either');
  assert.ok(fs.existsSync(path.join(account.teamDir(), 'agent-conventions.json')));
  assert.equal(s.puts, 0);
});

test('branch types fill <type>; unknown ones are refused', () => {
  const c = free.normalizeConventions({ branchPattern: 'sv/<type>/<topic>', branchTypes: ' fix,chore  docs ' });
  assert.equal(c.branchTypes, 'fix, chore, docs');
  assert.equal(free.laneBranchName(c, 'login'), 'sv/fix/login', 'first type is the default');
  assert.equal(free.laneBranchName(c, 'login', 'chore'), 'sv/chore/login');
  assert.throws(() => free.laneBranchName(c, 'login', 'feat'), /Use one of: fix, chore, docs/);
  assert.equal(free.laneBranchName({}, 'login'), 'feat/login', 'defaults without an account');
  assert.match(free.branchTypesError(''), /at least one/);
  assert.match(free.branchTypesError('feat, bad/type'), /letters/);
  assert.equal(free.normalizeConventions({ branchTypes: 'a b/c' }).branchTypes, free.DEFAULT_CONVENTIONS.branchTypes, 'invalid list falls back');
  assert.equal(free.branchPatternError('<type>/<topic>'), '');
});

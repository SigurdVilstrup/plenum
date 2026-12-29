import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as account from './account.mjs';
import { setDefaultKeyProviderForTests } from '../lane/secrets.mjs';

const prevHome = process.env.HOME;
const prevKey = process.env.PLENUM_SECRETS_TEST_KEY;
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-acct-test-'));

before(() => {
  process.env.HOME = tmpHome;
  process.env.PLENUM_SECRETS_TEST_KEY = crypto.randomBytes(32).toString('base64');
  let key = null;
  setDefaultKeyProviderForTests({ readMasterKey: async () => key, createMasterKey: async (k) => { key = k; return { created: true }; } });
});

after(() => {
  setDefaultKeyProviderForTests(null);
  if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
  if (prevKey === undefined) delete process.env.PLENUM_SECRETS_TEST_KEY; else process.env.PLENUM_SECRETS_TEST_KEY = prevKey;
  fs.rmSync(tmpHome, { recursive: true, force: true });
});

const jsonRes = (status, obj) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => obj,
  text: async () => JSON.stringify(obj),
});

describe('team account', { concurrency: false }, () => {
test('status when signed out does not hit network', async () => {
  let calls = 0;
  account._setFetch(async () => { calls += 1; throw new Error('unexpected'); });
  assert.deepEqual(await account.status(), { signedIn: false });
  assert.equal(calls, 0);
});

test('sendCode signs up new emails and explains rate limits', async () => {
  const bodies = [];
  account._setFetch(async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return jsonRes(422, { code: 422, error_code: 'otp_disabled', msg: 'Signups not allowed for otp' });
  });
  await assert.rejects(account.sendCode('new@example.com'), /paused/);
  assert.equal(bodies[0].create_user, true);
  account._setFetch(async () => jsonRes(429, { error_code: 'over_email_send_rate_limit', msg: 'rate limit' }));
  await assert.rejects(account.sendCode('new@example.com'), /Too many codes/);
});

test('verifyCode saves user_id, maps active/offline states, and signOut uses scope=local', async () => {
  const urls = [];
  let activeVal = false;
  let failRest = false;
  account._setFetch(async (url) => {
    urls.push(url);
    if (url.endsWith('/auth/v1/otp')) return jsonRes(200, {});
    if (url.endsWith('/auth/v1/verify')) {
      return jsonRes(200, {
        access_token: 'tok-1',
        refresh_token: 'ref-1',
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: { id: 'user-a', email: 'a@example.com' },
      });
    }
    if (url.includes('/rest/v1/accounts')) {
      if (failRest) throw new Error('ENOTFOUND');
      return jsonRes(200, [{ active: activeVal }]);
    }
    if (url.includes('/auth/v1/logout')) return jsonRes(204, {});
    throw new Error(`unexpected ${url}`);
  });

  await account.sendCode('A@Example.com ');
  const s1 = await account.verifyCode('A@Example.com', '123-456');
  assert.deepEqual(s1, { signedIn: true, userId: 'user-a', email: 'a@example.com', active: false });

  activeVal = true;
  const s2 = await account.status();
  assert.equal(s2.active, true);
  assert.equal(s2.userId, 'user-a');

  failRest = true;
  const s3 = await account.status();
  assert.equal(s3.offline, true);
  assert.equal(s3.userId, 'user-a');

  await account.signOut();
  assert.ok(urls.some((u) => u.endsWith('/auth/v1/logout?scope=local')), 'logout stays local to this Mac');
  assert.deepEqual(await account.status(), { signedIn: false });
});

test('concurrent accessToken calls coalesce into one refresh request', async () => {
  let refreshCalls = 0;
  let nowExpired = false;
  account._setFetch(async (url) => {
    if (url.endsWith('/auth/v1/verify')) {
      return jsonRes(200, {
        access_token: 'initial-tok',
        refresh_token: 'ref-start',
        expires_at: Math.floor(Date.now() / 1000) + (nowExpired ? 10 : 10),
        user: { id: 'user-b', email: 'b@example.com' },
      });
    }
    if (url.includes('/token?grant_type=refresh_token')) {
      refreshCalls += 1;
      await new Promise((r) => setTimeout(r, 30));
      // First refresh happens inside verifyCode()->status(); keep it short-lived so the explicit
      // concurrent accessToken() wave also refreshes, and reject if that wave fires >1 request.
      if (nowExpired && refreshCalls > 1) return jsonRes(400, { error_code: 'refresh_token_already_used' });
      return jsonRes(200, {
        access_token: nowExpired ? 'fresh-tok' : 'short-tok',
        refresh_token: 'ref-next',
        expires_at: Math.floor(Date.now() / 1000) + (nowExpired ? 3600 : 10),
        user: { id: 'user-b', email: 'b@example.com' },
      });
    }
    if (url.includes('/rest/v1/accounts')) return jsonRes(200, [{ active: true }]);
    if (url.includes('/auth/v1/logout')) return jsonRes(204, {});
    throw new Error(`unexpected ${url}`);
  });

  await account.verifyCode('b@example.com', '654321');
  nowExpired = true;
  refreshCalls = 0;
  const [t1, t2, t3] = await Promise.all([account.accessToken(), account.accessToken(), account.accessToken()]);
  assert.equal(refreshCalls, 1, 'refresh coalesced');
  assert.deepEqual([t1, t2, t3], ['fresh-tok', 'fresh-tok', 'fresh-tok']);
  await account.signOut();
});
test('upgradeUrl hands out a signed-in plenum.sh link, else the plain page', async () => {
  account._setFetch(async () => { throw new Error('offline'); });
  assert.equal(await account.upgradeUrl(), 'https://plenum.sh/account/'); // offline: the plain page
  let reply = jsonRes(200, { url: 'https://plenum.sh/account/#handoff=abc&email=me%40example.com&intent=upgrade' });
  const seen = [];
  account._setFetch(async (url, init) => {
    seen.push(url);
    if (url.includes('/auth/v1/verify')) {
      return jsonRes(200, { access_token: 'h.eyJzdWIiOiJ1MSJ9.s', refresh_token: 'r', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'u1', email: 'me@example.com' } });
    }
    return reply;
  });
  await account.verifyCode('me@example.com', '123456');
  assert.match(await account.upgradeUrl(), /^https:\/\/plenum\.sh\/account\/#handoff=abc/);
  assert.ok(seen.some((u) => u.endsWith('/functions/v1/web-handoff')));
  reply = jsonRes(200, { url: 'https://evil.example/#handoff=abc' });
  assert.equal(await account.upgradeUrl(), 'https://plenum.sh/account/');
  reply = jsonRes(404, {});
  assert.equal(await account.upgradeUrl(), 'https://plenum.sh/account/');
});
});

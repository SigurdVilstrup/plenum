import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as a from './approvals.mjs';

const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-appr-'));
const lane = { root: '/r', path: '/r/.worktrees/x', branch: 'x' };

test('createOrReuse dedupes by lane path and sanitizes the reason', () => {
  const h = home();
  const r = a.createOrReuse({ ...lane, reason: 'done\n\u0007 ' + 'a'.repeat(300) }, { home: h });
  assert.equal(r.status, 'pending');
  assert.ok(!/[\n\u0007]/.test(r.reason) && r.reason.length <= 200);
  assert.equal(a.createOrReuse(lane, { home: h }).id, r.id);
  assert.notEqual(a.createOrReuse({ ...lane, path: '/other' }, { home: h }).id, r.id);
  assert.equal(fs.statSync(a.approvalsDir(h)).mode & 0o777, 0o700);
});

test('decide records an outcome once; bad ids and outcomes are ignored', () => {
  const h = home();
  const r = a.createOrReuse(lane, { home: h });
  assert.equal(a.decide('../x', 'removed', { home: h }), null);
  assert.equal(a.decide(r.id, 'bogus', { home: h }), null);
  assert.equal(a.decide(r.id, 'dismissed', { home: h }).status, 'dismissed');
  assert.equal(a.decide(r.id, 'removed', { home: h }).status, 'dismissed');
  assert.equal(a.createOrReuse(lane, { home: h }).id, r.id);
});

test('waitFor returns the decision, or pending on timeout', async () => {
  const h = home();
  const r = a.createOrReuse(lane, { home: h });
  setTimeout(() => a.decide(r.id, 'removed', { home: h }), 30);
  assert.equal((await a.waitFor(r.id, { home: h, timeoutMs: 2000, intervalMs: 10 })).status, 'removed');
  const p = a.createOrReuse({ ...lane, path: '/p' }, { home: h });
  assert.equal((await a.waitFor(p.id, { home: h, timeoutMs: 40, intervalMs: 10 })).status, 'pending');
});

test('appRunning follows live markers and clears stale ones', () => {
  const h = home();
  assert.equal(a.appRunning({ home: h }), false);
  const clear = a.markAppRunning({ home: h, pid: 4242 });
  assert.equal(a.appRunning({ home: h, isAlive: () => true }), true);
  assert.equal(a.appRunning({ home: h, isAlive: () => false }), false);
  assert.equal(fs.existsSync(path.join(a.approvalsDir(h), 'app.4242.json')), false);
  clear();
});

test('prune keeps a fresh answer for the waiting agent', () => {
  const h = home();
  const d = a.createOrReuse(lane, { home: h, now: 1000 });
  a.decide(d.id, 'removed', { home: h, now: 2000 });
  a.prune({ home: h, now: 2000 + a.DECIDED_KEEP_MS - 1 });
  assert.equal(a.read(d.id, { home: h })?.status, 'removed');
  a.prune({ home: h, now: 2000 + a.DECIDED_KEEP_MS });
  assert.equal(a.read(d.id, { home: h }), null);
});

test('prune drops decided and expired requests', () => {
  const h = home();
  const r = a.createOrReuse(lane, { home: h, now: 1000 });
  const d = a.createOrReuse({ ...lane, path: '/d' }, { home: h, now: 1000 });
  a.decide(d.id, 'removed', { home: h, now: 1000 });
  a.prune({ home: h, now: 1000 + a.EXPIRY_MS + 1 });
  assert.deepEqual(a.list({ home: h }), []);
  assert.ok(r);
});

test('a decline holds: asking again for the same lane returns the declined request', () => {
  const h = home();
  const r = a.createOrReuse(lane, { home: h, now: 1000 });
  a.decide(r.id, 'dismissed', { home: h, now: 2000 });
  assert.equal(a.createOrReuse(lane, { home: h, now: 3000 }).id, r.id);
  a.prune({ home: h, now: 2000 + a.DECIDED_KEEP_MS });
  assert.equal(a.read(r.id, { home: h })?.status, 'dismissed');
  a.prune({ home: h, now: 2000 + a.EXPIRY_MS });
  assert.notEqual(a.createOrReuse(lane, { home: h, now: 2000 + a.EXPIRY_MS }).id, r.id);
});

test('sanitizeReason drops invisible formatting characters', () => {
  assert.equal(a.sanitizeReason('safe\u202e\u200bto\u2066 delete'), 'safe to delete');
});

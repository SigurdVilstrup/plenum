import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refusal } from './gate.mjs';
import { defaultAgentSettings } from './settings.mjs';

const d = defaultAgentSettings();
const TAIL = ' The user can change this in Plenum → Settings → Agents.';

test('defaults allow run, create, remove and reads; refuse write and secrets.get', () => {
  for (const n of ['lane.up', 'lane.down', 'lane.test', 'lane.create', 'lane.remove', 'lane.status', 'repo.doctor']) {
    assert.equal(refusal(n, {}, d), null, n);
  }
  assert.equal(refusal('repo.doctor', { write: true }, d), 'Refused: writing lane setup is turned off for agents.' + TAIL);
  assert.match(refusal('secrets.get', { key: 'X' }, d), /reading secrets is turned off/);
  assert.equal(refusal('secrets.get', { key: 'X' }, { ...d, readSecrets: 'allow' }), null);
});

test('switches off refuse with a message naming the setting', () => {
  const off = { ...d, run: false, create: false, remove: 'never' };
  assert.equal(refusal('lane.test', {}, off), 'Refused: starting, stopping, testing and running commands in lanes is turned off for agents.' + TAIL);
  assert.equal(refusal('lane.create', { name: 'x' }, off), 'Refused: creating lanes is turned off for agents.' + TAIL);
  assert.equal(refusal('lane.remove', { lane: 1 }, off), 'Refused: removing lanes is turned off for agents.' + TAIL);
  assert.equal(refusal('lane.status', {}, off), null);
  assert.equal(refusal('repo.doctor', {}, off), null);
});

test('forced start is refused whatever the settings, for any truthy force', () => {
  for (const force of [true, 'true', 1]) {
    assert.match(refusal('lane.up', { lane: 1, force }, d), /can't start a lane with force/);
  }
  assert.equal(refusal('lane.up', { lane: 1, force: false }, d), null);
});

const FORCE_REMOVE = "Refused: agents can't remove a lane with force, because that discards uncommitted work. Ask the user to remove this lane from the Plenum board.";

test('forced remove is refused for any truthy force under defaults', () => {
  for (const force of [true, 'true', 1]) {
    assert.equal(refusal('lane.remove', { lane: 1, force }, d), FORCE_REMOVE);
  }
  assert.equal(refusal('lane.remove', { lane: 1, force: false }, d), null);
});

test('force message wins over the turned-off message', () => {
  assert.equal(refusal('lane.remove', { lane: 1, force: true }, { ...d, remove: 'never' }), FORCE_REMOVE);
  assert.match(refusal('lane.up', { lane: 1, force: true }, { ...d, run: false }), /can't start a lane with force/);
});

test('shared.up and shared.down are gated by settings.run', () => {
  for (const n of ['shared.up', 'shared.down']) {
    assert.equal(refusal(n, {}, d), null, n);
    assert.match(refusal(n, {}, { ...d, run: false }), /shared infrastructure is turned off/);
  }
  assert.equal(refusal('shared.status', {}, { ...d, run: false }), null);
  assert.equal(refusal('lane.logs', {}, { ...d, run: false }), null);
  assert.equal(refusal('shared.logs', {}, { ...d, run: false }), null);
  assert.equal(refusal('manifest.reference', {}, { ...d, run: false }), null);
});

test('lane.finish refused when merge is never', () => {
  assert.match(refusal('lane.finish', { lane: 1 }, { ...d, remove: 'allow' }), /merging lanes .*turned off/);
});

test('lane.finish refused when remove is never even if merge is allow', () => {
  assert.match(refusal('lane.finish', { lane: 1 }, { ...d, merge: 'allow', remove: 'never' }), /removing lanes .*turned off/);
});

test('lane.finish allowed when both allow', () => {
  assert.equal(refusal('lane.finish', { lane: 1 }, { ...d, merge: 'allow', remove: 'allow' }), null);
});

test('lane.finish merge mode is refused unless merge commits are allowed', () => {
  const ok = { ...d, merge: 'allow', remove: 'allow' };
  const msg = 'Refused: agents can only squash lanes. Keeping lane history (merge commits) is turned off for agents.' + TAIL;
  assert.equal(refusal('lane.finish', { lane: 1, mode: 'merge' }, ok), msg);
  assert.equal(refusal('lane.finish', { lane: 1, mode: 'merge' }, { ...ok, mergeCommits: undefined }), msg);
  assert.equal(refusal('lane.finish', { lane: 1, mode: 'merge' }, { ...ok, mergeCommits: 'allow' }), null);
  assert.equal(refusal('lane.finish', { lane: 1, mode: 'squash' }, ok), null);
  assert.equal(refusal('lane.finish', { lane: 1 }, ok), null);
});

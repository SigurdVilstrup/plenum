import test from 'node:test';
import assert from 'node:assert/strict';
import { planReminders, reminderKey, snooze, tomorrowAt9, actionsFor, REMINDER_AFTER_H } from './reminders.mjs';

const H = 3600e3;
const NOW = Date.UTC(2026, 0, 10, 12);
const lane = (o = {}) => ({ index: 1, name: 'a', path: '/r/a', folder: 'a', branch: 'a', detached: false, dirty: 0, running: false, readiness: 'ready', ageHours: 13, ...o });
const plan = (lanes, state = {}, now = NOW, extra = {}) => planReminders({ boards: [{ root: '/r', lanes }], state, now, ...extra });

test('11.9h lane is not due; 12h lane is due and notified', () => {
  assert.equal(REMINDER_AFTER_H, 12);
  assert.deepEqual(plan([lane({ ageHours: 11.9 })]).due, []);
  const r = plan([lane({ ageHours: 12 })]);
  assert.equal(r.due.length, 1);
  assert.equal(r.notify.length, 1);
  assert.equal(r.state[reminderKey('/r', '/r/a')].notifiedAt, NOW);
  assert.equal(r.due[0].label, 'a');
  assert.equal(plan([lane({ ageHours: 13, name: 'feat/a', folder: 'r/.worktrees/a' })]).due[0].label, 'feat/a');
});

test('afterH overrides the threshold', () => {
  assert.equal(plan([lane({ ageHours: 1 })], {}, NOW, { afterH: 1 }).due.length, 1);
});

test('Protected is never due', () => {
  assert.deepEqual(plan([lane({ index: 0, ageHours: null }), lane({ index: 0, ageHours: 99 })]).due, []);
});

test('a worktree on the team branch is never due', () => {
  const lanes = [lane({ path: '/r/m', branch: 'main' }), lane()];
  const r = planReminders({ boards: [{ root: '/r', lanes, teamBranch: 'main' }], state: {}, now: NOW });
  assert.deepEqual(r.due.map((d) => d.path), ['/r/a']);
});

test('snoozed lane is not due until snoozedUntil, then notifies again', () => {
  const key = reminderKey('/r', '/r/a');
  let s = plan([lane()]).state;
  s = snooze(s, key, NOW + 4 * H);
  assert.deepEqual(plan([lane()], s, NOW + 3 * H).due, []);
  const r = plan([lane()], s, NOW + 4 * H);
  assert.equal(r.due.length, 1);
  assert.equal(r.notify.length, 1);
});

test('ignored lane re-notifies after 24h, not before', () => {
  const s = plan([lane()]).state;
  const early = plan([lane()], s, NOW + 24 * H - 1);
  assert.equal(early.due.length, 1);
  assert.equal(early.notify.length, 0);
  const late = plan([lane()], s, NOW + 24 * H);
  assert.equal(late.due.length, 1);
  assert.equal(late.notify.length, 1);
});

test('removed lane is pruned from state; other roots untouched', () => {
  const state = {
    [reminderKey('/r', '/r/gone')]: { notifiedAt: 1 },
    [reminderKey('/r', '/r/a')]: { notifiedAt: NOW },
    [reminderKey('/other', '/other/x')]: { notifiedAt: 2 },
  };
  const s = plan([lane()], state).state;
  assert.equal(reminderKey('/r', '/r/gone') in s, false);
  assert.deepEqual(s[reminderKey('/other', '/other/x')], { notifiedAt: 2 });
  assert.ok(s[reminderKey('/r', '/r/a')]);
});

test('actionsFor', () => {
  const due = (o) => ({ landed: false, dirty: 0, running: false, detached: false, ...o });
  assert.deepEqual(actionsFor(due({ landed: true })), { primary: 'cleanup', secondary: ['snooze'] });
  assert.deepEqual(actionsFor(due({ dirty: 2 })), { primary: 'open', secondary: ['snooze'] });
  assert.deepEqual(actionsFor(due({ running: true })), { primary: 'open', secondary: ['snooze'] });
  assert.deepEqual(actionsFor(due({ detached: true })), { primary: 'open', secondary: ['remove', 'snooze'] });
  assert.deepEqual(actionsFor(due({})), { primary: 'finish', secondary: ['remove', 'snooze'] });
});

test('tomorrowAt9: next 09:00 local strictly after now', () => {
  const at = (h, d = 10) => new Date(2026, 0, d, h).getTime();
  assert.equal(tomorrowAt9(at(8)), at(9));
  assert.equal(tomorrowAt9(at(10)), at(9, 11));
  assert.equal(tomorrowAt9(at(9)), at(9, 11));
});

test('a long-lived lane is never due', () => {
  assert.deepEqual(plan([lane({ longLived: true, ageHours: 500 }), lane({ path: '/r/b' })]).due.map((d) => d.path), ['/r/b']);
});

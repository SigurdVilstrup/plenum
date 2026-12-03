import { test } from 'node:test';
import assert from 'node:assert/strict';
import { protectedRowSubtitle } from './protected-row.js';

test('without lane.yaml shows calm Git only copy even if running is stale', () => {
  const sub = protectedRowSubtitle({ runnable: false, running: true, dataMode: 'shared' });
  assert.equal(sub.text, 'Protected · Git only');
  assert.equal(sub.running, false);
  assert.match(sub.title, /Root workspace/);
});

test('handles null or undefined lane gracefully', () => {
  const sub = protectedRowSubtitle(null);
  assert.equal(sub.text, 'Protected · Git only');
  assert.equal(sub.running, false);
});

test('with lane.yaml defaults unset dataMode to Shared data and keeps safety tooltip', () => {
  const sub = protectedRowSubtitle({ runnable: true, running: false, dataMode: null });
  assert.equal(sub.text, 'Protected · Shared data');
  assert.equal(sub.running, false);
  assert.match(sub.title, /not staging or production/);
});

test('shows Snapshot data when snapshot services are configured', () => {
  const sub = protectedRowSubtitle({ runnable: true, running: false, dataMode: 'snapshot' });
  assert.equal(sub.text, 'Protected · Snapshot data');
  assert.match(sub.title, /services\.\*\.snapshot/);
});

test('includes Running when runnable and active', () => {
  const shared = protectedRowSubtitle({ runnable: true, running: true, dataMode: 'shared' });
  assert.equal(shared.text, 'Protected · Running · Shared data');
  assert.equal(shared.running, true);

  const snapshot = protectedRowSubtitle({ runnable: true, running: true, dataMode: 'snapshot' });
  assert.equal(snapshot.text, 'Protected · Running · Snapshot data');
  assert.equal(snapshot.running, true);
});

test('omits isolated data label while reserved', () => {
  const idle = protectedRowSubtitle({ runnable: true, running: false, dataMode: 'isolated' });
  assert.equal(idle.text, 'Protected');

  const active = protectedRowSubtitle({ runnable: true, running: true, dataMode: 'isolated' });
  assert.equal(active.text, 'Protected · Running');
  assert.equal(active.running, true);
});

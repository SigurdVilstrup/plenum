import { test } from 'node:test';
import assert from 'node:assert/strict';
import { laneStatus } from './status.mjs';

const base = {
  ports: { offset: 100, expose: { web: 5001 } },
};

test('dataMode is snapshot when any service is snapshot', () => {
  const status = laneStatus(
    { ...base, services: { db: { mode: 'snapshot' }, cache: { mode: 'shared' } } },
    1,
  );
  assert.equal(status.dataMode, 'snapshot');
});

test('dataMode stays shared/isolated when no snapshot services', () => {
  assert.equal(laneStatus({ ...base, services: { db: { mode: 'shared' } } }, 1).dataMode, 'shared');
  assert.equal(laneStatus({ ...base, services: { db: { mode: 'isolated' } } }, 1).dataMode, 'isolated');
});

test('Protected (index 0) is runnable when a manifest exists', () => {
  const status = laneStatus(base, 0);
  assert.equal(status.runnable, true);
  assert.equal(status.ports.web, 5001);
});

test('missing manifest is not runnable', () => {
  assert.equal(laneStatus(null, 0).runnable, false);
  assert.equal(laneStatus(null, 1).runnable, false);
});

test('laneStatus uses portSlot and prefers proc.urls while running', () => {
  const s = laneStatus(base, 3, {
    running: true,
    urls: { web: 'http://127.0.0.1:5101' },
  }, null, { portSlot: 2 });
  assert.equal(s.ports.web, 5101);
  assert.equal(s.urls.web, 'http://127.0.0.1:5101');

  const stopped = laneStatus(base, 3, null, null, { portSlot: 2 });
  assert.equal(stopped.ports.web, 5201);
  assert.equal(stopped.urls.web, 'http://127.0.0.1:5201');
});

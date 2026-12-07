import { test } from 'node:test';
import assert from 'node:assert/strict';
import { laneStatus } from './status.mjs';

const base = {
  ports: { offset: 100, expose: { web: { port: 5001 } } },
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
    urls: { web: 'http://localhost:5101' },
  }, null, { portSlot: 2 });
  assert.equal(s.ports.web, 5101);
  assert.equal(s.urls.web, 'http://localhost:5101');

  const stopped = laneStatus(base, 3, null, null, { portSlot: 2 });
  assert.equal(stopped.ports.web, 5201);
  assert.equal(stopped.urls.web, 'http://localhost:5201');
});

test('laneStatus handles null portSlot without coercing to 0, respects scheme/link, and reports starting state', () => {
  const unprep = laneStatus(base, 1, null, null, { portSlot: null });
  assert.equal(unprep.portSlot, null);
  assert.deepEqual(unprep.ports, {});
  assert.deepEqual(unprep.urls, {});
  assert.equal(unprep.hasPorts, true);

  const rich = {
    ports: {
      offset: 100,
      expose: {
        dash: { port: 18888, scheme: 'https', link: true },
        otlp: { port: 18889, scheme: 'none', link: false },
      },
    },
  };
  const starting = laneStatus(rich, 2, { running: true, ready: false, state: 'starting' }, null, { portSlot: 2 });
  assert.deepEqual(starting.ports, { dash: 19088, otlp: 19089 });
  assert.deepEqual(starting.urls, { dash: 'https://localhost:19088' });
  assert.equal(starting.state, 'starting');
  assert.equal(starting.ready, false);
});

test('urls follow manifest order and kinds ride along; stale running urls are dropped', () => {
  const manifest = { ports: { offset: 100, expose: { web: { port: 5001, kind: 'frontend' }, api: { port: 3001, kind: 'backend', host: 'localhost' }, db: { port: 5432, kind: 'hidden' } } } };
  const stopped = laneStatus(manifest, 1);
  assert.deepEqual(Object.keys(stopped.urls), ['web', 'api']);
  assert.equal(stopped.urls.api, 'http://localhost:3101');
  assert.deepEqual(stopped.urlKinds, { web: 'frontend', api: 'backend' });
  const running = laneStatus(manifest, 1, { running: true, urls: { gone: 'http://localhost:1', api: 'http://localhost:3199' } });
  assert.deepEqual(running.urls, { web: 'http://localhost:5101', api: 'http://localhost:3199' });
});

test('unprepared non-primary worktree sets runnable: false while keeping hasPorts', () => {
  const s = laneStatus(base, 1, null, null, { portSlot: null, prepared: false });
  assert.equal(s.runnable, false);
  assert.equal(s.hasPorts, true);
  assert.equal(s.portSlot, null);
  assert.deepEqual(s.ports, {});
});

test('forwards proc.warnings only when non-empty', () => {
  const clean = laneStatus(base, 1, { running: true, state: 'ready' });
  assert.equal('warnings' in clean, false);

  const empty = laneStatus(base, 1, { running: true, state: 'ready', warnings: [] });
  assert.equal('warnings' in empty, false);

  const warnings = [{ code: 'switch-failed', message: "Couldn't switch to its own backend." }];
  const warned = laneStatus(base, 1, { running: true, state: 'ready', warnings });
  assert.deepEqual(warned.warnings, warnings);
});

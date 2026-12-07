import { test } from 'node:test';
import assert from 'node:assert/strict';
import { followWipChangesToLane } from './changes-follow-lane.js';

test('leaves non-wip or matching wip unchanged', () => {
  assert.deepEqual(
    followWipChangesToLane(null, 1, { index: 1, dirty: 2 }),
    { changes: null, switched: false, closed: false },
  );
  assert.deepEqual(
    followWipChangesToLane({ kind: 'commit', sha: 'abc' }, 1, { index: 1, dirty: 1 }),
    { changes: { kind: 'commit', sha: 'abc' }, switched: false, closed: false },
  );
  assert.deepEqual(
    followWipChangesToLane({ kind: 'wip', laneIndex: 2 }, 2, { index: 2, dirty: 1 }),
    { changes: { kind: 'wip', laneIndex: 2 }, switched: false, closed: false },
  );
});

test('switches open wip to the newly selected dirty lane', () => {
  assert.deepEqual(
    followWipChangesToLane({ kind: 'wip', laneIndex: 0 }, 3, { index: 3, dirty: 4 }),
    { changes: { kind: 'wip', laneIndex: 3 }, switched: true, closed: false },
  );
});

test('closes open wip when the newly selected lane is clean', () => {
  assert.deepEqual(
    followWipChangesToLane({ kind: 'wip', laneIndex: 1 }, 0, { index: 0, dirty: 0 }),
    { changes: null, switched: false, closed: true },
  );
  assert.deepEqual(
    followWipChangesToLane({ kind: 'wip', laneIndex: 1 }, 0, { index: 0 }),
    { changes: null, switched: false, closed: true },
  );
  assert.deepEqual(
    followWipChangesToLane({ kind: 'wip', laneIndex: 1 }, 0, null),
    { changes: null, switched: false, closed: true },
  );
});

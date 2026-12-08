import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultLaneRunStrip,
  normalizeLaneRunStrip,
  laneRunStripOn,
  setLaneRunStripOn,
  LANE_RUN_STRIP_IDS,
} from './lane-run-strip-pref.mjs';

test('defaultLaneRunStrip is Option B (test + services on)', () => {
  const d = defaultLaneRunStrip();
  assert.deepEqual(d.map((c) => c.id), [...LANE_RUN_STRIP_IDS]);
  assert.equal(laneRunStripOn(d, 'test'), true);
  assert.equal(laneRunStripOn(d, 'services'), true);
  assert.equal(laneRunStripOn(d, 'frontendLinks'), false);
  assert.equal(laneRunStripOn(d, 'terminal'), false);
  assert.equal(laneRunStripOn(d, 'resources'), false);
  assert.equal(laneRunStripOn(d, 'finish'), false);
  assert.equal(laneRunStripOn(d, 'dataMode'), false);
});

test('normalize drops junk and fills missing from Option B defaults', () => {
  const n = normalizeLaneRunStrip([
    { id: 'terminal', on: true },
    { id: 'nope', on: true },
    { id: 'test', on: false },
  ]);
  assert.equal(laneRunStripOn(n, 'terminal'), true);
  assert.equal(laneRunStripOn(n, 'test'), false);
  assert.equal(laneRunStripOn(n, 'services'), true); // missing → default on
  assert.equal(laneRunStripOn(n, 'finish'), false); // missing → default off
  assert.ok(!n.some((c) => c.id === 'nope'));
});

test('setLaneRunStripOn toggles one id', () => {
  const next = setLaneRunStripOn(defaultLaneRunStrip(), 'finish', true);
  assert.equal(laneRunStripOn(next, 'finish'), true);
  assert.equal(laneRunStripOn(next, 'test'), true);
});

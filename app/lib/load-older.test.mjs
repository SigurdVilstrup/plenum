import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HISTORY_PAGE,
  HISTORY_SOFT_AUTO_CAP,
  HISTORY_HARD_CAP,
  nextHistoryLimit,
  canAutoLoadOlder,
  shouldShowLoadOlderControl,
} from './load-older.js';

test('nextHistoryLimit pages by 120 up to the hard cap', () => {
  assert.equal(nextHistoryLimit(120), 240);
  assert.equal(nextHistoryLimit(240), 360);
  assert.equal(nextHistoryLimit(HISTORY_HARD_CAP - 60), HISTORY_HARD_CAP);
  assert.equal(nextHistoryLimit(HISTORY_HARD_CAP), HISTORY_HARD_CAP);
});

test('canAutoLoadOlder allows one silent page then stops under the soft cap', () => {
  assert.equal(canAutoLoadOlder({
    historyHasMore: true,
    loadingOlder: false,
    historyLimit: HISTORY_PAGE,
    autoArmed: true,
  }), true);
  assert.equal(canAutoLoadOlder({
    historyHasMore: true,
    loadingOlder: false,
    historyLimit: HISTORY_SOFT_AUTO_CAP,
    autoArmed: true,
  }), false);
  assert.equal(canAutoLoadOlder({
    historyHasMore: true,
    loadingOlder: false,
    historyLimit: HISTORY_PAGE,
    autoArmed: false,
  }), false);
  assert.equal(canAutoLoadOlder({
    historyHasMore: false,
    loadingOlder: false,
    historyLimit: HISTORY_PAGE,
    autoArmed: true,
  }), false);
  assert.equal(canAutoLoadOlder({
    historyHasMore: true,
    loadingOlder: true,
    historyLimit: HISTORY_PAGE,
    autoArmed: true,
  }), false);
});

test('shouldShowLoadOlderControl appears whenever auto cannot fire but more exists', () => {
  assert.equal(shouldShowLoadOlderControl({
    historyHasMore: true,
    historyLimit: HISTORY_PAGE,
    autoArmed: true,
  }), false);
  assert.equal(shouldShowLoadOlderControl({
    historyHasMore: true,
    historyLimit: HISTORY_PAGE,
    autoArmed: false,
  }), true);
  assert.equal(shouldShowLoadOlderControl({
    historyHasMore: true,
    historyLimit: HISTORY_SOFT_AUTO_CAP,
    autoArmed: true,
  }), true);
  assert.equal(shouldShowLoadOlderControl({
    historyHasMore: false,
    historyLimit: HISTORY_SOFT_AUTO_CAP,
    autoArmed: false,
  }), false);
  // Still a button while loading so concurrent paints cannot drop the click target.
  assert.equal(shouldShowLoadOlderControl({
    historyHasMore: true,
    loadingOlder: true,
    historyLimit: HISTORY_SOFT_AUTO_CAP,
    autoArmed: false,
  }), true);
});

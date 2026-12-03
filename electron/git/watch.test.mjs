import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEBOUNCE_MS,
  isWatchSuppressed,
  releaseWatch,
  resetWatchSuppressions,
  suppressWatch,
} from './watch.mjs';

test('watch suppression is ref-counted and holds cooldown after final release', () => {
  resetWatchSuppressions();
  const root = '/tmp/plenum-watch-test-repo';
  assert.equal(isWatchSuppressed(root, 1000), false);

  suppressWatch(root);
  suppressWatch(root);
  assert.equal(isWatchSuppressed(root, 1000), true);

  // Inner release keeps suppression active while outer count > 0
  releaseWatch(root, DEBOUNCE_MS, 1000);
  assert.equal(isWatchSuppressed(root, 2000), true);

  // Final release holds until now + cooldownMs
  releaseWatch(root, 350, 2000);
  assert.equal(isWatchSuppressed(root, 2100), true);
  assert.equal(isWatchSuppressed(root, 2349), true);
  assert.equal(isWatchSuppressed(root, 2350), false);
  resetWatchSuppressions();
});

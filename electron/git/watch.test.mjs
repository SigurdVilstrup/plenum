import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEBOUNCE_MS,
  isWatchingRepo,
  isWatchSuppressed,
  releaseWatch,
  resetWatchSuppressions,
  stopWatch,
  suppressWatch,
  watchRepo,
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

test('isWatchingRepo tracks active repo watches by resolved path', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-watch-'));
  try {
    fs.mkdirSync(path.join(dir, '.git'));
    assert.equal(isWatchingRepo(dir), false);
    watchRepo(dir, () => {});
    assert.equal(isWatchingRepo(dir), true);
    assert.equal(isWatchingRepo(`${dir}${path.sep}`), true);
    stopWatch(dir);
    assert.equal(isWatchingRepo(dir), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

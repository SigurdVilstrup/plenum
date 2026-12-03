import test from 'node:test';
import assert from 'node:assert/strict';
import { boardCacheKey, createBoardCoordinator, normalizeTier } from './board-coord.mjs';

test('normalizeTier and boardCacheKey distinguish local from full', () => {
  assert.equal(normalizeTier('local'), 'local');
  assert.equal(normalizeTier('light'), 'light');
  assert.equal(normalizeTier('medium'), 'medium');
  assert.equal(normalizeTier('unknown'), 'full');
  assert.notEqual(
    boardCacheKey('/repo', { tier: 'local' }, 0),
    boardCacheKey('/repo', { tier: 'full' }, 0),
  );
});

test('boardCoord: full shares with local/light, local never satisfies full', async () => {
  const calls = [];
  let releaseFull;
  const coord = createBoardCoordinator({
    loader: async (_repo, opts) => {
      calls.push(opts.tier);
      if (opts.tier === 'full') {
        await new Promise((r) => { releaseFull = r; });
      }
      return { tier: opts.tier, origin: { status: opts.tier === 'full' ? 'ok' : 'unknown' } };
    },
  });

  // Start local first -> a concurrent full must NOT reuse local
  const pLocal = coord.load('/repo', { tier: 'local' });
  const pFull = coord.load('/repo', { tier: 'full' });
  await Promise.resolve();
  releaseFull?.();
  const [localRes, fullRes] = await Promise.all([pLocal, pFull]);
  assert.equal(localRes.tier, 'local');
  assert.equal(fullRes.tier, 'full');
  assert.deepEqual(calls, ['local', 'full']);

  // Now start full -> concurrent light and local share it
  calls.length = 0;
  releaseFull = null;
  const pFull2 = coord.load('/repo', { tier: 'full' });
  const pLight2 = coord.load('/repo', { tier: 'light' });
  const pLocal2 = coord.load('/repo', { tier: 'local' });
  await Promise.resolve();
  releaseFull?.();
  const [rFull, rLight, rLocal] = await Promise.all([pFull2, pLight2, pLocal2]);
  assert.equal(rFull.tier, 'full');
  assert.equal(rLight.tier, 'full');
  assert.equal(rLocal.tier, 'full');
  assert.deepEqual(calls, ['full']);
});

test('boardCoord: beginMutation evicts inflight loads and triggers suppress/release', async () => {
  let seq = 0;
  let resolveStale;
  const events = [];
  const coord = createBoardCoordinator({
    loader: async () => {
      const id = ++seq;
      if (id === 1) await new Promise((r) => { resolveStale = r; });
      return { id };
    },
    onSuppress: (r) => events.push(['suppress', r]),
    onRelease: (r, ms) => events.push(['release', r, ms]),
    cooldownMs: 350,
  });

  const pStale = coord.load('/repo', { tier: 'light' });
  let pFresh;
  await coord.withMutation('/repo', async () => {
    // Inside/after mutation, inflight pre-mutation load is evicted
    assert.equal(coord._inflightSize(), 0);
    pFresh = coord.load('/repo', { tier: 'light' });
  });
  const fresh = await pFresh;
  assert.equal(fresh.id, 2);
  resolveStale?.();
  const stale = await pStale;
  assert.equal(stale.id, 1);
  assert.equal(events.length, 2);
  assert.equal(events[0][0], 'suppress');
  assert.equal(events[1][0], 'release');
  assert.equal(events[1][2], 350);
});

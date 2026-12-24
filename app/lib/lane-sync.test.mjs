import assert from 'node:assert/strict';
import { test } from 'node:test';
import { halfState, planLaneSync } from './lane-sync.js';

const lane = (extra = {}) => ({ branch: 'feat/x', name: 'feat/x', ahead: 1, behind: 0, ...extra });
const board = (tip = {}, extra = {}) => ({ branches: [{ name: 'feat/x', remote: false, ...tip }], ...extra });
const half = (repo, b, l = lane(), extra = {}) => ({ repo, board: b, lane: l, ...extra });

test('half state reads upstream counts from its own board', () => {
  assert.deepEqual(halfState(board({ upstream: 'origin/feat/x', upstreamAhead: 2, upstreamBehind: 1 }), lane()),
    { hasUpstream: true, hasPush: true, pushCount: 2, behind: 1, diverged: true, needsChoice: false });
  // First push: no remote branch yet.
  assert.equal(halfState(board({ hasRemote: false }), lane()).hasPush, true);
  assert.equal(halfState(board({ upstream: 'origin/feat/x' }), lane()).hasPush, false);
  // Ahead and behind main, nothing to fast-forward on its upstream.
  assert.equal(halfState(board({ upstream: 'origin/feat/x' }), lane({ behind: 2 })).needsChoice, true);
});

test('push runs where there is something to push and says why it skips the rest', () => {
  const plan = planLaneSync('push', [
    half('/p/api', board({ upstream: 'o', upstreamAhead: 1 })),
    half('/p/web', board({ upstream: 'o' })),
    half('/p/site', board({ upstream: 'o', upstreamAhead: 1, upstreamBehind: 1 })),
    half('/p/team', board({}), lane({ branch: 'feat/other' })),
    half('/p/gone', null, lane(), { missing: true }),
    half('/p/det', board({}), lane({ branch: null, detached: true })),
    half('/p/bis', board({ hasRemote: false }, { bisecting: true })),
    half('/p/op', board({ hasRemote: false }), lane({ operation: 'rebase' })),
  ], 'feat/x');
  assert.deepEqual(plan.map((p) => [p.repo, p.run || false, p.quiet || false, p.reason || '', p.fix || '']), [
    ['/p/api', true, false, '', ''],
    ['/p/web', false, true, '', ''],
    ['/p/site', false, false, 'diverged from its remote', 'push'],
    ['/p/team', false, false, 'on feat/other', 'open'],
    ['/p/gone', false, false, 'folder not found', ''],
    ['/p/det', false, false, 'not on a branch', 'open'],
    ['/p/bis', false, false, 'bisecting', 'open'],
    ['/p/op', false, false, 'rebase in progress', 'open'],
  ]);
});

test('pull runs everywhere except halves that need merge or rebase', () => {
  const plan = planLaneSync('pull', [
    half('/p/api', board({ upstream: 'o' })),
    half('/p/web', board({ upstream: 'o' }), lane({ behind: 3 })),
    half('/p/new', board({ hasRemote: false })),
  ], 'feat/x');
  assert.deepEqual(plan.map((p) => [p.run || false, p.fix || '', p.quiet || false]), [[true, '', false], [false, 'pull', false], [false, '', true]]);
});

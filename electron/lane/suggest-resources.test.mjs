import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanPathPrefix, pathPrefixProblem, mapChangedResources, suggestionReason, isSuggestedRequest,
  expandSuggestedResources,
} from './suggest-resources.mjs';

const RES = {
  infra: { run: 'x', shared: true, paths: ['infra'] },
  backend: { run: 'x', paths: ['apps/api'] },
  web: { run: 'x', paths: ['apps/web'] },
};

test('path prefixes match on a boundary, not a raw string prefix', () => {
  assert.equal(cleanPathPrefix('apps/web/**'), 'apps/web');
  assert.equal(pathPrefixProblem('../web'), 'path with ..');
  assert.equal(pathPrefixProblem('/tmp/web'), 'absolute path');
  assert.equal(pathPrefixProblem('apps/*'), 'glob');
  const mapped = mapChangedResources(RES, ['apps/web/src/a.ts', 'apps/website/x.ts']);
  assert.deepEqual(mapped.suggested, ['web']);
  assert.ok(mapped.unmatched.includes('apps/website/x.ts'));
});

test('heuristic uses a folder segment, then a filename stem only when no segment matched', () => {
  const res = {
    backend: { run: 'x' },
    web: { run: 'x' },
  };
  assert.deepEqual(mapChangedResources(res, ['web/banner.txt']).suggested, ['web']);
  assert.deepEqual(mapChangedResources(res, ['services/web.mjs']).suggested, ['web']);
  assert.deepEqual(mapChangedResources(res, ['apps/web/src/backend.ts']).suggested, ['web']);
});

test('lockfile-only and empty changes keep every non-shared resource', () => {
  assert.deepEqual(mapChangedResources(RES, []).suggested, ['backend', 'web']);
  assert.equal(mapChangedResources(RES, ['package-lock.json']).defaulted, true);
  assert.equal(mapChangedResources(RES, ['infra/compose.yml']).defaulted, true);
  assert.equal(suggestionReason(mapChangedResources(RES, []), RES), '');
  assert.match(suggestionReason(mapChangedResources(RES, ['package-lock.json']), RES), /did not map/);
  assert.match(suggestionReason(mapChangedResources(RES, ['infra/compose.yml']), RES), /Infra stays shared/);
});

test('reason names the owned resources and that the rest stay borrowed', () => {
  const mapped = mapChangedResources(RES, ['apps/web/src/App.tsx']);
  assert.match(suggestionReason(mapped, RES), /web/);
  assert.match(suggestionReason(mapped, RES), /backend stays borrowed/);
});

test('suggested request is the keyword or a one-element list', () => {
  assert.equal(isSuggestedRequest('suggested'), true);
  assert.equal(isSuggestedRequest(['suggested']), true);
  assert.equal(isSuggestedRequest(['web']), false);
  assert.equal(isSuggestedRequest(['suggested', 'web']), false);
});

test('expand suggested rejects a mix and a recipe resource named suggested', async () => {
  await assert.rejects(
    () => expandSuggestedResources({ resources: RES }, ['suggested', 'web'], async () => ({ suggested: ['web'] })),
    /cannot mix/,
  );
  await assert.rejects(
    () => expandSuggestedResources({ resources: { suggested: { run: 'x' } } }, 'suggested', async () => ({ suggested: ['suggested'] })),
    /resource named "suggested"/,
  );
  assert.deepEqual(
    await expandSuggestedResources({ resources: RES }, 'suggested', async () => ({ suggested: ['web'] })),
    ['web'],
  );
});

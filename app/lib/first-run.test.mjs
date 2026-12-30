import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FIRST_RUN_LANE,
  applyRecipeEdits,
  exposeEntries,
  firstRunDoneCount,
  firstRunSteps,
  firstRunSubId,
  firstRunSubs,
  hitsLookWired,
  laneBranchName,
  lineLooksWired,
  parsePort,
} from './first-run.js';

test('own-repo checklist is four counted steps', () => {
  assert.equal(firstRunSteps('own').length, 4);
  assert.equal(firstRunSteps(null).length, 4);
  assert.equal(firstRunDoneCount('own', { download: true, repo: true }), 2);
});

test('sample checklist skips the recipe step', () => {
  assert.deepEqual(firstRunSteps('sample').map(([id]) => id), ['download', 'repo', 'lane']);
  assert.equal(firstRunDoneCount('sample', { download: true }), 1);
});

test('main steps keep substeps for the screens inside them', () => {
  assert.deepEqual(firstRunSubs('own', 'recipe').map(([id]) => id), ['command', 'ports', 'hits', 'wait', 'write']);
  assert.equal(firstRunSubId('recipe'), 'command');
  assert.equal(firstRunSubId('wired'), 'write');
  assert.equal(firstRunSubId('proof'), 'second');
  assert.deepEqual(firstRunSubs('sample', 'recipe'), []);
});

test('hardcoded ports are not wired; env fallbacks are', () => {
  assert.equal(lineLooksWired('port: 5173'), false);
  assert.equal(lineLooksWired('fetch("http://localhost:3000/hello")'), false);
  assert.equal(lineLooksWired('port: Number(process.env.PLENUM_PORT_WEB ?? 5173)'), true);
  assert.equal(lineLooksWired('my $port = $ENV{PLENUM_PORT_WEB} || 4311;'), true);
  assert.equal(hitsLookWired([]), true);
  assert.equal(hitsLookWired([{ snippet: 'port: 5173' }]), false);
  assert.equal(hitsLookWired([
    { lineText: 'port: Number(process.env.PLENUM_PORT_WEB ?? 5173)' },
    { lineText: 'fetch(`${import.meta.env.VITE_API_URL ?? "http://localhost:3000"}/hello`)' },
  ]), true);
});

test('exposeEntries reads bare and nested ports', () => {
  assert.deepEqual(exposeEntries({
    ports: { expose: { web: 5173, api: { port: 3000, kind: 'backend' } } },
  }), [
    { name: 'web', port: 5173, kind: 'frontend' },
    { name: 'api', port: 3000, kind: 'backend' },
  ]);
});

test('applyRecipeEdits rewrites run and named ports', () => {
  const yaml = [
    'version: 1',
    'run: npm run dev',
    'ports:',
    '  offset: 100',
    '  expose:',
    '    web: 5173',
    '    api:',
    '      port: 3000',
    '      kind: backend',
    '',
  ].join('\n');
  const next = applyRecipeEdits(yaml, {
    run: 'npm run dev -- --port {port.web}',
    expose: { web: 4173, api: 4000 },
  });
  assert.match(next, /^run: "?npm run dev -- --port \{port\.web\}"?$/m);
  assert.match(next, /^\s+web:\n\s+port: 4173\n\s+kind: frontend$/m);
  assert.match(next, /^\s+port: 4000$/m);
});

test('applyRecipeEdits inserts named ports when the scan proposal dropped them', () => {
  const yaml = 'version: 1\nrun: npm run dev\nports:\n  offset: 100\n  expose:\n';
  const next = applyRecipeEdits(yaml, { expose: { web: 18765, api: 18766 } });
  assert.match(next, /^\s+web:\n\s+port: 18765\n\s+kind: frontend$/m);
  assert.match(next, /^\s+api:\n\s+port: 18766\n\s+kind: backend$/m);
  assert.match(next, /^ready: \["\{port\.web\}", "\{port\.api\}"\]$/m);
});

test('applyRecipeEdits opens bare web and api ports and leaves a database hidden', () => {
  const yaml = 'version: 1\nrun: npm run dev\nports:\n  offset: 100\n  expose:\n    db: 5432\n    web: 5173\n    api: 3000\n';
  const next = applyRecipeEdits(yaml, { expose: { db: 5432, web: 4173, api: 4000 } });
  assert.match(next, /^\s+db: 5432$/m);
  assert.match(next, /^\s+web:\n\s+port: 4173\n\s+kind: frontend$/m);
  assert.match(next, /^\s+api:\n\s+port: 4000\n\s+kind: backend$/m);
});

test('applyRecipeEdits keeps an existing ready list', () => {
  const yaml = 'version: 1\nrun: npm run dev\nready: ["http://localhost:{port.web}/"]\nports:\n  offset: 100\n  expose:\n    web: 5173\n';
  const next = applyRecipeEdits(yaml, { expose: { web: 5173 } });
  assert.match(next, /^ready: \["http:\/\/localhost:\{port\.web\}\/"\]$/m);
  assert.match(next, /^\s+port: 5173$/m);
  assert.equal((next.match(/^ready:/gm) || []).length, 1);
});

test('parsePort and laneBranchName reject bad input', () => {
  assert.equal(parsePort('5173'), 5173);
  assert.equal(parsePort('0'), null);
  assert.equal(parsePort('nope'), null);
  assert.deepEqual(laneBranchName('hello'), { feature: 'hello', branch: 'feat/hello' });
  assert.deepEqual(laneBranchName(FIRST_RUN_LANE), {
    feature: 'Hello-Brave-New-World',
    branch: 'feat/Hello-Brave-New-World',
  });
  assert.equal(laneBranchName(''), null);
  assert.equal(laneBranchName('bad name!'), null);
});

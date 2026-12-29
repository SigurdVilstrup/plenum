import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RESOURCE_ICONS, DEFAULT_RESOURCE_ICON, resourceIcon, resourcesToDraft, draftToResources,
  draftResourceProblems, layoutResourceGraph, resourceGraphSvg, renameResource,
} from './lane-resources.js';
import { loadManifest } from '../../electron/lane/manifest.mjs';

const d = (name, needs = [], extra = {}) => ({
  name, run: 'x', stop: '', readyText: '', needs, exposes: [], shared: false, icon: '', ...extra,
});
const byName = (g) => Object.fromEntries(g.nodes.map((n) => [n.name, n]));

test('palette and fallback', () => {
  assert.equal(RESOURCE_ICONS.length, 14);
  assert.equal(DEFAULT_RESOURCE_ICON, 'stack');
  assert.equal(resourceIcon('database'), 'database');
  assert.equal(resourceIcon('nope'), 'stack');
  assert.equal(resourceIcon(undefined), 'stack');
});

test('chain gets layers 0,1,2 and two edges', () => {
  const g = layoutResourceGraph([d('infra'), d('backend', ['infra']), d('web', ['backend'])]);
  const n = byName(g);
  assert.deepEqual([n.infra.layer, n.backend.layer, n.web.layer], [0, 1, 2]);
  assert.deepEqual(g.edges, [{ from: 'infra', to: 'backend' }, { from: 'backend', to: 'web' }]);
  assert.equal(n.infra.x, 12);
  assert.equal(n.backend.x, 12 + 132 + 76);
  assert.equal(g.width, 12 * 2 + 3 * 132 + 2 * 76);
  assert.equal(g.height, 12 * 2 + 48);
});

test('diamond: siblings share a layer with different y', () => {
  const g = layoutResourceGraph([d('backend'), d('web', ['backend']), d('admin', ['backend'])]);
  const n = byName(g);
  assert.equal(n.web.layer, 1);
  assert.equal(n.admin.layer, 1);
  assert.equal(n.admin.y - n.web.y, 48 + 20);
  assert.equal(g.height, 12 * 2 + 48 * 2 + 20);
});

test('unknown needs are ignored', () => {
  const g = layoutResourceGraph([d('web', ['ghost'])]);
  assert.equal(g.nodes[0].layer, 0);
  assert.deepEqual(g.edges, []);
});

test('cycles and duplicates terminate', () => {
  const g = layoutResourceGraph([d('a', ['b']), d('b', ['a'])]);
  assert.ok(g.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y)));
  assert.doesNotThrow(() => layoutResourceGraph([d('a'), d('a'), d('self', ['self'])]));
});

test('empty list renders nothing', () => {
  assert.equal(resourceGraphSvg([]), '');
});

test('svg escapes text and falls back on a bad icon', () => {
  const svg = resourceGraphSvg([d('<b>x</b>', [], { run: '"a" & b', icon: 'x"onload', exposes: ['a&b'] }), d('web', ['<b>x</b>'])]);
  assert.match(svg, /^<svg viewBox="0 0 \d+ \d+" class="rg"/);
  assert.ok(svg.includes('&lt;b&gt;'));
  assert.ok(!svg.includes('<b>x'));
  assert.ok(svg.includes('a&amp;b'));
  assert.ok(svg.includes('#i-stack'));
  assert.ok(!svg.includes('onload'));
  assert.match(svg, /class="rg-node"/);
  assert.match(svg, /<path class="rg-edge" d="M[^"]*C/);
});

test('draft round-trips the fixture resources', async () => {
  const m = await loadManifest(new URL('../../fixtures/lane/resources.lane.yaml', import.meta.url).pathname);
  const draft = resourcesToDraft(m.resources);
  assert.equal(draft.length, 3);
  assert.equal(draft[0].shared, true);
  assert.equal(draft[2].readyText, '5001');
  assert.equal(draft[1].icon, 'hard-drives');
  assert.deepEqual(draftToResources(draft), m.resources);
  assert.equal(draftToResources([]), undefined);
  assert.equal(resourcesToDraft(undefined).length, 0);
});

test('draftToResources trims, parses ports, skips blank names, omits empties', () => {
  const out = draftToResources([
    d('  web ', [], { run: ' npm start ', readyText: '5001, http://x/up , ', stop: ' ' }),
    d('   ', [], { run: 'nope' }),
  ]);
  assert.deepEqual(out, { web: { run: 'npm start', ready: [5001, 'http://x/up'] } });
});

test('problems: blank, duplicate, missing run', () => {
  const p = draftResourceProblems([d(''), d('a'), d('a'), d('b', [], { run: ' ' })]);
  assert.deepEqual(p, [
    'Resource name is required',
    'Resource name "a" is used twice',
    'Resource "b" needs a run command',
  ]);
  assert.deepEqual(draftResourceProblems([d('a')]), []);
});

test('paths round-trip and bad prefixes are problem rows, not graph failures', () => {
  const draft = resourcesToDraft({ web: { run: 'x', paths: ['apps/web', 'apps/web/**'] } });
  assert.equal(draft[0].pathsText, 'apps/web, apps/web/**');
  assert.deepEqual(draftToResources(draft), { web: { run: 'x', paths: ['apps/web', 'apps/web/**'] } });
  assert.deepEqual(draftResourceProblems([d('web', [], { pathsText: '/tmp/web, ../api, apps/*' })]), [
    'Resource "web" path "/tmp/web" must be repo-relative',
    'Resource "web" path "../api" cannot contain ..',
    'Resource "web" path "apps/*" must be a folder prefix, not a glob',
  ]);
});

test('invalid names are reported and __proto__ is not silently kept', () => {
  assert.deepEqual(draftResourceProblems([d('__proto__'), d('1web'), d('a b')]), [
    'Resource name "__proto__" is not valid (letters, digits, - and _; start with a letter)',
    'Resource name "1web" is not valid (letters, digits, - and _; start with a letter)',
    'Resource name "a b" is not valid (letters, digits, - and _; start with a letter)',
  ]);
  assert.deepEqual(draftToResources([d('__proto__'), d('web')]), { web: { run: 'x' } });
});

test('padded names link to needs and keep their exposes', () => {
  const list = [d(' a ', [], { exposes: ['api'] }), d('b', ['a'])];
  assert.deepEqual(layoutResourceGraph(list).edges, [{ from: 'a', to: 'b' }]);
  const svg = resourceGraphSvg(list);
  assert.match(svg, /class="rg-edge"/);
  assert.ok(svg.includes('>api</text>'));
});

test('rename relinks once per edit and never merges with a name passed while typing', () => {
  const list = [d('web'), d('web2'), d('x', ['web']), d('y', ['web2']), d('z', ['web', 'web2'])];
  // web2 -> web3 by backspacing through "web": only the finished edit relinks.
  const edited = list.map((r, i) => (i === 1 ? { ...r, name: 'web3' } : r));
  const out = renameResource(edited, 1, 'web2');
  assert.deepEqual(out.map((r) => r.needs), [[], [], ['web'], ['web3'], ['web', 'web3']]);
  // While "web" is still another row's name, a rename away from it is not a rename of that row.
  assert.equal(renameResource([d('web'), d('web', [], {}), d('x', ['web'])].map((r, i) => (i === 1 ? { ...r, name: 'api' } : r)), 1, 'web')[2].needs[0], 'web');
});

test('cleared then retyped name keeps its dependents', () => {
  const list = [d('db'), d('backend', ['infra'])];
  assert.deepEqual(renameResource(list, 0, 'infra')[1].needs, ['db']);
  assert.equal(renameResource(list, 0, ''), list);
  assert.equal(renameResource([d(''), d('b', ['infra'])], 0, 'infra')[1].needs[0], 'infra');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultSelection, suggestedSelection, selectionProblem, guideRows, planCounts, planPreview, planNote, resourceSetParts, resourceSetLabel,
  suggestOffer, suggestHint,
} from './start-guide.js';

// The stack-demo recipe: shared infra, backend needs infra, web needs backend.
const RES = {
  infra: { run: 'x', shared: true, expose: ['db'], icon: 'database' },
  backend: { run: 'x', needs: ['infra'], expose: ['api'], icon: 'hard-drives' },
  web: { run: 'x', needs: ['backend'], expose: ['web'], icon: 'browser' },
};

// lane.plan for a fresh lane owning only web, nothing running yet.
const WEB_ONLY = {
  owned: ['web'],
  start: [
    { resource: 'infra', source: 'shared', ports: { db: 4600 } },
    { resource: 'backend', source: 'baseline', ports: { api: 4621 } },
    { resource: 'web', source: 'own', ports: { web: 4612 } },
  ],
  reuse: [],
  bindings: { infra: { key: 'i', source: 'shared' }, backend: { key: 'b', source: 'baseline' }, web: { key: 'w', source: 'own' } },
  problems: [],
};

test('default selection checks every non-shared resource, in file order', () => {
  assert.deepEqual(defaultSelection(RES), ['backend', 'web']);
  assert.deepEqual(defaultSelection({}), []);
  assert.deepEqual(defaultSelection(null), []);
});

test('suggested selection uses the mapped names, else the default', () => {
  assert.deepEqual(suggestedSelection(RES, { suggested: ['web'] }), ['web']);
  assert.deepEqual(suggestedSelection(RES, null), ['backend', 'web']);
});

test('offer and hint appear only when the current set differs from the suggestion', () => {
  assert.equal(suggestOffer(['backend', 'web'], { suggested: ['web'] }), 'Use suggested: web. backend would be borrowed.');
  assert.equal(suggestOffer(['web'], { suggested: ['web'] }), '');
  assert.equal(suggestOffer(['web'], { suggested: ['backend', 'web'], gitError: 'boom' }), '');
  assert.equal(suggestHint(['backend', 'web'], { suggested: ['web'] }), 'Files now match web');
  assert.equal(suggestHint(['web'], { suggested: ['web'] }), '');
  assert.equal(suggestHint(null, { suggested: ['web'] }), '');
  assert.equal(suggestHint(['backend', 'web'], { suggested: ['web'], gitError: 'boom' }), '');
});

test('selection must own at least one non-shared resource', () => {
  assert.equal(selectionProblem(['web'], RES), '');
  assert.match(selectionProblem([], RES), /at least one/);
  assert.match(selectionProblem(['infra'], RES), /at least one/, 'shared resources never count as owned');
});

test('rows: port and "uses the shared" line per resource, shared fixed', () => {
  const rows = guideRows(RES, ['web'], WEB_ONLY);
  assert.deepEqual(rows.map((r) => r.name), ['infra', 'backend', 'web']);
  const by = Object.fromEntries(rows.map((r) => [r.name, r]));
  assert.deepEqual(by.infra, { name: 'infra', icon: 'database', shared: true, checked: false, source: 'shared', ports: [4600], line: 'shared by every lane' });
  assert.deepEqual(by.backend, { name: 'backend', icon: 'hard-drives', shared: false, checked: false, source: 'baseline', ports: [4621], line: 'uses the shared backend' });
  assert.deepEqual(by.web, { name: 'web', icon: 'browser', shared: false, checked: true, source: 'own', ports: [4612], line: 'runs in this lane' });
});

test('rows: borrowing from Protected, already running instances, and unused resources', () => {
  const plan = {
    owned: ['backend'],
    start: [{ resource: 'backend', source: 'own', ports: { api: 4611 } }],
    reuse: [{ resource: 'infra', source: 'shared', ports: { db: 4600 } }],
    bindings: { infra: { source: 'shared' }, backend: { source: 'own' } },
  };
  const by = Object.fromEntries(guideRows(RES, ['backend'], plan).map((r) => [r.name, r]));
  assert.equal(by.web.line, 'not used in this lane');
  assert.deepEqual(by.web.ports, []);
  assert.equal(by.web.source, null);
  assert.deepEqual(by.infra.ports, [4600]);

  const fromProtected = { bindings: { backend: { source: 'protected' }, web: { source: 'own' } }, start: [], reuse: [{ resource: 'backend', source: 'protected', ports: { api: 4601 } }] };
  const row = guideRows(RES, ['web'], fromProtected).find((r) => r.name === 'backend');
  assert.equal(row.line, 'uses Protected’s backend');
  assert.deepEqual(row.ports, [4601]);
});

test('rows before the plan arrives: checked ones run here, the rest wait', () => {
  const by = Object.fromEntries(guideRows(RES, ['web'], null).map((r) => [r.name, r]));
  assert.equal(by.web.checked, true);
  assert.equal(by.web.line, '');
  assert.equal(by.infra.line, 'shared by every lane');
});

test('owned and borrowed counts', () => {
  assert.deepEqual(planCounts(WEB_ONLY), { owned: 1, borrowed: 2 });
  assert.deepEqual(planCounts(null), { owned: 0, borrowed: 0 });
});

test('plan preview names what starts and what is reused', () => {
  assert.equal(planPreview(WEB_ONLY), 'Starts shared infra, one shared backend for all lanes, and web.');
  const reuse = {
    start: [{ resource: 'web', source: 'own' }],
    reuse: [{ resource: 'infra', source: 'shared' }, { resource: 'backend', source: 'baseline' }],
  };
  assert.equal(planPreview(reuse), 'Starts web. Uses shared infra and the shared backend, already running.');
  assert.equal(planPreview({ start: [], reuse: [{ resource: 'backend', source: 'protected' }] }), 'Uses Protected’s backend, already running.');
  assert.equal(planPreview(null), '');
});

test('plan note: the shared-backend legend, plus a cost line when Start would start one', () => {
  assert.equal(planNote(WEB_ONLY), 'A shared backend is one copy Plenum starts for every lane that doesn’t change it. Plenum will also start a shared backend. You can stop it from the lane list.');
  assert.equal(planNote({ start: [{ resource: 'web', source: 'own' }], reuse: [{ resource: 'backend', source: 'baseline' }] }),
    'A shared backend is one copy Plenum starts for every lane that doesn’t change it.');
  assert.equal(planNote({ start: [{ resource: 'web', source: 'own' }], reuse: [{ resource: 'backend', source: 'protected' }] }), '');
  assert.equal(planNote(null), '');
});

test('lane-row label: the lane’s own lead resource, then own, shared and Protected’s ones; shared infra left out', () => {
  const entries = [{ name: 'infra', source: 'shared' }, { name: 'backend', source: 'baseline' }, { name: 'web', source: 'own' }];
  assert.equal(resourceSetLabel(entries), 'web · shared backend');
  assert.deepEqual(resourceSetParts(entries), [
    { name: 'web', source: 'own', text: 'web' },
    { name: 'backend', source: 'baseline', text: 'shared backend' },
  ]);
  assert.equal(resourceSetLabel([{ name: 'backend', source: 'protected' }, { name: 'web', source: 'own' }]), 'web · Protected’s backend');
  assert.equal(resourceSetLabel([{ name: 'backend', source: 'own' }, { name: 'web', source: 'own' }]), 'web · own backend');
  assert.equal(resourceSetLabel([{ name: 'api', source: 'baseline' }, { name: 'worker', source: 'own' }]), 'worker · shared api');
  assert.equal(resourceSetLabel([]), '');
  assert.equal(resourceSetLabel(undefined), '');
});

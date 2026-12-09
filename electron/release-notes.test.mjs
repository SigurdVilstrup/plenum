import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  featureNoteItems,
  filterReleaseNotes,
  parseUserFacingSubject,
  stripListMarker,
  USER_FACING_TYPES,
} from './release-notes.mjs';

test('USER_FACING_TYPES is feat/fix/perf only', () => {
  assert.deepEqual([...USER_FACING_TYPES].sort(), ['feat', 'fix', 'perf']);
});

test('stripListMarker removes bullets', () => {
  assert.equal(stripListMarker('- feat: x'), 'feat: x');
  assert.equal(stripListMarker('  * fix: y'), 'fix: y');
  assert.equal(stripListMarker('• perf: z'), 'perf: z');
});

test('parseUserFacingSubject keeps feat/fix/perf and strips to description', () => {
  assert.deepEqual(parseUserFacingSubject('feat: add lanes'), {
    type: 'feat',
    description: 'add lanes',
    breaking: false,
    subject: 'feat: add lanes',
  });
  assert.deepEqual(parseUserFacingSubject('- fix(ui): quieter remove'), {
    type: 'fix',
    description: 'quieter remove',
    breaking: false,
    subject: 'fix(ui): quieter remove',
  });
  assert.deepEqual(parseUserFacingSubject('PERF(board)!: snappier refresh'), {
    type: 'perf',
    description: 'snappier refresh',
    breaking: true,
    subject: 'PERF(board)!: snappier refresh',
  });
});

test('parseUserFacingSubject drops chore, docs, unprefixed, version-only', () => {
  assert.equal(parseUserFacingSubject('chore: bump deps'), null);
  assert.equal(parseUserFacingSubject('docs: fix typo'), null);
  assert.equal(parseUserFacingSubject('Orient the board under Lanes'), null);
  assert.equal(parseUserFacingSubject('- 0.4.12'), null);
  assert.equal(parseUserFacingSubject('v1.2.3'), null);
  assert.equal(parseUserFacingSubject('fix:'), null);
  assert.equal(parseUserFacingSubject('fix:   '), null);
});

test('filterReleaseNotes emits cleaned bullet list', () => {
  const raw = [
    '- feat: one feature',
    '- chore: ignore me',
    '- Orient the board',
    '- fix(ui)!: two fix',
    '- 0.4.12',
    '- perf: three perf',
    '- docs: skip',
  ].join('\n');
  assert.equal(
    filterReleaseNotes(raw),
    ['- one feature', '- two fix', '- three perf'].join('\n'),
  );
});

test('filterReleaseNotes accepts GitHub-style note arrays', () => {
  assert.equal(
    filterReleaseNotes([{ note: 'feat: from array' }, { note: 'chore: no' }]),
    '- from array',
  );
});

test('filterReleaseNotes empty when nothing matches', () => {
  assert.equal(filterReleaseNotes('- chore: only\n- plain text'), '');
  assert.equal(filterReleaseNotes(''), '');
  assert.equal(filterReleaseNotes(null), '');
});

test('CI keep-prefix then app strip round-trips (no double-filter wipe)', () => {
  const raw = [
    '- feat: one feature',
    '- chore: ignore me',
    '- Orient the board',
    '- fix(ui)!: two fix',
    '- 0.4.12',
    '- perf: three perf',
  ].join('\n');
  const feed = filterReleaseNotes(raw, { stripPrefix: false });
  assert.equal(
    feed,
    ['- feat: one feature', '- fix(ui)!: two fix', '- perf: three perf'].join('\n'),
  );
  assert.equal(
    filterReleaseNotes(feed),
    ['- one feature', '- two fix', '- three perf'].join('\n'),
  );
});

test('filterReleaseNotes types option keeps only named types', () => {
  const raw = '- feat: one\n- fix: two\n- perf: three';
  assert.equal(filterReleaseNotes(raw, { types: ['feat'] }), '- one');
  assert.equal(
    filterReleaseNotes(raw, { types: ['feat'], stripPrefix: false }),
    '- feat: one',
  );
});

test('featureNoteItems returns capped feat descriptions', () => {
  assert.deepEqual(
    featureNoteItems('- feat: one\n- fix: no\n- feat: two\n- chore: x\n- feat: three'),
    ['one', 'two', 'three'],
  );
  assert.deepEqual(featureNoteItems('- fix: only\n- perf: zip'), []);
  assert.deepEqual(
    featureNoteItems('- feat: a\n- feat: b\n- feat: c', { max: 2 }),
    ['a', 'b'],
  );
});

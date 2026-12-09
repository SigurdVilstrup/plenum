import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultTerminalId,
  editorsForPlatform,
  listDiffMergeTools,
  listEditors,
  resetOsOpenCache,
  terminalOptions,
} from './os-open.mjs';

test('darwin editors include Cursor.app paths', () => {
  const e = editorsForPlatform('darwin');
  assert.ok(e.cursor.apps.some((p) => p.endsWith('Cursor.app')));
});

test('win32 editors include Cursor.exe paths', () => {
  const e = editorsForPlatform('win32');
  assert.ok(e.cursor.apps.some((p) => p.endsWith('Cursor.exe')));
});

test('listEditors always includes custom', () => {
  const list = listEditors('darwin');
  assert.ok(list.some((x) => x.id === 'custom'));
});

test('terminal options differ by platform', () => {
  assert.deepEqual(terminalOptions('darwin')[0], ['terminal', 'Terminal']);
  assert.deepEqual(terminalOptions('win32')[0], ['windows-terminal', 'Windows Terminal']);
  assert.equal(defaultTerminalId('win32'), 'windows-terminal');
  assert.equal(defaultTerminalId('darwin'), 'terminal');
});

test('listEditors and listDiffMergeTools cache per platform until resetOsOpenCache', () => {
  resetOsOpenCache();
  const ed1 = listEditors('darwin');
  const ed2 = listEditors('darwin');
  assert.equal(ed1, ed2);

  const dm1 = listDiffMergeTools('darwin');
  const dm2 = listDiffMergeTools('darwin');
  assert.equal(dm1, dm2);

  resetOsOpenCache();
  const ed3 = listEditors('darwin');
  const dm3 = listDiffMergeTools('darwin');
  assert.notEqual(ed1, ed3);
  assert.deepEqual(ed1, ed3);
  assert.notEqual(dm1, dm3);
  assert.deepEqual(dm1, dm3);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadReminderState, saveReminderState } from './reminders-store.mjs';

test('state round-trips; bad or missing file loads as {}', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rem-'));
  assert.deepEqual(loadReminderState(dir), {});
  saveReminderState(dir, { k: { notifiedAt: 5 } });
  assert.deepEqual(loadReminderState(dir), { k: { notifiedAt: 5 } });
  fs.writeFileSync(path.join(dir, 'lane-reminders.json'), '{nope');
  assert.deepEqual(loadReminderState(dir), {});
  fs.writeFileSync(path.join(dir, 'lane-reminders.json'), '[1]');
  assert.deepEqual(loadReminderState(dir), {});
});

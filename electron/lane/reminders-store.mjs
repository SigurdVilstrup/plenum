import fs from 'node:fs';
import path from 'node:path';

const file = (dir) => path.join(dir, 'lane-reminders.json');

export function loadReminderState(dir) {
  try {
    const raw = JSON.parse(fs.readFileSync(file(dir), 'utf8'));
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch { return {}; }
}

export function saveReminderState(dir, state) {
  fs.mkdirSync(dir, { recursive: true });
  const tmp = file(dir) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, file(dir));
}

// Decides which lanes to remind the user about. Pure: no I/O, safe to import from the renderer.

export const REMINDER_AFTER_H = 12;
export const RENOTIFY_AFTER_H = 24;

const H = 3600e3;

export const reminderKey = (root, path) => `${root}\n${path}`;

export function snooze(state, key, until) {
  return { ...state, [key]: { ...state[key], snoozedUntil: until } };
}

// The next 09:00 local time strictly after `now`.
export function tomorrowAt9(now) {
  const d = new Date(now);
  d.setHours(9, 0, 0, 0);
  if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

export function actionsFor(lane) {
  if (lane.landed) return { primary: 'cleanup', secondary: ['snooze'] };
  if (lane.dirty || lane.running) return { primary: 'open', secondary: ['snooze'] };
  if (lane.detached) return { primary: 'open', secondary: ['remove', 'snooze'] };
  return { primary: 'finish', secondary: ['remove', 'snooze'] };
}

// Lanes open longer than `afterH` hours (the primary checkout, any worktree on the team branch and
// lanes marked long-lived are never included), minus snoozed ones. `notify` is the subset not yet announced in the current period; `state` records that.
export function planReminders({ boards, state, now, afterH = REMINDER_AFTER_H }) {
  const next = { ...state };
  const due = [];
  const notify = [];
  for (const { root, lanes, teamBranch } of boards) {
    const live = new Set(lanes.map((l) => reminderKey(root, l.path)));
    for (const key of Object.keys(next)) {
      if (key.startsWith(`${root}\n`) && !live.has(key)) delete next[key];
    }
    for (const l of lanes) {
      if (l.index === 0 || l.longLived || (teamBranch && l.branch === teamBranch) || l.ageHours == null || l.ageHours < afterH) continue;
      const key = reminderKey(root, l.path);
      const { snoozedUntil, notifiedAt } = next[key] || {};
      if (snoozedUntil > now) continue;
      const item = {
        root, path: l.path, label: l.name || l.branch || l.folder, branch: l.branch,
        ageHours: l.ageHours, landed: l.readiness === 'safe', dirty: l.dirty,
        running: l.running, detached: l.detached,
      };
      due.push(item);
      const fresh = notifiedAt == null
        || (snoozedUntil != null && notifiedAt < snoozedUntil)
        || now - notifiedAt >= RENOTIFY_AFTER_H * H;
      if (fresh) {
        notify.push(item);
        next[key] = { ...next[key], notifiedAt: now };
      }
    }
  }
  return { due, notify, state: next };
}

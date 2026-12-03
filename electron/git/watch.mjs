import fs from 'node:fs';
import path from 'node:path';

/**
 * Watch a repo's .git (and worktree gitdir) so the UI can refresh as soon as
 * commits / checkouts / index changes land — even when Plenum is in the background (#99).
 */

const watchers = new Map(); // root → { key, watchers: FSWatcher[], timer, onChange }
const suppressions = new Map(); // resolvedRoot → { count, cooldownUntil }
export const DEBOUNCE_MS = 350;

function rootKey(root) {
  return path.resolve(String(root || ''));
}

export function isWatchSuppressed(root, now = Date.now()) {
  if (!root) return false;
  const s = suppressions.get(rootKey(root));
  if (!s) return false;
  return s.count > 0 || now < s.cooldownUntil;
}

/** Suppress `repo.changed` notifications for `root` while Plenum owns a git mutation. */
export function suppressWatch(root) {
  if (!root) return;
  const key = rootKey(root);
  const cur = suppressions.get(key) || { count: 0, cooldownUntil: 0 };
  cur.count += 1;
  suppressions.set(key, cur);
  for (const entry of watchers.values()) {
    if (entry.key === key && entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
  }
}

/** Release one suppression hold on `root` and enforce a cooldown >= DEBOUNCE_MS. */
export function releaseWatch(root, cooldownMs = DEBOUNCE_MS, now = Date.now()) {
  if (!root) return;
  const key = rootKey(root);
  const cur = suppressions.get(key);
  if (!cur) return;
  cur.count = Math.max(0, cur.count - 1);
  if (cur.count === 0) {
    const until = now + Math.max(0, Number(cooldownMs) || 0);
    cur.cooldownUntil = Math.max(cur.cooldownUntil, until);
  }
}

/** Tests only. */
export function resetWatchSuppressions() {
  suppressions.clear();
}

function gitDir(root) {
  const gitPath = path.join(root, '.git');
  try {
    const st = fs.statSync(gitPath);
    if (st.isDirectory()) return gitPath;
    // worktree: .git is a file "gitdir: /path/to/main/.git/worktrees/name"
    const raw = fs.readFileSync(gitPath, 'utf8');
    const m = raw.match(/gitdir:\s*(.+)/i);
    if (m) return path.resolve(root, m[1].trim());
  } catch { /* missing */ }
  return null;
}

function watchPaths(root) {
  const dir = gitDir(root);
  if (!dir) return [];
  const out = [dir, path.join(dir, 'refs'), path.join(dir, 'HEAD'), path.join(dir, 'index')];
  // Common worktree pointers live under the main .git
  const wt = path.join(dir, 'worktrees');
  if (fs.existsSync(wt)) out.push(wt);
  return out.filter((p) => {
    try { return fs.existsSync(p); } catch { return false; }
  });
}

export function isWatchingRepo(root) {
  if (!root) return false;
  return watchers.has(rootKey(root));
}

export function watchRepo(root, onChange) {
  if (!root) return () => {};
  const key = rootKey(root);
  stopWatch(key);
  const paths = watchPaths(root);
  if (!paths.length) return () => {};

  const entry = { key, watchers: [], timer: null, onChange };
  const fire = () => {
    if (isWatchSuppressed(root)) {
      clearTimeout(entry.timer);
      entry.timer = null;
      return;
    }
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      entry.timer = null;
      if (isWatchSuppressed(root)) return;
      try { entry.onChange?.(root); } catch { /* swallow */ }
    }, DEBOUNCE_MS);
  };

  for (const p of paths) {
    try {
      const w = fs.watch(p, { persistent: false }, fire);
      w.on('error', () => {});
      entry.watchers.push(w);
    } catch { /* some volumes refuse watch */ }
  }
  watchers.set(key, entry);
  return () => stopWatch(key);
}

export function stopWatch(root) {
  const key = rootKey(root);
  const entry = watchers.get(key);
  if (!entry) return;
  clearTimeout(entry.timer);
  for (const w of entry.watchers) {
    try { w.close(); } catch { /* already closed */ }
  }
  watchers.delete(key);
}

export function stopAllWatches() {
  for (const root of [...watchers.keys()]) stopWatch(root);
}

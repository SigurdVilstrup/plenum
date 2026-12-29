import fs from 'node:fs';
import path from 'node:path';

/** When a linked worktree was created (its git creation time). Null for the main checkout or on error. */
export function worktreeCreatedAt(worktreePath) {
  try {
    const gitPath = path.join(worktreePath, '.git');
    if (!fs.statSync(gitPath).isFile()) return null;
    const m = fs.readFileSync(gitPath, 'utf8').match(/gitdir:\s*(.+)/i);
    if (!m) return null;
    // The `gitdir` file is written once at creation, so its mtime stays stable when birthtime is missing.
    const st = fs.statSync(path.join(path.resolve(worktreePath, m[1].trim()), 'gitdir'));
    const born = st.birthtime;
    const t = born && born.getTime() > 0 ? born : st.mtime;
    return Number.isNaN(t.getTime()) ? null : t;
  } catch { return null; }
}

/** Hours since `createdAt`, one decimal; null when unknown. */
export function ageHours(createdAt, now = Date.now()) {
  if (!createdAt) return null;
  return Math.round(((now - createdAt.getTime()) / 3600e3) * 10) / 10;
}

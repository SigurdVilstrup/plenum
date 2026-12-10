import fs from 'node:fs';
import path from 'node:path';
import { git } from './run.mjs';
import { excludePatternFor } from './uncommittable.mjs';

function excludeFile(cwd) {
  return git(['rev-parse', '--git-path', 'info/exclude'], cwd).then((out) => path.resolve(cwd, out.trim()));
}

function safeRel(p) {
  const s = String(p || '');
  if (!s || /[\r\n\0]/.test(s) || path.isAbsolute(s) || s.split(/[\\/]/).includes('..')) throw new Error(`Invalid path: ${s}`);
  return s;
}

/**
 * Append the exclude lines for `paths` (untracked repo-relative files) to the repo's `info/exclude`.
 * Patterns are built here, never taken from the caller. Lines already present are skipped.
 * `info/exclude` lives in the common git dir, so this applies to every worktree of the repo.
 * @returns {Promise<string[]>} the lines actually added (pass to removeExcludeLines to undo)
 */
export async function appendExcludeFor(cwd, paths = []) {
  const wanted = [...new Set(paths.map(safeRel).map((p) => excludePatternFor(p)).filter(Boolean))];
  if (!wanted.length) return [];
  const file = await excludeFile(cwd);
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('info/exclude is a symlink; not writing it.');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const have = new Set(text.split(/\r?\n/).map((l) => l.trim()));
  const add = wanted.filter((l) => !have.has(l));
  if (!add.length) return [];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const sep = text && !text.endsWith('\n') ? '\n' : '';
  fs.writeFileSync(file, `${text}${sep}${add.join('\n')}\n`);
  return add;
}

/** Undo appendExcludeFor: drop exactly these lines (last occurrence each). */
export async function removeExcludeLines(cwd, lines = []) {
  const drop = new Set(lines.map(String).filter((l) => l && !/[\r\n\0]/.test(l)));
  if (!drop.size) return;
  const file = await excludeFile(cwd);
  if (!fs.existsSync(file) || fs.lstatSync(file).isSymbolicLink()) return;
  const rows = fs.readFileSync(file, 'utf8').split('\n');
  for (let i = rows.length - 1; i >= 0 && drop.size; i--) {
    if (drop.has(rows[i].trim())) { drop.delete(rows[i].trim()); rows.splice(i, 1); }
  }
  fs.writeFileSync(file, rows.join('\n'));
}

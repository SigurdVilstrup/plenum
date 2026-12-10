/**
 * Untracked files that probably shouldn't be committed, and the private `info/exclude` lines that
 * hide them. Pure (no Node imports): shared by the renderer (greyed rows) and main (writing the lines).
 */

// [match, pattern]: a glob only where the kind is never worth committing; null = the exact path.
const GENERATED = [
  [(segs) => segs.includes('__pycache__'), '__pycache__/'],
  [(segs, name) => /\.pyc$/i.test(name), '*.pyc'],
  [(segs, name) => /\.pyo$/i.test(name), '*.pyo'],
  [(segs, name) => name === '.DS_Store', '.DS_Store'],
  [(segs, name) => name === 'Thumbs.db', 'Thumbs.db'],
  [(segs, name) => /\.swp$/i.test(name), null],
  [(segs, name) => /\.log$/i.test(name), null],
];
const LOCAL_NAME = /[-.]local(\.|$)/i; // `x-local.md`, `.env.local`; not `local.ts`

/**
 * Why an untracked file probably shouldn't be committed, or null.
 * Only untracked files (`??`) are flagged: anything git already tracks was committed on purpose.
 * @returns {'generated' | 'local' | null}
 */
export function uncommittableReason(path, code) {
  if (String(code || '') !== '??') return null;
  const segs = String(path || '').split('/');
  const name = segs[segs.length - 1] || '';
  if (GENERATED.some(([hit]) => hit(segs, name))) return 'generated';
  if (LOCAL_NAME.test(name)) return 'local';
  return null;
}

/** The `info/exclude` line that hides this file (and its kind). Null when the file isn't flagged. */
export function excludePatternFor(path, code = '??') {
  const reason = uncommittableReason(path, code);
  if (!reason) return null;
  const exact = `/${String(path).replace(/[*?[\\]/g, '\\$&')}`; // escape globs so the line hides only this file
  if (reason === 'local') return exact;
  const segs = String(path).split('/');
  const name = segs[segs.length - 1] || '';
  return GENERATED.find(([hit]) => hit(segs, name))[1] ?? exact;
}

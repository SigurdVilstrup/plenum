/** `https://github.com/org/app.git` / `git@github.com:org/app.git` → `app`. */
export function repoNameFromUrl(url) {
  const tail = String(url || '').trim().replace(/[/\\]+$/, '').split(/[/:\\]/).pop() || '';
  return tail.replace(/\.git$/i, '');
}

/** Clone destination: `<parent>/<repo>`, or '' until both are known. */
export function cloneTarget(parent, url) {
  const name = repoNameFromUrl(url);
  const base = String(parent || '').trim().replace(/[/\\]+$/, '');
  return name && base ? `${base}/${name}` : '';
}

/** Folder a clone landed in, remembered as the next default parent. */
export function parentDir(dir) {
  return String(dir || '').trim().replace(/[/\\]+$/, '').replace(/[/\\][^/\\]+$/, '');
}

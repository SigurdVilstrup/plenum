import { git } from './run.mjs';
import { loadBoard, resolveRepoContext } from './board.mjs';

function assertRemoteName(name) {
  const n = String(name || '').trim();
  if (!n || n.startsWith('-') || /\s/.test(n) || n.includes('..')) throw new Error('Invalid remote name.');
  return n;
}

function scrubUrl(url) {
  const u = String(url || '').trim();
  if (!u) throw new Error('Remote URL required.');
  // Never echo credentialed URLs in thrown messages from callers — validate shape lightly.
  if (/\s/.test(u)) throw new Error('Invalid remote URL.');
  return u;
}

/** Redact userinfo in URLs before showing or logging. */
export function displayUrl(url) {
  const u = String(url || '');
  return u.replace(/:\/\/([^/@]+)@/g, '://***@');
}

export async function listRemotes(root) {
  const ctx = await resolveRepoContext(root);
  const cwd = ctx.lanes[0]?.path || root;
  const raw = await git(['remote', '-v'], cwd);
  const map = new Map();
  for (const line of raw.split(/\n/).filter(Boolean)) {
    const m = line.match(/^(\S+)\s+(\S+)\s+\((fetch|push)\)$/);
    if (!m) continue;
    const [, name, url, kind] = m;
    const row = map.get(name) || { name, fetchUrl: '', pushUrl: '' };
    if (kind === 'fetch') row.fetchUrl = url;
    else row.pushUrl = url;
    map.set(name, row);
  }
  return [...map.values()].map((r) => ({
    ...r,
    fetchUrl: displayUrl(r.fetchUrl),
    pushUrl: displayUrl(r.pushUrl),
  }));
}

export async function addRemote(root, { name, url } = {}) {
  const ctx = await resolveRepoContext(root);
  const cwd = ctx.lanes[0]?.path || root;
  await git(['remote', 'add', assertRemoteName(name), scrubUrl(url)], cwd);
  return loadBoard(root, { tier: 'full' });
}

export async function renameRemote(root, { from, to } = {}) {
  const ctx = await resolveRepoContext(root);
  const cwd = ctx.lanes[0]?.path || root;
  await git(['remote', 'rename', assertRemoteName(from), assertRemoteName(to)], cwd);
  return loadBoard(root, { tier: 'full' });
}

export async function setRemoteUrl(root, { name, url } = {}) {
  const ctx = await resolveRepoContext(root);
  const cwd = ctx.lanes[0]?.path || root;
  await git(['remote', 'set-url', assertRemoteName(name), scrubUrl(url)], cwd);
  return loadBoard(root, { tier: 'full' });
}

export async function removeRemote(root, { name, force = false } = {}) {
  const ctx = await resolveRepoContext(root);
  const cwd = ctx.lanes[0]?.path || root;
  const n = assertRemoteName(name);
  if (n === 'origin' && !force) throw new Error('Removing origin needs confirmation.');
  await git(['remote', 'remove', n], cwd);
  return loadBoard(root);
}

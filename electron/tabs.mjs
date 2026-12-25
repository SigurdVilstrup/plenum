import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import { randomUUID } from 'node:crypto';
import { detectProject } from './project.mjs';
import { findRepoAutoFavicon, listRepoImages, repoImageFileUrl } from './repo-favicon.mjs';

const ICONS = [
  'folder-simple', 'tree-structure', 'git-branch', 'git-commit',
  'sparkle', 'robot', 'shield-check', 'files', 'flask', 'database',
  'gear-six', 'command', 'stack',
];

function storePath() {
  return path.join(app.getPath('userData'), 'tabs.json');
}

function read() {
  try {
    return JSON.parse(fs.readFileSync(storePath(), 'utf8'));
  } catch {
    return { tabs: [], activeId: null };
  }
}

function write(data) {
  fs.mkdirSync(path.dirname(storePath()), { recursive: true });
  fs.writeFileSync(storePath(), JSON.stringify(data, null, 2));
}

/** Attach a displayable favicon URL (data: or file:) without persisting file URLs. */
function hydrateTab(tab) {
  // A project lists member repos whose folder is gone, so the sidebar can say so.
  const out = isProject(tab) ? { ...tab, missing: tab.repos.filter((r) => !fs.existsSync(r)) } : tab;
  if (tab.favicon && String(tab.favicon).startsWith('data:')) return out;
  if (tab.faviconRel) {
    const fileUrl = repoImageFileUrl(tabHome(tab), tab.faviconRel);
    if (fileUrl) return { ...out, favicon: fileUrl };
  }
  return out;
}

function hydrate(data) {
  const { recents: _r, ...rest } = data;
  return { ...rest, tabs: data.tabs.map(hydrateTab) };
}

const MAX_RECENTS = 10;

const isProject = (tab) => tab?.kind === 'project';
/** Folder a tab stands for: the project folder, or the repo. */
const tabHome = (tab) => (isProject(tab) ? tab.root : tab.path);

/** Move a repo or project to the front of the recents list (old tabs.json files have none). */
function touchRecent(data, tab) {
  const home = tabHome(tab);
  const list = (data.recents || []).filter((r) => r.path !== home);
  list.unshift({ path: home, title: tab.title, at: Date.now(), ...(isProject(tab) ? { kind: 'project' } : {}) });
  data.recents = list.slice(0, MAX_RECENTS);
}

/** Every repo root open in a tab, project members included. */
export function openRoots() {
  const out = new Set();
  for (const t of read().tabs) {
    out.add(t.path);
    for (const r of t.repos || []) out.add(r);
  }
  return [...out];
}

/** Folders a tab may show images from: every open repo plus each project's own folder. */
export function imageRoots() {
  return [...new Set([...openRoots(), ...read().tabs.map(tabHome)])];
}

/** Recent repos and projects that still exist on disk and are not open in a tab. */
export function listRecents({ existsSync = fs.existsSync } = {}) {
  const data = read();
  const open = new Set(data.tabs.map(tabHome));
  const home = os.homedir();
  return (data.recents || [])
    .filter((r) => !open.has(r.path) && existsSync(r.kind === 'project' ? r.path : path.join(r.path, '.git')))
    .map((r) => ({ ...r, display: home && r.path.startsWith(home + path.sep) ? `~${r.path.slice(home.length)}` : r.path }));
}

export function removeRecent(repoPath) {
  const data = read();
  data.recents = (data.recents || []).filter((r) => r.path !== repoPath);
  write(data);
  return listRecents();
}

function applyFavicon(tab, enabled, { force = false } = {}) {
  // Manual preset or custom image - leave alone. A project has no single repo to scout.
  if (tab.iconManual || isProject(tab)) return;
  if (!enabled) {
    tab.favicon = null;
    tab.faviconRel = null;
    return;
  }
  if (!force) {
    if (tab.favicon && String(tab.favicon).startsWith('data:')) return;
    if (tab.faviconRel && repoImageFileUrl(tab.path, tab.faviconRel)) return;
  }
  const hit = findRepoAutoFavicon(tab.path);
  tab.favicon = hit?.favicon || null;
  tab.faviconRel = hit?.faviconRel || null;
}

export function listTabs() {
  return hydrate(read());
}

export function openTab(repoPath, title, { favicons = true } = {}) {
  const data = read();
  const abs = path.resolve(repoPath);
  const existing = data.tabs.find((t) => t.path === abs && !isProject(t));
  if (existing) {
    data.activeId = existing.id;
    applyFavicon(existing, favicons);
    touchRecent(data, existing);
    write(data);
    return hydrate(data);
  }
  const tab = {
    id: randomUUID(),
    path: abs,
    title: title || path.basename(abs),
    icon: 'folder-simple',
    iconManual: false,
    favicon: null,
    faviconRel: null,
  };
  applyFavicon(tab, favicons);
  data.tabs.push(tab);
  data.activeId = tab.id;
  touchRecent(data, tab);
  write(data);
  return hydrate(data);
}

/**
 * Open a project folder as one tab. `repos` are its member repos (root repo first,
 * when the folder is one); the tab's `path` is the repo shown right now.
 */
export function openProject(folder, repos, title) {
  const data = read();
  const root = path.resolve(folder);
  const list = (repos || []).map((r) => path.resolve(r));
  if (!list.length) throw new Error('No repositories in this project.');
  let tab = data.tabs.find((t) => isProject(t) && t.root === root);
  if (tab) {
    tab.repos = list;
    if (!list.includes(tab.path)) tab.path = list[0];
  } else {
    tab = {
      id: randomUUID(),
      kind: 'project',
      root,
      repos: list,
      // A root repo is usually the glue; start on the first repo inside it.
      path: list.find((r) => r !== root) || list[0],
      title: title || path.basename(root),
      icon: 'stack',
      iconManual: false,
      favicon: null,
      faviconRel: null,
    };
    data.tabs.push(tab);
  }
  data.activeId = tab.id;
  touchRecent(data, tab);
  write(data);
  return hydrate(data);
}

/** Show another member repo in a project tab. */
export function selectRepo(id, repoPath) {
  const data = read();
  const tab = data.tabs.find((t) => t.id === id);
  if (!isProject(tab)) throw new Error('Tab not found.');
  const abs = path.resolve(String(repoPath || ''));
  if (!tab.repos.includes(abs)) throw new Error('Not a repository in this project.');
  tab.path = abs;
  write(data);
  return hydrate(data);
}

export function selectTab(id) {
  const data = read();
  if (!data.tabs.some((t) => t.id === id)) throw new Error('Tab not found.');
  data.activeId = id;
  write(data);
  return hydrate(data);
}

export function closeTab(id) {
  const data = read();
  const i = data.tabs.findIndex((t) => t.id === id);
  if (i < 0) return hydrate(data);
  touchRecent(data, data.tabs[i]);
  data.tabs.splice(i, 1);
  if (data.activeId === id) {
    data.activeId = data.tabs[Math.min(i, data.tabs.length - 1)]?.id ?? null;
  }
  write(data);
  return hydrate(data);
}

function setTabIcon(tab, icon) {
  if (icon === 'auto') {
    tab.iconManual = false;
    tab.favicon = null;
    tab.faviconRel = null;
    applyFavicon(tab, true, { force: true });
    return;
  }
  tab.icon = ICONS.includes(icon) ? icon : 'folder-simple';
  tab.iconManual = true;
  tab.favicon = null;
  tab.faviconRel = null;
}

/** List PNG / JPEG / SVG in the tab's checkout for the picker. */
export function listTabImages(id) {
  const data = read();
  const tab = data.tabs.find((t) => t.id === id);
  if (!tab) throw new Error('Tab not found.');
  return listRepoImages(tabHome(tab));
}

/** Set a custom image (repo-relative path) as the tab glyph. */
export function setTabImage(id, relPath) {
  const data = read();
  const tab = data.tabs.find((t) => t.id === id);
  if (!tab) throw new Error('Tab not found.');
  const fileUrl = repoImageFileUrl(tabHome(tab), relPath);
  if (!fileUrl) throw new Error('No image found (PNG, JPEG, or SVG under the repo).');
  tab.iconManual = true;
  tab.favicon = null;
  tab.faviconRel = String(relPath).replace(/\\/g, '/').replace(/^[/\\]+/, '');
  write(data);
  return hydrate(data);
}

export function renameTab(id, title, icon) {
  const data = read();
  const tab = data.tabs.find((t) => t.id === id);
  if (!tab) throw new Error('Tab not found.');
  const trimmed = String(title || '').trim();
  tab.title = trimmed || path.basename(tabHome(tab));
  if (icon != null) setTabIcon(tab, icon);
  write(data);
  return hydrate(data);
}

export function setIcon(id, icon) {
  const data = read();
  const tab = data.tabs.find((t) => t.id === id);
  if (!tab) throw new Error('Tab not found.');
  setTabIcon(tab, icon);
  write(data);
  return hydrate(data);
}

/** Re-scout favicons for tabs that still use auto icons. */
export function refreshFavicons(enabled = true) {
  const data = read();
  for (const tab of data.tabs) applyFavicon(tab, enabled);
  write(data);
  return hydrate(data);
}

export function reorderTabs(orderedIds) {
  const data = read();
  const ids = Array.isArray(orderedIds) ? orderedIds.map(String) : [];
  if (ids.length !== data.tabs.length) throw new Error('Invalid tab order.');
  const byId = new Map(data.tabs.map((t) => [t.id, t]));
  if (ids.some((id) => !byId.has(id)) || new Set(ids).size !== ids.length) {
    throw new Error('Invalid tab order.');
  }
  data.tabs = ids.map((id) => byId.get(id));
  write(data);
  return hydrate(data);
}

/** Put a tab back (undo of close) or overwrite its look (undo of rename/icon). Active tab is unchanged. */
export function restoreTab(snap, index) {
  const data = read();
  const tab = {
    id: String(snap?.id || ''),
    path: String(snap?.path || ''),
    title: String(snap?.title || '').trim() || path.basename(String(snap?.path || '')),
    icon: ICONS.includes(snap?.icon) ? snap.icon : 'folder-simple',
    iconManual: Boolean(snap?.iconManual),
    favicon: String(snap?.favicon || '').startsWith('data:') ? snap.favicon : null,
    faviconRel: snap?.faviconRel ? String(snap.faviconRel) : null,
  };
  if (snap?.kind === 'project') {
    // Member repos come from the stored tab or from the folder itself, never from the snapshot.
    const stored = data.tabs.find((t) => t.id === tab.id);
    const root = isProject(stored) ? stored.root : path.resolve(String(snap.root || ''));
    const known = isProject(stored) ? stored.repos : (detectProject(root).repos || []);
    const want = new Set((Array.isArray(snap.repos) ? snap.repos : []).map(String));
    tab.kind = 'project';
    tab.root = root;
    tab.repos = isProject(stored) ? known : known.filter((r) => want.has(r));
    if (isProject(stored)) tab.path = stored.path;
    if (!tab.repos.includes(tab.path) || (!isProject(stored) && detectProject(root).kind !== 'project')) throw new Error('Tab can’t be restored.');
    if (!snap.title) tab.title = path.basename(tab.root);
    tab.icon = ICONS.includes(snap?.icon) ? snap.icon : 'stack';
  }
  const i = data.tabs.findIndex((t) => t.id === tab.id);
  if (!tab.id || !path.isAbsolute(tab.path) || tab.path !== path.resolve(tab.path)) throw new Error('Tab can’t be restored.');
  // An existing tab keeps its path; a closed one must come back to a real checkout.
  if (i >= 0 ? data.tabs[i].path !== tab.path : !fs.existsSync(path.join(tab.path, '.git'))) throw new Error('Tab can’t be restored.');
  if (tab.faviconRel) {
    tab.faviconRel = String(tab.faviconRel).replace(/\\/g, '/').replace(/^[/\\]+/, '');
    if (!repoImageFileUrl(tabHome(tab), tab.faviconRel)) tab.faviconRel = null;
  }
  if (i >= 0) data.tabs[i] = tab;
  else if (data.tabs.some((t) => tabHome(t) === tabHome(tab) && isProject(t) === isProject(tab))) throw new Error('That repository is already open.');
  else data.tabs.splice(Math.min(Math.max(0, Number(index) || 0), data.tabs.length), 0, tab);
  write(data);
  return hydrate(data);
}

export { ICONS as TAB_ICONS };

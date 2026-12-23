import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { runHome } from './paths.mjs';

// A project is a folder whose repos ship together: the git repos one level down,
// plus the folder itself when it is a repo too (the root repo).

const SKIP = new Set(['node_modules', '.worktrees']);

function isRepo(dir) {
  return fs.existsSync(path.join(dir, '.git'));
}

/** Child repos directly inside `dir`, sorted by name. */
export function childRepos(dir) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !SKIP.has(e.name))
    .map((e) => path.join(dir, e.name))
    .filter(isRepo)
    .sort((a, b) => path.basename(a).localeCompare(path.basename(b)));
}

/** Child repos the root repo does not ignore: their files would show as untracked in the root. */
function unignored(root, children) {
  if (!children.length) return [];
  const rels = children.map((c) => path.basename(c) + '/');
  let out = '';
  try {
    out = execFileSync('git', ['check-ignore', '--', ...rels], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (e) {
    out = e.stdout || ''; // exit 1 = none ignored
  }
  const ignored = new Set(out.split('\n').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean));
  return children.filter((c) => !ignored.has(path.basename(c)));
}

/**
 * What opening `dir` should do.
 * kind: 'repo' (plain repo), 'project', 'single' (folder with one repo inside),
 *       'empty' (no repos), 'missing'.
 * A project also says whether it has a root repo, and which child repos the root
 * does not ignore yet. `parent` is set when `dir` is a repo inside a project folder.
 */
export function detectProject(dir) {
  const abs = path.resolve(String(dir || ''));
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) return { kind: 'missing', path: abs };
  const children = childRepos(abs);
  if (isRepo(abs)) {
    // Submodules are git's own way of nesting repos; leave those as one repo.
    if (!children.length || fs.existsSync(path.join(abs, '.gitmodules'))) {
      const parent = path.dirname(abs);
      const inProject = parent !== abs && (isRepo(parent)
        ? !fs.existsSync(path.join(parent, '.gitmodules'))
        : childRepos(parent).length >= 2);
      return { kind: 'repo', path: abs, parent: inProject ? parent : null };
    }
    return { kind: 'project', path: abs, root: true, repos: [abs, ...children], unignored: unignored(abs, children) };
  }
  if (children.length >= 2) return { kind: 'project', path: abs, root: false, repos: children, unignored: [] };
  if (children.length === 1) return { kind: 'single', path: abs, repos: children };
  return { kind: 'empty', path: abs, repos: [] };
}

// Projects opened on this machine, so the CLI and the app agree on which repos share
// lanes and port slots. Kept under ~/.plenum, never inside a repo.
function storeFile() {
  return path.join(runHome(), 'projects.json');
}

function readStore() {
  try { return JSON.parse(fs.readFileSync(storeFile(), 'utf8')) || {}; } catch { return {}; }
}

/** Record a project's member repos (called when it opens as a project). */
export function rememberProject(folder, repos) {
  const data = readStore();
  data[path.resolve(folder)] = repos.map((r) => path.resolve(r));
  fs.mkdirSync(path.dirname(storeFile()), { recursive: true });
  fs.writeFileSync(storeFile(), JSON.stringify(data, null, 2));
}

const real = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };

/** Repos of the opened project `repoRoot` belongs to (itself included), or [] when it stands alone. */
export function projectMembers(repoRoot) {
  const me = real(repoRoot);
  for (const repos of Object.values(readStore())) {
    if (Array.isArray(repos) && repos.some((r) => real(r) === me)) return repos;
  }
  return [];
}

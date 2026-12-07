// Builds the throwaway stack-demo repo under tmp/e2e-stack/stack-demo (with a bare origin) and adds lanes
// with Plenum's own createLane. Import through lib.mjs: it points HOME at the isolated profile first.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const REPO_ROOT = path.resolve(import.meta.dirname, '../..');
export const E2E = path.join(REPO_ROOT, 'tmp/e2e-stack');
export const REPO = path.join(E2E, 'stack-demo');
const ORIGIN = path.join(E2E, 'origin.git');
const FIXTURE = path.join(REPO_ROOT, 'fixtures/stack-demo');

export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function commitAll(cwd, msg) {
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-m', msg);
}

/** Fresh repo: services/, web/banner.txt, recipes/, and `.plenum/lane.yaml` from `recipe` ('resources' | 'legacy'). */
export function buildRepo({ recipe = 'resources' } = {}) {
  for (const p of [REPO, ORIGIN]) fs.rmSync(p, { recursive: true, force: true });
  fs.mkdirSync(REPO, { recursive: true });
  git(E2E, 'init', '-q', '--bare', '-b', 'main', ORIGIN);
  git(REPO, 'init', '-q', '-b', 'main');
  git(REPO, 'config', 'user.name', 'Stack Demo');
  git(REPO, 'config', 'user.email', 'demo@example.invalid');
  git(REPO, 'config', 'commit.gpgsign', 'false');
  fs.cpSync(path.join(FIXTURE, 'services'), path.join(REPO, 'services'), { recursive: true });
  fs.cpSync(path.join(FIXTURE, 'web'), path.join(REPO, 'web'), { recursive: true });
  fs.mkdirSync(path.join(REPO, 'recipes'));
  for (const r of ['resources', 'legacy']) fs.copyFileSync(path.join(FIXTURE, `${r}.lane.yaml`), path.join(REPO, 'recipes', `${r}.lane.yaml`));
  fs.mkdirSync(path.join(REPO, '.plenum'));
  fs.copyFileSync(path.join(FIXTURE, `${recipe}.lane.yaml`), path.join(REPO, '.plenum/lane.yaml'));
  fs.writeFileSync(path.join(REPO, '.gitignore'), '.plenum/prepared\n.plenum/applied-migrations\n.worktrees/\n');
  commitAll(REPO, 'stack demo');
  git(REPO, 'remote', 'add', 'origin', ORIGIN);
  git(REPO, 'push', '-q', '-u', 'origin', 'main');
  git(REPO, 'remote', 'set-head', 'origin', 'main');
  return REPO;
}

/** Swap `.plenum/lane.yaml` for one of the fixture recipes and commit it on the primary checkout. */
export function useRecipe(recipe) {
  fs.copyFileSync(path.join(REPO, 'recipes', `${recipe}.lane.yaml`), path.join(REPO, '.plenum/lane.yaml'));
  if (git(REPO, 'status', '--porcelain')) commitAll(REPO, `use ${recipe} recipe`);
}

/** Create lane `name` (branch feat/<name>) with createLane; optionally commit a different banner in it. */
export async function addLane(name, { banner } = {}) {
  const { createLane } = await import(pathToFileURL(path.join(REPO_ROOT, 'electron/git/ops.mjs')).href);
  await createLane(REPO, { name, branch: `feat/${name}`, onProgress: () => {} });
  const lanePath = path.join(REPO, '.worktrees', name);
  if (banner != null) {
    fs.writeFileSync(path.join(lanePath, 'web/banner.txt'), `${banner}\n`);
    commitAll(lanePath, `banner for ${name}`);
  }
  return lanePath;
}

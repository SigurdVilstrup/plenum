import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { detectProject } from './project.mjs';

function tmp() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-project-')));
}
function repo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}

test('folder with two repos is a project without a root', () => {
  const dir = tmp();
  repo(path.join(dir, 'b-site'));
  repo(path.join(dir, 'a-app'));
  fs.mkdirSync(path.join(dir, 'notes'));
  repo(path.join(dir, 'node_modules', 'x'));
  const p = detectProject(dir);
  assert.equal(p.kind, 'project');
  assert.equal(p.root, false);
  assert.deepEqual(p.repos.map((r) => path.basename(r)), ['a-app', 'b-site']);
});

test('repo with child repos is a project with a root, and flags children it does not ignore', () => {
  const dir = repo(tmp());
  repo(path.join(dir, 'app'));
  repo(path.join(dir, 'team'));
  fs.writeFileSync(path.join(dir, '.gitignore'), 'app/\n');
  const p = detectProject(dir);
  assert.equal(p.kind, 'project');
  assert.equal(p.root, true);
  assert.deepEqual(p.repos, [dir, path.join(dir, 'app'), path.join(dir, 'team')]);
  assert.deepEqual(p.unignored, [path.join(dir, 'team')]);
});

test('repo with submodules stays a plain repo', () => {
  const dir = repo(tmp());
  repo(path.join(dir, 'vendor'));
  fs.writeFileSync(path.join(dir, '.gitmodules'), '');
  assert.equal(detectProject(dir).kind, 'repo');
});

test('single, empty and missing folders', () => {
  const one = tmp();
  repo(path.join(one, 'only'));
  assert.equal(detectProject(one).kind, 'single');
  assert.equal(detectProject(tmp()).kind, 'empty');
  assert.equal(detectProject(path.join(tmp(), 'nope')).kind, 'missing');
});

test('a member repo knows its project folder', () => {
  const dir = tmp();
  const a = repo(path.join(dir, 'a'));
  repo(path.join(dir, 'b'));
  assert.equal(detectProject(a).parent, dir);
  const lone = repo(path.join(tmp(), 'lone'));
  assert.equal(detectProject(lone).parent, null);
  const rooted = repo(tmp());
  const child = repo(path.join(rooted, 'child'));
  assert.equal(detectProject(child).parent, rooted);
});

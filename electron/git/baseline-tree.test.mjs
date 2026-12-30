import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ensureBaselineTree, pruneOrphanBaselines } from './ops.mjs';
import { listWorktrees } from './board.mjs';
import { loadManifest } from '../lane/manifest.mjs';
import { baselineCwd, baselineTreeDir, resolveTargetSync } from '../lane/supervisor.mjs';
import { gitIdentity, samePath, tmpDir } from './test-tmp.mjs';

const sh = (args, cwd) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();

function fixture(setup) {
  const root = tmpDir('baseline-');
  sh(['init', '-b', 'main', root]);
  gitIdentity(root, sh);
  fs.mkdirSync(path.join(root, '.plenum'));
  fs.writeFileSync(path.join(root, '.plenum', 'lane.yaml'), ['version: 1', `setup: ${setup}`, 'env:', '  copy:', '    - .env', ''].join('\n'));
  fs.writeFileSync(path.join(root, '.gitignore'), '.env\n.plenum/prepared\nsetup.ok\n');
  fs.writeFileSync(path.join(root, 'api.txt'), 'v1\n');
  sh(['add', '.'], root);
  sh(['commit', '-m', 'base'], root);
  fs.writeFileSync(path.join(root, '.env'), 'SECRET=1\n');
  return root;
}

async function cleanup(root, dir) {
  try { sh(['worktree', 'remove', '--force', dir], root); } catch { /* not there */ }
  fs.rmSync(dir, { recursive: true, force: true });
}

const ok = 'node -e "require(\'fs\').writeFileSync(\'setup.ok\',\'1\')"';

test('baseline checkout runs committed code, stays private and off the board', async () => {
  const root = fixture(ok);
  const dir = baselineTreeDir(root);
  try {
    fs.writeFileSync(path.join(root, 'api.txt'), 'uncommitted\n');
    const manifest = await loadManifest(path.join(root, '.plenum', 'lane.yaml'));
    const { rev } = await ensureBaselineTree(root, manifest, { dir, portSlot: 3 });

    assert.equal(rev, sh(['rev-parse', 'main'], root));
    assert.equal(sh(['rev-parse', 'HEAD'], dir), rev);
    assert.equal(fs.readFileSync(path.join(dir, 'api.txt'), 'utf8'), 'v1\n');
    assert.ok(fs.existsSync(path.join(dir, 'setup.ok')));
    assert.equal(fs.readFileSync(path.join(dir, '.env'), 'utf8'), 'SECRET=1\n');
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(path.join(dir, '.env')).mode & 0o777, 0o600);
      assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
    }
    assert.ok(samePath(baselineCwd(root), dir));

    const { trees } = await listWorktrees(root);
    assert.deepEqual(trees.map((t) => t.path), [root]);
    assert.equal(resolveTargetSync(root, '1'), 'index:1', 'lane numbers skip the baseline checkout');
  } finally {
    await cleanup(root, dir);
  }
});

test('baseline checkout moves to a new commit; a failed setup is never used', async () => {
  const root = fixture(ok);
  const dir = baselineTreeDir(root);
  try {
    let manifest = await loadManifest(path.join(root, '.plenum', 'lane.yaml'));
    await ensureBaselineTree(root, manifest, { dir, portSlot: 3 });

    fs.writeFileSync(path.join(root, 'api.txt'), 'v2\n');
    sh(['commit', '-am', 'v2'], root);
    const { rev } = await ensureBaselineTree(root, manifest, { dir, portSlot: 3 });
    assert.equal(sh(['rev-parse', 'HEAD'], dir), rev);
    assert.equal(fs.readFileSync(path.join(dir, 'api.txt'), 'utf8'), 'v2\n');

    fs.writeFileSync(path.join(root, 'api.txt'), 'v3\n');
    sh(['commit', '-am', 'v3'], root);
    manifest = { ...manifest, setup: 'node -e "process.exit(1)"' };
    await assert.rejects(ensureBaselineTree(root, manifest, { dir, portSlot: 3 }), /setup failed/);
    assert.ok(samePath(baselineCwd(root), root));

    manifest = await loadManifest(path.join(root, '.plenum', 'lane.yaml'));
    await ensureBaselineTree(root, manifest, { dir, portSlot: 3 });
    assert.ok(samePath(baselineCwd(root), dir));
    assert.equal(fs.readFileSync(path.join(dir, 'api.txt'), 'utf8'), 'v3\n');
  } finally {
    await cleanup(root, dir);
  }
});

test('baseline checkout replaces a committed link instead of copying through it', async () => {
  if (process.platform === 'win32') return;
  const root = fixture(ok);
  const dir = baselineTreeDir(root);
  const outside = path.join(tmpDir('outside-'), 'target');
  fs.writeFileSync(outside, 'untouched\n');
  try {
    fs.writeFileSync(path.join(root, '.gitignore'), '.plenum/prepared\nsetup.ok\n');
    fs.renameSync(path.join(root, '.env'), path.join(root, 'env.keep'));
    fs.symlinkSync(outside, path.join(root, '.env'));
    sh(['add', '.'], root);
    sh(['commit', '-m', 'link'], root);
    fs.rmSync(path.join(root, '.env'));
    fs.renameSync(path.join(root, 'env.keep'), path.join(root, '.env'));

    const manifest = await loadManifest(path.join(root, '.plenum', 'lane.yaml'));
    await ensureBaselineTree(root, manifest, { dir, portSlot: 3 });
    assert.equal(fs.readFileSync(outside, 'utf8'), 'untouched\n');
    assert.equal(fs.lstatSync(path.join(dir, '.env')).isSymbolicLink(), false);
    assert.equal(fs.readFileSync(path.join(dir, '.env'), 'utf8'), 'SECRET=1\n');
  } finally {
    await cleanup(root, dir);
  }
});

test('env.copy refuses a committed folder link that points outside the checkout', async () => {
  if (process.platform === 'win32') return;
  const root = fixture(ok);
  const dir = baselineTreeDir(root);
  const outside = tmpDir('outside-');
  try {
    fs.writeFileSync(path.join(root, '.plenum', 'lane.yaml'), ['version: 1', `setup: ${ok}`, 'env:', '  copy:', '    - cfg/.env', ''].join('\n'));
    fs.symlinkSync(outside, path.join(root, 'cfg'));
    sh(['add', 'cfg'], root);
    sh(['commit', '-m', 'cfg link'], root);
    fs.rmSync(path.join(root, 'cfg'));
    fs.mkdirSync(path.join(root, 'cfg'));
    fs.writeFileSync(path.join(root, 'cfg', '.env'), 'SECRET=1\n');

    const manifest = await loadManifest(path.join(root, '.plenum', 'lane.yaml'));
    await assert.rejects(ensureBaselineTree(root, manifest, { dir, portSlot: 3 }), /escapes lane/);
    assert.deepEqual(fs.readdirSync(outside), []);
    assert.ok(samePath(baselineCwd(root), root));
  } finally {
    await cleanup(root, dir);
  }
});

test('checkouts whose repo is gone are pruned; live ones and half-made ones stay', async () => {
  const parent = tmpDir('baselines-');
  const live = fixture(ok);
  const gone = fixture(ok);
  try {
    sh(['worktree', 'add', '--detach', path.join(parent, 'live')], live);
    sh(['worktree', 'add', '--detach', path.join(parent, 'gone')], gone);
    fs.mkdirSync(path.join(parent, 'half'));
    // A repo on a drive that isn't mounted: its parent folder is missing too.
    fs.mkdirSync(path.join(parent, 'offline'));
    fs.writeFileSync(path.join(parent, 'offline', '.git'), 'gitdir: /Volumes/not-mounted-here/repo/.git/worktrees/x\n');
    fs.rmSync(gone, { recursive: true, force: true });
    pruneOrphanBaselines(parent);
    assert.deepEqual(fs.readdirSync(parent).sort(), ['half', 'live', 'offline']);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

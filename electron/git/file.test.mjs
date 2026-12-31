import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { loadFileDiff, loadFileHistory, loadFileBlame, loadFileShow, loadFilePreview, loadWorkingDiff, loadWorkingShow } from './file.mjs';

function git(args, cwd) {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
}

function tempRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-file-'));
  git(['init', '-b', 'main'], root);
  git(['config', 'user.email', 't@example.com'], root);
  git(['config', 'user.name', 'Tester'], root);
  git(['config', 'commit.gpgsign', 'false'], root);
  return root;
}

test('loadFileDiff: unified hunks for a line add', async () => {
  const root = tempRepo();
  try {
    fs.writeFileSync(path.join(root, 'notes.txt'), 'hello\n');
    git(['add', 'notes.txt'], root);
    git(['commit', '-m', 'init'], root);
    fs.writeFileSync(path.join(root, 'notes.txt'), 'hello\nworld\n');
    git(['add', 'notes.txt'], root);
    git(['commit', '-m', 'add world'], root);
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();

    const diff = await loadFileDiff(root, sha, 'notes.txt');
    assert.equal(diff.sha, sha);
    assert.equal(diff.path, 'notes.txt');
    assert.ok(diff.hunks.length >= 1);
    const lines = diff.hunks.flatMap((h) => h.lines);
    assert.ok(lines.some((l) => l.type === 'add' && l.text === 'world'));
    assert.ok(lines.some((l) => l.type === 'ctx' && l.text === 'hello'));
    assert.ok(diff.hunks[0].header.startsWith('@@'));
    assert.equal(lines.at(-1)?.type === 'ctx' && lines.at(-1)?.text === '', false,
      'no phantom trailing empty ctx from split(/\\n/)');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loadFileDiff: marks binary patches', async () => {
  const root = tempRepo();
  try {
    fs.writeFileSync(path.join(root, 'bin.dat'), Buffer.from([0, 1, 2, 3]));
    git(['add', 'bin.dat'], root);
    git(['commit', '-m', 'bin'], root);
    fs.writeFileSync(path.join(root, 'bin.dat'), Buffer.from([0, 1, 2, 3, 4]));
    git(['add', 'bin.dat'], root);
    git(['commit', '-m', 'bin2'], root);
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    const diff = await loadFileDiff(root, sha, 'bin.dat');
    assert.equal(diff.binary, true);
    assert.equal(diff.hunks.length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loadFileDiff: rejects path traversal', async () => {
  const root = tempRepo();
  try {
    fs.writeFileSync(path.join(root, 'notes.txt'), 'x\n');
    git(['add', 'notes.txt'], root);
    git(['commit', '-m', 'init'], root);
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    await assert.rejects(() => loadFileDiff(root, sha, '../notes.txt'), /path/i);
    await assert.rejects(() => loadFileDiff(root, sha, '/etc/passwd'), /path/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loadFileHistory: returns commits for a path', async () => {
  const root = tempRepo();
  try {
    fs.writeFileSync(path.join(root, 'notes.txt'), 'a\n');
    git(['add', 'notes.txt'], root);
    git(['commit', '-m', 'init notes'], root);
    fs.writeFileSync(path.join(root, 'notes.txt'), 'a\nb\n');
    git(['add', 'notes.txt'], root);
    git(['commit', '-m', 'add b'], root);
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    const rootSha = execFileSync('git', ['rev-parse', 'HEAD~1'], { cwd: root, encoding: 'utf8' }).trim();

    const history = await loadFileHistory(root, 'notes.txt');
    assert.equal(history.length, 2);
    assert.equal(history[0].sha, head);
    assert.equal(history[0].subject, 'add b');
    assert.equal(history[0].author, 'Tester');
    assert.ok(history[0].short);
    assert.equal(typeof history[0].at, 'number');
    assert.equal(history[1].sha, rootSha);
    assert.equal(history[1].subject, 'init notes');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loadFileBlame: groups contiguous same-sha lines into one block', async () => {
  const root = tempRepo();
  try {
    fs.writeFileSync(path.join(root, 'notes.txt'), 'one\ntwo\nthree\n');
    git(['add', 'notes.txt'], root);
    git(['commit', '-m', 'three lines'], root);
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();

    const blame = await loadFileBlame(root, sha, 'notes.txt');
    assert.equal(blame.sha, sha);
    assert.equal(blame.path, 'notes.txt');
    assert.equal(blame.blocks.length, 1);
    const [block] = blame.blocks;
    assert.equal(block.sha, sha);
    assert.ok(block.short);
    assert.equal(block.author, 'Tester');
    assert.equal(block.subject, 'three lines');
    assert.equal(block.startLine, 1);
    assert.equal(block.endLine, 3);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loadFileBlame: splits blocks across commits', async () => {
  const root = tempRepo();
  try {
    fs.writeFileSync(path.join(root, 'notes.txt'), 'one\ntwo\n');
    git(['add', 'notes.txt'], root);
    git(['commit', '-m', 'first two'], root);
    const first = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    fs.writeFileSync(path.join(root, 'notes.txt'), 'one\ntwo\nthree\n');
    git(['add', 'notes.txt'], root);
    git(['commit', '-m', 'add three'], root);
    const second = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();

    const blame = await loadFileBlame(root, second, 'notes.txt');
    assert.equal(blame.blocks.length, 2);
    assert.equal(blame.blocks[0].sha, first);
    assert.equal(blame.blocks[0].startLine, 1);
    assert.equal(blame.blocks[0].endLine, 2);
    assert.equal(blame.blocks[0].subject, 'first two');
    assert.equal(blame.blocks[1].sha, second);
    assert.equal(blame.blocks[1].startLine, 3);
    assert.equal(blame.blocks[1].endLine, 3);
    assert.equal(blame.blocks[1].subject, 'add three');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loadFileHistory/loadFileBlame: reject path traversal', async () => {
  const root = tempRepo();
  try {
    fs.writeFileSync(path.join(root, 'notes.txt'), 'x\n');
    git(['add', 'notes.txt'], root);
    git(['commit', '-m', 'init'], root);
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    await assert.rejects(() => loadFileHistory(root, '../notes.txt'), /path/i);
    await assert.rejects(() => loadFileBlame(root, sha, '/etc/passwd'), /path/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loadFileShow: returns file text at sha', async () => {
  const root = tempRepo();
  try {
    fs.writeFileSync(path.join(root, 'notes.txt'), 'alpha\nbeta\n');
    git(['add', 'notes.txt'], root);
    git(['commit', '-m', 'notes'], root);
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    const shown = await loadFileShow(root, sha, 'notes.txt');
    assert.equal(shown.sha, sha);
    assert.equal(shown.path, 'notes.txt');
    assert.equal(shown.text, 'alpha\nbeta\n');
    await assert.rejects(() => loadFileShow(root, sha, '../notes.txt'), /path/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loadWorkingDiff: modified tracked file', async () => {
  const root = tempRepo();
  try {
    fs.writeFileSync(path.join(root, 'a.txt'), 'one\n');
    git(['add', 'a.txt'], root);
    git(['commit', '-m', 'init'], root);
    fs.writeFileSync(path.join(root, 'a.txt'), 'one\ntwo\n');
    const diff = await loadWorkingDiff(root, 'a.txt');
    assert.ok(diff.hunks.length);
    assert.ok(diff.hunks.some((h) => h.lines.some((l) => l.type === 'add' && l.text === 'two')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loadWorkingShow: reads working tree text', async () => {
  const root = tempRepo();
  try {
    fs.writeFileSync(path.join(root, 'b.txt'), 'hello');
    const shown = await loadWorkingShow(root, 'b.txt');
    assert.equal(shown.text, 'hello');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loadWorkingShow: mermaid file stays text', async () => {
  const root = tempRepo();
  try {
    fs.writeFileSync(path.join(root, 'flow.mmd'), 'graph TD\n  A-->B\n');
    const shown = await loadWorkingShow(root, 'flow.mmd');
    assert.equal(shown.kind, 'mermaid');
    assert.equal(shown.text, 'graph TD\n  A-->B\n');
    assert.equal(shown.binary, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loadWorkingShow: image skips text body and size cap', async () => {
  const root = tempRepo();
  try {
    const png = Buffer.alloc(1_600_000, 1);
    png[0] = 0x89;
    fs.writeFileSync(path.join(root, 'big.png'), png);
    const shown = await loadWorkingShow(root, 'big.png');
    assert.equal(shown.kind, 'image');
    assert.equal(shown.text, '');
    assert.equal(shown.tooLarge, undefined);
    assert.equal(shown.size, png.length);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loadWorkingShow: pdf skips text body and size cap', async () => {
  const root = tempRepo();
  try {
    const pdf = Buffer.alloc(1_600_000, 0);
    pdf.write('%PDF-1.1');
    fs.writeFileSync(path.join(root, 'big.pdf'), pdf);
    const shown = await loadWorkingShow(root, 'big.pdf');
    assert.equal(shown.kind, 'pdf');
    assert.equal(shown.text, '');
    assert.equal(shown.tooLarge, undefined);
    assert.equal(shown.size, pdf.length);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loadFilePreview: commit blob is not the working tree file', async () => {
  const root = tempRepo();
  try {
    fs.writeFileSync(path.join(root, 'note.md'), '# committed\n');
    git(['add', 'note.md'], root);
    git(['commit', '-m', 'md'], root);
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    fs.writeFileSync(path.join(root, 'note.md'), '# dirty\n');
    const preview = await loadFilePreview(root, sha, 'note.md');
    assert.equal(preview.kind, 'markdown');
    assert.equal(preview.text, '# committed\n');
    const missing = await loadFilePreview(root, sha, 'gone.md');
    assert.equal(missing.missing, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loadWorkingShow: refuses a symlink that leaves the worktree', async () => {
  const root = tempRepo();
  const outside = path.join(os.tmpdir(), `plenum-preview-leak-${Date.now()}.txt`);
  try {
    fs.writeFileSync(outside, 'SECRET_OUTSIDE');
    fs.symlinkSync(outside, path.join(root, 'leak.md'));
    const shown = await loadWorkingShow(root, 'leak.md');
    assert.equal(shown.missing, true);
    assert.equal(shown.text, '');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { force: true });
  }
});

test('loadWorkingShow: LFS pointer named .png is binary', async () => {
  const root = tempRepo();
  try {
    fs.writeFileSync(path.join(root, 'ptr.png'), 'version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 12\n');
    const shown = await loadWorkingShow(root, 'ptr.png');
    assert.equal(shown.binary, true);
    assert.equal(shown.kind, 'binary');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loadWorkingDiff: untracked symlink out of the worktree is empty', async () => {
  const root = tempRepo();
  const outside = path.join(os.tmpdir(), `plenum-diff-leak-${Date.now()}.txt`);
  try {
    fs.writeFileSync(outside, 'SECRET_OUTSIDE');
    fs.symlinkSync(outside, path.join(root, 'leak.txt'));
    const diff = await loadWorkingDiff(root, 'leak.txt');
    assert.equal(diff.empty, true);
    const text = (diff.hunks || []).flatMap((h) => h.lines.map((l) => l.text)).join('\n');
    assert.equal(text.includes('SECRET_OUTSIDE'), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { force: true });
  }
});

test('loadWorkingDiff: untracked image is binary', async () => {
  const root = tempRepo();
  try {
    fs.writeFileSync(path.join(root, 'shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1]));
    const diff = await loadWorkingDiff(root, 'shot.png');
    assert.equal(diff.binary, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('loadFileDiff: merge commit shows diff against first parent', async () => {
  const root = tempRepo();
  try {
    fs.writeFileSync(path.join(root, 'base.txt'), 'base\n');
    git(['add', 'base.txt'], root);
    git(['commit', '-m', 'base'], root);

    git(['checkout', '-b', 'feat/one'], root);
    fs.writeFileSync(path.join(root, 'feat.txt'), 'hello\nworld\n');
    git(['add', 'feat.txt'], root);
    git(['commit', '-m', 'feat'], root);

    git(['checkout', 'main'], root);
    fs.writeFileSync(path.join(root, 'other.txt'), 'main\n');
    git(['add', 'other.txt'], root);
    git(['commit', '-m', 'other'], root);

    git(['merge', '--no-ff', 'feat/one', '-m', 'Merge feat/one'], root);
    const mergeSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();

    const diff = await loadFileDiff(root, mergeSha, 'feat.txt');
    assert.equal(diff.sha, mergeSha);
    assert.ok(diff.hunks.length >= 1);
    const lines = diff.hunks.flatMap((h) => h.lines);
    assert.ok(lines.some((l) => l.type === 'add' && l.text === 'world'));

    const untouchedOnMerge = await loadFileDiff(root, mergeSha, 'other.txt');
    assert.equal(untouchedOnMerge.hunks.length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

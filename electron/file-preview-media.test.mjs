import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { previewKind, mimeForPath, isMediaKind, servePreviewMedia } from './file-preview-media.mjs';

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

function git(args, cwd) {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
}

function tempRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-media-'));
  git(['init', '-b', 'main'], root);
  git(['config', 'user.email', 't@example.com'], root);
  git(['config', 'user.name', 'Tester'], root);
  git(['config', 'commit.gpgsign', 'false'], root);
  return root;
}

async function fileFetch(href) {
  const abs = decodeURIComponent(new URL(href).pathname);
  return new Response(fs.readFileSync(abs), { headers: { 'Content-Type': 'application/octet-stream' } });
}

test('previewKind and mime', () => {
  assert.equal(previewKind('README.md'), 'markdown');
  assert.equal(previewKind('x.mp4'), 'video');
  assert.equal(previewKind('a.avif'), 'image');
  assert.equal(previewKind('a.pdf'), 'pdf');
  assert.equal(previewKind('a.mmd'), 'mermaid');
  assert.equal(previewKind('a.mermaid'), 'mermaid');
  assert.equal(isMediaKind('image'), true);
  assert.equal(mimeForPath('a.png'), 'image/png');
  assert.equal(mimeForPath('a.avif'), 'image/avif');
  assert.equal(mimeForPath('a.pdf'), 'application/pdf');
  assert.equal(mimeForPath('a.css'), 'text/css');
});

test('servePreviewMedia rejects traversal and unknown types', async () => {
  const bad = await servePreviewMedia(
    { url: 'plenum-img://media/?cwd=/tmp&path=../secret.png' },
    { openRoots: [], netFetch: async () => new Response('no') },
  );
  assert.equal(bad.status, 400);
  const txt = await servePreviewMedia(
    { url: 'plenum-img://media/?cwd=/tmp&path=notes.txt' },
    { openRoots: [], netFetch: async () => new Response('no') },
  );
  assert.equal(txt.status, 415);
});

test('servePreviewMedia serves a worktree image and refuses a leaving symlink', async () => {
  const root = tempRepo();
  const outside = path.join(os.tmpdir(), `plenum-media-out-${Date.now()}.png`);
  try {
    fs.writeFileSync(path.join(root, 'ok.png'), PNG);
    fs.writeFileSync(outside, PNG);
    fs.symlinkSync(outside, path.join(root, 'leak.png'));
    const ok = await servePreviewMedia(
      { url: `plenum-img://media/?cwd=${encodeURIComponent(root)}&path=ok.png` },
      { openRoots: [root], netFetch: fileFetch },
    );
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('Content-Type'), 'image/png');
    assert.equal(ok.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.deepEqual(Buffer.from(await ok.arrayBuffer()), PNG);

    const leak = await servePreviewMedia(
      { url: `plenum-img://media/?cwd=${encodeURIComponent(root)}&path=leak.png` },
      { openRoots: [root], netFetch: fileFetch },
    );
    assert.equal(leak.status, 403);

    const missing = await servePreviewMedia(
      { url: `plenum-img://media/?cwd=${encodeURIComponent(root)}&path=gone.png` },
      { openRoots: [root], netFetch: fileFetch },
    );
    assert.equal(missing.status, 404);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { force: true });
  }
});

test('servePreviewMedia commit blob ignores a dirty worktree file', async () => {
  const root = tempRepo();
  try {
    fs.writeFileSync(path.join(root, 'mark.png'), PNG);
    git(['add', 'mark.png'], root);
    git(['commit', '-m', 'png'], root);
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    const dirty = Buffer.from('DIRTY');
    fs.writeFileSync(path.join(root, 'mark.png'), dirty);
    const res = await servePreviewMedia(
      { url: `plenum-img://media/?path=mark.png&sha=${sha}&root=${encodeURIComponent(root)}` },
      { openRoots: [root], netFetch: async () => new Response('disk') },
    );
    assert.equal(res.status, 200);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});


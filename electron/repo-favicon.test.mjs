import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  findRepoAutoFavicon,
  imageNameScore,
  isPathUnderRepos,
  isSquareDimensions,
  listRepoImages,
  readImageDimensions,
  readRepoFaviconDataUrl,
  repoImageFileUrl,
} from './repo-favicon.mjs';

function tmpRepo(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-favicon-'));
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body);
  }
  return dir;
}

function makePng(width, height, totalBytes = 64) {
  const buf = Buffer.alloc(Math.max(24, totalBytes), 0);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function makeJpeg(width, height, { marker = 0xc0, app1Bytes = 0, fakeSofInApp1 = false } = {}) {
  const parts = [Buffer.from([0xff, 0xd8])];
  if (app1Bytes > 0) {
    const segLen = app1Bytes + 2;
    const app1 = Buffer.alloc(2 + segLen, 0x11);
    app1[0] = 0xff;
    app1[1] = 0xe1;
    app1.writeUInt16BE(segLen, 2);
    if (fakeSofInApp1 && segLen >= 12) {
      app1[4] = 0xff;
      app1[5] = 0xc0;
      app1.writeUInt16BE(17, 6);
      app1[8] = 8;
      app1.writeUInt16BE(120, 9);
      app1.writeUInt16BE(600, 11); // non-square fake embedded thumbnail
    }
    parts.push(app1);
  }
  const sof = Buffer.alloc(11, 0);
  sof[0] = 0xff;
  sof[1] = marker;
  sof.writeUInt16BE(9, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  parts.push(sof, Buffer.from([0xff, 0xd9]));
  return Buffer.concat(parts);
}

function makeWebpVp8x(width, height) {
  const buf = Buffer.alloc(30, 0);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(22, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  buf.writeUInt32LE(10, 16);
  const wm = width - 1;
  const hm = height - 1;
  buf[24] = wm & 0xff;
  buf[25] = (wm >> 8) & 0xff;
  buf[26] = (wm >> 16) & 0xff;
  buf[27] = hm & 0xff;
  buf[28] = (hm >> 8) & 0xff;
  buf[29] = (hm >> 16) & 0xff;
  return buf;
}

function makeWebpVp8l(width, height) {
  const buf = Buffer.alloc(30, 0);
  buf.write('RIFF', 0, 'ascii');
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8L', 12, 'ascii');
  buf[20] = 0x2f;
  const packed = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  buf.writeUInt32LE(packed >>> 0, 21);
  return buf;
}

function makeWebpVp8(width, height) {
  const buf = Buffer.alloc(30, 0);
  buf.write('RIFF', 0, 'ascii');
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8 ', 12, 'ascii');
  buf[23] = 0x9d;
  buf[24] = 0x01;
  buf[25] = 0x2a;
  buf.writeUInt16LE(width & 0x3fff, 26);
  buf.writeUInt16LE(height & 0x3fff, 28);
  return buf;
}

function makeIco(entries, { type = 1 } = {}) {
  const buf = Buffer.alloc(6 + entries.length * 16, 0);
  buf.writeUInt16LE(0, 0);
  buf.writeUInt16LE(type, 2);
  buf.writeUInt16LE(entries.length, 4);
  entries.forEach(([w, h], idx) => {
    const off = 6 + idx * 16;
    buf[off] = w === 256 ? 0 : w;
    buf[off + 1] = h === 256 ? 0 : h;
  });
  return buf;
}

test('readRepoFaviconDataUrl returns null when nothing matches', () => {
  const dir = tmpRepo({ 'README.md': '# hi' });
  assert.equal(readRepoFaviconDataUrl(dir), null);
});

test('readRepoFaviconDataUrl prefers root favicon.ico', () => {
  const dir = tmpRepo({
    'favicon.ico': Buffer.from([0, 0, 1, 0]),
    'public/favicon.png': Buffer.from([1, 2, 3]),
  });
  const url = readRepoFaviconDataUrl(dir);
  assert.match(url, /^data:image\/x-icon;base64,/);
});

test('readRepoFaviconDataUrl finds public/favicon.svg', () => {
  const dir = tmpRepo({ 'public/favicon.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>' });
  const url = readRepoFaviconDataUrl(dir);
  assert.match(url, /^data:image\/svg\+xml;base64,/);
});

test('readRepoFaviconDataUrl skips oversized files', () => {
  const dir = tmpRepo({ 'favicon.png': Buffer.alloc(80 * 1024, 1) });
  assert.equal(readRepoFaviconDataUrl(dir), null);
});

test('readRepoFaviconDataUrl ignores symlinks that escape the repo', () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-favicon-out-'));
  const target = path.join(outside, 'secret.ico');
  fs.writeFileSync(target, Buffer.from([0, 0, 1, 0]));
  const dir = tmpRepo();
  fs.symlinkSync(target, path.join(dir, 'favicon.ico'));
  assert.equal(readRepoFaviconDataUrl(dir), null);
});

test('readRepoFaviconDataUrl skips oversized symlink targets', () => {
  const dir = tmpRepo({ 'big.png': Buffer.alloc(80 * 1024, 1) });
  fs.symlinkSync(path.join(dir, 'big.png'), path.join(dir, 'favicon.png'));
  assert.equal(readRepoFaviconDataUrl(dir), null);
});

test('imageNameScore prefers logo/icon/glyph names', () => {
  assert.ok(imageNameScore('assets/logo.png') > imageNameScore('assets/photo.png'));
  assert.ok(imageNameScore('icon.svg') > imageNameScore('shot.jpg'));
  assert.ok(imageNameScore('brand/glyph.png') > imageNameScore('docs/diagram.png'));
});

test('listRepoImages lists png/jpeg/svg, suggests logo names, no size/square filter', () => {
  const dir = tmpRepo({
    'photo.png': Buffer.alloc(100 * 1024, 2),
    'assets/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
    'wide.jpg': Buffer.alloc(8, 3),
    'docs/note.txt': 'x',
  });
  const list = listRepoImages(dir);
  const rels = list.map((x) => x.rel);
  assert.deepEqual(rels.sort(), ['assets/logo.svg', 'photo.png', 'wide.jpg'].sort());
  const logo = list.find((x) => x.rel === 'assets/logo.svg');
  assert.equal(logo.suggested, true);
  assert.ok(logo.score > list.find((x) => x.rel === 'photo.png').score);
  assert.match(logo.fileUrl, /^plenum-img:\/\//);
  assert.equal(list[0].rel, 'assets/logo.svg'); // highest score first
});

test('listRepoImages skips node_modules', () => {
  const dir = tmpRepo({
    'ok.png': Buffer.from([1]),
    'node_modules/pkg/icon.png': Buffer.from([1]),
  });
  const list = listRepoImages(dir);
  assert.deepEqual(list.map((x) => x.rel), ['ok.png']);
});

test('repoImageFileUrl rejects path escape and allows ..prefix files', () => {
  const dir = tmpRepo({
    'ok.png': Buffer.from([1]),
    '..icon.png': Buffer.from([1]),
  });
  assert.equal(repoImageFileUrl(dir, '../ok.png'), null);
  assert.match(repoImageFileUrl(dir, 'ok.png'), /^plenum-img:\/\//);
  assert.match(repoImageFileUrl(dir, '..icon.png'), /^plenum-img:\/\//);
});

test('readImageDimensions parses PNG, JPEG (including >8KB APP1 & SOF2), WebP, ICO, and SVG', () => {
  const dir = tmpRepo({
    'a.png': makePng(128, 128),
    'wide.png': makePng(400, 100),
    'b.jpg': makeJpeg(256, 256, { marker: 0xc2, app1Bytes: 12000, fakeSofInApp1: true }),
    'c.webp': makeWebpVp8x(64, 64),
    'd.webp': makeWebpVp8l(48, 48),
    'e.webp': makeWebpVp8(32, 32),
    'f.ico': makeIco([[16, 16], [256, 256]]),
    'bad.cur': makeIco([[32, 32]], { type: 2 }),
    'g.svg': '<!-- comment --><svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 24 24"><path/></svg>',
    'sprite.svg': '<svg xmlns="http://www.w3.org/2000/svg" style="display:none"><symbol id="x" viewBox="0 0 256 256"/></svg>',
    'hidden.svg': '<svg xmlns="http://www.w3.org/2000/svg" hidden viewBox="0 0 64 64"/>',
    'wordmark.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 48"/>',
    'corrupt.png': Buffer.from([1, 2, 3]),
  });

  assert.deepEqual(readImageDimensions(path.join(dir, 'a.png')), { width: 128, height: 128 });
  assert.equal(isSquareDimensions(readImageDimensions(path.join(dir, 'a.png'))), true);
  assert.equal(isSquareDimensions(readImageDimensions(path.join(dir, 'wide.png'))), false);
  assert.deepEqual(readImageDimensions(path.join(dir, 'b.jpg')), { width: 256, height: 256 });
  assert.deepEqual(readImageDimensions(path.join(dir, 'c.webp')), { width: 64, height: 64 });
  assert.deepEqual(readImageDimensions(path.join(dir, 'd.webp')), { width: 48, height: 48 });
  assert.deepEqual(readImageDimensions(path.join(dir, 'e.webp')), { width: 32, height: 32 });
  assert.deepEqual(readImageDimensions(path.join(dir, 'f.ico')), { width: 256, height: 256 });
  assert.equal(readImageDimensions(path.join(dir, 'bad.cur')), null);
  assert.deepEqual(readImageDimensions(path.join(dir, 'g.svg')), { width: 24, height: 24 });
  assert.equal(readImageDimensions(path.join(dir, 'sprite.svg')), null);
  assert.equal(readImageDimensions(path.join(dir, 'hidden.svg')), null);
  assert.equal(isSquareDimensions(readImageDimensions(path.join(dir, 'wordmark.svg'))), false);
  assert.equal(readImageDimensions(path.join(dir, 'corrupt.png')), null);
});

test('findRepoAutoFavicon falls back to 1:1 logo/glyph/icon/brand and skips wide wordmarks and sprite sheets', () => {
  const dir = tmpRepo({
    'assets/logo-wordmark.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 64"/>',
    'app/icons.svg': '<svg xmlns="http://www.w3.org/2000/svg" style="display:none"><symbol viewBox="0 0 24 24"/></svg>',
    'brand/glyph.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="24"/></svg>',
    'assets/photo.png': makePng(512, 512), // 1:1 but not named icon/logo/glyph/brand
  });

  const hit = findRepoAutoFavicon(dir);
  assert.ok(hit?.favicon);
  assert.match(hit.favicon, /^data:image\/svg\+xml;base64,/);
  const decoded = Buffer.from(hit.favicon.split(',')[1], 'base64').toString('utf8');
  assert.match(decoded, /viewBox="0 0 64 64"/);
  assert.equal(hit.faviconRel, null);
});

test('findRepoAutoFavicon uses faviconRel for >64KB square repo icons and skips >2MB files', () => {
  const dir = tmpRepo({
    'branding/logo.png': makePng(512, 512, 90 * 1024),
    'branding/huge-icon.png': makePng(2048, 2048, 3 * 1024 * 1024),
  });

  const hit = findRepoAutoFavicon(dir);
  assert.deepEqual(hit, { favicon: null, faviconRel: 'branding/logo.png' });
  assert.equal(readRepoFaviconDataUrl(dir), null);
});

test('findRepoAutoFavicon favors product logo/brand over third-party marks and docs images', () => {
  const dir = tmpRepo({
    'app/brand/github-mark.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"/>',
    'docs/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"/>',
    'branding/app-brand.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"/>',
  });

  const hit = findRepoAutoFavicon(dir);
  assert.ok(hit?.favicon);
  const decoded = Buffer.from(hit.favicon.split(',')[1], 'base64').toString('utf8');
  assert.match(decoded, /viewBox="0 0 64 64"/);
});

test('isPathUnderRepos and readSafeFile block symlinked parent directories escaping the repo', () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-favicon-out-'));
  const secretImg = path.join(outside, 'secret.png');
  fs.writeFileSync(secretImg, makePng(32, 32));
  fs.writeFileSync(path.join(outside, 'favicon.ico'), Buffer.from([0, 0, 1, 0]));
  const dir = tmpRepo({ 'inside/photo.png': makePng(32, 32) });
  fs.symlinkSync(outside, path.join(dir, 'linked-out'));
  fs.symlinkSync(outside, path.join(dir, 'public'));

  assert.equal(isPathUnderRepos(path.join(dir, 'inside/photo.png'), [dir]), true);
  assert.equal(isPathUnderRepos(path.join(dir, 'linked-out/secret.png'), [dir]), false);
  assert.equal(repoImageFileUrl(dir, 'linked-out/secret.png'), null);
  assert.equal(readRepoFaviconDataUrl(dir), null);
  assert.equal(findRepoAutoFavicon(dir), null);
});

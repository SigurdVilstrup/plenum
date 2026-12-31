import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  previewKindFromPath,
  canStylePreview,
  resolveRepoRel,
  previewMediaUrl,
  renderMarkdown,
  rewriteHtmlAssets,
  formatBytes,
  renderMediaPreview,
  renderCsv,
  parseDelimited,
  renderPdfPreview,
  renderMermaidPreview,
} from './file-preview.js';

test('previewKindFromPath: markdown html image video text', () => {
  assert.equal(previewKindFromPath('README.md'), 'markdown');
  assert.equal(previewKindFromPath('docs/index.html'), 'html');
  assert.equal(previewKindFromPath('a.PNG'), 'image');
  assert.equal(previewKindFromPath('clip.mp4'), 'video');
  assert.equal(previewKindFromPath('shot.avif'), 'image');
  assert.equal(previewKindFromPath('rows.csv'), 'csv');
  assert.equal(previewKindFromPath('rows.tsv'), 'csv');
  assert.equal(previewKindFromPath('spec.pdf'), 'pdf');
  assert.equal(previewKindFromPath('flow.mmd'), 'mermaid');
  assert.equal(previewKindFromPath('flow.mermaid'), 'mermaid');
  assert.equal(previewKindFromPath('lane.yaml'), 'text');
  assert.equal(canStylePreview('README.md'), true);
  assert.equal(canStylePreview('rows.csv'), true);
  assert.equal(canStylePreview('spec.pdf'), true);
  assert.equal(canStylePreview('flow.mmd'), true);
  assert.equal(canStylePreview('app.js'), false);
});

test('resolveRepoRel: nested file, rejects escape', () => {
  assert.equal(resolveRepoRel('docs/page.html', 'img/a.png'), 'docs/img/a.png');
  assert.equal(resolveRepoRel('docs/page.html', '../logo.png'), 'logo.png');
  assert.equal(resolveRepoRel('docs/page.html', '../../etc/passwd'), null);
  assert.equal(resolveRepoRel('a.md', 'https://example.com/x.png'), null);
});

test('renderMarkdown: escapes raw HTML and javascript links', () => {
  const html = renderMarkdown('# Hi\n\n<script>alert(1)</script>\n\n[x](javascript:alert(1))\n\n**bold**', {
    path: 'README.md',
    mediaUrl: (rel) => `media:${rel}`,
  });
  assert.match(html, /<h1>Hi<\/h1>/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /javascript:/);
  assert.match(html, /<strong>bold<\/strong>/);
});

test('renderMarkdown: relative image uses mediaUrl', () => {
  const html = renderMarkdown('![Logo](img/logo.png)', {
    path: 'docs/README.md',
    mediaUrl: (rel) => `plenum-img://media/?path=${rel}`,
  });
  assert.match(html, /docs\/img\/logo\.png/);
});

test('renderMarkdown: image query keeps a single ampersand escape', () => {
  const html = renderMarkdown('![x](img/a.png?w=1&h=2)', {
    path: 'README.md',
    mediaUrl: (rel) => `plenum-img://media/?path=${rel}`,
  });
  assert.match(html, /path=img\/a\.png/);
  assert.doesNotMatch(html, /&amp;amp;/);
});

test('renderMediaPreview: names the file', () => {
  const img = renderMediaPreview({ kind: 'image', src: 'plenum-img://media/?path=mark.png', path: 'branding/mark.png' });
  assert.match(img, /alt="mark\.png"/);
  const vid = renderMediaPreview({ kind: 'video', src: 'plenum-img://media/?path=lane.mp4', path: 'docs/lane.mp4' });
  assert.match(vid, /aria-label="lane\.mp4"/);
});

test('rewriteHtmlAssets: relative src, drops javascript', () => {
  const html = rewriteHtmlAssets('<img src="pic.png"><a href="javascript:alert(1)">x</a><link>', {
    path: 'docs/index.html',
    mediaUrl: (rel) => `media:${rel}`,
  });
  assert.match(html, /src="media:docs\/pic\.png"/);
  assert.match(html, /href=""/);
});

test('previewMediaUrl: worktree vs commit', () => {
  assert.match(previewMediaUrl({ cwd: '/repo', filePath: 'a.png' }), /cwd=/);
  assert.match(previewMediaUrl({ root: '/repo', sha: 'abc1234', filePath: 'a.png' }), /sha=abc1234/);
});

test('renderMarkdown: tables, nested lists, and task items', () => {
  const html = renderMarkdown('| Name | N |\n| --- | ---: |\n| Ada | 1 |\n\n- parent\n  - child\n\n- [x] done\n- [ ] todo\n\n<script>x</script>', {
    path: 'README.md',
    mediaUrl: (rel) => `media:${rel}`,
  });
  assert.match(html, /<table>/);
  assert.match(html, /text-align:right/);
  assert.match(html, /<td[^>]*>Ada<\/td>/);
  assert.match(html, /<ul><li>parent<ul><li>child<\/li><\/ul><\/li><\/ul>/);
  assert.match(html, /checked/);
  assert.match(html, /todo/);
  assert.match(html, /&lt;script&gt;/);
});

test('renderCsv: header row, quoted comma, tsv', () => {
  const csv = renderCsv('name,note\nAda,"hello, world"\n', 'a.csv');
  assert.match(csv, /<th>name<\/th>/);
  assert.match(csv, /hello, world/);
  const tsv = renderCsv('a\tb\n1\t2\n', 'a.tsv');
  assert.match(tsv, /<td>1<\/td>/);
  assert.deepEqual(parseDelimited('a,"b""c"\n', ','), [['a', 'b"c']]);
});

test('renderPdfPreview: iframe points at the blob URL', () => {
  const html = renderPdfPreview({ src: 'plenum-img://media/?path=spec.pdf', path: 'docs/spec.pdf' });
  assert.match(html, /file-preview-pdf/);
  assert.match(html, /title="spec\.pdf"/);
  assert.match(html, /path=spec\.pdf/);
});

test('renderMarkdown: mermaid fence is a diagram placeholder', () => {
  const html = renderMarkdown('```mermaid\ngraph TD\n  A-->B\n  A["<script>"]\n```\n\n```js\nconst x = 1\n```', {
    path: 'README.md',
    mediaUrl: (rel) => `media:${rel}`,
  });
  assert.match(html, /file-preview-mermaid/);
  assert.match(html, /graph TD/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /<pre><code>const x = 1<\/code><\/pre>/);
  assert.doesNotMatch(html, /<script>/);
});

test('renderMermaidPreview: escapes source', () => {
  const html = renderMermaidPreview('graph TD\n  A["<b>"]-->B');
  assert.match(html, /file-preview-mermaid-file/);
  assert.match(html, /&lt;b&gt;/);
});

test('formatBytes', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.match(formatBytes(2048), /KB/);
});

/** File-pane Preview: kind from path, Markdown HTML, HTML asset rewrite, media URLs. */

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function escPreview(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
}

const KIND_BY_EXT = {
  md: 'markdown', markdown: 'markdown',
  html: 'html', htm: 'html',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image',
  svg: 'image', ico: 'image', bmp: 'image', avif: 'image',
  mp4: 'video', webm: 'video', mov: 'video', m4v: 'video',
  csv: 'csv', tsv: 'csv',
  pdf: 'pdf',
  mmd: 'mermaid', mermaid: 'mermaid',
};

function extOf(filePath) {
  const base = String(filePath || '').split(/[\\/]/).pop() || '';
  const dot = base.lastIndexOf('.');
  if (dot < 0) return '';
  return base.slice(dot + 1).toLowerCase();
}

export function previewKindFromPath(filePath) {
  return KIND_BY_EXT[extOf(filePath)] || 'text';
}

export function canStylePreview(filePath) {
  const kind = previewKindFromPath(filePath);
  return kind === 'markdown' || kind === 'html' || kind === 'image' || kind === 'video'
    || kind === 'csv' || kind === 'pdf' || kind === 'mermaid';
}

export function formatBytes(n) {
  const size = Number(n) || 0;
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10 * 1024 ? 1 : 0)} KB`;
  return `${(size / (1024 * 1024)).toFixed(size < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

/** Resolve a relative asset against the previewed file. Returns null if it would leave the repo. */
export function resolveRepoRel(fromFile, rel) {
  const raw = String(rel || '').trim();
  if (!raw || raw.startsWith('#') || raw.startsWith('data:') || /^[a-z][a-z0-9+.-]*:/i.test(raw)) return null;
  const cleaned = raw.split('#')[0].split('?')[0].replace(/\\/g, '/');
  if (!cleaned || cleaned.startsWith('/')) return null;
  const dir = String(fromFile || '').replace(/\\/g, '/').split('/').slice(0, -1);
  const out = [];
  for (const part of [...dir, ...cleaned.split('/')]) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!out.length) return null;
      out.pop();
      continue;
    }
    out.push(part);
  }
  return out.join('/') || null;
}

export function previewMediaUrl({ cwd, root, sha, filePath }) {
  const q = new URLSearchParams();
  q.set('path', filePath);
  if (sha && sha !== 'WORKTREE') {
    q.set('sha', sha);
    q.set('root', root || '');
  } else {
    q.set('cwd', cwd || '');
  }
  return `plenum-img://media/?${q.toString()}`;
}

function safeHref(url) {
  const u = String(url || '').trim();
  if (!u) return null;
  if (u.startsWith('#')) return u;
  if (/^https?:\/\//i.test(u)) return u;
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return null;
  return u;
}

function unescPreview(s) {
  return String(s ?? '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function renderInline(src, ctx) {
  let s = escPreview(src);
  s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt, href) => {
    const target = unescPreview(href).trim();
    const http = /^https?:\/\//i.test(target) ? target : null;
    const rel = http ? null : resolveRepoRel(ctx.path, target);
    const srcUrl = http || (rel ? ctx.mediaUrl(rel) : '');
    if (!srcUrl) return alt;
    return `<img alt="${alt}" src="${escPreview(srcUrl)}">`;
  });
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, text, href) => {
    const safe = safeHref(unescPreview(href).trim());
    if (!safe) return text;
    const ext = /^https?:\/\//i.test(safe);
    return `<a href="${escPreview(safe)}"${ext ? ' data-preview-ext' : ''}>${text}</a>`;
  });
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  return s;
}

function listMatch(line) {
  const m = /^( *)([-*]|\d+\.)\s+(.*)$/.exec(line);
  if (!m) return null;
  return { indent: m[1].length, ordered: /^\d/.test(m[2]), text: m[3] };
}

function renderListItem(text, ctx) {
  const task = /^\[([ xX])\]\s+(.*)$/.exec(text);
  if (!task) return renderInline(text, ctx);
  const on = task[1] !== ' ';
  return `<label class="task"><input type="checkbox" disabled${on ? ' checked' : ''}> ${renderInline(task[2], ctx)}</label>`;
}

function readList(lines, start, ctx) {
  const first = listMatch(lines[start]);
  const ordered = first.ordered;
  const indent = first.indent;
  const items = [];
  let i = start;
  while (i < lines.length) {
    const m = listMatch(lines[i]);
    if (!m || m.indent < indent) break;
    if (m.indent > indent) break;
    if (m.ordered !== ordered) break;
    let html = renderListItem(m.text, ctx);
    i += 1;
    const nested = i < lines.length ? listMatch(lines[i]) : null;
    if (nested && nested.indent > indent) {
      const inner = readList(lines, i, ctx);
      html += inner.html;
      i = inner.next;
    }
    items.push(`<li>${html}</li>`);
  }
  const tag = ordered ? 'ol' : 'ul';
  return { html: `<${tag}>${items.join('')}</${tag}>`, next: i };
}

function splitTableRow(line) {
  let s = String(line || '').trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((c) => c.trim());
}

function tableAlign(cell) {
  const t = cell.trim();
  const left = t.startsWith(':');
  const right = t.endsWith(':');
  if (left && right) return 'center';
  if (right) return 'right';
  if (left) return 'left';
  return '';
}

function isTableSep(line) {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((c) => /^:?-+:?$/.test(c));
}

function isTableRow(line) {
  return String(line || '').includes('|') && !listMatch(line);
}

function renderTable(header, align, rows, ctx) {
  const th = header.map((cell, i) => {
    const a = align[i] ? ` style="text-align:${align[i]}"` : '';
    return `<th${a}>${renderInline(cell, ctx)}</th>`;
  }).join('');
  const body = rows.map((row) => {
    const tds = header.map((_, i) => {
      const a = align[i] ? ` style="text-align:${align[i]}"` : '';
      return `<td${a}>${renderInline(row[i] || '', ctx)}</td>`;
    }).join('');
    return `<tr>${tds}</tr>`;
  }).join('');
  return `<div class="file-preview-table"><table><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table></div>`;
}

/** Markdown subset → HTML. Raw HTML in the source is escaped. */
export function renderMarkdown(text, ctx) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;
  let para = [];
  const flushPara = () => {
    if (!para.length) return;
    out.push(`<p>${renderInline(para.join(' '), ctx)}</p>`);
    para = [];
  };
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith('```')) {
      flushPara();
      const lang = line.slice(3).trim().split(/\s+/)[0].toLowerCase();
      const body = [];
      i += 1;
      while (i < lines.length && !lines[i].startsWith('```')) {
        body.push(lines[i]);
        i += 1;
      }
      const src = body.join('\n');
      if (lang === 'mermaid') {
        out.push(`<div class="file-preview-mermaid"><pre class="file-preview-mermaid-src">${escPreview(src)}</pre></div>`);
      } else {
        out.push(`<pre><code>${escPreview(src)}</code></pre>`);
      }
      i += 1;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flushPara();
      const n = heading[1].length;
      out.push(`<h${n}>${renderInline(heading[2], ctx)}</h${n}>`);
      i += 1;
      continue;
    }
    if (/^---+$/.test(line.trim()) || /^\*\*\*+$/.test(line.trim())) {
      flushPara();
      out.push('<hr>');
      i += 1;
      continue;
    }
    if (/^>\s?/.test(line)) {
      flushPara();
      const quote = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quote.push(lines[i].replace(/^>\s?/, ''));
        i += 1;
      }
      out.push(`<blockquote>${renderInline(quote.join(' '), ctx)}</blockquote>`);
      continue;
    }
    if (isTableRow(line) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      flushPara();
      const header = splitTableRow(line);
      const align = splitTableRow(lines[i + 1]).map(tableAlign);
      i += 2;
      const rows = [];
      while (i < lines.length && isTableRow(lines[i]) && !isTableSep(lines[i])) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      out.push(renderTable(header, align, rows, ctx));
      continue;
    }
    if (listMatch(line)) {
      flushPara();
      const list = readList(lines, i, ctx);
      out.push(list.html);
      i = list.next;
      continue;
    }
    if (!line.trim()) {
      flushPara();
      i += 1;
      continue;
    }
    para.push(line);
    i += 1;
  }
  flushPara();
  return out.join('');
}

const CSV_ROW_CAP = 1000;

/** Parse CSV or TSV, including quoted fields and doubled quotes. */
export function parseDelimited(text, delim) {
  const src = String(text ?? '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let i = 0;
  let quoted = false;
  while (i < src.length) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        continue;
      }
      cell += c;
      i += 1;
      continue;
    }
    if (c === '"') {
      quoted = true;
      i += 1;
      continue;
    }
    if (c === delim) {
      row.push(cell);
      cell = '';
      i += 1;
      continue;
    }
    if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i += 1;
      continue;
    }
    cell += c;
    i += 1;
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

export function renderCsv(text, filePath) {
  const delim = String(filePath || '').toLowerCase().endsWith('.tsv') ? '\t' : ',';
  const rows = parseDelimited(text, delim);
  if (!rows.length) return '<div class="fx-empty">Empty file</div>';
  const header = rows[0];
  const body = rows.slice(1);
  const shown = body.slice(0, CSV_ROW_CAP);
  const th = header.map((cell) => `<th>${escPreview(cell)}</th>`).join('');
  const tr = shown.map((row) => {
    const tds = header.map((_, i) => `<td>${escPreview(row[i] || '')}</td>`).join('');
    return `<tr>${tds}</tr>`;
  }).join('');
  const more = body.length > CSV_ROW_CAP
    ? `<p class="file-preview-more">Showing first ${CSV_ROW_CAP} rows.</p>`
    : '';
  return `<div class="file-preview-csv"><div class="file-preview-table"><table><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table></div>${more}</div>`;
}

const ATTR_RE = /\b(src|href|poster)\s*=\s*(["'])([^"']*)\2/gi;

/** Point relative HTML assets at the preview media protocol. Drop javascript: URLs. */
export function rewriteHtmlAssets(html, ctx) {
  return String(html ?? '').replace(ATTR_RE, (full, attr, quote, value) => {
    const v = value.trim();
    if (!v || v.startsWith('#') || v.startsWith('data:')) return full;
    if (/^https?:\/\//i.test(v)) return full;
    if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return `${attr}=${quote}${quote}`;
    const rel = resolveRepoRel(ctx.path, v);
    if (!rel) return `${attr}=${quote}${quote}`;
    return `${attr}=${quote}${ctx.mediaUrl(rel)}${quote}`;
  });
}

export function renderFacts({ path, kind, size }) {
  const type = kind === 'image' ? 'Image' : kind === 'video' ? 'Video' : kind === 'pdf' ? 'PDF' : 'File';
  return `<dl class="file-preview-facts">
    <div><dt>Path</dt><dd>${escPreview(path)}</dd></div>
    <div><dt>Type</dt><dd>${escPreview(type)}</dd></div>
    <div><dt>Size</dt><dd>${escPreview(formatBytes(size))}</dd></div>
  </dl>`;
}

export function renderMediaPreview({ kind, src, path }) {
  const name = String(path || '').split(/[\\/]/).pop() || (kind === 'video' ? 'Video' : 'Image');
  if (kind === 'video') {
    return `<div class="file-preview-media"><video controls aria-label="${escPreview(name)}" src="${escPreview(src)}"></video></div>`;
  }
  return `<div class="file-preview-media"><img alt="${escPreview(name)}" src="${escPreview(src)}"></div>`;
}

export function renderPdfPreview({ src, path }) {
  const name = String(path || '').split(/[\\/]/).pop() || 'PDF';
  return `<iframe class="file-preview-pdf" title="${escPreview(name)}" src="${escPreview(src)}"></iframe>`;
}

export function renderMermaidPreview(text) {
  return `<div class="file-preview-mermaid file-preview-mermaid-file"><pre class="file-preview-mermaid-src">${escPreview(text)}</pre></div>`;
}

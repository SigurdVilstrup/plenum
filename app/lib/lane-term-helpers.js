/**
 * Pure color and URL helpers for the lane terminal (browser + Node test friendly).
 */

/**
 * Convert CSS Color 4 strings (notably `color(srgb r g b / a)` returned by Chromium for `color-mix`)
 * into `rgb(...)` / `rgba(...)` strings that xterm v6 parses reliably.
 */
export function normalizeCssColor(raw, ctx2d = null) {
  const s = String(raw || '').trim();
  if (!s) return s;
  const srgb = s.match(/^color\(\s*srgb\s+([0-9.eE+-]+)\s+([0-9.eE+-]+)\s+([0-9.eE+-]+)(?:\s*\/\s*([0-9.eE+-]+%?))?\s*\)$/i);
  if (srgb) {
    const ch = (v) => Math.max(0, Math.min(255, Math.round(Number(v) * 255)));
    const r = ch(srgb[1]);
    const g = ch(srgb[2]);
    const b = ch(srgb[3]);
    if (srgb[4] != null) {
      const aRaw = srgb[4];
      const a = aRaw.endsWith('%') ? Number(aRaw.slice(0, -1)) / 100 : Number(aRaw);
      const alpha = Math.max(0, Math.min(1, Number.isFinite(a) ? a : 1));
      return `rgba(${r}, ${g}, ${b}, ${Number(alpha.toFixed(3))})`;
    }
    return `rgb(${r}, ${g}, ${b})`;
  }
  if (ctx2d) {
    ctx2d.fillStyle = '#000000';
    ctx2d.fillStyle = s;
    const out = ctx2d.fillStyle;
    if (out && !/^color\(/i.test(out)) return out;
  }
  return s;
}

function countChar(str, ch) {
  let n = 0;
  for (let i = 0; i < str.length; i += 1) if (str[i] === ch) n += 1;
  return n;
}

/** Find plain-text http(s) URLs in a line, trimming unbalanced trailing punctuation. */
export function findUrlMatches(text) {
  const out = [];
  const re = /https?:\/\/[^\s<>"'`\x00-\x1f]+/g;
  let m;
  while ((m = re.exec(String(text || ''))) !== null) {
    let url = m[0];
    while (url.length > 8) {
      const last = url.at(-1);
      if ('.,:;!?\'\"'.includes(last)) {
        url = url.slice(0, -1);
      } else if (last === ')' && countChar(url, '(') < countChar(url, ')')) {
        url = url.slice(0, -1);
      } else if (last === ']' && countChar(url, '[') < countChar(url, ']')) {
        url = url.slice(0, -1);
      } else if (last === '}' && countChar(url, '{') < countChar(url, '}')) {
        url = url.slice(0, -1);
      } else {
        break;
      }
    }
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        out.push({ start: m.index, end: m.index + url.length, url });
      }
    } catch { /* not a valid URL */ }
  }
  return out;
}

export function safeOpenHttpUrl(uri, onOpenLink) {
  if (typeof onOpenLink !== 'function') return false;
  try {
    const parsed = new URL(String(uri || ''));
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      onOpenLink(parsed.href);
      return true;
    }
  } catch { /* ignore invalid or non-http(s) URI */ }
  return false;
}

/**
 * Resolve `http(s)` links across a wrapped block of terminal buffer lines, mapping UTF-16
 * offsets back to 1-based cell `{ x, y }` coordinates (handling wrapped lines & wide chars).
 * @param {Array<{ y: number, cells: Array<{ chars: string, width: number }> }>} rows
 */
export function findWrappedBufferLinks(rows) {
  if (!Array.isArray(rows) || !rows.length) return [];
  let text = '';
  const posMap = [];
  for (let rIdx = 0; rIdx < rows.length; rIdx += 1) {
    const row = rows[rIdx];
    const cells = row.cells || [];
    let limit = cells.length;
    if (rIdx === rows.length - 1) {
      while (limit > 0 && !cells[limit - 1]?.chars) limit -= 1;
    }
    for (let col = 0; col < limit; col += 1) {
      const cell = cells[col];
      const w = cell?.width ?? 1;
      if (w === 0) continue;
      const ch = cell?.chars || ' ';
      for (let k = 0; k < ch.length; k += 1) {
        posMap.push({ x: col + 1, y: row.y, width: w });
      }
      text += ch;
    }
  }
  return findUrlMatches(text).map((m) => {
    const s = posMap[m.start];
    const e = posMap[m.end - 1];
    return {
      text: m.url,
      range: {
        start: { x: s.x, y: s.y },
        end: { x: e.x + Math.max(0, e.width - 1), y: e.y },
      },
    };
  });
}

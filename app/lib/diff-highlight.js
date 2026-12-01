/** Lightweight, dependency-free syntax coloring for diff lines. Escape-then-wrap. */

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);

const EXT_LANG = {
  js: 'js', mjs: 'js', cjs: 'js', jsx: 'js',
  ts: 'js', tsx: 'js', mts: 'js', cts: 'js',
  css: 'css', scss: 'css', less: 'css',
  html: 'html', htm: 'html', svg: 'html',
  json: 'json', jsonc: 'json',
  md: 'md', markdown: 'md',
  py: 'py',
  sh: 'sh', bash: 'sh', zsh: 'sh',
  rs: 'js', go: 'js', java: 'js', kt: 'js',
  c: 'js', h: 'js', cpp: 'js', cc: 'js', hpp: 'js',
  rb: 'js', php: 'js', swift: 'js',
  yml: 'sh', yaml: 'sh', toml: 'sh',
};

export function langFromPath(filePath) {
  const base = String(filePath || '').split(/[\\/]/).pop() || '';
  const dot = base.lastIndexOf('.');
  if (dot < 0) return '';
  return EXT_LANG[base.slice(dot + 1).toLowerCase()] || '';
}

/** Escape each token, wrap typed spans. Never highlight then escape. */
export function highlightLine(raw, lang) {
  return tokenizeLine(raw, lang).map((t) => {
    const body = esc(t.text);
    return t.type === 'plain' ? body : `<span class="tok-${t.type}">${body}</span>`;
  }).join('');
}

/**
 * Tokenize one raw (unescaped) line into { type, text } spans.
 * Types: kw | str | cm | fn | num | plain
 */
export function tokenizeLine(raw, lang) {
  const text = String(raw ?? '');
  if (!lang || !text) return [{ type: 'plain', text }];
  if (lang === 'md') return tokenizeMd(text);
  if (lang === 'json') {
    return tokenizeWith(text, {
      strings: [/^"(?:\\.|[^"\\])*"/],
      keywords: [/^(?:true|false|null)/],
      number: /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/i,
    });
  }
  if (lang === 'css') {
    return tokenizeWith(text, {
      comment: [/^\/\*[\s\S]*?\*\//],
      strings: [/^'(?:\\.|[^'\\])*'/, /^"(?:\\.|[^"\\])*"/],
      keywords: [/^@[a-zA-Z-]+/, /^(?:var|url|rgb|rgba|hsl|hsla)(?=\()/],
      number: [/^\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw|s|ms)?/],
    });
  }
  if (lang === 'html') {
    return tokenizeWith(text, {
      comment: [/^<!--[\s\S]*?-->/],
      strings: [/^'(?:\\.|[^'\\])*'/, /^"(?:\\.|[^"\\])*"/],
      keywords: [/^<\/?[a-zA-Z][\w:-]*/, /^\/>/],
    });
  }
  if (lang === 'py') {
    return tokenizeWith(text, {
      comment: [/^#.*/],
      strings: [/^'''[\s\S]*?'''/, /^"""[\s\S]*?"""/, /^'(?:\\.|[^'\\])*'/, /^"(?:\\.|[^"\\])*"/],
      keywords: [/^(?:and|as|assert|async|await|break|class|continue|def|del|elif|else|except|False|finally|for|from|global|if|import|in|is|lambda|None|nonlocal|not|or|pass|raise|return|True|try|while|with|yield)\b/],
      number: [/^\d+(?:\.\d+)?(?:e[+-]?\d+)?/i],
      fn: [/^([A-Za-z_][\w]*)(?=\()/],
    });
  }
  if (lang === 'sh') {
    return tokenizeWith(text, {
      comment: [/^#.*/],
      strings: [/^'(?:\\.|[^'\\])*'/, /^"(?:\\.|[^"\\])*"/],
      keywords: [/^(?:if|then|else|elif|fi|for|while|do|done|case|esac|function|return|in)\b/],
      number: [/^\d+/],
    });
  }
  return tokenizeWith(text, {
    comment: [/^\/\/.*/, /^\/\*[\s\S]*?\*\//],
    strings: [/^'(?:\\.|[^'\\])*'/, /^"(?:\\.|[^"\\])*"/, /^`(?:\\.|[^`\\])*`/],
    keywords: [/^(?:async|await|break|case|catch|class|const|continue|debugger|default|delete|do|else|export|extends|finally|for|from|function|if|import|in|instanceof|let|new|of|return|static|super|switch|this|throw|try|typeof|var|void|while|with|yield|true|false|null|undefined)\b/],
    number: [/^\d+(?:\.\d+)?(?:e[+-]?\d+)?/i],
    fn: [/^([A-Za-z_$][\w$]*)(?=\()/],
  });
}

function tokenizeMd(text) {
  if (/^#{1,6}\s/.test(text) || /^(\s*[-*+]|\s*\d+\.)\s/.test(text)) {
    return [{ type: 'kw', text }];
  }
  if (/^>\s?/.test(text)) return [{ type: 'cm', text }];
  const out = [];
  const re = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|_[^_]+_)/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ type: 'plain', text: text.slice(last, m.index) });
    out.push({ type: m[0].startsWith('`') ? 'str' : 'kw', text: m[0] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ type: 'plain', text: text.slice(last) });
  return out.length ? out : [{ type: 'plain', text }];
}

/** rules values are arrays of RegExp anchored at ^ for the remaining slice. */
function tokenizeWith(text, rules) {
  const kinds = [
    ...(rules.comment || []).map((re) => ({ type: 'cm', re })),
    ...(rules.strings || []).map((re) => ({ type: 'str', re })),
    ...(rules.keywords || []).map((re) => ({ type: 'kw', re })),
    ...(rules.number || []).map((re) => ({ type: 'num', re })),
    ...(rules.fn || []).map((re) => ({ type: 'fn', re, capture: true })),
  ];
  const out = [];
  let i = 0;
  while (i < text.length) {
    const slice = text.slice(i);
    let hit = null;
    for (const k of kinds) {
      const m = slice.match(k.re);
      if (!m) continue;
      if (k.capture && m[1]) {
        hit = { type: k.type, text: m[1], advance: m[1].length };
      } else {
        hit = { type: k.type, text: m[0], advance: m[0].length };
      }
      break;
    }
    if (!hit) {
      let j = i + 1;
      while (j < text.length) {
        const rest = text.slice(j);
        if (kinds.some((k) => rest.match(k.re))) break;
        j += 1;
      }
      out.push({ type: 'plain', text: text.slice(i, j) });
      i = j;
      continue;
    }
    out.push({ type: hit.type, text: hit.text });
    i += hit.advance;
  }
  return out.length ? out : [{ type: 'plain', text }];
}

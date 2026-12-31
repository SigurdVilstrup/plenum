/** Render Mermaid placeholders in the file-pane Preview. Source stays if a diagram fails. */

let mermaidLoader = null;
let mermaidTheme = '';
let renderSeq = 0;

function currentTheme() {
  return document.documentElement.dataset.theme !== 'light' ? 'dark' : 'neutral';
}

function loadMermaid() {
  const theme = currentTheme();
  if (!mermaidLoader) {
    mermaidLoader = import('mermaid').then((mod) => {
      const mermaid = mod.default;
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme,
      });
      mermaidTheme = theme;
      return mermaid;
    }).catch((err) => {
      mermaidLoader = null;
      mermaidTheme = '';
      throw err;
    });
    return mermaidLoader;
  }
  if (theme !== mermaidTheme) {
    return mermaidLoader.then((mermaid) => {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme,
      });
      mermaidTheme = theme;
      return mermaid;
    });
  }
  return mermaidLoader;
}

function inertSvg(svg) {
  const doc = new DOMParser().parseFromString(String(svg || ''), 'image/svg+xml');
  const el = doc.documentElement;
  if (!el || el.namespaceURI !== 'http://www.w3.org/2000/svg' || el.localName !== 'svg') return null;
  if (doc.querySelector('parsererror, script, foreignObject')) return null;
  for (const node of [el, ...el.querySelectorAll('*')]) {
    for (const attr of node.attributes) {
      if (/^on/i.test(attr.name) || /^javascript:/i.test(attr.value.trim())) return null;
    }
  }
  return document.importNode(el, true);
}

function keepSource(node, src, failed) {
  const pre = document.createElement('pre');
  pre.className = 'file-preview-mermaid-src';
  pre.textContent = src;
  if (!failed) {
    node.replaceChildren(pre);
    return;
  }
  const note = document.createElement('p');
  note.className = 'file-preview-mermaid-fail';
  note.textContent = 'Diagram could not be drawn.';
  node.replaceChildren(note, pre);
}

export async function paintMermaid(root) {
  const nodes = [...(root?.querySelectorAll('.file-preview-mermaid') || [])];
  if (!nodes.length) return;
  let mermaid;
  try {
    mermaid = await loadMermaid();
  } catch {
    for (const node of nodes) {
      const src = node.dataset.mermaidSrc || node.querySelector('.file-preview-mermaid-src')?.textContent || '';
      if (src.trim()) keepSource(node, src, true);
    }
    return;
  }
  for (const node of nodes) {
    const src = node.dataset.mermaidSrc || node.querySelector('.file-preview-mermaid-src')?.textContent || '';
    if (!src.trim()) continue;
    node.dataset.mermaidSrc = src;
    const id = `plenum-mmd-${++renderSeq}`;
    try {
      const { svg } = await mermaid.render(id, src);
      const drawn = inertSvg(svg);
      if (!drawn) {
        keepSource(node, src, true);
        continue;
      }
      const wrap = document.createElement('div');
      wrap.className = 'file-preview-mermaid-svg';
      wrap.setAttribute('role', 'img');
      wrap.setAttribute('aria-label', 'Diagram');
      wrap.appendChild(drawn);
      node.replaceChildren(wrap);
    } catch {
      keepSource(node, src, true);
    }
  }
}

/** Re-draw diagrams already on screen after Appearance changes. */
export async function refreshMermaidTheme(root = document) {
  const nodes = [...(root?.querySelectorAll?.('.file-preview-mermaid') || [])];
  if (!nodes.length) return;
  for (const node of nodes) {
    const src = node.dataset.mermaidSrc || '';
    if (src) keepSource(node, src, false);
  }
  await paintMermaid(root);
}

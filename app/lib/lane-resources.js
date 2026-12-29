/**
 * Pure helpers for the lane resource graph and its settings form (no DOM).
 * A DraftResource is the editable shape: { name, run, stop, readyText, needs, exposes, shared, icon }.
 */

export const RESOURCE_ICONS = [
  'plugs-connected', 'database', 'hard-drives', 'browser', 'desktop', 'clock', 'cloud',
  'terminal-window', 'globe-simple', 'stack', 'package', 'queue', 'lightning', 'lock-key',
];
export const DEFAULT_RESOURCE_ICON = 'stack';

export function resourceIcon(id) {
  return RESOURCE_ICONS.includes(id) ? id : DEFAULT_RESOURCE_ICON;
}

export function resourcesToDraft(resources) {
  return Object.entries(resources || {}).map(([name, r]) => ({
    name,
    run: r.run || '',
    stop: r.stop || '',
    // One text field, split on commas when saved: a ready entry that itself contains a comma is not supported here.
    readyText: (r.ready || []).join(', '),
    needs: [...(r.needs || [])],
    exposes: [...(r.expose || [])],
    pathsText: (r.paths || []).join(', '),
    shared: r.shared === true,
    icon: r.icon || '',
  }));
}

export function draftToResources(list) {
  const out = {};
  for (const r of list || []) {
    const name = (r.name || '').trim();
    // '__proto__' would vanish as an object key; draftResourceProblems reports it as an invalid name.
    if (!name || name === '__proto__') continue;
    const ready = (r.readyText || '').split(',').map((s) => s.trim()).filter(Boolean)
      .map((s) => (/^\d+$/.test(s) ? Number(s) : s));
    const run = (r.run || '').trim();
    const stop = (r.stop || '').trim();
    const icon = (r.icon || '').trim();
    const paths = (r.pathsText || '').split(',').map((s) => s.trim()).filter(Boolean);
    out[name] = {
      run,
      ...(ready.length ? { ready } : {}),
      ...(stop ? { stop } : {}),
      ...(r.needs?.length ? { needs: [...r.needs] } : {}),
      ...(r.exposes?.length ? { expose: [...r.exposes] } : {}),
      ...(paths.length ? { paths } : {}),
      ...(r.shared ? { shared: true } : {}),
      ...(icon ? { icon } : {}),
    };
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * Row `index` was renamed from `from` to its current name: point every `needs` that named `from` at the new name.
 * Run once per finished edit (old name captured at focus), never per keystroke, so passing through another
 * row's name while typing can't merge links. Leaves needs alone when another row is still called `from`.
 */
export function renameResource(list, index, from) {
  const rows = list || [];
  const old = (from || '').trim();
  const to = (rows[index]?.name || '').trim();
  if (!old || !to || old === to || rows.some((r, j) => j !== index && (r.name || '').trim() === old)) return rows;
  return rows.map((r) => (r.needs?.includes(old)
    ? { ...r, needs: [...new Set(r.needs.map((x) => (x === old ? to : x)))] }
    : r));
}

const NAME_RE = /^[A-Za-z][A-Za-z0-9_-]*$/;

export function draftResourceProblems(list) {
  const problems = [];
  const seen = new Set();
  for (const r of list || []) {
    const name = (r.name || '').trim();
    if (!name) problems.push('Resource name is required');
    else if (!NAME_RE.test(name)) problems.push(`Resource name "${name}" is not valid (letters, digits, - and _; start with a letter)`);
    else if (seen.has(name)) problems.push(`Resource name "${name}" is used twice`);
    else {
      seen.add(name);
      if (!(r.run || '').trim()) problems.push(`Resource "${name}" needs a run command`);
      for (const raw of (r.pathsText || '').split(',').map((s) => s.trim()).filter(Boolean)) {
        const p = raw.replace(/\\/g, '/').replace(/\/\*\*$/, '').replace(/\/+$/, '');
        if (!p) problems.push(`Resource "${name}" has an empty path`);
        else if (p.startsWith('/') || /^[A-Za-z]:/.test(p)) problems.push(`Resource "${name}" path "${raw}" must be repo-relative`);
        else if (p.split('/').includes('..')) problems.push(`Resource "${name}" path "${raw}" cannot contain ..`);
        else if (/[*?[]/.test(p)) problems.push(`Resource "${name}" path "${raw}" must be a folder prefix, not a glob`);
      }
    }
  }
  return problems;
}

const W = 132;
const H = 48;
const COL_GAP = 76;
const ROW_GAP = 20;
const PAD = 12;

export function layoutResourceGraph(list) {
  const rows = (list || []).map((r) => ({ ...r, name: (r.name || '').trim() })).filter((r) => r.name);
  const first = new Map();
  rows.forEach((r, i) => { if (!first.has(r.name)) first.set(r.name, i); });
  const deps = rows.map((r) => (r.needs || []).filter((n) => first.has(n)).map((n) => first.get(n)));

  const layerOf = new Array(rows.length).fill(-1);
  const visiting = new Set();
  const layer = (i) => {
    if (layerOf[i] >= 0) return layerOf[i];
    visiting.add(i);
    let l = 0;
    for (const j of deps[i]) if (!visiting.has(j)) l = Math.max(l, layer(j) + 1);
    visiting.delete(i);
    return (layerOf[i] = l);
  };
  rows.forEach((_, i) => layer(i));

  const rowInLayer = [];
  const nodes = rows.map((r, i) => {
    const row = rowInLayer[layerOf[i]] = (rowInLayer[layerOf[i]] ?? -1) + 1;
    return {
      name: r.name, icon: resourceIcon(r.icon), layer: layerOf[i], shared: !!r.shared,
      x: PAD + layerOf[i] * (W + COL_GAP), y: PAD + row * (H + ROW_GAP), w: W, h: H,
    };
  });
  const edges = [];
  rows.forEach((r, i) => {
    for (const n of new Set(r.needs || [])) if (first.has(n) && first.get(n) !== i) edges.push({ from: n, to: r.name });
  });
  const layers = rowInLayer.length;
  const tallest = Math.max(0, ...rowInLayer.map((c) => c + 1));
  return {
    nodes, edges,
    width: PAD * 2 + layers * W + Math.max(0, layers - 1) * COL_GAP,
    height: PAD * 2 + tallest * H + Math.max(0, tallest - 1) * ROW_GAP,
  };
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function resourceGraphSvg(list) {
  const g = layoutResourceGraph(list);
  if (!g.nodes.length) return '';
  const byName = new Map();
  g.nodes.forEach((n) => { if (!byName.has(n.name)) byName.set(n.name, n); });
  const exposes = new Map();
  (list || []).forEach((r) => {
    const name = (r.name || '').trim();
    if (!exposes.has(name)) exposes.set(name, r.exposes || []);
  });

  const edges = g.edges.map(({ from, to }) => {
    const a = byName.get(from);
    const b = byName.get(to);
    const x1 = a.x + a.w;
    const y1 = a.y + a.h / 2;
    const x2 = b.x;
    const y2 = b.y + b.h / 2;
    const mid = (x1 + x2) / 2;
    return `<path class="rg-edge" d="M${x1} ${y1} C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}" fill="none"/>`;
  });
  const nodes = g.nodes.map((n) => {
    const ex = (exposes.get(n.name) || []).join(', ');
    return `<g class="rg-n rg-l${n.layer % 3}${n.shared ? ' rg-shared' : ''}">`
      + `<rect class="rg-node" x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="8"/>`
      + `<use href="#i-${n.icon}" x="${n.x + 10}" y="${n.y + (ex ? 10 : 16)}" width="16" height="16"/>`
      // One line when nothing is exposed: centre the name instead of leaving an empty second line.
      + `<text class="rg-name" x="${n.x + 34}" y="${n.y + (ex ? 22 : 28)}">${esc(n.name)}</text>`
      + (ex ? `<text class="rg-expose" x="${n.x + 34}" y="${n.y + 37}">${esc(ex)}</text>` : '')
      + '</g>';
  });
  return `<svg viewBox="0 0 ${g.width} ${g.height}" class="rg" width="${g.width}" height="${g.height}" role="img" aria-label="Resource dependencies">${edges.join('')}${nodes.join('')}</svg>`;
}

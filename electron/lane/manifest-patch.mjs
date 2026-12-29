import {
  DEFAULT_EXPOSE_HOST,
  buildManifestFromRaw,
  commentStart,
  dumpInlineArray,
  dumpManifest,
  parseYaml,
  yamlScalar,
} from './manifest.mjs';

function detectEol(text) {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function detectIndent(lines) {
  for (const raw of lines) {
    const hash = commentStart(raw);
    const code = hash >= 0 ? raw.slice(0, hash) : raw;
    if (!code.trim()) continue;
    const m = /^(\s+)\S/.exec(code);
    if (m && m[1].length >= 1 && m[1].length <= 8) return m[1].length;
  }
  return 2;
}

/**
 * Parse lines of a YAML map block into `{ leading, entries, trailing }`.
 * Each entry has `{ key, leading, inlineComment, kind, scalarText, listItems, children }`.
 */
function parseMapBlock(lines, startIdx = 0, minIndent = 0) {
  const entries = [];
  let pending = [];
  let i = startIdx;

  while (i < lines.length) {
    const raw = lines[i];
    const hash = commentStart(raw);
    const code = hash >= 0 ? raw.slice(0, hash) : raw;
    const trimmed = code.trim();

    if (!trimmed) {
      pending.push(raw);
      i += 1;
      continue;
    }

    const indent = code.search(/\S/);
    if (indent < minIndent) break;
    if (trimmed.startsWith('- ')) break;

    const colon = trimmed.indexOf(':');
    if (colon < 0) {
      pending.push(raw);
      i += 1;
      continue;
    }

    const key = trimmed.slice(0, colon).trim();
    const rest = trimmed.slice(colon + 1).trim();
    const inlineComment = hash >= 0 ? raw.slice(hash) : '';
    const leading = pending;
    pending = [];
    i += 1;

    if (rest !== '') {
      entries.push({ key, indent, leading, inlineComment, kind: 'scalar', scalarText: rest });
      continue;
    }

    // Empty value: inspect child block (indented > indent).
    const childStart = i;
    let childIndent = null;
    while (i < lines.length) {
      const chRaw = lines[i];
      const chHash = commentStart(chRaw);
      const chCode = chHash >= 0 ? chRaw.slice(0, chHash) : chRaw;
      const chTrim = chCode.trim();
      if (!chTrim) { i += 1; continue; }
      const ci = chCode.search(/\S/);
      if (ci <= indent) break;
      if (childIndent == null) childIndent = ci;
      i += 1;
    }

    // Trim trailing blank lines out of the child range back into `pending` so spacing between sections stays clean.
    let childEnd = i;
    const tailBlanks = [];
    while (childEnd > childStart && !lines[childEnd - 1].trim()) {
      tailBlanks.unshift(lines[childEnd - 1]);
      childEnd -= 1;
    }
    pending = tailBlanks;

    const subLines = lines.slice(childStart, childEnd);
    const firstCode = subLines.find((l) => {
      const h = commentStart(l);
      return (h >= 0 ? l.slice(0, h) : l).trim() !== '';
    });
    const firstTrim = firstCode ? (commentStart(firstCode) >= 0 ? firstCode.slice(0, commentStart(firstCode)) : firstCode).trim() : '';

    if (firstTrim.startsWith('- ')) {
      const items = [];
      let itemPending = [];
      for (const sl of subLines) {
        const sh = commentStart(sl);
        const sc = sh >= 0 ? sl.slice(0, sh) : sl;
        const st = sc.trim();
        if (!st) { itemPending.push(sl); continue; }
        items.push({ leading: itemPending, inlineComment: sh >= 0 ? sl.slice(sh) : '', text: st.slice(2).trim() });
        itemPending = [];
      }
      entries.push({ key, indent, leading, inlineComment, kind: 'list', listItems: items, trailing: itemPending });
    } else if (subLines.length) {
      const subBlock = parseMapBlock(subLines, 0, childIndent ?? (indent + 2));
      entries.push({ key, indent, leading, inlineComment, kind: 'map', block: subBlock });
    } else {
      entries.push({ key, indent, leading, inlineComment, kind: 'empty' });
    }
  }

  return { entries, trailing: pending };
}

function formatScalarLine(padStr, key, formattedVal, inlineComment = '') {
  const comment = inlineComment ? ` ${inlineComment}` : '';
  return `${padStr}${key}: ${formattedVal}${comment}`;
}

function formatValueLines(key, val, level, indentSize, meta = {}) {
  const padStr = ' '.repeat(indentSize * level);
  const childPad = ' '.repeat(indentSize * (level + 1));
  if (val == null) return [];
  if (Array.isArray(val)) {
    if (meta.asList) {
      if (!val.length) return [];
      const out = [`${padStr}${key}:${meta.inlineComment ? ` ${meta.inlineComment}` : ''}`];
      for (const item of val) out.push(`${childPad}- ${yamlScalar(item)}`);
      return out;
    }
    if (!val.length) return [];
    return [formatScalarLine(padStr, key, dumpInlineArray(val), meta.inlineComment)];
  }
  if (typeof val === 'object') {
    const entries = Object.entries(val).filter(([, v]) => v !== undefined);
    if (!entries.length) return [];
    const out = [`${padStr}${key}:${meta.inlineComment ? ` ${meta.inlineComment}` : ''}`];
    for (const [ck, cv] of entries) {
      out.push(...formatValueLines(ck, cv, level + 1, indentSize, meta.listKeys?.has(ck) ? { asList: true } : {}));
    }
    return out;
  }
  const formatted = typeof val === 'number' || typeof val === 'boolean' ? String(val) : yamlScalar(val);
  return [formatScalarLine(padStr, key, formatted, meta.inlineComment)];
}

function buildTargetExposeEntry(v, defaultHost) {
  if (v != null && typeof v === 'object') {
    const out = { port: Number(v.port) };
    if (v.host && v.host !== defaultHost) out.host = v.host;
    if (v.kind) out.kind = v.kind;
    if (v.scheme && v.scheme !== 'http') out.scheme = v.scheme;
    if (v.link === false && v.kind !== 'hidden') out.link = false;
    return out;
  }
  return v;
}

function buildTargetObject(m) {
  const target = { version: m.version ?? 1 };
  if (m.prereq) target.prereq = m.prereq;
  if (m.setup) target.setup = m.setup;
  if (typeof m.shared === 'string' && m.shared) {
    target.shared = m.shared;
  } else if (m.shared && typeof m.shared === 'object') {
    const sh = {};
    if (m.shared.run) sh.run = m.shared.run;
    if (Array.isArray(m.shared.ready) && m.shared.ready.length) sh.ready = m.shared.ready;
    if (m.shared.stop) sh.stop = m.shared.stop;
    if (m.shared.timeout) sh.timeout = Number(m.shared.timeout);
    const shEnv = m.shared.env && typeof m.shared.env === 'object' ? m.shared.env : {};
    if (Object.keys(shEnv).length) sh.env = shEnv;
    if (Object.keys(sh).length) target.shared = sh;
  }
  if (m.run) target.run = m.run;
  if (Array.isArray(m.ready) && m.ready.length) target.ready = m.ready;
  if (m.test) target.test = m.test;
  if (m.resources && typeof m.resources === 'object' && Object.keys(m.resources).length) {
    target.resources = {};
    for (const [name, r] of Object.entries(m.resources)) {
      const e = { run: r.run ?? '' };
      if (Array.isArray(r.ready) && r.ready.length) e.ready = r.ready;
      if (r.stop) e.stop = r.stop;
      if (Array.isArray(r.needs) && r.needs.length) e.needs = r.needs;
      if (Array.isArray(r.expose) && r.expose.length) e.expose = r.expose;
      if (Array.isArray(r.paths) && r.paths.length) e.paths = r.paths;
      if (r.shared) e.shared = true;
      if (r.icon) e.icon = r.icon;
      target.resources[name] = e;
    }
  }
  if (m.protected === 'shared') target.protected = 'shared';
  const from = m.env?.from || [];
  const copy = m.env?.copy || [];
  const set = m.env?.set && typeof m.env.set === 'object' && !Array.isArray(m.env.set) ? m.env.set : {};
  if (from.length || copy.length || Object.keys(set).length) {
    target.env = {};
    if (from.length) target.env.from = from;
    if (copy.length) target.env.copy = copy;
    if (Object.keys(set).length) target.env.set = set;
  }
  const defaultHost = m.ports?.host || DEFAULT_EXPOSE_HOST;
  const ports = { offset: m.ports?.offset ?? 100 };
  if (m.ports?.host && m.ports.host !== DEFAULT_EXPOSE_HOST) ports.host = m.ports.host;
  if (m.ports?.slots != null) ports.slots = Number(m.ports.slots);
  ports.expose = {};
  for (const [k, v] of Object.entries(m.ports?.expose || {})) {
    ports.expose[k] = buildTargetExposeEntry(v, defaultHost);
  }
  target.ports = ports;

  const services = m.services && typeof m.services === 'object' ? m.services : {};
  if (Object.keys(services).length) {
    target.services = {};
    for (const [name, svc] of Object.entries(services)) {
      const s = {};
      if (svc.mode) s.mode = svc.mode;
      if (svc.snapshot) s.snapshot = svc.snapshot;
      if (svc.teardown) s.teardown = svc.teardown;
      if (Object.keys(s).length) target.services[name] = s;
    }
  }
  const data = {};
  if (m.data?.migrations) data.migrations = m.data.migrations;
  if (m.data?.pending) data.pending = m.data.pending;
  if (m.data?.apply) data.apply = m.data.apply;
  if (m.data?.snapshot) data.snapshot = m.data.snapshot;
  if (Object.keys(data).length) target.data = data;

  return target;
}

function patchMapBlock(block, targetObj, level, indentSize, { preserveTargetOrder = false, pathPrefix = '' } = {}) {
  const out = [];
  const existingByKey = new Map(block.entries.map((e) => [e.key, e]));
  const targetKeys = Object.keys(targetObj);
  const targetSet = new Set(targetKeys);

  let orderedKeys;
  if (preserveTargetOrder) {
    orderedKeys = targetKeys;
  } else {
    // Keep existing keys in place (dropping removed ones), then insert missing keys at canonical positions.
    const existingKept = block.entries.filter((e) => targetSet.has(e.key)).map((e) => e.key);
    const existingSet = new Set(existingKept);
    orderedKeys = [...existingKept];
    for (let ti = 0; ti < targetKeys.length; ti += 1) {
      const k = targetKeys[ti];
      if (existingSet.has(k)) continue;
      // Insert after the previous target key that already exists, or at the start.
      let insertAt = 0;
      for (let prev = ti - 1; prev >= 0; prev -= 1) {
        const idx = orderedKeys.indexOf(targetKeys[prev]);
        if (idx >= 0) { insertAt = idx + 1; break; }
      }
      orderedKeys.splice(insertAt, 0, k);
      existingSet.add(k);
    }
  }

  for (const key of orderedKeys) {
    const val = targetObj[key];
    if (val === undefined) continue;
    const prev = existingByKey.get(key);
    const fullPath = pathPrefix ? `${pathPrefix}.${key}` : key;
    const isListField = fullPath === 'env.copy' || fullPath === 'env.from';
    const isExpose = fullPath === 'ports.expose';
    const padStr = ' '.repeat(indentSize * level);

    if (!prev) {
      out.push(...formatValueLines(key, val, level, indentSize, {
        asList: isListField,
        listKeys: fullPath === 'env' ? new Set(['from', 'copy']) : undefined,
      }));
      continue;
    }

    if (prev.leading?.length) out.push(...prev.leading);

    if (Array.isArray(val)) {
      if (isListField || prev.kind === 'list') {
        out.push(...formatValueLines(key, val, level, indentSize, {
          asList: true,
          inlineComment: prev.inlineComment,
        }));
      } else {
        out.push(formatScalarLine(padStr, key, dumpInlineArray(val), prev.inlineComment));
      }
      continue;
    }

    if (val != null && typeof val === 'object') {
      if (prev.kind === 'map' && prev.block) {
        out.push(`${padStr}${key}:${prev.inlineComment ? ` ${prev.inlineComment}` : ''}`);
        out.push(...patchMapBlock(prev.block, val, level + 1, indentSize, {
          preserveTargetOrder: isExpose,
          pathPrefix: fullPath,
        }));
        if (prev.block.trailing?.length) out.push(...prev.block.trailing);
      } else {
        out.push(...formatValueLines(key, val, level, indentSize, {
          inlineComment: prev.inlineComment,
          listKeys: fullPath === 'env' ? new Set(['from', 'copy']) : undefined,
        }));
      }
      continue;
    }

    // An unchanged scalar keeps its original spelling (quotes, etc.).
    if (prev.kind === 'scalar' && parseYaml(`k: ${prev.scalarText}`).k === val) {
      out.push(formatScalarLine(padStr, key, prev.scalarText, prev.inlineComment));
      continue;
    }
    const formatted = typeof val === 'number' || typeof val === 'boolean' ? String(val) : yamlScalar(val);
    out.push(formatScalarLine(padStr, key, formatted, prev.inlineComment));
  }

  if (block.trailing?.length) out.push(...block.trailing);
  return out;
}

/**
 * Patch `existingText` with normalized `nextManifest`, preserving `#` comments,
 * detected indent width, and CRLF/LF line endings. Falls back to `dumpManifest`
 * if verification against `buildManifestFromRaw` detects any structural drift.
 */
export function patchManifestYaml(existingText, nextManifest) {
  if (typeof existingText !== 'string' || !existingText.trim()) {
    return dumpManifest(nextManifest);
  }
  const eol = detectEol(existingText);
  const rawLines = existingText.replace(/\r\n/g, '\n').split('\n');
  if (rawLines.length && rawLines.at(-1) === '') rawLines.pop();
  const indentSize = detectIndent(rawLines);
  const tree = parseMapBlock(rawLines, 0, 0);
  const target = buildTargetObject(nextManifest);

  const patchedLines = patchMapBlock(tree, target, 0, indentSize);
  const candidate = `${patchedLines.join(eol)}${eol}`;

  try {
    const reparsed = buildManifestFromRaw(parseYaml(candidate));
    if (JSON.stringify(reparsed) === JSON.stringify(nextManifest)) {
      return candidate;
    }
  } catch { /* fall through to dumpManifest */ }

  return dumpManifest(nextManifest, { indent: indentSize, eol });
}

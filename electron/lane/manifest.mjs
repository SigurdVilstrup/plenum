import fs from 'node:fs/promises';
import { manifestPath } from '../paths.mjs';

/** Tiny YAML subset: maps, string/scalar lists, inline arrays, `#` comments. Enough for lane.yaml. */
export function parseYaml(text) {
  const root = {};
  const stack = [{ indent: -1, obj: root }];

  for (let raw of text.replace(/\r\n/g, '\n').split('\n')) {
    const hash = commentStart(raw);
    if (hash >= 0) raw = raw.slice(0, hash);
    if (!raw.trim()) continue;

    const indent = raw.search(/\S/);
    const trimmed = raw.trim();
    while (stack.length > 1 && indent <= stack.at(-1).indent) stack.pop();
    const frame = stack.at(-1);

    if (trimmed.startsWith('- ')) {
      const val = parseScalar(trimmed.slice(2).trim());
      if (frame.arr) {
        frame.arr.push(val);
      } else if (frame.parentObj && frame.parentKey) {
        frame.arr = [];
        frame.parentObj[frame.parentKey] = frame.arr;
        frame.arr.push(val);
      }
      continue;
    }

    const colon = trimmed.indexOf(':');
    if (colon < 0) continue;
    const key = trimmed.slice(0, colon).trim();
    const rest = trimmed.slice(colon + 1).trim();

    if (rest === '') {
      const child = {};
      frame.obj[key] = child;
      stack.push({ indent, obj: child, parentObj: frame.obj, parentKey: key });
    } else {
      frame.obj[key] = parseScalar(rest);
    }
  }

  return root;
}

export function commentStart(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "'" && !inDouble) inSingle = !inSingle;
    else if (c === '"' && !inSingle) inDouble = !inDouble;
    else if (c === '#' && !inSingle && !inDouble) return i;
  }
  return -1;
}

function splitTopLevelCommas(inner) {
  const items = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (escaped) {
      cur += c;
      escaped = false;
      continue;
    }
    if (c === '\\' && inDouble) {
      cur += c;
      escaped = true;
      continue;
    }
    if (c === "'" && !inDouble) {
      inSingle = !inSingle;
      cur += c;
      continue;
    }
    if (c === '"' && !inSingle) {
      inDouble = !inDouble;
      cur += c;
      continue;
    }
    if (c === ',' && !inSingle && !inDouble) {
      if (cur.trim() !== '') items.push(cur.trim());
      cur = '';
      continue;
    }
    cur += c;
  }
  if (cur.trim() !== '') items.push(cur.trim());
  return items;
}

function parseScalar(s) {
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null' || s === '~') return null;
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevelCommas(inner).map((item) => parseScalar(item));
  }
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try { return JSON.parse(s); } catch { return s.slice(1, -1); }
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  return s;
}

export function normalizeReadyList(raw) {
  if (raw == null || raw === '') return undefined;
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? (raw.includes(',') && !/[;&|]/.test(raw) ? splitTopLevelCommas(raw) : [raw])
      : [raw];
  const out = [];
  for (const item of arr) {
    if (item == null) continue;
    if (typeof item === 'number' && Number.isFinite(item)) {
      out.push(item);
      continue;
    }
    const s = String(item).trim();
    if (!s) continue;
    if (/^\d{1,5}$/.test(s)) out.push(Number(s));
    else out.push(s);
  }
  return out.length ? out : undefined;
}

function normalizeEnvMap(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = String(k || '').trim();
    if (!key || v == null) continue;
    out[key] = String(v);
  }
  return out;
}

/** Normalize `shared` from string or object `{ run, ready, stop, env, timeout }`. */
export function normalizeSharedField(raw) {
  if (raw == null || raw === '') return undefined;
  if (typeof raw === 'string') {
    const s = raw.trim();
    return s || undefined;
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const run = typeof raw.run === 'string' ? raw.run.trim() : '';
  const ready = normalizeReadyList(raw.ready);
  const env = normalizeEnvMap(raw.env);
  const stop = typeof raw.stop === 'string' ? raw.stop.trim() : '';
  const timeoutRaw = raw.timeout != null && raw.timeout !== '' ? Number(raw.timeout) : undefined;
  const timeout = Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : undefined;
  if (!run && !ready?.length) return undefined;
  return {
    run,
    ...(ready ? { ready } : {}),
    ...(stop ? { stop } : {}),
    ...(Object.keys(env).length ? { env } : {}),
    ...(timeout ? { timeout } : {}),
  };
}

/** Canonical runtime view of `manifest.shared`, or null when unconfigured. */
export function sharedConfig(manifest) {
  const s = manifest?.shared;
  if (!s) return null;
  if (typeof s === 'string') {
    const run = s.trim();
    return run ? { run, ready: [], env: {}, stop: '', timeoutMs: 120_000, legacyString: true } : null;
  }
  if (typeof s === 'object') {
    const run = String(s.run || '').trim();
    const ready = normalizeReadyList(s.ready) || [];
    const env = normalizeEnvMap(s.env);
    const stop = String(s.stop || '').trim();
    const timeoutMs = Number.isFinite(Number(s.timeout)) && Number(s.timeout) > 0 ? Number(s.timeout) : 120_000;
    if (!run && !ready.length) return null;
    return { run, ready, env, stop, timeoutMs, legacyString: false };
  }
  return null;
}

export const DEFAULT_EXPOSE_HOST = 'localhost';
export const EXPOSE_KINDS = ['frontend', 'backend', 'hidden'];
// Hostname only: no scheme, port, path, or leading/trailing dot or dash.
const HOST_RE = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/;

/** Valid hostname, or '' (callers treat '' as "use the default"). */
export function cleanExposeHost(raw) {
  const h = String(raw ?? '').trim().toLowerCase();
  return HOST_RE.test(h) && !h.includes('..') ? h : '';
}

function cleanExposeKind(raw) {
  const k = String(raw ?? '').trim().toLowerCase();
  return EXPOSE_KINDS.includes(k) ? k : '';
}

function cleanSlotsCount(raw) {
  if (raw == null || raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) return undefined;
  return n;
}

function normalizeExposeEntry(val, defaultHost = DEFAULT_EXPOSE_HOST) {
  if (val != null && typeof val === 'object' && !Array.isArray(val)) {
    const port = Number(val.port);
    if (!Number.isFinite(port) || port <= 0) return null;
    const rawScheme = String(val.scheme || '').trim().toLowerCase();
    const kind = cleanExposeKind(val.kind);
    // A hidden kind carries link: false itself, so it must not also rewrite the scheme.
    const scheme = rawScheme === 'https' ? 'https' : (rawScheme === 'none' || (val.link === false && kind !== 'hidden') ? 'none' : 'http');
    // kind: hidden is the same as link: false; it is written back as kind only.
    const link = val.link !== false && scheme !== 'none' && kind !== 'hidden';
    let host = cleanExposeHost(val.host);
    // Collapse host only when it matches the recipe default (or global default when recipe has none).
    if (host === defaultHost) host = '';
    // Bare number is the hidden shorthand; a visible port, even a plain one, keeps its object form.
    if (kind === 'hidden' && scheme === 'http' && !host) return port;
    return { port, scheme, link, ...(host ? { host } : {}), ...(kind ? { kind } : {}) };
  }
  const port = Number(val);
  if (!Number.isFinite(port) || port <= 0) return null;
  return port;
}

function normalizeExposeMap(raw, defaultHost = DEFAULT_EXPOSE_HOST) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    const key = String(k || '').trim();
    if (!key) continue;
    const norm = normalizeExposeEntry(v, defaultHost);
    if (norm != null) out[key] = norm;
  }
  return out;
}

/** Build normalized manifest object from a raw parsed YAML map. */
export function buildManifestFromRaw(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('unsupported lane manifest version: undefined');
  }
  if (raw.version !== 1) {
    throw new Error(`unsupported lane manifest version: ${raw.version}`);
  }
  const hostRaw = cleanExposeHost(raw.ports?.host ?? raw.urls?.host);
  const defaultHost = hostRaw || DEFAULT_EXPOSE_HOST;
  const slots = cleanSlotsCount(raw.ports?.slots);
  const ports = {
    offset: Number(raw.ports?.offset ?? 0),
    ...(hostRaw && hostRaw !== DEFAULT_EXPOSE_HOST ? { host: hostRaw } : {}),
    ...(slots != null ? { slots } : {}),
    expose: normalizeExposeMap(raw.ports?.expose, defaultHost),
  };

  return {
    version: 1,
    ...(raw.prereq ? { prereq: String(raw.prereq) } : {}),
    setup: raw.setup ?? undefined,
    shared: normalizeSharedField(raw.shared),
    run: raw.run ?? undefined,
    ready: normalizeReadyList(raw.ready),
    test: raw.test ?? undefined,
    env: {
      copy: Array.isArray(raw.env?.copy) ? raw.env.copy : [],
      set: raw.env?.set && typeof raw.env.set === 'object' && !Array.isArray(raw.env.set) ? raw.env.set : {},
    },
    ports,
    services: normalizeServices(raw.services),
    data: {
      migrations: raw.data?.migrations ?? undefined,
      pending: raw.data?.pending ?? undefined,
      apply: raw.data?.apply ?? undefined,
      snapshot: raw.data?.snapshot ?? undefined,
    },
  };
}

/**
 * Load a lane manifest. Missing file → null. Unknown version → throws.
 * @param {string} filePath
 */
export async function loadManifest(filePath) {
  let text;
  try {
    text = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }

  return buildManifestFromRaw(parseYaml(text));
}

function normalizeServices(services) {
  if (!services || typeof services !== 'object') return {};
  const out = {};
  for (const [name, svc] of Object.entries(services)) {
    if (!svc || typeof svc !== 'object') continue;
    out[name] = {
      mode: svc.mode,
      snapshot: svc.snapshot ?? undefined,
      teardown: svc.teardown ?? undefined,
    };
  }
  return out;
}

/** Recipe-level default host for exposed ports (`ports.host` or `'localhost'`). */
export function recipeHost(manifest) {
  return cleanExposeHost(manifest?.ports?.host) || DEFAULT_EXPOSE_HOST;
}

/** `{ name: { port, scheme, link, host, kind } }` for each `ports.expose` entry at `laneIndex`. */
export function resolvePortSpecs(manifest, laneIndex) {
  const offset = manifest?.ports?.offset ?? 0;
  const expose = manifest?.ports?.expose ?? {};
  const defaultHost = recipeHost(manifest);
  const slot = Number(laneIndex) || 0;
  const out = {};
  for (const [name, entry] of Object.entries(expose)) {
    if (entry != null && typeof entry === 'object') {
      const base = Number(entry.port);
      const scheme = entry.scheme === 'https' ? 'https' : (entry.scheme === 'none' || entry.link === false ? 'none' : 'http');
      const kind = cleanExposeKind(entry.kind);
      const link = entry.link !== false && scheme !== 'none' && kind !== 'hidden';
      out[name] = { port: base + offset * slot, scheme, link, host: cleanExposeHost(entry.host) || defaultHost, kind };
    } else {
      // A bare number is hidden: allocated and available as {port.*}, but not listed as a link.
      out[name] = { port: Number(entry) + offset * slot, scheme: 'http', link: false, host: defaultHost, kind: 'hidden' };
    }
  }
  return out;
}

/** `{ name: base + offset * laneIndex }` for each ports.expose entry. */
export function resolvePorts(manifest, laneIndex) {
  const specs = resolvePortSpecs(manifest, laneIndex);
  const out = {};
  for (const [name, spec] of Object.entries(specs)) {
    out[name] = spec.port;
  }
  return out;
}

/** `{ name: "${scheme}://${host}:${port}" }` for browsable `ports.expose` entries only, in file order. */
export function resolveUrls(manifest, laneIndex) {
  const specs = resolvePortSpecs(manifest, laneIndex);
  const out = {};
  for (const [name, spec] of Object.entries(specs)) {
    if (!spec.link || spec.scheme === 'none') continue;
    out[name] = `${spec.scheme}://${spec.host}:${spec.port}`;
  }
  return out;
}

/** `{ name: "${scheme}://${host}:${port}" }` for all non-`none` `ports.expose` entries (for env/templates). */
export function resolveAllUrls(manifest, laneIndex) {
  const specs = resolvePortSpecs(manifest, laneIndex);
  const out = {};
  for (const [name, spec] of Object.entries(specs)) {
    if (spec.scheme === 'none') continue;
    out[name] = `${spec.scheme}://${spec.host}:${spec.port}`;
  }
  return out;
}

/** `{ name: 'frontend' | 'backend' }` for browsable entries that set a kind. */
export function resolveUrlKinds(manifest, laneIndex) {
  const out = {};
  for (const [name, spec] of Object.entries(resolvePortSpecs(manifest, laneIndex))) {
    if (spec.link && (spec.kind === 'frontend' || spec.kind === 'backend')) out[name] = spec.kind;
  }
  return out;
}

/** Convert a `ports.expose` key into an uppercase env var suffix (`web-app` → `WEB_APP`). */
export function exposeEnvSuffix(name) {
  return String(name || '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

/** True when `key` is a per-lane Plenum variable injected by `buildLaneEnv`. */
export function isLaneEnvKey(key) {
  return key === 'PLENUM_LANE'
    || key === 'PLENUM_OFFSET'
    || key === 'PLENUM_SLOTS'
    || key.startsWith('PLENUM_PORT_')
    || key.startsWith('PLENUM_URL_');
}

/**
 * Build template context and full lane environment (`PLENUM_LANE`, `PLENUM_OFFSET`,
 * `PLENUM_SLOTS`, `PLENUM_PORT_<NAME>`, `PLENUM_URL_<NAME>`, plus `manifest.env.set`).
 * Strips inherited lane `PLENUM_*` vars so spawning from inside another lane stays clean.
 */
export function buildLaneEnv(manifest, portSlot, baseEnv = process.env) {
  const safeManifest = manifest ?? { ports: { offset: 0, expose: {} } };
  const slot = Number(portSlot) || 0;
  const ports = resolvePorts(safeManifest, slot);
  const urls = resolveAllUrls(safeManifest, slot);
  const offset = (safeManifest.ports?.offset ?? 0) * slot;
  const ctx = {
    offset,
    lane: slot,
    slot,
    port: ports,
    ports,
    url: urls,
    urls,
    manifest: safeManifest,
  };
  const env = { ...baseEnv };
  for (const k of Object.keys(env)) {
    if (isLaneEnvKey(k)) delete env[k];
  }
  env.PLENUM_LANE = String(slot);
  env.PLENUM_OFFSET = String(offset);
  if (safeManifest.ports?.slots != null) {
    env.PLENUM_SLOTS = String(safeManifest.ports.slots);
  }
  for (const [name, port] of Object.entries(ports)) {
    const suffix = exposeEnvSuffix(name);
    if (!suffix) continue;
    env[`PLENUM_PORT_${suffix}`] = String(port);
    if (urls[name]) env[`PLENUM_URL_${suffix}`] = urls[name];
  }
  for (const [k, v] of Object.entries(safeManifest.env?.set ?? {})) {
    env[k] = renderTemplate(String(v), ctx);
  }
  return { env, ctx, ports, offset };
}

/**
 * Replace `{offset}`, `{lane}`, `{slot}`, `{port.<name>}`, `{ports.<name>}`,
 * `{url.<name>}`, `{urls.<name>}`, `{ports.<name>.all}`, and `{urls.<name>.all}`.
 */
export function renderTemplate(str, ctx = {}) {
  if (typeof str !== 'string') return str;
  const allSlotCount = Math.max(1, Math.min(100, Number(ctx.manifest?.ports?.slots) || 10));
  const resolveAllPorts = (name) => {
    if (!ctx.manifest) {
      const p = ctx.port?.[name] ?? ctx.ports?.[name];
      return p != null ? String(p) : '';
    }
    const vals = [];
    for (let s = 0; s < allSlotCount; s += 1) {
      const p = resolvePorts(ctx.manifest, s)[name];
      if (p != null) vals.push(String(p));
    }
    return vals.join(',');
  };
  const resolveAllUrlsList = (name) => {
    if (!ctx.manifest) {
      const u = ctx.url?.[name] ?? ctx.urls?.[name];
      return u != null ? String(u) : '';
    }
    const vals = [];
    for (let s = 0; s < allSlotCount; s += 1) {
      const u = resolveAllUrls(ctx.manifest, s)[name];
      if (u != null) vals.push(u);
    }
    return vals.join(',');
  };
  return str
    .replaceAll('{offset}', String(ctx.offset ?? ''))
    .replaceAll('{lane}', String(ctx.lane ?? ''))
    .replaceAll('{slot}', String(ctx.slot ?? ctx.lane ?? ''))
    .replace(/\{ports\.([^.}]+)\.all\}/g, (_, name) => resolveAllPorts(name))
    .replace(/\{urls\.([^.}]+)\.all\}/g, (_, name) => resolveAllUrlsList(name))
    .replace(/\{url\.([^}]+)\}/g, (_, name) => String(ctx.url?.[name] ?? ctx.urls?.[name] ?? ''))
    .replace(/\{urls\.([^}]+)\}/g, (_, name) => String(ctx.urls?.[name] ?? ctx.url?.[name] ?? ''))
    .replace(/\{port\.([^}]+)\}/g, (_, name) => String(ctx.port?.[name] ?? ctx.ports?.[name] ?? ''))
    .replace(/\{ports\.([^}]+)\}/g, (_, name) => String(ctx.ports?.[name] ?? ctx.port?.[name] ?? ''));
}

export function dumpInlineArray(arr) {
  return `[${arr.map((v) => (typeof v === 'number' ? String(v) : yamlScalar(v))).join(', ')}]`;
}

/**
 * Serialize a normalized (or doctor-proposed) manifest to the tiny YAML subset.
 * Omits empty services / data so doctor proposedYaml stays stable.
 * @param {object} m
 * @param {{ indent?: number, eol?: string }} [opts]
 * @returns {string}
 */
export function dumpManifest(m, { indent = 2, eol = '\n' } = {}) {
  const pad = (level) => ' '.repeat(indent * level);
  const lines = [`version: ${m.version ?? 1}`];
  if (m.prereq) lines.push(`prereq: ${yamlScalar(m.prereq)}`);
  if (m.setup) lines.push(`setup: ${yamlScalar(m.setup)}`);
  if (typeof m.shared === 'string' && m.shared) {
    lines.push(`shared: ${yamlScalar(m.shared)}`);
  } else if (m.shared && typeof m.shared === 'object') {
    lines.push('shared:');
    if (m.shared.run) lines.push(`${pad(1)}run: ${yamlScalar(m.shared.run)}`);
    if (Array.isArray(m.shared.ready) && m.shared.ready.length) {
      lines.push(`${pad(1)}ready: ${dumpInlineArray(m.shared.ready)}`);
    }
    if (m.shared.stop) lines.push(`${pad(1)}stop: ${yamlScalar(m.shared.stop)}`);
    if (m.shared.timeout) lines.push(`${pad(1)}timeout: ${Number(m.shared.timeout)}`);
    const shEnv = m.shared.env && typeof m.shared.env === 'object' ? m.shared.env : {};
    if (Object.keys(shEnv).length) {
      lines.push(`${pad(1)}env:`);
      for (const [k, v] of Object.entries(shEnv)) {
        lines.push(`${pad(2)}${k}: ${yamlScalar(v)}`);
      }
    }
  }
  if (m.run) lines.push(`run: ${yamlScalar(m.run)}`);
  if (Array.isArray(m.ready) && m.ready.length) {
    lines.push(`ready: ${dumpInlineArray(m.ready)}`);
  }
  if (m.test) lines.push(`test: ${yamlScalar(m.test)}`);
  const copy = m.env?.copy || [];
  const set = m.env?.set && typeof m.env.set === 'object' && !Array.isArray(m.env.set) ? m.env.set : {};
  if (copy.length || Object.keys(set).length) lines.push('env:');
  if (copy.length) {
    lines.push(`${pad(1)}copy:`);
    for (const p of copy) lines.push(`${pad(2)}- ${yamlScalar(p)}`);
  }
  if (Object.keys(set).length) {
    lines.push(`${pad(1)}set:`);
    for (const [k, v] of Object.entries(set)) {
      lines.push(`${pad(2)}${k}: ${yamlScalar(v)}`);
    }
  }
  lines.push('ports:');
  lines.push(`${pad(1)}offset: ${m.ports?.offset ?? 100}`);
  if (m.ports?.host && m.ports.host !== DEFAULT_EXPOSE_HOST) {
    lines.push(`${pad(1)}host: ${yamlScalar(m.ports.host)}`);
  }
  if (m.ports?.slots != null) {
    lines.push(`${pad(1)}slots: ${Number(m.ports.slots)}`);
  }
  lines.push(`${pad(1)}expose:`);
  for (const [k, v] of Object.entries(m.ports?.expose || {})) {
    if (v != null && typeof v === 'object') {
      lines.push(`${pad(2)}${k}:`);
      lines.push(`${pad(3)}port: ${Number(v.port)}`);
      if (v.host && v.host !== (m.ports?.host || DEFAULT_EXPOSE_HOST)) lines.push(`${pad(3)}host: ${yamlScalar(v.host)}`);
      if (v.kind) lines.push(`${pad(3)}kind: ${v.kind}`);
      if (v.scheme && v.scheme !== 'http') lines.push(`${pad(3)}scheme: ${yamlScalar(v.scheme)}`);
      if (v.link === false && v.kind !== 'hidden') lines.push(`${pad(3)}link: false`);
    } else {
      lines.push(`${pad(2)}${k}: ${v}`);
    }
  }
  const services = m.services && typeof m.services === 'object' ? m.services : {};
  const svcNames = Object.keys(services);
  if (svcNames.length) {
    lines.push('services:');
    for (const name of svcNames) {
      const svc = services[name] || {};
      lines.push(`${pad(1)}${name}:`);
      if (svc.mode) lines.push(`${pad(2)}mode: ${yamlScalar(svc.mode)}`);
      if (svc.snapshot) lines.push(`${pad(2)}snapshot: ${yamlScalar(svc.snapshot)}`);
      if (svc.teardown) lines.push(`${pad(2)}teardown: ${yamlScalar(svc.teardown)}`);
    }
  }
  const migrations = m.data?.migrations;
  const pending = m.data?.pending;
  const apply = m.data?.apply;
  const dataSnap = m.data?.snapshot;
  if (migrations || pending || apply || dataSnap) {
    lines.push('data:');
    if (migrations) lines.push(`${pad(1)}migrations: ${yamlScalar(migrations)}`);
    if (pending) lines.push(`${pad(1)}pending: ${yamlScalar(pending)}`);
    if (apply) lines.push(`${pad(1)}apply: ${yamlScalar(apply)}`);
    if (dataSnap) lines.push(`${pad(1)}snapshot: ${yamlScalar(dataSnap)}`);
  }
  return `${lines.join(eol)}${eol}`;
}

/** Quote when the scalar would break our tiny YAML subset (colon, #, whitespace edges, quotes, newlines). */
export function yamlScalar(s) {
  const str = String(s);
  if (/[\n\r]/.test(str)) throw new Error('yaml scalar cannot contain newlines');
  if (/[:#"'\\\s]/.test(str) || str === '' || /[{}\[\],&*!|>%@`]/.test(str)) {
    return JSON.stringify(str);
  }
  return str;
}

/**
 * Read the repo lane.yaml for Settings → Lane.
 * Always returns text when the file exists; parse/version errors set error + manifest null.
 * @param {string} repoPath
 */
export async function getManifest(repoPath) {
  const file = manifestPath(repoPath);
  let text = null;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { hasManifest: false, path: file, text: null, manifest: null, error: null };
    }
    throw err;
  }
  try {
    const manifest = await loadManifest(file);
    return { hasManifest: true, path: file, text, manifest, error: null };
  } catch (err) {
    return {
      hasManifest: true,
      path: file,
      text,
      manifest: null,
      error: String(err?.message || err),
    };
  }
}

/**
 * Normalize a form/API object into loadManifest shape, then dump + validate via acceptManifest.
 * @param {object} obj
 */
export function normalizeManifestInput(obj) {
  const raw = obj && typeof obj === 'object' ? obj : {};
  const envIn = raw.env && typeof raw.env === 'object' ? raw.env : {};
  const portsIn = raw.ports && typeof raw.ports === 'object' ? raw.ports : {};
  const servicesIn = normalizeServices(raw.services);
  const dataIn = raw.data && typeof raw.data === 'object' ? raw.data : {};
  const hostRaw = cleanExposeHost(portsIn.host ?? raw.urls?.host);
  const defaultHost = hostRaw || DEFAULT_EXPOSE_HOST;
  const slots = cleanSlotsCount(portsIn.slots);
  return {
    version: 1,
    ...(raw.prereq ? { prereq: String(raw.prereq).trim() } : {}),
    setup: raw.setup || undefined,
    shared: normalizeSharedField(raw.shared),
    run: raw.run || undefined,
    ready: normalizeReadyList(raw.ready),
    test: raw.test || undefined,
    env: {
      copy: Array.isArray(envIn.copy) ? envIn.copy.map(String).filter(Boolean) : [],
      set: envIn.set && typeof envIn.set === 'object' && !Array.isArray(envIn.set)
        ? Object.fromEntries(Object.entries(envIn.set).filter(([k]) => k))
        : {},
    },
    ports: {
      offset: Number(portsIn.offset ?? 100),
      ...(hostRaw && hostRaw !== DEFAULT_EXPOSE_HOST ? { host: hostRaw } : {}),
      ...(slots != null ? { slots } : {}),
      expose: normalizeExposeMap(portsIn.expose, defaultHost),
    },
    services: servicesIn,
    data: {
      migrations: dataIn.migrations || undefined,
      pending: dataIn.pending || undefined,
      apply: dataIn.apply || undefined,
      snapshot: dataIn.snapshot || undefined,
    },
  };
}

/** Authoritative schema/reference for `.plenum/lane.yaml` exposed via MCP `manifest.reference`. */
export function manifestReference() {
  return {
    version: 1,
    file: '.plenum/lane.yaml',
    yamlSubset: {
      supported: ['top-level and nested maps', 'string/number/boolean scalars', 'inline arrays ([1338, 1433])', 'dash lists (- .env)', '# comments (preserved by Settings → Lane Save)'],
      unsupported: ['YAML anchors/aliases (&foo / *foo)', 'multi-line block scalars (| or >)', 'nested flow maps ({ a: { b: 1 } })'],
    },
    keys: {
      version: 'Required. Must be 1.',
      prereq: 'Optional one-time per-machine command (non-interactive) run before setup on lane creation/repair.',
      setup: 'Optional per-worktree command run on lane creation or Repair (e.g. pnpm install).',
      shared: 'Optional repo-level infrastructure (runs once in Protected with clean env, survives lane down). String or { run, ready, stop, env, timeout }.',
      run: 'Required lane start command. Supports templates like {port.web}.',
      ready: 'Optional readiness checks before marking lane ready: port numbers, http(s) URLs, or shell commands.',
      test: 'Optional one-shot test command run by Test / lane.test.',
      'env.copy': 'Optional list of repo-relative files copied from Protected to new lanes (e.g. .env).',
      'env.set': 'Optional map of extra/renamed env vars with template substitution.',
      'ports.offset': 'Port increment per slot (lane port = base + offset * slot; Protected is slot 0).',
      'ports.host': 'Optional default hostname for all exposed ports (default: localhost).',
      'ports.slots': 'Optional total slot cap including Protected slot 0 (e.g. 10 allows slots 0..9).',
      'ports.expose': 'Map of port names to { port, host?, kind?, scheme?, link? } or bare number (shorthand for kind: hidden). kind: frontend | backend | hidden.',
      services: 'Optional per-service mode: { <name>: { mode: shared | snapshot | isolated, snapshot?, teardown? } }.',
      'data.pending': 'Optional shell probe printing pending migration names (one per stdout line).',
      'data.apply': 'Optional shell command to apply pending migrations.',
      'data.migrations': 'Optional relative directory of migration files compared against .plenum/applied-migrations when data.pending is unset.',
      'data.snapshot': 'Optional default snapshot command for mode: snapshot services.',
    },
    autoEnv: {
      PLENUM_LANE: 'Assigned port slot (0 for Protected, >=1 for lanes).',
      PLENUM_OFFSET: 'Computed offset = ports.offset * slot.',
      PLENUM_SLOTS: 'Set when ports.slots is configured.',
      'PLENUM_PORT_<NAME>': 'Resolved port for every entry in ports.expose (non-alphanumerics in <NAME> become _, uppercased).',
      'PLENUM_URL_<NAME>': 'Resolved <scheme>://<host>:<port> for every non-none scheme entry in ports.expose.',
    },
    templates: ['{lane}', '{slot}', '{offset}', '{port.<name>}', '{ports.<name>}', '{url.<name>}', '{urls.<name>}', '{ports.<name>.all}', '{urls.<name>.all}'],
  };
}

import fs from 'node:fs';
import path from 'node:path';
import { loadBoard } from '../git/board.mjs';
import {
  buildLaneEnv,
  loadManifest,
  resolveAllUrls,
  resolvePortSpecs,
  resolvePorts,
} from './manifest.mjs';
import { manifestPath } from '../paths.mjs';

const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Resolve slot, ports, and URLs for a lane (read-only; never mutates registry). */
export async function resolveLanePortsData(repoPath, laneIndex = 0) {
  const board = await loadBoard(repoPath, { tier: 'light' });
  const manifest = await loadManifest(manifestPath(board.root));
  if (!manifest) throw new Error('No .plenum/lane.yaml found.');
  const idx = Number(laneIndex);
  const lane = board.lanes.find((l) => l.index === idx);
  if (!lane) throw new Error(`Lane ${idx} not found.`);
  if (!lane.isPrimary && lane.prepared === false) {
    throw new Error(`Lane ${idx} (${lane.name}) is not prepared yet. Open as lane or run \`plenum repair ${idx}\`.`);
  }
  const slot = lane.isPrimary ? 0 : lane.portSlot;
  if (slot == null) {
    throw new Error(`Lane ${idx} (${lane.name}) has no assigned port slot.`);
  }
  const ports = resolvePorts(manifest, slot);
  const urls = resolveAllUrls(manifest, slot);
  const specs = resolvePortSpecs(manifest, slot);
  const offset = (manifest.ports?.offset ?? 0) * slot;
  return {
    root: board.root,
    laneIndex: idx,
    laneName: lane.name,
    slot,
    offset,
    ports,
    urls,
    specs,
    manifest,
  };
}

/** Format resolved ports/URLs as json, js, or env. */
export function formatPortsOutput(data, { format = 'json', varName = 'plenumPorts' } = {}) {
  const fmt = String(format || 'json').toLowerCase();
  const payload = {
    lane: data.laneIndex,
    slot: data.slot,
    offset: data.offset,
    ports: data.ports,
    urls: data.urls,
  };
  if (fmt === 'json') {
    return `${JSON.stringify(payload, null, 2)}\n`;
  }
  if (fmt === 'js') {
    const safe = String(varName || 'plenumPorts').trim();
    if (!IDENT_RE.test(safe)) {
      throw new Error(`Invalid JS global identifier for --var: ${safe}`);
    }
    return `window.${safe} = ${JSON.stringify(payload, null, 2)};\n`;
  }
  if (fmt === 'env') {
    const { env } = buildLaneEnv(data.manifest, data.slot, {});
    const lines = Object.entries(env)
      .filter(([k]) => k.startsWith('PLENUM_'))
      .map(([k, v]) => `${k}=${v}`);
    return `${lines.join('\n')}\n`;
  }
  throw new Error(`Unknown ports format "${format}" (expected json, js, or env).`);
}

/** Write file only if content changed so tracked lane-0 defaults stay git-clean. */
export function writePortsFileIdempotent(filePath, content) {
  const abs = path.resolve(filePath);
  try {
    const cur = fs.readFileSync(abs, 'utf8');
    if (cur === content) return { written: false, path: abs };
  } catch { /* missing */ }
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
  return { written: true, path: abs };
}

/** Compute slot URLs across 0..slots-1 for OAuth/Entra/CORS allowlists. */
export async function buildOrigins(repoPath, { slots, includeHidden = false, format = 'text' } = {}) {
  const board = await loadBoard(repoPath, { tier: 'light' });
  const manifest = await loadManifest(manifestPath(board.root));
  if (!manifest) throw new Error('No .plenum/lane.yaml found.');
  const expose = manifest.ports?.expose || {};
  if (!Object.keys(expose).length) {
    throw new Error('ports.expose is empty in .plenum/lane.yaml — add ports before generating origins.');
  }
  const slotCount = Number(slots) || manifest.ports?.slots || 10;
  if (!Number.isInteger(slotCount) || slotCount < 1 || slotCount > 100) {
    throw new Error(`Invalid slot count: ${slotCount}`);
  }
  const entries = [];
  const urls = [];
  const seen = new Set();
  for (let slot = 0; slot < slotCount; slot += 1) {
    const specs = resolvePortSpecs(manifest, slot);
    for (const [name, spec] of Object.entries(specs)) {
      if (spec.scheme === 'none') continue;
      if (!includeHidden && !spec.link) continue;
      const url = `${spec.scheme}://${spec.host}:${spec.port}`;
      entries.push({ slot, name, kind: spec.kind || null, url });
      if (!seen.has(url)) {
        seen.add(url);
        urls.push(url);
      }
    }
  }
  const fmt = String(format || 'text').toLowerCase();
  if (!['text', 'entra', 'csv', 'json'].includes(fmt)) {
    throw new Error(`Unknown origins format "${format}" (expected text, entra, csv, or json).`);
  }
  return { root: board.root, slots: slotCount, entries, urls, format: fmt };
}

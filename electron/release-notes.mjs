/**
 * User-facing release notes from conventional commit subjects.
 *
 * Keep: feat / fix / perf (optional scope, optional !).
 * Drop: chore, ci, docs, unprefixed, version-only subjects.
 *
 * Release CI keeps the conventional prefix in latest-mac.yml so a second
 * filter in the app can still recognize lines. Updater state keeps prefixes;
 * Settings / Close & update strip to "- <description>" at display time.
 * Post-update toast uses feat descriptions only (featureNoteItems).
 *
 * CLI (release CI): git log … | node electron/release-notes.mjs > build/release-notes.md
 */
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export const USER_FACING_TYPES = new Set(['feat', 'fix', 'perf']);

const LIST_MARKER = /^\s*[-*•]\s*/;
const VERSION_ONLY = /^v?\d+\.\d+\.\d+$/;
/** type(scope)!: description — type must be a single word. */
const CONVENTIONAL = /^([a-z]+)(\([^)]*\))?(!)?:\s+(.+)$/i;

export function stripListMarker(line) {
  return String(line || '').replace(LIST_MARKER, '').trim();
}

/**
 * @returns {{ type: string, description: string, breaking: boolean, subject: string } | null}
 */
export function parseUserFacingSubject(subject) {
  const raw = stripListMarker(subject);
  if (!raw || VERSION_ONLY.test(raw)) return null;
  const m = raw.match(CONVENTIONAL);
  if (!m) return null;
  const type = m[1].toLowerCase();
  if (!USER_FACING_TYPES.has(type)) return null;
  const description = m[4].trim();
  if (!description) return null;
  return {
    type,
    description,
    breaking: Boolean(m[3]),
    subject: raw,
  };
}

/**
 * Normalize electron-updater / git-log blobs into release-note lines.
 * @param {string | Array | null | undefined} raw
 * @param {{ stripPrefix?: boolean, types?: Iterable<string> }} [opts]
 *   — default strip for display helpers; updater / CI pass `{ stripPrefix: false }`
 *   so type stays recognizable. `types` limits to a subset (e.g. `['feat']`).
 */
export function filterReleaseNotes(raw, opts = {}) {
  const stripPrefix = opts.stripPrefix !== false;
  const types = opts.types
    ? new Set([...opts.types].map((t) => String(t).toLowerCase()))
    : null;
  const text = Array.isArray(raw)
    ? raw.map((r) => (typeof r === 'string' ? r : r?.note || '')).filter(Boolean).join('\n')
    : typeof raw === 'string'
      ? raw
      : '';
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const parsed = parseUserFacingSubject(line);
    if (!parsed) continue;
    if (types && !types.has(parsed.type)) continue;
    out.push(stripPrefix ? `- ${parsed.description}` : `- ${parsed.subject}`);
  }
  return out.join('\n');
}

/** Feat descriptions only (no bullets), capped for prefs / toast. */
export function featureNoteItems(raw, { max = 20 } = {}) {
  const text = filterReleaseNotes(raw, { types: ['feat'], stripPrefix: true });
  const items = [];
  for (const line of text.split(/\r?\n/)) {
    const d = stripListMarker(line);
    if (!d) continue;
    items.push(d.slice(0, 200));
    if (items.length >= max) break;
  }
  return items;
}

function main() {
  const input = fs.readFileSync(0, 'utf8');
  // Keep prefixes in the feed; electron/updates notesText strips for display.
  const filtered = filterReleaseNotes(input, { stripPrefix: false });
  if (filtered) process.stdout.write(`${filtered}\n`);
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isCli) main();

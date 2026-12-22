// Signed Plenum Team module: download, verify, cache, import.
// The server only delivers bytes. Trust comes from an Ed25519 signature checked
// against keys built into the app, over the exact bytes, with the version read
// from inside the signed bundle (never from the server's row).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MODULE_KEYS, API_MAJOR, MIN_MODULE_VERSION } from './config.mjs';

const PREFIX = Buffer.from('plenum-team-module\n');

export class ModuleError extends Error {
  constructor(code, message, extra = {}) { super(message); this.code = code; Object.assign(this, extra); }
}

/**
 * Verify signed bundle bytes. Returns the parsed bundle or throws ModuleError
 * with code signature | corrupt | older | api.
 */
export function verifyBundle(bytes, sigB64, { keys = MODULE_KEYS, floor = 0 } = {}) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? '');
  const sig = Buffer.from(String(sigB64 ?? ''), 'base64');
  const msg = Buffer.concat([PREFIX, buf]);
  const ok = sig.length === 64 && keys.some((k) => {
    try { return crypto.verify(null, msg, k, sig); } catch { return false; }
  });
  if (!ok) throw new ModuleError('signature', "Couldn't verify the Plenum Team download. Nothing was loaded.");
  let b;
  try { b = JSON.parse(buf.toString('utf8')); } catch { b = null; }
  if (!b || !Number.isInteger(b.version) || typeof b.main !== 'string') {
    throw new ModuleError('corrupt', 'The Plenum Team download is damaged. Nothing was loaded.');
  }
  const min = Math.max(floor, MIN_MODULE_VERSION);
  if (b.version < min) {
    throw new ModuleError('older', `Plenum refused an older Plenum Team version (${b.version}). You've already run ${min}.`, { version: b.version, min });
  }
  if (b.apiMajor !== API_MAJOR) {
    throw new ModuleError('api', 'This Plenum Team version needs a different Plenum. Update Plenum and try again.', { version: b.version });
  }
  return b;
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

/** Disk cache of the last verified bundle (bytes + sig exactly as signed) and the version floor. */
export function createCache(dir) {
  const bundleFile = path.join(dir, 'module.bundle');
  const sigFile = path.join(dir, 'module.sig');
  const stateFile = path.join(dir, 'module-state.json');
  return {
    floor() { return readJson(stateFile, {}).lastVersion ?? 0; },
    raise(version) {
      if (version <= this.floor()) return;
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(`${stateFile}.tmp`, JSON.stringify({ lastVersion: version }));
      fs.renameSync(`${stateFile}.tmp`, stateFile);
    },
    read() {
      try { return { bytes: fs.readFileSync(bundleFile), sig: fs.readFileSync(sigFile, 'utf8') }; } catch { return null; }
    },
    write(bytes, sig) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(`${bundleFile}.tmp`, bytes);
      fs.writeFileSync(`${sigFile}.tmp`, sig);
      fs.renameSync(`${bundleFile}.tmp`, bundleFile);
      fs.renameSync(`${sigFile}.tmp`, sigFile);
    },
  };
}

/**
 * Download the newest release for our API major. `rest(path, init)` is an authenticated Supabase fetch.
 * Returns { bytes, sig } or null when the account can't see any release.
 */
export async function download(rest) {
  const res = await rest(`/rest/v1/module_releases?select=path,sig&api_major=eq.${API_MAJOR}&order=version.desc&limit=1`);
  if (!res.ok) throw new Error(`Release lookup failed (${res.status})`);
  const [row] = await res.json();
  if (!row) return null;
  if (typeof row.path !== 'string' || !/^[A-Za-z0-9._-]+$/.test(row.path) || row.path.includes('..')) {
    throw new ModuleError('corrupt', 'The Plenum Team download path is invalid. Nothing was loaded.');
  }
  const file = await rest(`/storage/v1/object/authenticated/modules/${encodeURIComponent(row.path)}`);
  if (!file.ok) throw new Error(`Download failed (${file.status})`);
  return { bytes: Buffer.from(await file.arrayBuffer()), sig: row.sig };
}

/**
 * Pick what to run: a newer verified download if there is one, else the verified cache.
 * Returns { bundle, error } — bundle null means nothing safe to load.
 * A failed download never replaces a good cache.
 */
export async function resolveBundle({ cache, fetchLatest, keys = MODULE_KEYS }) {
  let error = null;
  let fresh = null;
  try {
    const got = await fetchLatest();
    if (got) {
      fresh = { bundle: verifyBundle(got.bytes, got.sig, { keys, floor: cache.floor() }), ...got };
    }
  } catch (err) {
    error = err;
  }
  let cached = null;
  const c = cache.read();
  if (c) {
    try { cached = { bundle: verifyBundle(c.bytes, c.sig, { keys, floor: cache.floor() }), ...c }; } catch (err) { error ??= err; }
  }
  const pick = fresh && (!cached || fresh.bundle.version >= cached.bundle.version) ? fresh : cached;
  if (pick === fresh && fresh) cache.write(fresh.bytes, fresh.sig);
  if (pick) cache.raise(pick.bundle.version);
  const refused = error instanceof ModuleError;
  return { bundle: pick?.bundle ?? null, error: refused || !pick ? error : null, offline: !!error && !refused };
}

let importSeq = 0;

/**
 * Import the verified main source from memory. Nothing executable is written to disk.
 * Unique suffix ensures each activation gets a clean ESM module instance with no cross-account state.
 */
export function importMain(bundle) {
  const src = `${bundle.main}\n//# plenum-instance=${++importSeq}`;
  const url = `data:text/javascript;base64,${Buffer.from(src, 'utf8').toString('base64')}`;
  return import(/* @vite-ignore */ url);
}

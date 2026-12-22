import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verifyBundle, resolveBundle, createCache, download, importMain, ModuleError } from './loader.mjs';
import { API_MAJOR } from './config.mjs';

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const keys = [publicKey.export({ type: 'spki', format: 'pem' })];
const other = crypto.generateKeyPairSync('ed25519');

function make(version, { main = 'export const v = ' + version + ';', apiMajor = API_MAJOR, key = privateKey } = {}) {
  const bytes = Buffer.from(JSON.stringify({ version, apiMajor, main, renderer: '', css: '' }));
  const sig = crypto.sign(null, Buffer.concat([Buffer.from('plenum-team-module\n'), bytes]), key).toString('base64');
  return { bytes, sig };
}

const code = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof ModuleError); return e.code; } return 'ok'; };

test('good signature verifies and returns the signed version', () => {
  const { bytes, sig } = make(3);
  assert.equal(verifyBundle(bytes, sig, { keys }).version, 3);
});

test('refuses tampered bytes, wrong key, missing sig, older version, other api', () => {
  const { bytes, sig } = make(3);
  const flipped = Buffer.from(bytes); flipped[10] ^= 1;
  assert.equal(code(() => verifyBundle(flipped, sig, { keys })), 'signature');
  assert.equal(code(() => verifyBundle(bytes, make(3, { key: other.privateKey }).sig, { keys })), 'signature');
  assert.equal(code(() => verifyBundle(bytes, '', { keys })), 'signature');
  assert.equal(code(() => verifyBundle(bytes, sig, { keys, floor: 4 })), 'older');
  const api = make(3, { apiMajor: API_MAJOR + 1 });
  assert.equal(code(() => verifyBundle(api.bytes, api.sig, { keys })), 'api');
});

test('signature without the prefix is refused (no cross-protocol reuse)', () => {
  const bytes = Buffer.from(JSON.stringify({ version: 2, apiMajor: API_MAJOR, main: '' }));
  const sig = crypto.sign(null, bytes, privateKey).toString('base64');
  assert.equal(code(() => verifyBundle(bytes, sig, { keys })), 'signature');
});

function tmpCache() {
  return createCache(fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-team-')));
}

test('resolveBundle: newer download wins and becomes the floor', async () => {
  const cache = tmpCache();
  const r1 = await resolveBundle({ cache, keys, fetchLatest: async () => make(2) });
  assert.equal(r1.bundle.version, 2);
  assert.equal(cache.floor(), 2);
  // Server now serves an old (validly signed) release: refused, cache keeps running v2.
  const r2 = await resolveBundle({ cache, keys, fetchLatest: async () => make(1) });
  assert.equal(r2.bundle.version, 2);
  assert.equal(r2.error.code, 'older');
});

test('resolveBundle: bad download never replaces a good cache; offline uses cache', async () => {
  const cache = tmpCache();
  await resolveBundle({ cache, keys, fetchLatest: async () => make(2) });
  const bad = make(3); bad.bytes[5] ^= 1;
  const r = await resolveBundle({ cache, keys, fetchLatest: async () => bad });
  assert.equal(r.bundle.version, 2);
  assert.equal(r.error.code, 'signature');
  const off = await resolveBundle({ cache, keys, fetchLatest: async () => { throw new Error('ENOTFOUND'); } });
  assert.equal(off.bundle.version, 2);
  assert.equal(off.offline, true);
  assert.equal(off.error, null);
});

test('resolveBundle: tampered cache on disk is refused', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-team-'));
  const cache = createCache(dir);
  await resolveBundle({ cache, keys, fetchLatest: async () => make(2) });
  const f = path.join(dir, 'module.bundle');
  const b = fs.readFileSync(f); b[8] ^= 1; fs.writeFileSync(f, b);
  const r = await resolveBundle({ cache, keys, fetchLatest: async () => null });
  assert.equal(r.bundle, null);
  assert.equal(r.error.code, 'signature');
});

test('download filters by api_major and rejects path traversal in release rows', async () => {
  const seen = [];
  for (const badPath of ['../rest/v1/accounts', 'sub/v1.json', 'v1..json', '']) {
    await assert.rejects(
      download(async (p) => {
        seen.push(p);
        return { ok: true, json: async () => [{ path: badPath, sig: 's' }] };
      }),
      (err) => err instanceof ModuleError && err.code === 'corrupt',
    );
  }
  assert.ok(seen[0].includes(`api_major=eq.${API_MAJOR}`));
});

test('importMain loads source from memory and isolates module state across activations', async () => {
  const src = "import crypto from 'node:crypto'; export let state = 0; export const bump = () => ++state; export const n = crypto.randomBytes(4).length;";
  const mod1 = await importMain({ main: src });
  assert.equal(mod1.n, 4);
  assert.equal(mod1.bump(), 1);
  const mod2 = await importMain({ main: src });
  assert.equal(mod2.state, 0, 'fresh module instance does not inherit prior account state');
});

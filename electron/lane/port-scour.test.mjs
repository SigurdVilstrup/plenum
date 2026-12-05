import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  scourPortHits,
  loadAllowlist,
  addAllowlistEntry,
  filterHits,
  snippetHash,
  wiringChecks,
} from './port-scour.mjs';

function tmpRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-scour-'));
  fs.writeFileSync(path.join(root, 'app.js'), "const url = 'http://localhost:3000';\n");
  fs.writeFileSync(path.join(root, 'ok.js'), "fetch('https://example.com')\n");
  fs.mkdirSync(path.join(root, 'node_modules', 'x'), { recursive: true });
  fs.writeFileSync(path.join(root, 'node_modules', 'x', 'index.js'), "localhost:9999\n");
  return root;
}

test('scour finds host:port and skips node_modules', async () => {
  const root = tmpRepo();
  try {
    const hits = await scourPortHits(root);
    assert.ok(hits.some((h) => h.path === 'app.js' && /localhost:3000/.test(h.snippet)));
    assert.ok(!hits.some((h) => h.path.includes('node_modules')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('allowlist silences a hit', async () => {
  const root = tmpRepo();
  try {
    const hits = await scourPortHits(root);
    const hit = hits.find((h) => h.path === 'app.js');
    assert.ok(hit);
    await addAllowlistEntry(root, { path: hit.path, line: hit.line, snippetHash: hit.hash, note: 'intentional' });
    const list = await loadAllowlist(root);
    assert.equal(list.length, 1);
    assert.equal(filterHits(hits, list).length, hits.length - 1);
    assert.equal(snippetHash(hit.path, hit.snippet), hit.hash);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('wiringChecks flags unused expose names and gates VITE_API_URL on isVite', () => {
  const nonVite = wiringChecks({
    run: 'npm run dev',
    ports: { expose: { web: 5173, api: 3001 } },
    env: { set: {} },
  });
  assert.ok(nonVite.unused.includes('web'));
  assert.ok(nonVite.unused.includes('api'));
  assert.equal(nonVite.proposedWires.VITE_API_URL, undefined);

  const vite = wiringChecks({
    run: 'npm run dev',
    ports: { expose: { web: 5173, api: 3001 } },
    env: { set: {} },
  }, [], { isVite: true });
  assert.equal(vite.proposedWires.VITE_API_URL, 'http://localhost:{port.api}');
});

import { execFileSync } from 'node:child_process';
import { scourPortScan, scourOrigins } from './port-scour.mjs';

test('scourPortScan uses git ls-files, detects port:/withHttpEndpoint, skips .worktrees/.plenum, reports truncation', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-scour-git-'));
  try {
    execFileSync('git', ['init', '-b', 'main', root], { stdio: 'pipe' });
    execFileSync('git', ['config', 'user.email', 't@e.com'], { cwd: root, stdio: 'pipe' });
    execFileSync('git', ['config', 'user.name', 'T'], { cwd: root, stdio: 'pipe' });
    execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: root, stdio: 'pipe' });
    fs.mkdirSync(path.join(root, '.plenum'), { recursive: true });
    fs.writeFileSync(path.join(root, '.plenum', 'lane.yaml'), 'version: 1\nrun: echo 127.0.0.1:9999\n');
    fs.writeFileSync(path.join(root, 'cfg.yml'), 'server:\n  port: 5055\n');
    fs.writeFileSync(path.join(root, 'apphost.mts'), 'api.withHttpEndpoint({ port: 5056 });\n');
    fs.writeFileSync(path.join(root, 'cors.cs'), 'options.WithOrigins("http://localhost:5001");\n');
    const scan = await scourPortScan(root, { maxHits: 2 });
    assert.equal(scan.method, 'git-ls-files');
    assert.equal(scan.truncated, true);
    assert.ok(!scan.hits.some((h) => h.path.startsWith('.plenum/')));

    const full = await scourPortScan(root);
    assert.equal(full.truncated, false);
    assert.ok(full.hits.some((h) => h.path === 'cfg.yml' && /port:\s*5055/.test(h.snippet)));
    assert.ok(full.hits.some((h) => h.path === 'apphost.mts' && /5056/.test(h.snippet)));

    const origins = await scourOrigins(root);
    assert.ok(origins.some((o) => o.path === 'cors.cs' && o.kind === 'WithOrigins'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

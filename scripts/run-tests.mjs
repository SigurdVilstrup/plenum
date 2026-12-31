#!/usr/bin/env node
/**
 * Test entrypoints for Plenum.
 *
 * unit         — pure / isolated files; run in parallel
 * integration  — lane/supervisor process suites; limited parallel (each file is a child process)
 * all (default)— unit and integration in parallel (same coverage as historic `npm test`)
 *
 *   node scripts/run-tests.mjs [unit|integration|all]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const suite = (process.argv[2] || 'all').toLowerCase();
const root = process.cwd();

const UNIT = [
  'electron/prefs.test.mjs',
  'electron/repo-favicon.test.mjs',
  'electron/feedback.test.mjs',
  'electron/github-star.test.mjs',
  'electron/github-feedback.test.mjs',
  'electron/load-env.test.mjs',
  'electron/shell-path.test.mjs',
  'electron/build-info.test.mjs',
  'electron/updates.test.mjs',
  'electron/release-notes.test.mjs',
  'electron/os-open.test.mjs',
  'electron/project.test.mjs',
  'electron/file-preview-media.test.mjs',
  'electron/git/*.test.mjs',
  'electron/mcp/*.test.mjs',
  'electron/agents/*.test.mjs',
  'electron/team/*.test.mjs',
  'bin/*.test.mjs',
  'app/lib/*.test.mjs',
  '.agents/skills/plenum-release/scripts/*.test.mjs',
  'scripts/dev-port.test.mjs',
  'scripts/public-claims.test.mjs',
  'scripts/e2e/lib.test.mjs',
  'scripts/e2e/report.test.mjs',
];

const INTEGRATION = [
  'electron/lane/*.test.mjs',
  'fixtures/stack-demo/services.test.mjs',
];

const cpus = typeof os.availableParallelism === 'function'
  ? os.availableParallelism()
  : (os.cpus()?.length || 4);

/** Expand a single `dir/*.test.mjs` or literal path relative to repo root. */
function expand(pattern) {
  if (!pattern.includes('*')) {
    const p = path.join(root, pattern);
    return fs.existsSync(p) ? [p] : [];
  }
  const dir = path.join(root, path.dirname(pattern));
  const re = new RegExp(`^${path.basename(pattern).replace(/\./g, '\\.').replace(/\*/g, '.*')}$`);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((name) => re.test(name))
    .map((name) => path.join(dir, name))
    .sort();
}

function filesFor(patterns) {
  const out = [];
  for (const p of patterns) {
    const got = expand(p);
    if (!got.length) throw new Error(`test pattern matched no files: ${p}`);
    out.push(...got);
  }
  return [...new Set(out)];
}

function runAsync(files, concurrency, label) {
  return new Promise((resolve, reject) => {
    if (!files.length) {
      console.error(`[${label}] No test files matched.`);
      resolve(1);
      return;
    }
    console.log(`… ${label} (${files.length} files, concurrency ${concurrency})`);
    const child = spawn(process.execPath, ['--test', `--test-concurrency=${concurrency}`, ...files], {
      stdio: 'inherit',
      env: process.env,
    });
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      resolve(signal ? 1 : (code ?? 1));
    });
  });
}

const unitC = Math.min(8, Math.max(2, cpus));
// Keep integration cooler when overlapping with unit (machine load / port pressure).
// Cap at 2 under overlap — Mac release runners flake when 3 unit + 4 integration share a small host.
const intCAlone = Math.min(8, Math.max(4, cpus));
const intCWithUnit = Math.min(2, intCAlone);

let status = 0;
if (suite === 'unit') {
  status = await runAsync(filesFor(UNIT), unitC, 'test:unit');
} else if (suite === 'integration') {
  status = await runAsync(filesFor(INTEGRATION), intCAlone, 'test:integration');
} else if (suite === 'all') {
  // Overlap the two suites so wall clock ≈ max(unit, integration), not the sum.
  const [u, i] = await Promise.all([
    runAsync(filesFor(UNIT), unitC, 'test:unit'),
    runAsync(filesFor(INTEGRATION), intCWithUnit, 'test:integration'),
  ]);
  status = u || i;
} else {
  console.error(`Unknown suite "${suite}". Use unit | integration | all.`);
  status = 2;
}
process.exit(status);

#!/usr/bin/env node
// Lane resources end-to-end run:  npm run e2e:resources -- [--only S0,S3] [--ui] [--timeout <seconds per scenario, default 300>]
// Runs each selected scenario from scripts/e2e/scenarios/<id>.mjs (default export: async () => boolean; it must record
// at least one check, and returning false, throwing or timing out is a failure),
// cleans up after each, writes evidence to tmp/e2e-stack/results/<timestamp>/ and a report next to it.
// `node scripts/e2e/report.mjs` turns the latest results into docs/superpowers/test-results/.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { busyPorts, checks, cleanup, finishRun, fixtureProcs, record, startRun } from './lib.mjs';
import { writeReport } from './report.mjs';

/** Every scenario in the Test plan. A scenario runs when scenarios/<id>.mjs exists; otherwise it is reported as not run. */
export const SCENARIOS = {
  S0: 'Legacy recipe (run only), lane up/down, shared up/down',
  S1: 'Protected starts the full stack (isolated)',
  S2: 'Lane A owns web only (Protected isolated)',
  S3: 'Lane B owns web only (reuses the baseline backend)',
  S4: 'Memory: web-only lanes vs full legacy stacks',
  S5: 'Lane C owns backend + web',
  S6: "Edit A's selection while running",
  S7: 'Protected may share ON / OFF',
  S8: 'Stop Protected while lanes borrow its backend',
  S9: 'Cleanup of idle baseline instances',
  S10: 'Failure leaves the lane failed, no orphans',
  S11: 'CLI and MCP',
  S12: 'Hand-edited bad manifest (cycle) falls back to run',
  S13: 'Races: concurrent starts share one baseline backend',
  S14: 'Teardown leaves nothing running',
  S15: 'Metrics match ps',
  U1: 'Settings → Lane: build the resource graph',
  U2: 'First Start opens the Start guide',
  U3: 'Board tree',
  U4: 'Load state during reconcile',
  U5: 'Resources page',
  U6: 'Cleanup hint and notice',
};

const SCEN_DIR = path.join(import.meta.dirname, 'scenarios');

function parseArgs(argv) {
  const out = { only: null, ui: false, timeoutMs: 5 * 60_000 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--ui') out.ui = true;
    else if (a === '--only') out.only = String(argv[++i] || '');
    else if (a.startsWith('--only=')) out.only = a.slice(7);
    else if (a === '--timeout' || a.startsWith('--timeout=')) {
      const v = a === '--timeout' ? argv[++i] : a.slice(10);
      out.timeoutMs = Number(v) * 1000;
      if (!(out.timeoutMs > 0)) throw new Error(`--timeout wants seconds, got ${v}`);
    }
    else throw new Error(`unknown argument: ${a}`);
  }
  if (out.only != null) {
    out.only = out.only.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
    const bad = out.only.filter((id) => !SCENARIOS[id]);
    if (!out.only.length || bad.length) throw new Error(`unknown scenario id: ${bad.join(', ') || '(none)'}; known: ${Object.keys(SCENARIOS).join(', ')}`);
  }
  return out;
}

async function main() {
  let args;
  try { args = parseArgs(process.argv.slice(2)); } catch (err) { console.error(err.message); process.exit(2); }
  const ids = Object.keys(SCENARIOS);
  const selected = args.only ?? ids.filter((id) => id.startsWith('S') || args.ui);

  // Leftovers from an earlier harness run (recorded pgids) are cleaned; anything else on the ports aborts.
  if (fixtureProcs().length || (await busyPorts()).length) {
    const pre = await cleanup();
    if (!pre.ok) {
      console.error('fixture ports or processes are busy and were not started by this harness:', JSON.stringify(pre, null, 2));
      process.exit(2);
    }
  }

  const dir = startRun({ argv: process.argv.slice(2), command: `npm run e2e:resources -- ${process.argv.slice(2).join(' ')}`.trim(), selected, scenarios: SCENARIOS });
  const notRun = {};
  for (const id of ids) if (!selected.includes(id)) notRun[id] = 'not selected in this run';
  const ran = [];
  let stopReason = null;
  try {
    for (const id of selected) {
      const file = path.join(SCEN_DIR, `${id}.mjs`);
      if (stopReason) { notRun[id] = stopReason; continue; }
      if (!fs.existsSync(file)) {
        // Asked for by name but missing: that is a failure, not a quiet "not run".
        if (args.only) record(id, 'scenario requested with --only but not implemented', { file: path.relative(process.cwd(), file) }, false);
        else notRun[id] = 'not implemented yet';
        continue;
      }
      console.log(`\n== ${id} ${SCENARIOS[id]}`);
      ran.push(id);
      const before = checks(id).length;
      let timer;
      try {
        const mod = await import(pathToFileURL(file).href);
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => reject(Object.assign(new Error(`timed out after ${args.timeoutMs / 1000}s`), { timedOut: true })), args.timeoutMs);
        });
        const ret = await Promise.race([mod.default(), timeout]);
        if (ret === false) record(id, 'scenario returned false', {}, false);
        if (checks(id).length === before) record(id, 'scenario recorded no checks', {}, false);
      } catch (err) {
        record(id, err.timedOut ? 'scenario timed out' : 'scenario threw', { error: err.stack || String(err) }, false);
        // ponytail: a timed-out scenario keeps running in the background, so later scenarios are skipped rather than raced.
        if (err.timedOut) stopReason = `not run: ${id} timed out`;
      } finally {
        clearTimeout(timer);
      }
      const after = await cleanup();
      record(id, 'teardown: no fixture process, fixture ports free', after, after.ok);
    }
  } finally {
    const end = await cleanup();
    record('CLEANUP', 'end of run: no fixture process, fixture ports free', end, end.ok);
    finishRun({ ran, notRun });
  }
  const { failed } = writeReport(dir);
  console.log(`\nresults: ${dir}\nreport:  ${path.join(dir, 'report.md')}\n(node scripts/e2e/report.mjs writes it to docs/superpowers/test-results/)`);
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();

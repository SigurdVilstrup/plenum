#!/usr/bin/env node
// The launcher sets this so Electron runs us as node; lane commands must not inherit it.
delete process.env.ELECTRON_RUN_AS_NODE;
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import { redactDeep } from '../electron/lane/redact.mjs';
import { doctor, migrateResources } from '../electron/lane/doctor.mjs';
import {
  up,
  down,
  suggestLaneResources,
  test as runTest,
  exec as runExec,
  getProc,
  getReconcileState,
  sharedUp,
  sharedDown,
  sharedRestart,
  sharedStatus,
  readSharedLogs,
  dependentLaneNames,
} from '../electron/lane/supervisor.mjs';
import { verifyLanes } from '../electron/lane/verify.mjs';
import { laneUsageSummary, sampleUsage } from '../electron/lane/usage.mjs';
import {
  buildOrigins,
  formatPortsOutput,
  resolveLanePortsData,
  writePortsFileIdempotent,
} from '../electron/lane/ports-cmd.mjs';
import { loadBoard } from '../electron/git/board.mjs';
import { attachLaneSuggestions } from '../electron/lane/suggest-resources.mjs';
import { createLane, removeLane, repairLane } from '../electron/git/ops.mjs';
import { readAgentConventions, laneBranchName } from '../electron/team/free.mjs';

export const USAGE = `Usage:
  plenum doctor [--migrate] [--features ports,secrets,…] [path]
  plenum status [path]
  plenum usage [path]
  plenum up <lane> [--with a,b] [--force] [--wait] [path]
  plenum down <lane> [path]
  plenum test <lane> [path]
  plenum exec <lane> [path] -- '<command>'
  plenum verify [--lanes 0,1] [--timeout <sec>] [path]
  plenum ports [lane] [--write <file>] [--format js|json|env] [--var <name>] [path]
  plenum origins [--slots N] [--format text|json|csv|entra] [--all] [path]
  plenum shared <up|down|restart|status|logs> [path]
  plenum create <name> [--type <type>] [path]
  plenum repair <lane> [path]
  plenum remove <lane> [--force] [path]
  plenum mcp

Options:
  --json         print JSON
  --force        skip drift gate on up; allow remove when not safe
  --wait         wait for lane readiness checks on up
  --with         comma-separated resource names the lane runs itself on up (repeatable); the rest are borrowed. Use --with suggested to apply the current suggestion from changed files
  --lanes        comma-separated lane indices for verify (default: 0 and first lane)
  --timeout      readiness timeout in seconds for verify (default: 120)
  --write        output file path for ports (only writes when content changes)
  --format       output format (ports: js|json|env; origins: text|json|csv|entra)
  --var          JS global variable name for ports --format js (default: plenumPorts)
  --type         branch type for create, e.g. fix (one of Settings → Conventions → Branch types; default: the first)
  --slots        slot count for origins (default: ports.slots or 10)
  --all          include hidden/non-link ports in origins

exec runs a one-off command in the lane with its env and env.from secrets injected;
output shows [secret:NAME] instead of values. Single-quote the command so your own
shell leaves $NAME for the lane: plenum exec 1 -- 'curl -u "$API_USER:$API_PASS" …'
`;

const VALUE_FLAGS = new Map([
  ['--lanes', 'lanes'],
  ['--write', 'write'],
  ['--format', 'format'],
  ['--var', 'varName'],
  ['--slots', 'slots'],
  ['--timeout', 'timeout'],
  ['--lane', 'lane'],
  ['--with', 'with'],
  ['--features', 'features'],
  ['--type', 'type'],
]);

/** @param {string[]} argv */
export function parseArgs(argv) {
  const all = argv.slice(2);
  const dash = all.indexOf('--');
  const args = dash < 0 ? all : all.slice(0, dash);
  let json = false;
  let force = false;
  let wait = false;
  const extras = {};
  const positional = [];
  // --with is a comma list and may repeat; every other value flag keeps its last value.
  const setValue = (key, value) => {
    if (key !== 'with') {
      extras[key] = value;
      return;
    }
    const names = value.split(',').map((n) => n.trim()).filter(Boolean);
    if (!names.length) throw new Error('--with needs at least one resource name');
    extras.with = [...(extras.with || []), ...names];
  };
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--json') json = true;
    else if (a === '--force') force = true;
    else if (a === '--wait') wait = true;
    else if (a === '--all') extras.all = true;
    else if (a === '--migrate') extras.migrate = true;
    else if (a === '--help' || a === '-h') positional.push('help');
    else if (VALUE_FLAGS.has(a)) {
      const key = VALUE_FLAGS.get(a);
      if (i + 1 >= args.length || (key === 'with' && (args[i + 1].startsWith('--') || args[i + 1] === '-h'))) {
        throw new Error(`${a} requires a value`);
      }
      setValue(key, args[++i]);
    } else if (a.includes('=') && VALUE_FLAGS.has(a.slice(0, a.indexOf('=')))) {
      const eq = a.indexOf('=');
      setValue(VALUE_FLAGS.get(a.slice(0, eq)), a.slice(eq + 1));
    } else {
      positional.push(a);
    }
  }
  if (dash >= 0) extras.command = all.slice(dash + 1).join(' ');
  const [cmd, ...rest] = positional;
  return { cmd: cmd || null, rest, json, force, wait, ...extras };
}

function laneIndex(raw) {
  if (raw == null || raw === '') throw new Error('lane index required');
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`invalid lane index: ${raw}`);
  return n;
}

function repoPath(raw) {
  return path.resolve(raw || process.cwd());
}

/** `infra shared · backend from baseline · web own`, or null when the lane has no resources. */
export function resourceLine(resources) {
  if (!resources?.length) return null;
  return resources.map((r) => (r.source === 'own' || r.source === 'shared' ? `${r.name} ${r.source}` : `${r.name} from ${r.source}`)).join(' · ');
}

export function printHuman(cmd, data) {
  if (cmd === 'doctor') {
    for (const f of data.findings) console.log(`- ${f}`);
    if (data.hits?.length) {
      console.log('');
      console.log(`Port hits (${data.hits.length}):`);
      for (const h of data.hits.slice(0, 20)) {
        console.log(`  ${h.path}:${h.line}  ${h.snippet}`);
      }
    }
    console.log('');
    process.stdout.write(data.proposedYaml);
    console.log(data.canAccept
      ? '(can accept — save to .plenum/lane.yaml or open Settings → Lane in Plenum)'
      : '(cannot accept yet — add a run: command first)');
    if (data.agentPrompt) {
      console.log('');
      if (data.features) console.log(`Setup features: ${data.features.join(', ')} (detected: ${data.detectedFeatures.join(', ')}; pick with --features)`);
      console.log('Wiring prompt: use --json and read agentPrompt (recipe alone does not wire the app).');
    }
    return;
  }
  if (cmd === 'status') {
    console.log(`${data.repoName}  team=${data.teamBranch}`);
    if (data.shared?.configured) {
      const shPid = data.shared.pid ? ` pid=${data.shared.pid}` : '';
      console.log(`  [shared] ${data.shared.state}${shPid}  ${data.shared.command || ''}`);
    }
    for (const lane of data.lanes) {
      const run = !data.hasManifest
        ? 'no-manifest'
        : (!lane.isPrimary && lane.prepared === false)
          ? 'not-prepared'
          : (lane.running ? `${lane.state || 'running'} pid=${lane.pid ?? '?'}` : 'stopped');
      const role = lane.isPrimary ? 'protected' : (lane.prepared ? 'lane' : 'worktree');
      const slot = lane.portSlot != null ? `slot=${lane.portSlot}` : 'slot=-';
      console.log(`  [${lane.index}] ${lane.name}  ${lane.readiness}  ${role}  ${slot}  ${run}`);
      const res = resourceLine(lane.resources);
      if (res) console.log(`      ${res}`);
      if (Array.isArray(lane.selection) && lane.suggestedResources) {
        const same = lane.selection.length === lane.suggestedResources.length
          && [...lane.selection].sort().every((n, i) => n === [...lane.suggestedResources].sort()[i]);
        if (!same) console.log(`      suggested ${lane.suggestedResources.join(', ')}`);
      }
    }
    if (data.reconcile) {
      console.log('  Applying changes:');
      for (const s of data.reconcile.steps) console.log(`    [${s.state}] ${String(s.message).split('\n')[0]}`);
    }
    return;
  }
  if (cmd === 'usage') {
    if (data.unsupported) {
      console.log('Usage is not measured on Windows yet.');
      return;
    }
    const num = (n) => (n == null ? '—' : n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.round(n / 1024 ** 2)} MB`);
    console.log(`${num(data.totalMemoryBytes)} of ${num(data.budgetBytes)} budget${data.overBudget ? '  OVER BUDGET' : ''}`);
    const src = (s) => {
      const procs = s.processes?.length ? `  (${s.processes.map((p) => (p.count > 1 ? `${p.name} ×${p.count}` : p.name)).join(', ')})` : '';
      console.log(`    ${s.name.padEnd(16)} ${num(s.memoryBytes).padStart(8)}  ${s.cpuPercent ?? '—'}% cpu${procs}`);
    };
    for (const l of data.lanes) {
      console.log(`  ${l.lane}${l.isPrimary ? ' (protected)' : ''}  ${num(l.memoryBytes)}  ${l.cpuPercent ?? 0}% cpu`);
      l.sources.forEach(src);
    }
    if (data.shared.length) {
      console.log('  shared');
      data.shared.forEach(src);
    }
    if (!data.lanes.length && !data.shared.length) console.log('  Nothing running in any lane.');
    return;
  }
  if (cmd === 'up' || cmd === 'down') {
    if (!data) {
      console.log('not running');
      return;
    }
    console.log(`${cmd} lane=${data.laneIndex ?? '?'} slot=${data.portSlot ?? '-'} pid=${data.pid} running=${data.running} state=${data.state || (data.running ? 'ready' : 'stopped')}`);
    for (const [name, url] of Object.entries(data.urls || {})) console.log(`  ${name}: ${url}`);
    for (const w of data.warnings || []) {
      const [first, ...more] = String(w.message).split('\n');
      console.log(`  warning: ${first}`);
      for (const l of more) console.log(`    ${l}`);
    }
    return;
  }
  if (cmd === 'verify') {
    for (const l of data.lanes || []) {
      const portsList = Object.entries(l.ports || {}).map(([k, v]) => `${k}=${v}`).join(' ');
      console.log(`  [${l.index}] ${l.name} (slot=${l.slot})  ${l.ok ? 'OK' : 'FAIL'}  ${portsList}`);
      if (l.exposedNotListening?.length) {
        console.log(`    exposed but not listening: ${l.exposedNotListening.map((x) => `${x.name}:${x.port}`).join(', ')}`);
      }
      if (l.listeningNotExposed?.length) {
        console.log(`    listening but not exposed: ${l.listeningNotExposed.join(', ')}`);
      }
      if (l.lsofSupported === false) {
        console.log('    note: listener inspection skipped (lsof unavailable)');
      }
    }
    for (const err of data.errors || []) console.error(`✗ ${err}`);
    console.log(data.ok ? 'verify: OK' : 'verify: FAILED');
    return;
  }
  if (cmd === 'ports') {
    if (data.writeResult) {
      console.log(`${data.writeResult.written ? 'wrote' : 'unchanged'}: ${data.writeResult.path}`);
      return;
    }
    process.stdout.write(data.formatted);
    return;
  }
  if (cmd === 'origins') {
    if (data.format === 'json') {
      console.log(JSON.stringify({ slots: data.slots, urls: data.urls, entries: data.entries }, null, 2));
      return;
    }
    if (data.format === 'csv') {
      console.log('slot,name,kind,url');
      for (const e of data.entries) console.log(`${e.slot},${e.name},${e.kind || ''},${e.url}`);
      return;
    }
    for (const u of data.urls) console.log(u);
    return;
  }
  if (cmd === 'shared') {
    if (Array.isArray(data?.lines)) {
      for (const l of data.lines) console.log(l);
      return;
    }
    if (!data?.configured) {
      console.log('shared not configured');
      return;
    }
    console.log(`shared state=${data.state} running=${data.running} ready=${data.ready}${data.pid ? ` pid=${data.pid}` : ''}`);
    return;
  }
  if (cmd === 'exec') {
    for (const line of data.log || []) console.log(line);
    if (!data.ok) console.error(data.code == null ? 'timed out' : `exit ${data.code}`);
    return;
  }
  if (cmd === 'test') {
    console.log(`ok=${data.ok} code=${data.code}`);
    for (const line of data.log || []) console.log(line);
    return;
  }
  if (cmd === 'repair') {
    console.log(`${data.repoName}: ${data.lanes.length} lane(s)`);
    for (const lane of data.lanes) console.log(`  [${lane.index}] ${lane.name}`);
    if (data.repairedLane != null) {
      const target = data.lanes.find((l) => l.index === data.repairedLane);
      console.log(`repaired [${data.repairedLane}] ${target?.name || ''} — run 'plenum up ${data.repairedLane}' to start`);
    }
    return;
  }
  if (cmd === 'create' || cmd === 'remove') {
    console.log(`${data.repoName}: ${data.lanes.length} lane(s)`);
    for (const lane of data.lanes) console.log(`  [${lane.index}] ${lane.name}`);
    return;
  }
  console.log(JSON.stringify(data, null, 2));
}

/**
 * `plenum down 0` while lanes borrow from Protected: Protected keeps running. Prints why (or the
 * JSON) and throws exit code 2; only the board can move those lanes to a shared backend first.
 */
export function refuseProtectedStop(out, names, json) {
  if (json) console.log(JSON.stringify({ ...out, lanes: names }));
  else {
    console.error(`Can't stop Protected while ${names.join(', ')} use its backend. Stop it from the Plenum board, which moves those lanes to a shared backend first, or stop the lanes with \`plenum down <lane>\`.`);
  }
  throw Object.assign(new Error(''), { exitCode: 2, silent: true });
}

/** @param {string[]} argv */
export async function main(argv = process.argv) {
  const parsed = parseArgs(argv);
  const { cmd, rest, json, force, wait } = parsed;
  if (!cmd || cmd === 'help') {
    process.stdout.write(USAGE);
    if (!cmd) throw Object.assign(new Error('command required'), { exitCode: 2 });
    return null;
  }

  if (parsed.with && cmd !== 'up') {
    throw Object.assign(new Error(`--with only works with plenum up (got plenum ${cmd})`), { exitCode: 2 });
  }

  if (cmd === 'mcp') {
    const { startStdio } = await import('../electron/mcp/server.mjs');
    startStdio();
    return null;
  }

  // Same rule as MCP: whatever the CLI prints shows [secret:NAME], never a stored value.
  const { redactorFor } = await import('../electron/mcp/server.mjs');
  const target = [...rest].reverse().find((r) => !/^\d+$/.test(r) && fs.existsSync(path.resolve(r)));
  const redact = await redactorFor({ path: target });
  try {
    return await runCommand(parsed, redact);
  } catch (err) {
    if (err?.message) err.message = redact(err.message);
    throw err;
  }
}

async function runCommand(parsed, redact) {
  const { cmd, rest, json, force, wait } = parsed;
  let out;
  switch (cmd) {
    case 'doctor':
      if (parsed.migrate) await migrateResources(repoPath(rest[0]));
      out = await doctor(repoPath(rest[0]), { features: parsed.features });
      break;
    case 'status': {
      const loaded = await loadBoard(repoPath(rest[0]));
      const board = await attachLaneSuggestions(loaded, (lane) => suggestLaneResources(loaded.root, lane.index));
      out = {
        ...board,
        lanes: board.lanes.map((lane) => {
          const proc = getProc(board.root, lane.path || lane.index);
          return { ...lane, pid: proc?.pid };
        }),
        // Steps Plenum is applying right now (starting, repointing, stopping instances), or null.
        reconcile: getReconcileState(board.root),
      };
      break;
    }
    case 'usage':
      out = laneUsageSummary(await sampleUsage(repoPath(rest[0])));
      break;
    case 'up':
      out = await up(
        repoPath(rest[1]),
        laneIndex(rest[0]),
        { ...(force ? { force: true } : {}), ...(wait ? { wait: true } : {}), ...(parsed.with ? { resources: parsed.with } : {}) },
      );
      break;
    case 'down':
      out = await down(repoPath(rest[1]), laneIndex(rest[0]));
      if (out?.needsConfirm) {
        refuseProtectedStop(out, await dependentLaneNames(repoPath(rest[1]), out.dependents), json);
      }
      break;
    case 'test':
      out = await runTest(repoPath(rest[1]), laneIndex(rest[0]));
      break;
    case 'exec':
      if (!parsed.command?.trim()) throw Object.assign(new Error("command required: plenum exec <lane> -- '<command>'"), { exitCode: 2 });
      out = await runExec(repoPath(rest[1]), laneIndex(rest[0]), parsed.command);
      break;
    case 'verify': {
      const timeoutSec = parsed.timeout != null ? Number(parsed.timeout) : 120;
      const timeoutMs = Number.isFinite(timeoutSec) && timeoutSec > 0 ? timeoutSec * 1000 : 120_000;
      out = await verifyLanes(repoPath(rest[0]), { lanes: parsed.lanes, timeoutMs });
      break;
    }
    case 'ports': {
      let targetLane = parsed.lane != null ? laneIndex(parsed.lane) : null;
      let targetPath = rest[1];
      if (targetLane == null) {
        if (rest[0] != null && /^-?\d+$/.test(rest[0])) {
          targetLane = laneIndex(rest[0]);
        } else {
          targetLane = 0;
          if (rest[0] != null) targetPath = rest[0];
        }
      } else if (rest[0] != null && !rest[1]) {
        targetPath = rest[0];
      }
      const data = await resolveLanePortsData(repoPath(targetPath), targetLane);
      const formatted = formatPortsOutput(data, {
        format: parsed.format || 'json',
        varName: parsed.varName || 'plenumPorts',
      });
      const writeResult = parsed.write ? writePortsFileIdempotent(parsed.write, formatted) : null;
      out = {
        lane: data.laneIndex,
        slot: data.slot,
        offset: data.offset,
        ports: data.ports,
        urls: data.urls,
        formatted,
        ...(writeResult ? { writeResult } : {}),
      };
      break;
    }
    case 'origins':
      out = await buildOrigins(repoPath(rest[0]), {
        slots: parsed.slots != null ? Number(parsed.slots) : undefined,
        includeHidden: Boolean(parsed.all),
        format: parsed.format || 'text',
      });
      break;
    case 'shared': {
      const sub = rest[0] || 'status';
      const root = repoPath(rest[1]);
      if (sub === 'up') out = await sharedUp(root);
      else if (sub === 'down') out = await sharedDown(root);
      else if (sub === 'restart') out = await sharedRestart(root);
      else if (sub === 'logs') out = readSharedLogs(root);
      else if (sub === 'status') out = await sharedStatus(root, null, { probeExternal: true });
      else throw Object.assign(new Error(`unknown shared action: ${sub}`), { exitCode: 2 });
      break;
    }
    case 'create':
      if (!rest[0]) throw new Error('name required');
      out = await createLane(repoPath(rest[1]), { name: rest[0], branch: laneBranchName(readAgentConventions(), rest[0], parsed.type) });
      break;
    case 'repair': {
      const idx = laneIndex(rest[0]);
      out = { ...(await repairLane(repoPath(rest[1]), idx)), repairedLane: idx };
      break;
    }
    case 'remove':
      out = await removeLane(repoPath(rest[1]), laneIndex(rest[0]), force ? { force: true } : {});
      break;
    default:
      throw Object.assign(new Error(`unknown command: ${cmd}`), { exitCode: 2 });
  }

  out = redactDeep(out, redact);
  if (json) console.log(JSON.stringify(out));
  else printHuman(cmd, out);
  if (cmd === 'verify' && !out.ok) {
    throw Object.assign(new Error(''), { exitCode: 1, silent: true });
  }
  if (cmd === 'exec' && !out.ok) {
    throw Object.assign(new Error(''), { exitCode: out.code || 1, silent: true });
  }
  return out;
}

/** Run the CLI as a process: node (`plenum.mjs`) or the Plenum app with `--plenum-cli` (electron/entry.mjs). */
export function runCli(argv = process.argv) {
  // One-shot commands exit now; lane readiness monitors would otherwise keep the CLI alive.
  // Pipes are async on macOS: exiting before they drain cut `--json` output off at 8 KB.
  const exitFlushed = (code) => process.stdout.write('', () => process.stderr.write('', () => process.exit(code)));
  // MCP lives until the client hangs up (Electron never exits on an empty event loop, and
  // swallows EPIPE where node would crash).
  if (argv[2] === 'mcp') process.stdin.once('end', () => exitFlushed(0));
  process.stdout.on('error', () => process.exit(1));
  main(argv).then(() => { if (argv[2] !== 'mcp') exitFlushed(0); }).catch((err) => {
    if (err?.silent) {
      exitFlushed(err.exitCode || 1);
      return;
    }
    if (err?.code === 'PORT_IN_USE') {
      const hint = err.canReassign
        ? 'Stop the conflicting process or start a new slot from Plenum.'
        : 'Stop the conflicting process or update ports.expose in .plenum/lane.yaml.';
      console.error(`${err.message}\n${hint}`);
    } else {
      console.error(err.message || err);
    }
    exitFlushed(err.exitCode || 1);
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) runCli(process.argv);

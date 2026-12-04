#!/usr/bin/env node
// The launcher sets this so Electron runs us as node; lane commands must not inherit it.
delete process.env.ELECTRON_RUN_AS_NODE;
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { doctor } from '../electron/lane/doctor.mjs';
import {
  up,
  down,
  test as runTest,
  getProc,
  sharedUp,
  sharedDown,
  sharedRestart,
  sharedStatus,
  readSharedLogs,
} from '../electron/lane/supervisor.mjs';
import { loadBoard } from '../electron/git/board.mjs';
import { createLane, removeLane } from '../electron/git/ops.mjs';

export const USAGE = `Usage:
  plenum doctor [path]
  plenum status [path]
  plenum up <lane> [--force] [--wait]
  plenum down <lane>
  plenum test <lane>
  plenum shared <up|down|restart|status|logs> [path]
  plenum create <name>
  plenum remove <lane> [--force]
  plenum mcp

Options:
  --json    print JSON
  --force   skip drift gate on up; allow remove when not safe
  --wait    wait for lane readiness checks on up
`;

/** @param {string[]} argv */
export function parseArgs(argv) {
  const args = argv.slice(2);
  let json = false;
  let force = false;
  let wait = false;
  const positional = [];
  for (const a of args) {
    if (a === '--json') json = true;
    else if (a === '--force') force = true;
    else if (a === '--wait') wait = true;
    else if (a === '--help' || a === '-h') positional.push('help');
    else positional.push(a);
  }
  const [cmd, ...rest] = positional;
  return { cmd: cmd || null, rest, json, force, wait };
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

function printHuman(cmd, data) {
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
    console.log(data.canAccept ? '(can accept)' : '(cannot accept yet)');
    if (data.agentPrompt) {
      console.log('');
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
      const run = lane.runnable
        ? (lane.running ? `${lane.state || 'running'} pid=${lane.pid ?? '?'}` : 'stopped')
        : 'no-manifest';
      const role = lane.isPrimary ? 'protected' : (lane.prepared ? 'lane' : 'worktree');
      const slot = lane.portSlot != null ? `slot=${lane.portSlot}` : 'slot=-';
      console.log(`  [${lane.index}] ${lane.name}  ${lane.readiness}  ${role}  ${slot}  ${run}`);
    }
    return;
  }
  if (cmd === 'up' || cmd === 'down') {
    if (!data) {
      console.log('not running');
      return;
    }
    console.log(`${cmd} lane=${data.laneIndex ?? '?'} slot=${data.portSlot ?? '-'} pid=${data.pid} running=${data.running} state=${data.state || (data.running ? 'ready' : 'stopped')}`);
    for (const [name, url] of Object.entries(data.urls || {})) console.log(`  ${name}: ${url}`);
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
  if (cmd === 'test') {
    console.log(`ok=${data.ok} code=${data.code}`);
    for (const line of data.log || []) console.log(line);
    return;
  }
  if (cmd === 'create' || cmd === 'remove') {
    console.log(`${data.repoName}: ${data.lanes.length} lane(s)`);
    for (const lane of data.lanes) console.log(`  [${lane.index}] ${lane.name}`);
    return;
  }
  console.log(JSON.stringify(data, null, 2));
}

/** @param {string[]} argv */
export async function main(argv = process.argv) {
  const { cmd, rest, json, force, wait } = parseArgs(argv);
  if (!cmd || cmd === 'help') {
    process.stdout.write(USAGE);
    if (!cmd) throw Object.assign(new Error('command required'), { exitCode: 2 });
    return null;
  }

  if (cmd === 'mcp') {
    const { startStdio } = await import('../electron/mcp/server.mjs');
    startStdio();
    return null;
  }

  let out;
  switch (cmd) {
    case 'doctor':
      out = await doctor(repoPath(rest[0]));
      break;
    case 'status': {
      const board = await loadBoard(repoPath(rest[0]));
      out = {
        ...board,
        lanes: board.lanes.map((lane) => {
          const proc = getProc(board.root, lane.path || lane.index);
          return { ...lane, pid: proc?.pid };
        }),
      };
      break;
    }
    case 'up':
      out = await up(
        repoPath(rest[1]),
        laneIndex(rest[0]),
        { ...(force ? { force: true } : {}), ...(wait ? { wait: true } : {}) },
      );
      break;
    case 'down':
      out = await down(repoPath(rest[1]), laneIndex(rest[0]));
      break;
    case 'test':
      out = await runTest(repoPath(rest[1]), laneIndex(rest[0]));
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
      out = await createLane(repoPath(rest[1]), { name: rest[0] });
      break;
    case 'remove':
      out = await removeLane(repoPath(rest[1]), laneIndex(rest[0]), force ? { force: true } : {});
      break;
    default:
      throw Object.assign(new Error(`unknown command: ${cmd}`), { exitCode: 2 });
  }

  if (json) console.log(JSON.stringify(out));
  else printHuman(cmd, out);
  return out;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  // One-shot commands exit now; lane readiness monitors would otherwise keep the CLI alive.
  // Pipes are async on macOS: exiting before they drain cut `--json` output off at 8 KB.
  const exitFlushed = (code) => process.stdout.write('', () => process.stderr.write('', () => process.exit(code)));
  main(process.argv).then(() => { if (process.argv[2] !== 'mcp') exitFlushed(0); }).catch((err) => {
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

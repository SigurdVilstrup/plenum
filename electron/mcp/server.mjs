#!/usr/bin/env node
/**
 * Minimal MCP stdio JSON-RPC server (newline-delimited).
 * Tools: PRODUCT table only - no git commit/push.
 */
import readline from 'node:readline';
import path from 'node:path';
import fs from 'node:fs';
import { manifestPath } from '../paths.mjs';
import { doctor, acceptManifest } from '../lane/doctor.mjs';
import { loadManifest, manifestReference } from '../lane/manifest.mjs';
import { getMap, listAgentKeys, validateSecretKey } from '../lane/secrets.mjs';
import {
  up,
  down,
  test as runTest,
  readLogs,
  sharedStatus,
  sharedUp,
  sharedDown,
  readSharedLogs,
  getInstances,
  canonicalPath,
  baselineOwner,
  dependentLaneNames,
  rowState,
  resourceOf,
} from '../lane/supervisor.mjs';
import { loadBoard } from '../git/board.mjs';
import { laneUsageSummary, sampleUsage } from '../lane/usage.mjs';
import { createLane, removeLane } from '../git/ops.mjs';
import { git } from '../git/run.mjs';
import { getAgentSettings } from '../agents/settings.mjs';
import { refusal } from '../agents/gate.mjs';

const PROTOCOL = '2024-11-05';
const SERVER_INFO = { name: 'plenum', version: '0.1.0' };

const TOOLS = [
  {
    name: 'repo.doctor',
    description:
      'Scan the repo and propose a lane manifest plus diff (when .plenum/lane.yaml exists), origin audit, frontends, and agentPrompt. Always read agentPrompt after this call — the recipe alone does not make parallel lanes work; follow the prompt to wire the app. Writes nothing unless write is true, and then only when the repo has no lane.yaml yet (writes .plenum/lane.yaml and ensures local .plenum markers are in .gitignore).',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Repo root (default: cwd)' },
        write: { type: 'boolean', description: 'Write the proposed lane.yaml and ensure local .plenum markers are in .gitignore (only if none exists and the user allows it)' },
      },
    },
  },
  {
    name: 'lane.create',
    description: 'Create a feature lane (worktree + prereq/setup + env.copy of listed files from Protected). Does not invent .env files or inject Settings → Secrets — those env.from values are applied later on lane.up / lane.test. Or with existing: true open a branch that already exists as a lane.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Feature name (default with existing: the branch\'s last path segment)' },
        path: { type: 'string', description: 'Repo root (default: cwd)' },
        base: { type: 'string', description: 'Branch name (default: feat/<name>; required with existing)' },
        existing: { type: 'boolean', description: 'Open the existing local branch in `base` as a lane instead of creating a new one' },
      },
    },
  },
  {
    name: 'lane.up',
    description: 'Start the lane run command under the supervisor. Injects env.from secrets from Settings → Secrets into the process env (values never returned here). When lane.yaml declares resources, pass resources to pick the ones this lane runs itself (the rest are borrowed from a running instance); omit it to use the lane\'s saved choice, or all of them the first time. The result can carry warnings ({ code, message }) while the lane still runs: switch-failed (a changed set could not be applied; the lane keeps running as before) and resources-invalid (the resources block is invalid, so the run command started instead). lane.status lists them per lane.',
    inputSchema: {
      type: 'object',
      properties: {
        lane: { type: ['integer', 'string'], description: 'Lane index' },
        path: { type: 'string', description: 'Repo root (default: cwd)' },
        resources: { type: 'array', items: { type: 'string' }, description: 'Resource names the lane runs itself (at least one that is not shared). Unknown names are rejected with the valid ones. Changing a running lane\'s set is allowed.' },
        force: { type: 'boolean', description: 'Not available to agents: a forced start is always refused. Ask the user to start the lane from the Plenum board.' },
        wait: { type: 'boolean', description: 'Wait for lane readiness checks (if configured) before returning' },
      },
      required: ['lane'],
    },
  },
  {
    name: 'lane.down',
    description: 'Stop the lane processes.',
    inputSchema: {
      type: 'object',
      properties: {
        lane: { type: ['integer', 'string'], description: 'Lane index' },
        path: { type: 'string', description: 'Repo root (default: cwd)' },
      },
      required: ['lane'],
    },
  },
  {
    name: 'lane.test',
    description: 'Run the lane test command. Injects env.from secrets from Settings → Secrets into the process env (values never returned here).',
    inputSchema: {
      type: 'object',
      properties: {
        lane: { type: ['integer', 'string'], description: 'Lane index' },
        path: { type: 'string', description: 'Repo root (default: cwd)' },
      },
      required: ['lane'],
    },
  },
  {
    name: 'lane.status',
    description: 'Compact board status by default (lanes, ports, URLs, running/readiness, shared). Pass usage: true for memory and CPU per lane and where it comes from. When lane.yaml declares resources, each running lane lists resources: [{ name, source: own|protected|baseline|shared, state }] and instances lists who runs what. Pass detail: true for full commits, branches, and dirtyFiles.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Repo root (default: cwd)' },
        detail: { type: 'boolean', description: 'Include commits, branches, and dirtyFiles (default: false)' },
        usage: { type: 'boolean', description: 'Add memory and CPU per lane (takes about a second). Counts what Plenum started, processes working in the lane folder that it did not start (consoles, servers an agent ran), and Docker containers tied to the lane.' },
      },
    },
  },
  {
    name: 'lane.remove',
    description: 'Remove a lane worktree. Refuses when the lane is not safe to remove.',
    inputSchema: {
      type: 'object',
      properties: {
        lane: { type: ['integer', 'string'], description: 'Lane index' },
        path: { type: 'string', description: 'Repo root (default: cwd)' },
        force: { type: 'boolean', description: 'Not available to agents: a forced remove is always refused. Ask the user to remove an unsafe lane from the Plenum board.' },
      },
      required: ['lane'],
    },
  },
  {
    name: 'lane.logs',
    description: 'Read the tail of a lane run log.',
    inputSchema: {
      type: 'object',
      properties: {
        lane: { type: ['integer', 'string'], description: 'Lane index' },
        lines: { type: 'integer', description: 'Max trailing lines (default: 200, max: 1000)' },
        path: { type: 'string', description: 'Repo root (default: cwd)' },
      },
      required: ['lane'],
    },
  },
  {
    name: 'shared.status',
    description: 'Status of the repo-level shared infrastructure service.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Repo root (default: cwd)' } },
    },
  },
  {
    name: 'shared.up',
    description: 'Start the repo-level shared infrastructure service and wait for readiness.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Repo root (default: cwd)' } },
    },
  },
  {
    name: 'shared.down',
    description: 'Stop the repo-level shared infrastructure service.',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Repo root (default: cwd)' } },
    },
  },
  {
    name: 'shared.logs',
    description: 'Read the tail of the repo-level shared infrastructure log.',
    inputSchema: {
      type: 'object',
      properties: {
        lines: { type: 'integer', description: 'Max trailing lines (default: 200, max: 1000)' },
        path: { type: 'string', description: 'Repo root (default: cwd)' },
      },
    },
  },
  {
    name: 'secrets.get',
    description:
      'Return env.from secret values from Settings → Secrets for interactive testing (e.g. sign-in). Requires Settings → Agents → Expose secret values to agents = Allow (default Never), and Agents can read turned on for each key in Settings → Secrets (default off). Pass explicit key or keys listed in this repo\'s env.from — never returns undeclared keys or a bulk dump. Do not echo values in chat, logs, or commits; prefer lane.up / lane.test process injection when that is enough.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Repo root or lane worktree (default: cwd). Resolved to the Protected/primary root for the secrets store.' },
        key: { type: 'string', description: 'One env.from secret name to read' },
        keys: { type: 'array', items: { type: 'string' }, description: 'env.from secret names to read (max 32; combined with key when both set)' },
      },
    },
  },
  {
    name: 'manifest.reference',
    description: 'Return the authoritative .plenum/lane.yaml schema (including env.copy vs env.from secrets), supported YAML subset, template helpers, and auto-exported PLENUM_* env variables for this Plenum version. Does not include secret values; use secrets.get when Agents → Expose secret values is Allow.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
];

export function toolNames() {
  return TOOLS.map((t) => t.name);
}

function repoPath(raw) {
  return path.resolve(raw || process.cwd());
}

function laneIndex(raw) {
  if (raw == null || raw === '') throw new Error('lane required');
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`invalid lane: ${raw}`);
  return n;
}

function resourceNames(raw) {
  if (!Array.isArray(raw) || raw.some((n) => typeof n !== 'string')) throw new Error('resources must be a list of resource names');
  return raw;
}

function clampLogLines(raw) {
  const n = raw == null ? 200 : Number(raw);
  if (!Number.isFinite(n) || n < 1) return 200;
  return Math.min(1000, Math.floor(n));
}

/** Secrets are stored per Protected/primary root; resolve worktrees via git-common-dir. */
async function resolveSecretsRoot(root) {
  try {
    const common = (await git(['rev-parse', '--path-format=absolute', '--git-common-dir'], root)).trim();
    if (common && path.basename(common) === '.git') return path.dirname(common);
  } catch { /* non-git fixture */ }
  return root;
}

/** Explicit key names only — never an implicit dump of all env.from. */
function parseSecretGetKeys(args) {
  const raw = [];
  if (args?.key != null && String(args.key).trim()) raw.push(String(args.key));
  if (Array.isArray(args?.keys)) {
    for (const k of args.keys) {
      if (k != null && String(k).trim()) raw.push(String(k));
    }
  }
  const keys = [...new Set(raw.map((k) => validateSecretKey(k)))];
  if (!keys.length) {
    throw new Error('secrets.get requires key or keys (explicit env.from names; it never returns all secrets).');
  }
  if (keys.length > 32) throw new Error('secrets.get accepts at most 32 keys per call.');
  return keys;
}

/**
 * Running resource instances as `{ resource, owner, startedBy, state }`. `owner` is `protected`, `baseline`
 * (Plenum's own copy), `shared`, or the lane's name. `rows` is `getInstances(root)`.
 */
export function instanceSummary(root, rows, lanes = []) {
  const top = canonicalPath(root);
  const names = new Map(lanes.map((l) => [canonicalPath(l.path), l.name]));
  return Object.entries(rows).map(([key, i]) => {
    const ownerPath = key.slice(0, key.lastIndexOf('::'));
    const owner = i.shared ? 'shared'
      : ownerPath === top ? 'protected'
        : ownerPath === baselineOwner(top) ? 'baseline'
          : (names.get(ownerPath) ?? path.relative(top, ownerPath));
    return {
      resource: i.resource ?? resourceOf(key),
      owner,
      startedBy: i.startedBy ?? 'plenum',
      state: rowState(i),
    };
  });
}

/** `instances` (from `instanceSummary`) is added only when the repo declares resources; legacy output is unchanged. */
export function compactBoardStatus(board, instances = null) {
  const declared = Boolean(board.manifestSummary?.resources?.length);
  return {
    repoName: board.repoName,
    root: board.root,
    teamBranch: board.teamBranch,
    hasManifest: board.hasManifest,
    shared: board.shared,
    manifestSummary: board.manifestSummary,
    lanes: (board.lanes || []).map((l) => ({
      index: l.index,
      name: l.name,
      branch: l.branch,
      path: l.path,
      isPrimary: l.isPrimary,
      prepared: l.prepared,
      runnable: l.runnable,
      readiness: l.readiness,
      dirty: l.dirty,
      ahead: l.ahead,
      behind: l.behind,
      portSlot: l.portSlot,
      ports: l.ports,
      urls: l.urls,
      running: l.running,
      ready: l.ready,
      state: l.state,
      ...(l.slotOverflow ? { slotOverflow: true } : {}),
      ...(l.error ? { error: l.error } : {}),
      ...(l.resources?.length ? { resources: l.resources.map(({ name, source, state }) => ({ name, source, state })) } : {}),
      ...(l.warnings?.length ? { warnings: l.warnings.map(({ code, message }) => ({ code, message })) } : {}),
    })),
    ...(declared ? { instances: instances ?? [] } : {}),
  };
}

function textResult(data) {
  return {
    content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }],
  };
}

function errorResult(err) {
  return {
    isError: true,
    content: [{ type: 'text', text: err?.message || String(err) }],
  };
}

/** @param {string} name @param {Record<string, unknown>} [args] */
export async function callTool(name, args = {}) {
  const refused = refusal(name, args, getAgentSettings());
  if (refused) throw new Error(refused);
  switch (name) {
    case 'repo.doctor': {
      const root = repoPath(args.path);
      const result = await doctor(root);
      if (!args.write) return textResult(result);
      if (fs.existsSync(manifestPath(root))) {
        throw new Error('Refused: this repo already has lane setup. Agents can create it but not replace it; the user edits .plenum/lane.yaml themselves.');
      }
      if (!result.canAccept) {
        throw new Error(`Can't write lane setup yet:\n${result.findings.join('\n')}`);
      }
      await acceptManifest(root, result.proposedYaml, { createOnly: true });
      return textResult({ ...result, written: manifestPath(root) });
    }
    case 'lane.create': {
      const existing = args.existing === true;
      if (!args.name && !existing) throw new Error('name required');
      return textResult(await createLane(repoPath(args.path), {
        name: args.name ? String(args.name) : undefined,
        branch: args.base != null ? String(args.base) : undefined,
        existing,
      }));
    }
    case 'lane.up':
      return textResult(await up(
        repoPath(args.path),
        laneIndex(args.lane),
        {
          ...(args.force ? { force: true } : {}),
          ...(args.wait ? { wait: true } : {}),
          ...(args.resources !== undefined ? { resources: resourceNames(args.resources) } : {}),
        },
      ));
    case 'lane.down': {
      const root = repoPath(args.path);
      const res = await down(root, laneIndex(args.lane));
      if (res?.needsConfirm) {
        const names = await dependentLaneNames(root, res.dependents);
        throw new Error(`Can't stop Protected while ${names.join(', ')} use its backend. Ask the user to stop it from the Plenum board, which moves those lanes to a shared backend first, or stop the lanes with lane.down.`);
      }
      return textResult(res);
    }
    case 'lane.test':
      return textResult(await runTest(repoPath(args.path), laneIndex(args.lane)));
    case 'lane.status': {
      const board = await loadBoard(repoPath(args.path), args.detail ? undefined : { tier: 'local' });
      const usage = args.usage ? laneUsageSummary(await sampleUsage(board.root)) : null;
      if (args.detail) return textResult(usage ? { ...board, usage } : board);
      const rows = board.manifestSummary?.resources?.length ? getInstances(board.root) : {};
      const compact = compactBoardStatus(board, instanceSummary(board.root, rows, board.lanes));
      return textResult(usage ? { ...compact, usage } : compact);
    }
    case 'lane.remove':
      return textResult(await removeLane(
        repoPath(args.path),
        laneIndex(args.lane),
        args.force ? { force: true } : {},
      ));
    case 'lane.logs':
      return textResult(readLogs(repoPath(args.path), laneIndex(args.lane), { maxLines: clampLogLines(args.lines) }));
    case 'shared.status':
      return textResult(await sharedStatus(repoPath(args.path), null, { probeExternal: true }));
    case 'shared.up':
      return textResult(await sharedUp(repoPath(args.path), { wait: true }));
    case 'shared.down':
      return textResult(await sharedDown(repoPath(args.path)));
    case 'shared.logs':
      return textResult(readSharedLogs(repoPath(args.path), { maxLines: clampLogLines(args.lines) }));
    case 'secrets.get': {
      const top = await resolveSecretsRoot(repoPath(args.path));
      const requested = parseSecretGetKeys(args);
      if (!fs.existsSync(manifestPath(top))) {
        throw new Error('No .plenum/lane.yaml — declare secret names under env.from before reading them.');
      }
      const manifest = await loadManifest(manifestPath(top));
      const allowed = new Set(
        (manifest.env?.from || []).map((k) => String(k || '').trim()).filter(Boolean),
      );
      const undeclared = requested.filter((k) => !allowed.has(k));
      if (undeclared.length) {
        throw new Error(
          `Refused: ${undeclared.join(', ')} ${undeclared.length === 1 ? 'is' : 'are'} not listed in env.from. Add the name in .plenum/lane.yaml (Settings → Lane) first.`,
        );
      }
      const agentKeys = new Set(await listAgentKeys(top));
      const locked = requested.filter((k) => !agentKeys.has(k));
      if (locked.length) {
        throw new Error(
          `Refused: agents can't read ${locked.join(', ')}. The user can turn on Agents can read for ${locked.length === 1 ? 'it' : 'each one'} in Plenum → Settings → Secrets.`,
        );
      }
      return textResult(await getMap(top, requested));
    }
    case 'manifest.reference':
      return textResult(manifestReference());
    default:
      throw new Error(`unknown tool: ${name}`);
  }
}

/** Handle one JSON-RPC request object. Returns response or null for notifications. */
export async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return null;
  const { id, method, params } = msg;

  // notifications have no id
  if (id === undefined) return null;

  try {
    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: PROTOCOL,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      };
    }
    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
    }
    if (method === 'tools/call') {
      const name = params?.name;
      const args = params?.arguments ?? {};
      try {
        const result = await callTool(name, args);
        return { jsonrpc: '2.0', id, result };
      } catch (err) {
        return { jsonrpc: '2.0', id, result: errorResult(err) };
      }
    }
    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32603, message: err?.message || String(err) },
    };
  }
}

function write(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

/** Start newline-delimited JSON-RPC over stdin/stdout. */
export function startStdio() {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch (err) {
      write({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: `Parse error: ${err.message}` },
      });
      return;
    }
    Promise.resolve(handleMessage(msg))
      .then((res) => { if (res) write(res); })
      .catch((err) => {
        process.stderr.write(`${err?.message || err}\n`);
        if (msg.id !== undefined) {
          write({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32603, message: err?.message || String(err) },
          });
        }
      });
  });
}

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
import { SETUP_FEATURES, normalizeFeatures } from '../lane/agent-prompt.mjs';
import { loadManifest, manifestReference } from '../lane/manifest.mjs';
import { getMap, isInternalRoot, listAgentKeys, listKeys, secretsFilePath, validateSecretKey } from '../lane/secrets.mjs';
import { makeRedactor, redactDeep } from '../lane/redact.mjs';
import {
  up,
  down,
  test as runTest,
  exec as runExec,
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
  suggestLaneResources,
} from '../lane/supervisor.mjs';
import { loadBoard } from '../git/board.mjs';
import { attachLaneSuggestions } from '../lane/suggest-resources.mjs';
import { laneUsageSummary, sampleUsage } from '../lane/usage.mjs';
import { createLane, removeLane, finishLane, finishLaneCleanup, commitLane } from '../git/ops.mjs';
import { rememberSquashConflict } from '../git/conflict.mjs';
import { checkCommit } from '../git/commit-check.mjs';
import { readAgentConventions, laneBranchName } from '../team/free.mjs';
import { teamDir } from '../team/account.mjs';
import { git } from '../git/run.mjs';
import { getAgentSettings } from '../agents/settings.mjs';
import { lanePolicyText, readLanePolicy } from '../agents/lane-policy.mjs';
import { refusal } from '../agents/gate.mjs';
import { appRunning, createOrReuse, waitFor } from '../agents/approvals.mjs';

const PROTOCOL = '2024-11-05';
const SERVER_INFO = { name: 'plenum', version: '0.1.0' };

/** Sent on initialize; clients show it to the model alongside the tool list. */
export const INSTRUCTIONS = [
  'Plenum runs this repo\'s lanes (git worktrees) and holds its secrets.',
  'Secrets: passwords, API keys and test logins live encrypted in Plenum (Settings → Secrets), listed by name under env.from in .plenum/lane.yaml. The way to use one is through Plenum: refer to it by its env var name inside a command Plenum runs, with lane.exec (any one-off command, e.g. a Playwright login test or `curl -u "$API_USER:$API_PASS" …`), lane.test or lane.up. Plenum puts the value in that process\'s environment, and everything Plenum returns shows [secret:NAME] instead of the value.',
  'Never ask the user to paste a secret into chat, never write a value into a file or commit, and don\'t read .env files or process environments to find one. If a name is missing, ask the user to add it in Plenum → Settings → Secrets.',
  'secrets.get returns raw values only when the user has turned that on for a key. It is a last resort for when a value must be typed by hand; prefer lane.exec.',
].join('\n\n');

/** INSTRUCTIONS plus the user's synced rule for new lanes, read fresh for each client. */
export function instructions(dir) {
  const lanes = lanePolicyText(readLanePolicy(dir));
  return lanes ? `${INSTRUCTIONS}\n\n${lanes}` : INSTRUCTIONS;
}

const TOOLS = [
  {
    name: 'repo.doctor',
    description:
      'Scan the repo and propose a lane manifest plus diff (when .plenum/lane.yaml exists), origin audit, frontends, and agentPrompt. agentPrompt covers the setup features in `features` (default: detectedFeatures, what the scan found); the result lists both. Always read agentPrompt after this call — the recipe alone does not make parallel lanes work; follow the prompt to wire the app. Writes nothing unless write is true, and then only when the repo has no lane.yaml yet (writes .plenum/lane.yaml and ensures local .plenum markers are in .gitignore).',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Repo root (default: cwd)' },
        features: {
          type: 'array',
          items: { type: 'string', enum: SETUP_FEATURES },
          description: 'Setup features agentPrompt covers: ports (always on), shared (shared DB/infra), resources (multi-app slices), secrets (env.from / env.copy), data (migrations), origins (CORS/OAuth). Omit to use what the scan detects.',
        },
        write: { type: 'boolean', description: 'Write the proposed lane.yaml and ensure local .plenum markers are in .gitignore (only if none exists and the user allows it)' },
      },
    },
  },
  {
    name: 'lane.create',
    description: 'Create a feature lane (worktree + prereq/setup + env.copy of listed files from Protected). Does not invent .env files or inject Settings → Secrets — those env.from values are applied later on lane.up / lane.test. Or with existing: true open a branch that already exists as a lane. Returns only the new lane (index, name, branch, path, prepared, readiness, plus portSlot, ports and urls when the repo has lane setup); use its index with lane.up / lane.test, and lane.status for the rest of the board.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Lane name (default with existing: the branch\'s last path segment)' },
        path: { type: 'string', description: 'Repo root (default: cwd)' },
        base: { type: 'string', description: 'Branch name (default: the user\'s branch pattern from Settings → Conventions, e.g. feat/<name>; required with existing)' },
        type: { type: 'string', description: 'Kind of work, used for <type> in the branch pattern when base is omitted, e.g. feat, fix or chore. Must be one of the user\'s branch types; an unknown one is refused with the list. Default: the first type.' },
        existing: { type: 'boolean', description: 'Open the existing local branch in `base` as a lane instead of creating a new one' },
      },
    },
  },
  {
    name: 'lane.up',
    description: 'Start the lane run command under the supervisor. Injects env.from secrets from Settings → Secrets into the process env; the run log shows [secret:NAME] instead of values. When lane.yaml declares resources, pass resources to pick the ones this lane runs itself (the rest are borrowed from a running instance); omit it to use the lane\'s saved choice, or all of them the first time. Pass resources: "suggested" to run the resources the lane\'s changed files map to; call it again after more files change. The result can carry warnings ({ code, message }) while the lane still runs: switch-failed (a changed set could not be applied; the lane keeps running as before) and resources-invalid (the resources block is invalid, so the run command started instead). lane.status lists them per lane, plus suggestedResources when the recipe declares resources.',
    inputSchema: {
      type: 'object',
      properties: {
        lane: { type: ['integer', 'string'], description: 'Lane index' },
        path: { type: 'string', description: 'Repo root (default: cwd)' },
        resources: { description: 'Resource names the lane runs itself (at least one that is not shared), or the string "suggested" to apply the current suggestion from changed files. Unknown names are rejected with the valid ones. Changing a running lane\'s set is allowed. After more files change, pass "suggested" again.', oneOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string', enum: ['suggested'] }] },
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
    description: 'Run the lane test command. Injects env.from secrets from Settings → Secrets into the process env; output shows [secret:NAME] instead of values.',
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
    name: 'lane.exec',
    description: 'The way to use a secret without seeing it. Run a one-off shell command in the lane folder with the lane\'s env (ports, URLs) and its env.from secrets injected. Refer to secrets by env var name and let the shell expand them, e.g. `npx playwright test e2e/login.spec.ts` (reading process.env.TEST_PASSWORD) or `curl -u "$API_USER:$API_PASS" "$API_URL/me"`. Returns { ok, code, log } with the last 50 output lines, secret values shown as [secret:NAME]. Output is hidden by matching values, so don\'t print a value on purpose (encoded or split) — that defeats it. Not recorded as a test run.',
    inputSchema: {
      type: 'object',
      properties: {
        lane: { type: ['integer', 'string'], description: 'Lane index' },
        command: { type: 'string', description: 'Shell command (bash on macOS/Linux, Git Bash on Windows)' },
        timeoutSec: { type: 'integer', description: 'Kill after this many seconds (default and max: 600)' },
        path: { type: 'string', description: 'Repo root (default: cwd)' },
      },
      required: ['lane', 'command'],
    },
  },
  {
    name: 'lane.status',
    description: 'Compact board status by default (lanes, ports, URLs, running/readiness, shared). Pass usage: true for memory and CPU per lane and where it comes from. When lane.yaml declares resources, each running lane lists resources: [{ name, source: own|protected|baseline|shared, state }] and instances lists who runs what. Feature lanes also list selection (saved owned names, or null) and suggestedResources from the files they changed. Pass detail: true for full commits, branches, and dirtyFiles.',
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
    description: 'Remove a lane worktree. Returns { removed: true, lane: { index, name, branch, path }, lanes: [{ index, name, branch }] }: lanes after the removed one move down an index, so use the returned list (or lane.status) before the next call by index. Refuses when the lane is not safe to remove. Pass force: true (with a short reason) to ask the user to remove an unsafe lane from Plenum: they get a notification and decide; you never remove it yourself.',
    inputSchema: {
      type: 'object',
      properties: {
        lane: { type: ['integer', 'string'], description: 'Lane index' },
        path: { type: 'string', description: 'Repo root (default: cwd)' },
        force: { type: 'boolean', description: 'Ask the user in Plenum to remove a lane that is not safe to remove (unmerged or uncommitted work). Plenum never force-removes for an agent; the user decides.' },
        reason: { type: 'string', description: 'Why the lane can go (shown to the user as your words, up to 200 characters). Only used with force.' },
      },
      required: ['lane'],
    },
  },
  {
    name: 'lane.finish',
    description: 'Finish a lane: merge it into the team branch, then remove its worktree and local branch. Agents get a squash: one commit on the team branch with `message`. A merge commit (mode merge) needs the user to allow merge commits in Settings → Agents. Never pushes. A running lane is stopped once it merges cleanly, and stays stopped if a commit check then refuses the finish. On conflicts nothing changes: ask the user to finish the lane from the Plenum board. Needs Settings → Agents → Merge lanes into the team branch = Allow and Remove lanes = Allow.',
    inputSchema: {
      type: 'object',
      properties: {
        lane: { type: ['integer', 'string'], description: 'Lane index' },
        path: { type: 'string', description: 'Repo root (default: cwd)' },
        mode: { type: 'string', enum: ['squash', 'merge'], description: 'squash (default, what agents get) or merge (needs the user to allow merge commits in Settings → Agents)' },
        message: { type: 'string', description: 'Commit message for the squash commit (required in squash mode)' },
        deleteBranch: { type: 'boolean', description: 'Delete the local branch (default: true)' },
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
      'Last resort: return raw env.from secret values, for when a value must be typed by hand. Prefer lane.exec, which uses the value without showing it to you. Requires Settings → Agents → Expose secret values to agents = Allow (default Never), and Agents can read turned on for each key in Settings → Secrets (default off). Pass explicit key or keys listed in this repo\'s env.from — never returns undeclared keys or a bulk dump. Do not echo values in chat, logs, or commits; prefer lane.up / lane.test process injection when that is enough.',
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
    description: 'Return the authoritative .plenum/lane.yaml schema (including env.copy vs env.from secrets), supported YAML subset, template helpers, and auto-exported PLENUM_* env variables for this Plenum version. Does not include secret values: use secrets by name through lane.exec / lane.test / lane.up.',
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
  if (raw === 'suggested') return 'suggested';
  if (!Array.isArray(raw) || raw.some((n) => typeof n !== 'string')) throw new Error('resources must be a list of resource names, or "suggested"');
  return raw;
}

function clampLogLines(raw) {
  const n = raw == null ? 200 : Number(raw);
  if (!Number.isFinite(n) || n < 1) return 200;
  return Math.min(1000, Math.floor(n));
}

/** The signed-in account's commit rules as saved by the app; the defaults when signed out. */
const agentConventions = () => readAgentConventions(teamDir());

/** Secrets are stored per Protected/primary root; resolve worktrees via git-common-dir. */
async function resolveSecretsRoot(root) {
  let resolved = root;
  try {
    const common = (await git(['rev-parse', '--path-format=absolute', '--git-common-dir'], root)).trim();
    if (common && path.basename(common) === '.git') resolved = path.dirname(common);
  } catch { /* non-git fixture */ }
  if (isInternalRoot(resolved)) throw new Error('Refused: internal Plenum state directory is not a repository.');
  return resolved;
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
      ageHours: l.ageHours ?? null,
      landed: l.readiness === 'safe',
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
      ...(l.suggestedResources ? { selection: l.selection ?? null, suggestedResources: l.suggestedResources, ...(l.suggestedReason ? { suggestedReason: l.suggestedReason } : {}) } : {}),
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

/** lane.create answers with just the new lane; the rest of the board is one lane.status away. */
function createdLaneResult(board) {
  const compact = compactBoardStatus(board);
  const lane = compact.lanes.find((l) => canonicalPath(l.path) === canonicalPath(board.createdPath));
  return textResult(lane ?? { path: board.createdPath });
}

/** lane.remove answers with the removed lane and the lanes left by index (later indexes shift down). */
function removedLaneResult(removed, board) {
  return {
    removed: true,
    lane: removed,
    lanes: (board.lanes || []).map(({ index, name, branch }) => ({ index, name, branch })),
  };
}

function errorResult(err) {
  return {
    isError: true,
    content: [{ type: 'text', text: err?.message || String(err) }],
  };
}

/** Wait settings for lane.remove requests; tests shorten them. */
export const approvalWait = { timeoutMs: 45_000, intervalMs: 500 };

async function askUserToRemove(root, idx, reason) {
  const board = await loadBoard(root, { tier: 'local' });
  const lane = board.lanes.find((l) => l.index === idx);
  if (!lane) throw new Error('Lane not found.');
  if (lane.isPrimary) throw new Error('Can’t remove the protected checkout.');
  const lanePath = canonicalPath(lane.path);
  const req = createOrReuse({ root: canonicalPath(board.root), path: lanePath, branch: lane.branch, head: lane.head || '', reason });
  const done = await waitFor(req.id, approvalWait);
  if (done?.status === 'dismissed') {
    return { removed: false, message: 'The user declined: the lane stays. Don\'t ask again unless they tell you to.' };
  }
  if (done?.status === 'removed') {
    const after = await loadBoard(root, { tier: 'local' });
    if (!after.lanes.some((l) => canonicalPath(l.path) === lanePath)) {
      return removedLaneResult({ index: lane.index, name: lane.name, branch: lane.branch, path: lane.path }, after);
    }
  }
  return { removed: false, requestId: req.id, message: `Asked the user in Plenum (request ${req.id}). Don't poll: tell the user it's waiting for them in Plenum and carry on; call lane.remove with force again only after they say they've handled it.` };
}

/** @param {string} name @param {Record<string, unknown>} [args] */
export async function callTool(name, args = {}) {
  const refused = refusal(name, args, getAgentSettings());
  if (refused) throw new Error(refused);
  switch (name) {
    case 'repo.doctor': {
      const root = repoPath(args.path);
      const result = await doctor(root, { features: args.features });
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
      const branch = args.base != null ? String(args.base)
        : existing ? undefined
        : laneBranchName(agentConventions(), String(args.name).trim(), args.type ? String(args.type) : undefined);
      return createdLaneResult(await createLane(repoPath(args.path), {
        name: args.name ? String(args.name) : undefined,
        branch,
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
    case 'lane.exec': {
      const sec = args.timeoutSec == null ? 600 : Number(args.timeoutSec);
      if (!Number.isFinite(sec) || sec <= 0) throw new Error('timeoutSec must be a positive number');
      return textResult(await runExec(repoPath(args.path), laneIndex(args.lane), args.command, { timeoutMs: Math.min(sec, 600) * 1000 }));
    }
    case 'lane.status': {
      const loaded = await loadBoard(repoPath(args.path), args.detail ? undefined : { tier: 'local' });
      const board = await attachLaneSuggestions(loaded, (lane) => suggestLaneResources(loaded.root, lane.index));
      const usage = args.usage ? laneUsageSummary(await sampleUsage(board.root)) : null;
      if (args.detail) return textResult(usage ? { ...board, usage } : board);
      const rows = board.manifestSummary?.resources?.length ? getInstances(board.root) : {};
      const compact = compactBoardStatus(board, instanceSummary(board.root, rows, board.lanes));
      return textResult(usage ? { ...compact, usage } : compact);
    }
    case 'lane.remove': {
      const root = repoPath(args.path);
      const idx = laneIndex(args.lane);
      // The MCP process never forces a removal: only the user does, in the app.
      try {
        const after = await removeLane(root, idx);
        return textResult(removedLaneResult(after.removedLane, after));
      } catch (err) {
        if (!/^Not safe to remove/.test(err?.message)) throw err;
        const base = err.message.replace(/\s*Pass force to remove anyway\.$/, '');
        if (!appRunning()) throw new Error(`${base} Ask the user to remove this lane from the Plenum board.`);
        if (!args.force) throw new Error(`${base} Pass force: true to ask the user in Plenum.`);
        return textResult(await askUserToRemove(root, idx, args.reason));
      }
    }
    case 'lane.finish': {
      const root = repoPath(args.path);
      const idx = laneIndex(args.lane);
      const mode = args.mode == null ? 'squash' : args.mode;
      if (mode !== 'squash' && mode !== 'merge') throw new Error("mode must be 'squash' or 'merge'");
      const message = typeof args.message === 'string' ? args.message.trim() : '';
      if (mode === 'squash' && !message) throw new Error('message required: squash commits the lane on the team branch with it.');
      const deleteBranch = args.deleteBranch !== false;
      const board = await loadBoard(root, { tier: 'local' });
      const lane = board.lanes.find((l) => l.index === idx);
      if (!lane) throw new Error(`No lane ${idx}.`);
      const target = board.lanes.find((l) => l.branch === board.teamBranch) ?? board.lanes[0];
      const tipOf = () => git(['rev-parse', `refs/heads/${lane.branch}`], root).then((s) => s.trim());
      const tip = await tipOf();
      const teamTip = () => git(['rev-parse', `refs/heads/${board.teamBranch}`], root).then((s) => s.trim());
      const conventions = agentConventions();
      const fromBoard = 'finish this lane from the Plenum board.';
      const warnings = [];
      // Scans for stored secret values and checks commit style; blocking problems stop the finish.
      const check = async ({ lanePath, text, against, tip: upTo }) => {
        let secretMap = {};
        if (conventions.secretCheck !== 'off') {
          try {
            if (isInternalRoot(board.root)) throw new Error('internal root');
            const top = board.root;
            const keys = await listKeys(top);
            secretMap = keys.length ? await getMap(top, keys) : {};
          } catch {
            return { stop: `Can't check this lane for secret values (the secret store can't be read), so it was not finished. Ask the user to ${fromBoard}` };
          }
        }
        const res = await checkCommit({ lanePath, message: text, against, tip: upTo, paths: against ? undefined : [], conventions, secretMap });
        const blocking = res.problems.filter((p) => p.level === 'block');
        warnings.push(...res.problems.filter((p) => p.level !== 'block').map(({ kind, hits, files }) => ({ kind, ...(hits ? { hits } : {}), ...(files ? { files } : {}) })));
        if (blocking.length) return { stop: `Refused by the team's commit checks (${[...new Set(blocking.map((p) => p.kind))].join(', ')}). Ask the user to ${fromBoard}`, message: res.message };
        return { message: res.message };
      };
      const abortStaged = async () => {
        await git(['reset', '--merge'], target.path);
        rememberSquashConflict(target.path, false);
      };
      if (mode === 'merge') {
        // Every commit the merge brings in is checked, and exactly those commits are merged.
        const base = await teamTip();
        const pre = await check({ lanePath: lane.path, text: `Merge branch '${lane.branch}'`, against: base, tip });
        if (pre.stop) throw new Error(pre.stop);
        if ((await teamTip()) !== base) throw new Error(`${board.teamBranch} changed while the lane was checked, so nothing was merged. Try again, or ask the user to ${fromBoard}`);
      }
      try {
        await finishLane(root, idx, { mode, rev: tip, remove: false, deleteRemote: false });
      } catch (err) {
        if (err?.code !== 'CONFLICT') throw err;
        await git(['reset', '--merge'], err.conflictRoot);
        rememberSquashConflict(err.conflictRoot, false);
        throw new Error(`Merge conflicts in ${err.conflicts.join(', ')}. Ask the user to ${fromBoard}`);
      }
      let alreadyMerged = false;
      if (mode === 'squash') {
        // Nothing staged means the lane's changes are already on the team branch.
        alreadyMerged = await git(['diff', '--cached', '--quiet'], target.path).then(() => true, () => false);
        if (!alreadyMerged) {
          const res = await check({ lanePath: target.path, text: message });
          if (res.stop) {
            await abortStaged();
            throw new Error(res.stop);
          }
          try {
            await commitLane(root, target.index, res.message, []);
          } catch (err) {
            throw new Error(`The squash is staged on ${board.teamBranch} and the lane is kept: ${err?.message || err}`);
          }
        }
      }
      // The lane must be exactly what was merged before it is removed.
      const changed = (await tipOf()) !== tip || (await git(['status', '--porcelain'], lane.path)).trim() !== '';
      if (changed) {
        throw new Error(`${board.teamBranch} already has the merge, but the lane changed since, so it was kept. Ask the user to ${fromBoard}`);
      }
      const after = await finishLaneCleanup(root, { branch: lane.branch, mode, remove: true, deleteBranch, deleteRemote: false });
      return textResult({ ...compactBoardStatus(after), ...(alreadyMerged ? { alreadyMerged: true } : {}), ...(warnings.length ? { checkWarnings: warnings } : {}) });
    }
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

const redactors = new Map(); // secrets file -> { stamp, redact }

/**
 * Redactor for every stored secret of the repo at `args.path` (lane worktrees resolve to Protected).
 * Best-effort: with no store, or a locked keychain, nothing is hidden. Lanes can't get values then either.
 */
export async function redactorFor(args) {
  const none = (t) => t;
  try {
    const top = await resolveSecretsRoot(repoPath(args?.path));
    const file = secretsFilePath(top);
    const st = fs.statSync(file, { throwIfNoEntry: false });
    if (!st) return none;
    // Every save is an atomic rename, so a new inode means new values.
    const stamp = `${st.ino}:${st.mtimeMs}`;
    const hit = redactors.get(file);
    if (hit?.stamp === stamp && !(hit.failedAt && Date.now() - hit.failedAt > 30_000)) return hit.redact;
    const keys = await listKeys(top);
    if (!keys.length) {
      redactors.set(file, { stamp, redact: none });
      return none;
    }
    try {
      const redact = makeRedactor(await getMap(top, keys));
      redactors.set(file, { stamp, redact });
      return redact;
    } catch {
      // Locked keychain: lanes can't get values either. Ask again in 30 s, not on every call.
      redactors.set(file, { stamp, redact: none, failedAt: Date.now() });
      return none;
    }
  } catch {
    return none;
  }
}

/** Run a tool; every result and error except secrets.get leaves with values as [secret:NAME]. */
async function callToolRedacted(name, args) {
  if (name === 'secrets.get') return callTool(name, args);
  let result;
  try {
    result = await callTool(name, args);
  } catch (err) {
    const redact = await redactorFor(args);
    throw new Error(redact(err?.message || String(err)));
  }
  return redactDeep(result, await redactorFor(args));
}

const PROMPTS = [
  {
    name: 'setup',
    description: 'Set up Plenum lanes for this repo: write .plenum/lane.yaml and wire the app to the lane ports, covering the features you list.',
    arguments: [
      {
        name: 'features',
        description: `Comma-separated: ${SETUP_FEATURES.join(', ')}. ports is always on. Leave empty to use what the scan detects.`,
        required: false,
      },
    ],
  },
];

/**
 * The `setup` prompt's message: points the agent at repo.doctor with the chosen features.
 * @param {string} [featuresArg] comma list; empty → detected
 */
export function setupPromptText(featuresArg) {
  const list = String(featuresArg ?? '').trim() ? normalizeFeatures(featuresArg) : null;
  const call = list
    ? `call the Plenum MCP tool repo.doctor with features ${JSON.stringify(list)}`
    : 'call the Plenum MCP tool repo.doctor (without features, so it uses what the scan detects)';
  return `Set up Plenum lanes for this repo: ${call}, then follow agentPrompt from the result step by step.`;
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
          capabilities: { tools: {}, prompts: {} },
          serverInfo: SERVER_INFO,
          instructions: instructions(),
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
        const result = await callToolRedacted(name, args);
        return { jsonrpc: '2.0', id, result };
      } catch (err) {
        return { jsonrpc: '2.0', id, result: errorResult(err) };
      }
    }
    if (method === 'prompts/list') {
      return { jsonrpc: '2.0', id, result: { prompts: PROMPTS } };
    }
    if (method === 'prompts/get') {
      if (params?.name !== 'setup') {
        return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown prompt: ${params?.name}` } };
      }
      let text;
      try {
        text = setupPromptText(params?.arguments?.features);
      } catch (err) {
        return { jsonrpc: '2.0', id, error: { code: -32602, message: err.message } };
      }
      return {
        jsonrpc: '2.0',
        id,
        result: { description: PROMPTS[0].description, messages: [{ role: 'user', content: { type: 'text', text } }] },
      };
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

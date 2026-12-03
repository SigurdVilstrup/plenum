import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './run.mjs';
import { loadBoard } from './board.mjs';
import { listConflicts, isConflictError, conflictPayload } from './conflict.mjs';

const OPCODES = new Set(['pick', 'reword', 'edit', 'squash', 'fixup', 'drop', 'break']);

function assertSha(sha) {
  const s = String(sha || '').trim();
  if (!/^[0-9a-f]{7,40}$/i.test(s)) throw new Error('Invalid commit id.');
  return s;
}

/** Validate and normalize a Plenum todo list into git rebase-i lines. */
export function buildTodo(entries) {
  if (!Array.isArray(entries) || !entries.length) throw new Error('Nothing to rebase.');
  const lines = [];
  for (const entry of entries) {
    const op = String(entry?.op || 'pick').toLowerCase();
    if (!OPCODES.has(op)) throw new Error(`Invalid rebase opcode: ${op}`);
    if (op === 'exec' || op === 'x') throw new Error('exec is not allowed.');
    if (op === 'break') {
      lines.push('break');
      continue;
    }
    const sha = assertSha(entry.sha);
    const subject = String(entry.subject || '').replace(/\n/g, ' ').slice(0, 200);
    lines.push(`${op} ${sha} ${subject}`.trim());
  }
  if (!lines.some((l) => !l.startsWith('drop ') && l !== 'break')) {
    throw new Error('All commits were dropped.');
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Run interactive rebase with a controlled one-shot SEQUENCE_EDITOR.
 * `onto` is the upstream; entries are oldest-first todo rows.
 */
export async function rebaseInteractive(root, laneIndex, { onto, entries } = {}) {
  const board = await loadBoard(root);
  const lane = board.lanes.find((l) => l.index === laneIndex);
  if (!lane) throw new Error('Lane not found.');
  if (lane.isPrimary) throw new Error('Protected checkout. Edit history on a feature lane.');
  const target = String(onto || board.teamRef || 'main').trim();
  if (!target || target.startsWith('-') || target.includes('..')) throw new Error('Invalid rebase target.');
  if ((await git(['status', '--porcelain'], lane.path)).trim()) {
    throw new Error('Commit or stash before editing history.');
  }
  const todoBody = buildTodo(entries);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-rebase-i-'));
  const todoFile = path.join(dir, 'plenum-todo');
  const editorScript = path.join(dir, 'seq-editor.mjs');
  fs.writeFileSync(todoFile, todoBody);
  // Editor receives the path git wants written; we overwrite it with our todo only.
  fs.writeFileSync(editorScript, `
import fs from 'node:fs';
const dest = process.argv[2];
const src = ${JSON.stringify(todoFile)};
if (!dest) process.exit(2);
fs.copyFileSync(src, dest);
`);
  const env = {
    GIT_SEQUENCE_EDITOR: `node ${JSON.stringify(editorScript)}`,
    GIT_EDITOR: 'true',
    EDITOR: 'true',
    VISUAL: 'true',
  };
  try {
    await git(['rebase', '-i', target], lane.path, env);
  } catch (e) {
    const conflicts = await listConflicts(lane.path);
    if (conflicts.length || isConflictError(e)) {
      throw conflictPayload(lane.path, conflicts, 'rebase');
    }
    // edit/break stop: no conflicts — surface as rebase-edit so UI shows Amend → Continue.
    const again = await git(['status'], lane.path).catch(() => '');
    if (/rebase in progress|you are currently editing|edit the commit/i.test(again)) {
      throw conflictPayload(lane.path, [], 'rebase-edit');
    }
    throw e;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // Modern git exits 0 when stopped for `edit` / `break` — still surface Amend → Continue.
  const after = await git(['status'], lane.path).catch(() => '');
  if (/rebase in progress|you are currently editing|edit the commit|you are currently editing a commit/i.test(after)) {
    throw conflictPayload(lane.path, [], 'rebase-edit');
  }
  return loadBoard(root);
}

/** List commits oldest-first from onto..HEAD for the Edit history sheet. */
export async function listRebaseRange(root, laneIndex, { onto, limit = 50 } = {}) {
  const board = await loadBoard(root);
  const lane = board.lanes.find((l) => l.index === laneIndex);
  if (!lane) throw new Error('Lane not found.');
  const target = String(onto || board.teamRef || 'main').trim();
  const raw = await git([
    'log', '--reverse', '--format=%H\t%s', `${target}..HEAD`, `-n`, String(Math.min(200, Math.max(1, limit))),
  ], lane.path);
  return raw.split(/\n/).filter(Boolean).map((line) => {
    const tab = line.indexOf('\t');
    return { sha: line.slice(0, tab), subject: line.slice(tab + 1), op: 'pick' };
  });
}

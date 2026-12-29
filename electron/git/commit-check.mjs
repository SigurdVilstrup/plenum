// Checks before a commit, from the signed-in account's conventions: message style, trailers, agent credit lines,
// and stored secret values about to be committed. Only key names and file paths leave here.
import fs from 'node:fs';
import path from 'node:path';
import { git } from './run.mjs';

const CONVENTIONAL = /^(feat|fix|perf|refactor|docs|test|chore|style|build|ci|revert)(\([^)\r\n]+\))?!?: \S/;
const TRAILER = /^[A-Za-z][A-Za-z0-9-]*: \S/;
const MIN_SECRET = 6; // shorter values match too much ordinary text
const MAX_FILE = 8 * 1024 * 1024; // larger new files are reported as not checked

export function matchesCommitStyle(message, style) {
  if (style !== 'conventional') return true;
  const subject = String(message ?? '').trim().split('\n')[0];
  return CONVENTIONAL.test(subject) || /^Merge /.test(subject) || /^Revert "/.test(subject);
}

const AGENT_TOOLS = [
  ['claude', 'Claude'],
  ['cursor', 'Cursor'],
  ['copilot', 'Copilot'],
  // Specific product names before vendor domains (openai.com would steal Codex).
  ['codex', 'Codex'],
  ['chatgpt', 'ChatGPT'],
  ['openai', 'OpenAI'],
  ['anthropic', 'Anthropic'],
  ['gemini', 'Gemini'],
  ['google-labs-jules', 'Jules'],
  ['muse', 'Muse'],
  ['windsurf', 'Windsurf'],
  ['cascade', 'Windsurf'],
  ['devin', 'Devin'],
  ['aider', 'Aider'],
  ['amp', 'Amp'],
  ['opencode', 'OpenCode'],
  ['crush', 'Crush'],
  ['openhands', 'OpenHands'],
  ['qwen', 'Qwen Code'],
  ['glm', 'GLM'],
  ['coderabbitai', 'CodeRabbit'],
  ['coderabbit', 'CodeRabbit'],
  ['gpt', 'ChatGPT'],
];
// A name only counts when no letter touches it: "GPT-5" and "qwen3" match, "Ampere" and "museum" don't.
const TOOL_RE = AGENT_TOOLS.map(([k, label]) => [new RegExp(`(?<![a-z])${k}(?![a-z])`, 'i'), label]);

export function toolName(text) {
  const hay = String(text || '');
  return TOOL_RE.find(([re]) => re.test(hay))?.[1] ?? null;
}

// Agent vendors' mail domains. An address here is an agent's only when the name or mailbox names one too,
// so people who work at these companies keep their credit.
const AGENT_DOMAIN = /(^|\.)(anthropic\.com|openai\.com|cursor\.com|github\.com|google\.com|meta\.com|ampcode\.com|opencode\.ai|charm\.land|all-hands\.dev|aider\.chat|z\.ai|alibabacloud\.com|alibaba-inc\.com|codeium\.com|windsurf\.com|cognition\.ai|devin\.ai)$/i;
const CREDIT = /^(co-authored-by|made-with|generated-with|generated-by|assisted-by):\s*(.*)$/i;
// Trailers that only link an agent's session.
const AGENT_ONLY = /^(amp-thread-id|agent-logs-url):/i;

/** The agent a co-author value credits, or null for a person. */
export function agentCoauthor(value) {
  const m = /^(.*?)\s*<([^<>@\s]+)@([^<>\s]+)>\s*$/.exec(value);
  if (!m) return toolName(value); // "Made-with: Cursor", "Assisted-by: GLM-5.1 via Crush"
  const [, name, local, domain] = m;
  const named = toolName(name) || toolName(local);
  // GitHub noreply addresses belong to people unless they are an agent's bot account (or Copilot).
  if (/^users\.noreply\.github\.com$/i.test(domain)) {
    const user = local.replace(/^\d+\+/, '').toLowerCase();
    if (user === 'copilot') return 'Copilot';
    return user.endsWith('[bot]') ? toolName(user) : null;
  }
  return named && (/^no-?reply$/i.test(local) || AGENT_DOMAIN.test(domain)) ? named : null;
}

/** The agent a credit line is for (a co-author or assisted-by trailer, a session link, or a
 * "Generated with <agent>" line), or null when the line is not agent credit. */
export function agentCredit(line) {
  const l = line.trim();
  if (AGENT_ONLY.test(l)) return /^amp-/i.test(l) ? 'Amp' : 'Agent';
  const m = CREDIT.exec(l);
  if (m) return agentCoauthor(m[2]);
  return /^\W*generated (with|by)\b/i.test(l) ? toolName(l) : null;
}

/** Removes agent credit lines (Co-Authored-By: Claude …, 🤖 Generated with …) from a commit message.
 * keep: agents whose lines stay, e.g. ['Claude']. */
export function stripAgentTrailers(message, keep = []) {
  return String(message ?? '').split('\n').filter((l) => {
    const who = agentCredit(l);
    return !who || keep.includes(who);
  }).join('\n')
    .replace(/\n{3,}/g, '\n\n').trimEnd();
}

/** Adds each configured trailer the message doesn't already have. */
export function appendTrailers(message, trailers) {
  const msg = String(message ?? '').trimEnd();
  const have = new Set(msg.split('\n').map((l) => l.trim()));
  const missing = String(trailers ?? '').split('\n').map((l) => l.trim()).filter((l) => l && !have.has(l));
  if (!missing.length) return msg;
  const lines = msg.split('\n');
  // Join an existing trailer block at the end of a multi-paragraph message.
  const endsInTrailers = msg.includes('\n\n') && TRAILER.test(lines[lines.length - 1]);
  return `${msg}${endsInTrailers ? '\n' : '\n\n'}${missing.join('\n')}`;
}

/**
 * Added text per file for what this commit will contain, and new files too large to read.
 * paths: undefined = everything, [] = staged, list = those files.
 * against: a ref; scans instead every commit in against..tip (tip defaults to HEAD), one by one,
 * since a merge brings each of them into the target's history, and their net change too.
 */
async function addedText(lanePath, paths, against, tip = 'HEAD') {
  const out = new Map();
  const unscanned = [];
  const add = (file, text) => out.set(file, (out.get(file) || '') + text);
  // --text: a secret inside a "binary" file is still a secret; --no-textconv: what git stores, not a filter's view.
  const diffArgs = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--text', '-U0'];
  let diff = '';
  // Each commit, plus the net change: a value split over several commits only shows up whole in the latter.
  if (against) {
    diff = (await git(['log', '-p', '-m', '--format=', ...diffArgs.slice(1), `${against}..${tip}`], lanePath))
      + (await git([...diffArgs, `${against}...${tip}`], lanePath));
  }
  else if (Array.isArray(paths) && !paths.length) diff = await git([...diffArgs, '--cached'], lanePath);
  else {
    const scope = Array.isArray(paths) ? ['--', ...paths] : [];
    diff = await git([...diffArgs, 'HEAD', ...scope], lanePath)
      // No commits yet: staged plus unstaged.
      .catch(async () => (await git([...diffArgs, '--cached', ...scope], lanePath)) + (await git([...diffArgs, ...scope], lanePath)));
  }
  let file = null;
  let header = false; // between "diff --git" and the first hunk, where "+++ b/path" names the file
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) { header = true; file = null; }
    else if (line.startsWith('@@')) header = false;
    else if (header && line.startsWith('+++ ')) file = line === '+++ /dev/null' ? null : line.slice(4).replace(/^b\//, '').replace(/\t$/, '');
    else if (!header && file && line.startsWith('+')) add(file, `${line.slice(1)}\n`);
  }
  if (!against && !(Array.isArray(paths) && !paths.length)) {
    const scope = Array.isArray(paths) ? ['--', ...paths] : [];
    const untracked = (await git(['ls-files', '--others', '--exclude-standard', '-z', ...scope], lanePath)).split('\0').filter(Boolean);
    for (const rel of untracked) {
      const abs = path.join(lanePath, rel);
      let st;
      try { st = fs.lstatSync(abs); } catch { continue; } // gone since the listing
      // git commits a symlink as its target path, never the file it points to.
      if (st.isSymbolicLink()) { add(rel, fs.readlinkSync(abs)); continue; }
      if (!st.isFile()) continue;
      const fd = fs.openSync(abs, 'r');
      try {
        const buf = Buffer.alloc(MAX_FILE + 1);
        const n = fs.readSync(fd, buf, 0, buf.length, 0);
        if (n > MAX_FILE) unscanned.push(rel);
        // Invalid UTF-8 becomes U+FFFD without eating the ASCII after it, so values in binary files still match.
        add(rel, buf.subarray(0, Math.min(n, MAX_FILE)).toString('utf8'));
      } finally { fs.closeSync(fd); }
    }
  }
  return { texts: out, unscanned };
}

/** { hits: [{ key, where }], unscanned: [file] } for stored secret values in the message or the changes. */
export async function scanForSecrets({ lanePath, message, paths, against, tip, secretMap }) {
  const values = Object.entries(secretMap || {}).filter(([, v]) => typeof v === 'string' && v.length >= MIN_SECRET);
  if (!values.length) return { hits: [], unscanned: [] };
  const hits = [];
  // A merge also keeps the messages of the commits it brings in.
  const messages = String(message ?? '') + (against ? `\n${await git(['log', '--format=%B', `${against}..${tip || 'HEAD'}`], lanePath)}` : '');
  for (const [key, v] of values) if (messages.includes(v)) hits.push({ key, where: 'message' });
  const { texts, unscanned } = await addedText(lanePath, paths, against, tip);
  for (const [file, text] of texts) {
    for (const [key, v] of values) if (text.includes(v)) hits.push({ key, where: file });
  }
  return { hits, unscanned };
}

export const findSecretValues = async (opts) => (await scanForSecrets(opts)).hits;

/**
 * Everything the renderer needs to decide: the message to commit (with trailers) and problems,
 * each { kind, level: 'block' | 'warn', ... }. Values never appear in the result.
 */
export async function checkCommit({ lanePath, message, paths, against, tip, conventions, secretMap }) {
  const c = conventions;
  const msg = appendTrailers(c.agentTrailers === 'remove' ? stripAgentTrailers(message)
    : c.agentTrailers === 'some' ? stripAgentTrailers(message, c.agentTrailersKeep) : message, c.trailers);
  const problems = [];
  if (c.commitStyle === 'conventional' && c.styleCheck !== 'off' && !matchesCommitStyle(msg, 'conventional')) {
    problems.push({ kind: 'style', level: c.styleCheck });
  }
  if (c.secretCheck !== 'off') {
    const { hits, unscanned } = await scanForSecrets({ lanePath, message: msg, paths, against, tip, secretMap });
    if (hits.length) problems.push({ kind: 'secret', level: c.secretCheck, hits });
    if (unscanned.length) problems.push({ kind: 'unchecked', level: c.secretCheck, files: unscanned });
  }
  return { message: msg, problems };
}

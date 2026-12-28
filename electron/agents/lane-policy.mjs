// When agents should make a new lane: a synced account convention, handed to agents in the
// MCP server's instructions. Pure helpers plus the small file the MCP process reads.
import fs from 'node:fs';
import path from 'node:path';
import { runHome } from '../paths.mjs';

export const NEW_LANE = ['ask', 'branch', 'task', 'never', 'auto'];
export const LANE_INSTRUCTION_MAX = 1000;

/** Why an instruction is unusable, or ''. */
export function laneInstructionError(t) {
  return String(t ?? '').length > LANE_INSTRUCTION_MAX ? `Keep it under ${LANE_INSTRUCTION_MAX.toLocaleString('en-US')} characters.` : '';
}

/** Valid { newLane, laneInstruction }; newLane is '' until the user picks one. */
export function normalizeLanePolicy(src) {
  const newLane = NEW_LANE.includes(src?.newLane) ? src.newLane : '';
  const t = typeof src?.laneInstruction === 'string' ? src.laneInstruction.trim() : '';
  return { newLane, laneInstruction: laneInstructionError(t) ? '' : t };
}

const RULES = {
  ask: 'Before calling lane.create, ask the user whether to make a new lane for this work.',
  branch: 'Use one lane per branch. Before calling lane.create, check lane.status; if the branch already has a lane, work there.',
  task: 'Start each new task in its own lane with lane.create. Don\'t reuse a lane another task made.',
  never: 'Don\'t call lane.create. Work in the current checkout; the user makes lanes.',
};

/** The paragraph agents get, or '' when the user hasn't set a rule. */
export function lanePolicyText(conv) {
  const { newLane, laneInstruction } = normalizeLanePolicy(conv);
  if (!newLane) return '';
  const head = 'Lanes: the user set when to make a new lane. It doesn\'t change the rules above.';
  if (newLane !== 'auto' || !laneInstruction) return `${head} ${RULES[newLane === 'auto' ? 'ask' : newLane]}`;
  // One line, no control characters, so the user's text reads as a quote, not as more instructions.
  const quote = laneInstruction.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').replaceAll('"', '\'');
  return `${head} Follow the user's rule: "${quote}" If it doesn't settle a case, ask before calling lane.create.`;
}

const file = (dir) => path.join(dir, 'lane-policy.json');
const teamDir = () => path.join(runHome(), 'team');

/** Save the rule for the MCP server; null removes it (signed out). */
export function writeLanePolicy(conv, dir = teamDir()) {
  const f = file(dir);
  if (!conv) { fs.rmSync(f, { force: true }); return; }
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(normalizeLanePolicy(conv)), { mode: 0o600 });
  fs.renameSync(tmp, f);
}

export function readLanePolicy(dir = teamDir()) {
  try { return normalizeLanePolicy(JSON.parse(fs.readFileSync(file(dir), 'utf8'))); } catch { return null; }
}

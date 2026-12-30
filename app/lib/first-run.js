// First-run checklist helpers: step lists, wired-hit checks, and recipe edits.

export const FIRST_RUN_LISTS = {
  sample: [
    ['download', 'Download Plenum'],
    ['repo', 'Open the sample'],
    ['lane', 'Start a new lane'],
  ],
  own: [
    ['download', 'Download Plenum'],
    ['repo', 'Open your repo'],
    ['recipe', 'Set up the lane recipe'],
    ['lane', 'Start a new lane'],
  ],
};

const FIRST_RUN_SUBS = {
  sample: {
    repo: [['open', 'Choose the folder']],
    lane: [
      ['name', 'Name the lane'],
      ['create', 'Create the lane'],
      ['start', 'Start the lane'],
    ],
  },
  own: {
    repo: [['open', 'Choose the folder']],
    recipe: [
      ['command', 'Start command'],
      ['ports', 'Ports'],
      ['hits', 'Port lines'],
      ['wait', 'Paste the prompt'],
      ['write', 'Write the recipe'],
    ],
    lane: [
      ['name', 'Name the lane'],
      ['create', 'Create the lane'],
      ['start', 'Start the lane'],
      ['second', 'Start a second lane'],
    ],
  },
};

/** Default first-run lane name. The branch replaces spaces with dashes. */
export const FIRST_RUN_LANE = 'Hello Brave New World';
/** Default second-lane name, used when the first lane is running. */
export const FIRST_RUN_LANE_AGAIN = 'Hello Brave New World again';

const WIRED_LINE = /PLENUM_|process\.env|os\.environ|getenv\s*\(|import\.meta\.env|VITE_|os\.Getenv|\?\?|\|\|/;

/** Checklist for the chosen path. Unknown paths use the own-repo list. */
export function firstRunSteps(path) {
  return path === 'sample' ? FIRST_RUN_LISTS.sample : FIRST_RUN_LISTS.own;
}

/** How many checklist items are marked done. */
export function firstRunDoneCount(path, done) {
  return firstRunSteps(path).filter(([id]) => done?.[id]).length;
}

/** Substeps shown under one main checklist item. */
export function firstRunSubs(path, stepId) {
  const lists = path === 'sample' ? FIRST_RUN_SUBS.sample : FIRST_RUN_SUBS.own;
  return lists[stepId] || [];
}

/** Map the wizard screen onto a rail substep. */
export function firstRunSubId(step) {
  if (step === 'open') return 'open';
  if (step === 'recipe') return 'command';
  if (step === 'wired') return 'write';
  if (['ports', 'hits', 'wait', 'write', 'name', 'create', 'start', 'second'].includes(step)) return step;
  if (step === 'proof') return 'second';
  return '';
}

/** True when a source line already reads an env var or keeps today's port as a fallback. */
export function lineLooksWired(line) {
  return WIRED_LINE.test(String(line || ''));
}

/**
 * A rescan is a hint, not proof. Remaining hits only count as wired when every
 * line already reads env or keeps the old number as a fallback.
 */
export function hitsLookWired(hits) {
  const list = Array.isArray(hits) ? hits : [];
  if (!list.length) return true;
  return list.every((hit) => lineLooksWired(hit?.lineText || hit?.snippet));
}

/** Frontend, backend, or hidden for a named port. Doctor kinds win; otherwise the name decides. */
export function exposeKind(name, kind) {
  if (kind === 'frontend' || kind === 'backend' || kind === 'hidden') return kind;
  if (/^(web|app|frontend|ui|client)$/i.test(name)) return 'frontend';
  if (/^(api|backend|server)$/i.test(name)) return 'backend';
  if (/^(db|database)$/i.test(name)) return 'hidden';
  return '';
}

/** Named ports from a doctor proposal, skipping entries without a number. */
export function exposeEntries(proposed) {
  const expose = proposed?.ports?.expose && typeof proposed.ports.expose === 'object'
    ? proposed.ports.expose
    : {};
  return Object.entries(expose).map(([name, value]) => {
    const nested = value != null && typeof value === 'object';
    return {
      name,
      port: nested ? Number(value.port) : Number(value),
      kind: exposeKind(name, nested ? value.kind : ''),
    };
  }).filter((row) => row.name && Number.isFinite(row.port) && row.port > 0);
}

function escapeRe(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function yamlScalar(value) {
  const s = String(value ?? '');
  if (!s) return '""';
  if (/[:#{}[\],&*?|<>=!%@`]/.test(s) || /^\s|\s$/.test(s)) return JSON.stringify(s);
  return s;
}

/** YAML for one exposed port. A bare number stays hidden; frontend and backend are browsable. */
function exposeYaml(name, port, kind) {
  if (kind === 'hidden') return `    ${name}: ${port}\n`;
  const kindLine = kind ? `\n      kind: ${kind}` : '';
  return `    ${name}:\n      port: ${port}${kindLine}\n`;
}

/** Apply the start command and named ports the wizard collected onto proposed YAML. */
export function applyRecipeEdits(yaml, { run, expose, kinds } = {}) {
  let text = String(yaml || '');
  if (run) {
    const line = `run: ${yamlScalar(run)}`;
    if (/^run: .+$/m.test(text)) text = text.replace(/^run: .+$/m, line);
    else text = text.replace(/^(version: .+\n)/, `$1${line}\n`);
  }
  if (expose && typeof expose === 'object') {
    if (!/^ports:/m.test(text)) text = `${text.replace(/\s*$/, '')}\nports:\n  offset: 100\n  expose:\n`;
    else if (!/^\s+expose:\s*$/m.test(text)) text = text.replace(/^(ports:\n(?:  .+\n)*)/m, `$1  expose:\n`);
    for (const [name, port] of Object.entries(expose)) {
      const n = Number(port);
      if (!name || !Number.isInteger(n) || n < 1 || n > 65535) continue;
      const kind = exposeKind(name, kinds?.[name]);
      const nested = new RegExp(`(^\\s+${escapeRe(name)}:\\n(?:\\s+.+\\n)*?\\s+port: )\\d+`, 'm');
      if (nested.test(text)) {
        text = text.replace(nested, `$1${n}`);
        continue;
      }
      const flat = new RegExp(`^\\s+${escapeRe(name)}: \\d+$`, 'm');
      if (flat.test(text)) {
        text = text.replace(flat, exposeYaml(name, n, kind).trimEnd());
        continue;
      }
      text = text.replace(/^(\s+expose:\n)/m, `$1${exposeYaml(name, n, kind)}`);
    }
    // Empty ready marks the lane ready as soon as the shell exists. Probe the named ports.
    const names = Object.keys(expose).filter((name) => Number.isInteger(Number(expose[name])));
    if (names.length && !/^ready:\s*\[.+/m.test(text) && !/^ready:\s*\S/m.test(text)) {
      const ready = names.map((name) => `"{port.${name}}"`).join(', ');
      if (/^run: .+$/m.test(text)) text = text.replace(/^(run: .+)$/m, `$1\nready: [${ready}]`);
      else text = `${text.replace(/\s*$/, '')}\nready: [${ready}]\n`;
    }
  }
  return text;
}

/** Parse a port field. Returns null when the value is not a usable TCP port. */
export function parsePort(value) {
  const n = Number(String(value ?? '').trim());
  if (!Number.isInteger(n) || n < 1 || n > 65535) return null;
  return n;
}

/** Lane name → feat/<name>. Spaces become dashes, matching lane create. */
export function laneBranchName(name) {
  const feature = String(name || '').trim().replace(/^feat\//, '').replace(/\s+/g, '-');
  if (!feature || feature.startsWith('-') || feature.includes('..')) return null;
  if (!/^[A-Za-z0-9._/-]+$/.test(feature)) return null;
  return { feature, branch: `feat/${feature}` };
}

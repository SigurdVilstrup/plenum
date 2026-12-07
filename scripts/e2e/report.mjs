#!/usr/bin/env node
// Turns an e2e results directory into a Markdown report and a self-contained HTML page.
//   node scripts/e2e/report.mjs [resultsDir]   → docs/superpowers/test-results/2026-12-06-lane-resource-graph.md (+ -shots/ as JPEG)
//                                                 and tmp/2026-12-06-lane-resource-graph.html (not committed)
// (defaults to the latest tmp/e2e-stack/results/<timestamp>/). run.mjs also writes report.{md,html} into the results dir.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');
const RESULTS_ROOT = path.join(REPO_ROOT, 'tmp/e2e-stack/results');
const DOCS_BASE = path.join(REPO_ROOT, 'docs/superpowers/test-results/2026-12-06-lane-resource-graph');
const EXCERPT = 2500;

function load(dir) {
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8'));
  const results = JSON.parse(fs.readFileSync(path.join(dir, 'results.json'), 'utf8'));
  const titles = { ...meta.scenarios, CLEANUP: 'End of run: nothing left running' };
  const ids = [...Object.keys(titles), ...new Set(results.map((r) => r.id).filter((id) => !titles[id]))];
  const rows = ids.map((id) => {
    const checks = results.filter((r) => r.id === id);
    const status = checks.length ? (checks.every((c) => c.pass) ? 'PASS' : 'FAIL') : 'NOT RUN';
    const reason = checks.length ? '' : (meta.notRun?.[id] || 'not run');
    return { id, title: titles[id] || id, status, reason, checks };
  });
  const memory = results.filter((r) => r.evidence?.memory).map((r) => ({ id: r.id, name: r.name, memory: r.evidence.memory }));
  // CLEANUP is a run-level check, not a scenario: it counts as a failure but not in "of N scenarios".
  const scen = rows.filter((r) => r.id !== 'CLEANUP');
  const n = (s) => scen.filter((r) => r.status === s).length;
  const summary = `${n('PASS')} passed, ${n('FAIL')} failed, ${n('NOT RUN')} not run (of ${scen.length} scenarios)`;
  const dirty = meta.dirty?.length
    ? `The tested working tree had uncommitted changes, so ${meta.sha} is not exactly what ran: ${meta.dirty.join('; ')}`
    : '';
  return { dir, meta, results, rows, memory, summary, dirty, failed: results.filter((r) => !r.pass) };
}

/**
 * The report is committed: no local checkout path, home directory, temp dir or user name in it.
 * Runs before truncating, so a cut-off path ("/Users/na…") cannot slip past.
 */
export function redact(text, { root = REPO_ROOT, home = os.homedir() } = {}) {
  let t = String(text);
  if (root) t = t.split(root).join('<repo>');
  if (home) t = t.split(home).join('~');
  return t
    .replace(/\/(?:Users|home)\/[^/\s"'`)]+/g, '~')
    .replace(/\/private\/var\/[^\s"'`)]*/g, '<tmp>')
    .replace(/\/var\/folders\/[^\s"'`)]*/g, '<tmp>');
}

/** Names that must never appear in a committed report: the OS user and the git author. */
function localNames() {
  const names = [];
  try { names.push(os.userInfo().username); } catch { /* no user */ }
  try { names.push(execFileSync('git', ['config', 'user.name'], { encoding: 'utf8' }).trim()); } catch { /* no git */ }
  return names.filter((n) => n && n.length > 2);
}

/** Throws when `text` still holds a home path or a local name. */
export function assertClean(text, names = localNames()) {
  const leak = /\/Users\/|\/home\/[a-z]/i.exec(text)
    || names.map((n) => new RegExp(n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').exec(text)).find(Boolean);
  if (leak) throw new Error(`report still contains a local path or name near: ${JSON.stringify(text.slice(Math.max(0, leak.index - 40), leak.index + 40))}`);
  return text;
}

const excerpt = (ev) => {
  const s = redact(JSON.stringify(ev, null, 2) ?? '');
  return s.length > EXCERPT ? `${s.slice(0, EXCERPT)}\n… (${s.length - EXCERPT} more characters in results.json)` : s;
};
const shots = (r) => (Array.isArray(r.evidence?.screenshots) ? r.evidence.screenshots : []);
const unique = (a) => [...new Set(a)];

/** The S4 comparison and the S15 metrics-vs-ps rows, pulled out of the evidence. */
function measurements(results) {
  const s4 = results.find((r) => r.id === 'S4' && r.evidence?.resourcesRows)?.evidence ?? null;
  const s15 = results.find((r) => r.id === 'S15' && Array.isArray(r.evidence?.comparisons))?.evidence.comparisons ?? null;
  return { s4, s15 };
}

const mdTable = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)];
const psRow = (r) => [r.pid, r.ppid, r.rssMb, `\`${r.command}\``];
const s15Row = (c) => [c.resource, c.lane ?? (c.shared ? 'shared' : 'baseline'), c.startedBy, c.pid, (c.reportedRssBytes / 1048576).toFixed(1), (c.psRssBytes / 1048576).toFixed(1), `${c.diffPct}%`, c.within10Pct ? 'yes' : '**no**'];

function markdown(m, shotHref) {
  const { meta, rows, failed, memory } = m;
  const { s4, s15 } = measurements(m.results);
  const L = [];
  L.push('# Lane resource graph: end-to-end results', '');
  L.push(`Tested commit \`${meta.sha}\`, run ${meta.startedAt} → ${meta.finishedAt || '(unfinished)'}.`, '');
  if (m.dirty) L.push(`> **Warning:** ${m.dirty}`, '');
  L.push(`**${m.summary}.**`, '');
  if (m.notes) L.push(m.notes.trim(), '');
  L.push('## Failures', '');
  if (!failed.length) L.push('None.', '');
  for (const f of failed) L.push(`### ${f.id}: ${f.name}`, '', '```json', excerpt(f.evidence), '```', '');
  L.push('## Scenarios', '', '| Id | Scenario | Result | Checks |', '|---|---|---|---|');
  for (const r of rows) {
    const checks = r.checks.length ? `${r.checks.filter((c) => c.pass).length}/${r.checks.length}` : '';
    L.push(`| ${r.id} | ${r.title} | ${r.status}${r.reason ? ` (${r.reason})` : ''} | ${checks} |`);
  }
  L.push('');
  if (s4) {
    L.push('## S4 memory: resources layout vs full legacy stacks', '');
    L.push(`Protected + 3 web-only lanes + shared infra: **${s4.resourcesMb} MB** RSS in ${s4.resourcesProcesses} processes. Control, Protected + 3 full legacy stacks: **${s4.controlMb} MB** in ${s4.controlProcesses} processes. Saving: **${s4.savingPct} %** (pass needs at least 25 %).`, '');
    L.push(`Split: resources ${JSON.stringify(s4.resourcesSplitMb)}, control ${JSON.stringify(s4.controlSplitMb)} (wrappers = shell/npm parents in the process tree).`, '');
    L.push('Resources layout, `ps` rows:', '', ...mdTable(['pid', 'ppid', 'RSS MB', 'command'], s4.resourcesRows.map(psRow)), '');
    L.push('Control layout, `ps` rows:', '', ...mdTable(['pid', 'ppid', 'RSS MB', 'command'], s4.controlRows.map(psRow)), '');
  }
  if (s15) {
    L.push('## S15 metrics vs `ps`', '', 'What the Resources page reads (sampleUsage) against an independent `ps` call for the same pid.', '');
    L.push(...mdTable(['resource', 'owner', 'started by', 'pid', 'Plenum MB', 'ps MB', 'diff', 'within 10 %'], s15.map(s15Row)), '');
  }
  if (memory.length) {
    L.push('## Per-lane process trees (S0)', '');
    for (const x of memory) L.push(`- **${x.id}** ${x.name}: \`${JSON.stringify(x.memory)}\``);
    L.push('');
  }
  L.push('## Evidence', '');
  for (const r of rows.filter((x) => x.checks.length)) {
    L.push(`### ${r.id}: ${r.title} — ${r.status}`, '');
    for (const c of r.checks) {
      L.push(`- ${c.pass ? 'PASS' : '**FAIL**'} ${c.name}`, '', '<details><summary>evidence</summary>', '', '```json', excerpt(c.evidence), '```', '', '</details>', '');
      for (const s of shots(c)) L.push(`![${c.name}](${shotHref(s)})`, '');
    }
  }
  L.push('## Commands run', '', '```', meta.command || '', ...unique(meta.commands || []), '```', '');
  L.push(`Raw evidence: \`${path.relative(REPO_ROOT, m.dir)}/results.json\` (not committed; \`tmp/\` is ignored).`, '');
  return L.join('\n');
}

/** Tiny Markdown subset for the notes: ## / ### headings, - bullets, `code`, **bold**, paragraphs. */
function notesToHtml(md) {
  const inline = (t) => esc(t).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  const out = [];
  let list = false;
  for (const line of md.split('\n')) {
    const li = /^\s*- (.*)/.exec(line);
    if (!li && list) { out.push('</ul>'); list = false; }
    if (li) { if (!list) { out.push('<ul>'); list = true; } out.push(`<li>${inline(li[1])}</li>`); }
    else if (line.startsWith('### ')) out.push(`<h3>${inline(line.slice(4))}</h3>`);
    else if (line.startsWith('## ')) out.push(`<h2>${inline(line.slice(3))}</h2>`);
    else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  if (list) out.push('</ul>');
  return out.join('\n');
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

const htmlTable = (head, rows) => `<table><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(String(c).replace(/`/g, '').replace(/\*\*/g, ''))}</td>`).join('')}</tr>`).join('')}</table>`;

function measurementsHtml(m) {
  const { s4, s15 } = measurements(m.results);
  let out = '';
  if (s4) {
    out += `<h2>S4 memory: resources layout vs full legacy stacks</h2><p>Protected + 3 web-only lanes + shared infra: <b>${s4.resourcesMb} MB</b> RSS in ${s4.resourcesProcesses} processes. Control, Protected + 3 full legacy stacks: <b>${s4.controlMb} MB</b> in ${s4.controlProcesses} processes. Saving: <b>${s4.savingPct} %</b> (pass needs at least 25 %).</p>
<p class="mute">Split: resources ${esc(JSON.stringify(s4.resourcesSplitMb))}, control ${esc(JSON.stringify(s4.controlSplitMb))}.</p>
<h3>Resources layout, ps rows</h3>${htmlTable(['pid', 'ppid', 'RSS MB', 'command'], s4.resourcesRows.map(psRow))}
<h3>Control layout, ps rows</h3>${htmlTable(['pid', 'ppid', 'RSS MB', 'command'], s4.controlRows.map(psRow))}`;
  }
  if (s15) out += `<h2>S15 metrics vs ps</h2><p>What the Resources page reads (sampleUsage) against an independent ps call for the same pid.</p>${htmlTable(['resource', 'owner', 'started by', 'pid', 'Plenum MB', 'ps MB', 'diff', 'within 10 %'], s15.map(s15Row))}`;
  return out;
}

function html(m) {
  const { meta, rows, failed, memory } = m;
  const img = (rel) => {
    const file = m.shotFile ? m.shotFile(rel) : path.resolve(m.dir, rel);
    return fs.existsSync(file) ? `<img alt="${esc(path.basename(rel))}" src="data:image/${/\.jpg$/i.test(file) ? 'jpeg' : 'png'};base64,${fs.readFileSync(file).toString('base64')}">` : `<p class="missing">missing screenshot ${esc(rel)}</p>`;
  };
  const check = (c) => `<div class="check ${c.pass ? 'pass' : 'fail'}"><b>${c.pass ? 'PASS' : 'FAIL'}</b> ${esc(c.name)}
<details${c.pass ? '' : ' open'}><summary>evidence</summary><pre>${esc(excerpt(c.evidence))}</pre></details>${shots(c).map(img).join('')}</div>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Lane resources E2E</title><style>
:root{--bg:#fafaf9;--fg:#1c1917;--mute:#78716c;--line:#e7e5e4;--pass:#15803d;--fail:#b91c1c;--skip:#a16207;--code:#f5f5f4}
@media (prefers-color-scheme:dark){:root{--bg:#1c1917;--fg:#f5f5f4;--mute:#a8a29e;--line:#44403c;--pass:#4ade80;--fail:#f87171;--skip:#facc15;--code:#292524}}
body{background:var(--bg);color:var(--fg);font:14px/1.5 -apple-system,system-ui,sans-serif;margin:0 auto;max-width:1100px;padding:24px 16px}
h1{font-size:22px}h2{font-size:17px;margin-top:32px;border-bottom:1px solid var(--line)}h3{font-size:15px}
table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}
.PASS,.pass>b{color:var(--pass)}.FAIL,.fail>b{color:var(--fail)}.NOT{color:var(--skip)}.mute{color:var(--mute)}
pre{background:var(--code);padding:8px;overflow:auto;max-height:420px;font-size:12px}.check{margin:8px 0}
img{max-width:100%;border:1px solid var(--line);margin:8px 0;display:block}code{background:var(--code);padding:0 3px}
</style></head><body>
<h1>Lane resource graph: end-to-end results</h1>
<p>Tested commit <code>${esc(meta.sha)}</code>, run ${esc(meta.startedAt)} → ${esc(meta.finishedAt || '(unfinished)')}.<br>
<b>${esc(m.summary)}.</b></p>${m.dirty ? `<p class="FAIL"><b>Warning:</b> ${esc(m.dirty)}</p>` : ''}
${m.notesHtml || ''}
<h2>Failures</h2>${failed.length ? failed.map((f) => `<h3 class="FAIL">${esc(f.id)}: ${esc(f.name)}</h3>${check(f)}`).join('') : '<p>None.</p>'}
<h2>Scenarios</h2><table><tr><th>Id</th><th>Scenario</th><th>Result</th><th>Checks</th></tr>
${rows.map((r) => `<tr><td>${r.id}</td><td>${esc(r.title)}</td><td class="${r.status.split(' ')[0]}">${r.status}${r.reason ? ` <span class="mute">(${esc(r.reason)})</span>` : ''}</td><td>${r.checks.length ? `${r.checks.filter((c) => c.pass).length}/${r.checks.length}` : ''}</td></tr>`).join('\n')}</table>
${measurementsHtml(m)}
${memory.length ? `<h2>Per-lane process trees (S0)</h2><ul>${memory.map((x) => `<li><b>${esc(x.id)}</b> ${esc(x.name)}: <code>${esc(JSON.stringify(x.memory))}</code></li>`).join('')}</ul>` : ''}
<h2>Evidence</h2>${rows.filter((r) => r.checks.length).map((r) => `<h3>${r.id}: ${esc(r.title)} — <span class="${r.status}">${r.status}</span></h3>${r.checks.map(check).join('')}`).join('\n')}
<h2>Commands run</h2><pre>${esc([meta.command || '', ...unique(meta.commands || [])].join('\n'))}</pre>
</body></html>
`;
}

/** PNG → JPEG with macOS sips; false when sips is missing or fails. */
function toJpeg(src, dst) {
  try {
    execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '82', src, '--out', dst], { stdio: 'ignore' });
    return fs.existsSync(dst);
  } catch { return false; }
}

/**
 * Write report.md + report.html into the results dir, or `outBase`.md (screenshots copied next to it) + tmp/<name>.html.
 * @returns {{ md: string, html: string, failed: number }}
 */
export function writeReport(dir, { outBase = null, notes = '' } = {}) {
  const m = load(dir);
  if (notes) {
    m.notes = notes;
    m.notesHtml = notesToHtml(notes);
  }
  let shotHref = (rel) => rel;
  if (outBase) {
    // Committed copies are JPEG (quality 82) via macOS sips to keep the repo small; PNG as taken elsewhere.
    const shotDir = `${outBase}-shots`;
    const all = m.results.flatMap(shots);
    fs.rmSync(shotDir, { recursive: true, force: true });
    if (all.length) fs.mkdirSync(shotDir, { recursive: true });
    const target = new Map();
    for (const rel of all) {
      const src = path.resolve(dir, rel);
      if (!fs.existsSync(src)) continue;
      let dst = path.join(shotDir, path.basename(rel));
      if (!toJpeg(src, (dst = dst.replace(/\.png$/i, '.jpg')))) fs.copyFileSync(src, (dst = dst.replace(/\.jpg$/, '.png')));
      target.set(rel, dst);
    }
    m.shotFile = (rel) => target.get(rel) || path.resolve(dir, rel);
    shotHref = (rel) => `${path.basename(shotDir)}/${path.basename(target.get(rel) || rel)}`;
  }
  const base = outBase || path.join(dir, 'report');
  // The self-contained HTML (screenshots inlined, ~8 MB) is not committed: it stays under tmp/.
  const htmlFile = outBase ? path.join(REPO_ROOT, 'tmp', `${path.basename(outBase)}.html`) : `${base}.html`;
  for (const f of [base, htmlFile]) fs.mkdirSync(path.dirname(f), { recursive: true });
  const scrub = (t) => assertClean(redact(t));
  fs.writeFileSync(`${base}.md`, scrub(markdown(m, shotHref)));
  fs.writeFileSync(htmlFile, scrub(html(m)));
  return { md: `${base}.md`, html: htmlFile, failed: m.failed.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : null;
  let dir = arg ? path.resolve(arg) : null;
  if (!dir) {
    let latest;
    try { latest = fs.readdirSync(RESULTS_ROOT).filter((d) => fs.existsSync(path.join(RESULTS_ROOT, d, 'run.json'))).sort().at(-1); } catch { /* no results yet */ }
    if (latest) dir = path.join(RESULTS_ROOT, latest);
  }
  if (!dir || !fs.existsSync(path.join(dir, 'run.json')) || !fs.existsSync(path.join(dir, 'results.json'))) {
    console.error(`no e2e results found${dir ? ` in ${dir}` : ` under ${path.relative(REPO_ROOT, RESULTS_ROOT)}`}; run npm run e2e:resources first`);
    process.exit(1);
  }
  // Optional hand-written notes (run history, flakes, visual review) placed under the summary: --notes <file.md>
  const ni = process.argv.indexOf('--notes');
  const notes = ni > 0 ? fs.readFileSync(process.argv[ni + 1], 'utf8') : '';
  const out = writeReport(dir, { outBase: DOCS_BASE, notes });
  console.log(`${out.md}\n${out.html}\n${out.failed} failed check(s)`);
}

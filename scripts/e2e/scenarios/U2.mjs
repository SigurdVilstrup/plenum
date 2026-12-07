// U2 — First Start of a lane opens the Start guide (real window): one checkbox per resource (infra fixed as
// shared), port and "borrows from" per row, the graph; Start with only `web` runs web in the lane and a
// Plenum-started baseline backend serves it; the run strip then shows the set.
import fs from 'node:fs';
import { addLane, instanceRows, record, registry, serviceProcs, sup, waitFor } from '../lib.mjs';
import { launchUi } from '../ui.mjs';
import { baselineSlot, startStack, top, webStatus, whoami } from './stack.mjs';

export const title = 'First Start opens the Start guide';

const rowsOf = (ui) => ui.eval(() => [...document.querySelectorAll('.start-guide .sg-row')].map((r) => ({
  name: r.querySelector('[data-sg-res]')?.dataset.sgRes,
  checked: r.querySelector('input').checked,
  disabled: r.querySelector('input').disabled,
  line: r.querySelector('.name small')?.textContent,
  port: r.querySelector('.sg-port')?.textContent,
})));

/** Is the graph panel beside the list (same top, to its right), and does it fit inside the sheet? */
const sideBySide = (ui) => ui.eval(() => {
  const l = document.querySelector('.start-guide .sg-list').getBoundingClientRect();
  const g = document.querySelector('.start-guide .sg-graph').getBoundingClientRect();
  const f = document.querySelector('.start-guide').getBoundingClientRect();
  return { beside: Math.abs(l.top - g.top) < 2 && g.left >= l.right, graphFits: g.right <= f.right + 1 };
});

// Theme switch for screenshots; waits out the colour transitions.
async function theme(ui, mode) {
  await ui.eval((m) => { document.documentElement.dataset.theme = m; }, mode);
  await ui.page.waitForTimeout(600);
}

export default async function U2() {
  await startStack([], { protectedUp: false });
  const lanePath = await addLane('alpha', { banner: 'alpha lane banner' });
  const ui = await launchUi();
  const shots = [];
  const shot = async (name) => { shots.push(await ui.screenshot(`U2-${name}.png`)); };
  let ok = true;
  try {
    await waitFor(() => ui.eval(() => Boolean(document.querySelector('.lane-row[data-lane]'))), { timeoutMs: 30_000, label: 'lane rows' });
    await ui.page.locator('.lane-row[title="feat/alpha"], .lane-row[title="alpha"]').first().click({ timeout: 8000 });
    await ui.click('.panel .lane-run [data-act="up"]');
    await waitFor(() => ui.eval(() => document.querySelectorAll('.start-guide [data-sg-res]').length === 3), { label: 'Start guide' });
    // The default (every non-shared resource checked) is previewed once lane.plan answers.
    await waitFor(async () => (await rowsOf(ui)).find((r) => r.name === 'web')?.line === 'runs in this lane', { label: 'default plan' });
    const defaults = await rowsOf(ui);
    const heading = await ui.eval(() => document.querySelector('.start-guide h1')?.textContent);
    const nodes = await ui.eval(() => document.querySelectorAll('.start-guide .sg-graph .rg-node').length);
    const edges = await ui.eval(() => document.querySelectorAll('.start-guide .sg-graph .rg-edge').length);
    const layout = await sideBySide(ui);
    await shot('guide-default');
    const by = (rows) => Object.fromEntries(rows.map((r) => [r.name, r]));
    const d = by(defaults);
    ok = record('U2', 'guide opens on first Start: one checkbox per resource, infra fixed as shared, graph beside it, defaults checked', {
      heading, rows: defaults, graph: { nodes, edges }, layout,
    }, heading === 'What will you change in this lane?' && defaults.length === 3
      && d.infra.disabled && !d.infra.checked && d.infra.line === 'shared by every lane' && d.infra.port === ':4600'
      && d.backend.checked && d.web.checked && d.backend.line === 'runs in this lane'
      && nodes === 3 && edges === 2 && layout.beside) && ok;

    // Only web, by keyboard: backend is now borrowed from the baseline, the preview says so, and focus stays on the box.
    await ui.page.focus('.start-guide [data-sg-res="backend"]');
    await ui.page.keyboard.press('Space');
    const whilePending = await ui.eval(() => ({
      dimmed: document.querySelector('.start-guide .sg-list').classList.contains('is-pending'),
      preview: document.querySelector('.start-guide [data-sg-preview]').textContent,
    }));
    await waitFor(async () => (await rowsOf(ui)).find((r) => r.name === 'backend')?.line === 'uses the shared backend', { label: 'web-only plan' });
    const focus = await ui.eval(() => ({
      res: document.activeElement?.dataset?.sgRes ?? null,
      inSheet: Boolean(document.activeElement?.closest('.start-guide')),
    }));
    ok = record('U2', 'Space on a checkbox keeps focus on it after the plan answers; old lines are dimmed while it is pending', { focus, whilePending },
      focus.res === 'backend' && focus.inSheet && whilePending.dimmed && /Checking/.test(whilePending.preview)) && ok;
    const webOnly = by(await rowsOf(ui));
    const preview = await ui.eval(() => document.querySelector('.start-guide [data-sg-preview]')?.textContent);
    const note = await ui.eval(() => { const n = document.querySelector('.start-guide [data-sg-note]'); return n && !n.hidden ? n.textContent : ''; });
    await shot('guide-web-only');
    ok = record('U2', 'unchecking backend shows it borrowed from the shared backend with its port; preview and the shared-backend note update', { rows: webOnly, preview, note },
      webOnly.backend.line === 'uses the shared backend' && /^:46\d1$/.test(webOnly.backend.port) && webOnly.backend.port !== ':4601'
      && webOnly.web.line === 'runs in this lane' && /^:46\d2$/.test(webOnly.web.port)
      && preview === 'Starts shared infra, one shared backend for all lanes, and web.'
      && note === 'A shared backend is one copy Plenum starts for every lane that doesn’t change it. Plenum will also start a shared backend. You can stop it from the lane list.') && ok;

    // Empty selection: Start disabled with a hint.
    await ui.click('.start-guide [data-sg-res="web"]');
    const empty = await ui.eval(() => ({
      disabled: document.querySelector('.start-guide [data-sg-start]').disabled,
      hint: document.querySelector('.start-guide [data-sg-preview]').textContent,
    }));
    await shot('guide-empty');
    ok = record('U2', 'nothing checked: Start disabled with a hint', empty, empty.disabled && /at least one/.test(empty.hint)) && ok;
    await ui.click('.start-guide [data-sg-res="web"]');
    await waitFor(async () => (await rowsOf(ui)).find((r) => r.name === 'backend')?.line === 'uses the shared backend', { label: 'web-only plan again' });

    // Light theme and a narrow window, then back.
    await theme(ui, 'light');
    await shot('guide-light');
    await theme(ui, 'dark');
    const size = await ui.eval(() => ({ width: window.innerWidth, height: window.innerHeight }));
    await ui.page.setViewportSize({ width: 760, height: 640 });
    await ui.page.waitForTimeout(400);
    await shot('guide-narrow');
    const narrow = await sideBySide(ui);
    ok = record('U2', 'narrow window: the graph stacks under the list', narrow, !narrow.beside && narrow.graphFits) && ok;
    await ui.page.setViewportSize(size);
    await ui.page.waitForTimeout(400);

    await ui.click('.start-guide [data-sg-start]');
    await waitFor(() => sup.getProc(top(), lanePath)?.state === 'ready', { timeoutMs: 60_000, label: 'alpha ready' });
    const proc = sup.getProc(top(), lanePath);
    const slot = proc.portSlot ?? registry()?.slots?.[fs.realpathSync(lanePath)];
    const bslot = baselineSlot();
    const status = await webStatus(slot);
    const baseline = await whoami(bslot);
    const rows = instanceRows();
    const src = Object.fromEntries((proc.resources || []).map((r) => [r.name, r.source]));
    ok = record('U2', 'Start with web only: web is the lane\'s own instance, a Plenum-started baseline backend serves it', {
      selection: sup.getSelection(top(), lanePath), proc, laneSlot: slot, baselineSlot: bslot, status, baselineWhoami: baseline,
      instances: rows, backends: serviceProcs('backend'), webs: serviceProcs('web'),
    }, JSON.stringify(sup.getSelection(top(), lanePath)) === '["web"]'
      && src.web === 'own' && src.backend === 'baseline' && src.infra === 'shared'
      && rows['.worktrees/alpha::web'] && !rows['.worktrees/alpha::backend']
      && rows['.plenum/baseline::backend']?.startedBy === 'plenum'
      && serviceProcs('backend').length === 1 && serviceProcs('web').length === 1
      && status.status === 200 && status.body.banner === 'alpha lane banner'
      && status.body.api?.cwd === top() && status.body.api?.slot === bslot && status.body.api?.pid === baseline.body?.pid) && ok;

    // Task 16: the board tree prints the set on the lane's own row, so the strip does not repeat it.
    const rowLine = '.panel .lane-row[title="feat/alpha"] .protected-sub';
    await waitFor(() => ui.eval((sel) => document.querySelector(sel)?.textContent.trim(), rowLine), { timeoutMs: 20_000, label: 'lane row set' });
    await ui.page.waitForTimeout(500);
    const strip = await ui.eval((sel) => ({
      text: document.querySelector(sel)?.textContent.trim(),
      stripSet: Boolean(document.querySelector('.panel .lane-run .lane-resset')),
      resBtn: (() => { const b = document.querySelector('.panel .lane-run [data-act="resources"]'); return b && { disabled: b.disabled, tip: b.closest('[title]')?.title }; })(),
    }), rowLine);
    // Start opens the lane's terminal; close it so the Lanes section has room, then bring the strip into view.
    if (await ui.eval(() => document.querySelector('.panel .lane-run [data-act="logs"]')?.getAttribute('aria-pressed') === 'true')) {
      await ui.click('.panel .lane-run [data-act="logs"]');
      await ui.page.waitForTimeout(400);
    }
    await ui.eval(() => document.querySelector('.panel .lane-run')?.scrollIntoView({ block: 'nearest' }));
    await shot('strip-running');
    shots.push(await ui.page.locator('.panel').first().screenshot({ path: shots.at(-1).replace('.png', '-panel.png') }).then(() => shots.at(-1).replace('.png', '-panel.png')));
    await theme(ui, 'light');
    await shot('strip-running-light');
    await theme(ui, 'dark');
    ok = record('U2', 'the lane row shows the set (not repeated in the strip); Resources… stays available while running', strip,
      strip.text === 'web · shared backend' && !strip.stripSet
      && strip.resBtn && !strip.resBtn.disabled && strip.resBtn.tip === 'Resources…') && ok;
  } finally {
    record('U2', 'screenshots', { screenshots: shots }, shots.length > 0);
    await ui.stop();
  }
  return ok;
}

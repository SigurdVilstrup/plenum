// U3 — Board tree (real window, real services). (a) Protected isolated + two web-only lanes on a Plenum-started
// baseline backend + one full-stack lane: Infrastructure root → Protected → "backend · started by Plenum" with both
// lanes nested → the full-stack lane. Stopping the baseline asks first and names the lanes; Cancel stops nothing,
// confirming stops those lanes, then the baseline. A resource lane's terminal shows one tab per instance log.
// (b) `protected: shared` with Protected running backend: the borrowing lanes nest under Protected.
// (c) Infrastructure's power button: Stop asks and names the lanes on it, then stops them and infra; Start brings it back.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { E2E, REPO, REPO_ROOT, git, isPortFree, portFor, record, registry, resultsDir, serviceProcs, sup, upLane, waitFor } from '../lib.mjs';
import { launchUi } from '../ui.mjs';
import { baselineSlot, startLane, startStack, top } from './stack.mjs';

export const title = 'Board tree';

const { loadBoard } = await import(pathToFileURL(path.join(REPO_ROOT, 'electron/git/board.mjs')).href);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** The Lanes section as rendered: one entry per row with its depth in the tree, name and second line. */
const domTree = (ui) => ui.eval(() => [...document.querySelectorAll('[data-section="lanes"] .lane-row')].map((r) => {
  const block = r.closest('.lane-block');
  const depth = block.classList.contains('infra-root') ? 0 : block.classList.contains('tree-kid2') ? 2 : 1;
  return {
    depth,
    name: r.querySelector('.name')?.textContent.trim(),
    sub: r.querySelector('.protected-sub')?.textContent.trim() || r.querySelector('.meta')?.textContent.trim() || '',
  };
}));
const fmt = (rows) => rows.map((r) => `${'  '.repeat(r.depth)}${r.name}${r.sub ? ` — ${r.sub}` : ''}`).join('\n');

async function theme(ui, mode) {
  await ui.eval((m) => { document.documentElement.dataset.theme = m; }, mode);
  await ui.page.waitForTimeout(600);
}

export default async function U3() {
  // ---- (a) isolated Protected, baseline backend, full-stack lane ----
  await startStack([], { protectedUp: true });
  const alpha = await startLane({ name: 'alpha', resources: ['web'] });
  const beta = await startLane({ name: 'beta', resources: ['web'] });
  const gamma = await startLane({ name: 'gamma', resources: ['backend', 'web'] });
  const bslot = baselineSlot();
  const baseKey = sup.instanceKey(sup.baselineOwner(top()), 'backend');
  const basePid = registry().instances[baseKey]?.pid;

  const board = await loadBoard(REPO, { tier: 'light' });
  const idx = (p) => board.lanes.find((l) => l.path === p || fs.realpathSync(l.path) === p)?.index;
  const tree = board.resourceTree;
  let ok = record('U3', '(a) board payload: Infrastructure root, Protected isolated, baseline backend with alpha + beta, gamma on its own', {
    tree, lanes: board.lanes.map((l) => ({ index: l.index, name: l.name, resources: l.resources?.map((r) => `${r.name}:${r.source}`) })),
    baselineSlot: bslot, instances: Object.keys(registry().instances),
  }, tree?.infra?.state === 'running' && tree.infra.resources.join() === 'infra'
    && tree.protected.sharing === false && tree.protected.lanes.length === 0
    && tree.baseline?.startedBy === 'plenum' && tree.baseline.state === 'running' && tree.baseline.resources.join() === 'backend'
    && JSON.stringify(tree.baseline.lanes) === JSON.stringify([idx(alpha.path), idx(beta.path)].sort())
    && JSON.stringify(tree.lanes) === JSON.stringify([idx(gamma.path)]));

  // The terminal is off in the lane strip by default; this scenario reads instance logs from it.
  const prefs = { laneRunStrip: [{ id: 'terminal', on: true }] };
  let ui = await launchUi({ prefs });
  const shots = [];
  const shot = async (name) => { shots.push(await ui.screenshot(`U3-${name}.png`)); };
  const panelShot = async (name) => {
    const file = path.join(resultsDir() || E2E, `U3-${name}.png`);
    await ui.page.locator('.panel').first().screenshot({ path: file });
    shots.push(file);
  };
  try {
    await waitFor(() => ui.eval(() => Boolean(document.querySelector('[data-baseline]'))), { timeoutMs: 30_000, label: 'baseline row' });
    await ui.page.waitForTimeout(400);
    const rows = await domTree(ui);
    const expected = [
      { depth: 0, name: 'Infrastructure', sub: 'infra' },
      { depth: 1, name: 'main' },
      { depth: 1, name: 'backend', sub: 'shared · started by Plenum' },
      { depth: 2, name: 'feat/alpha', sub: 'web · shared backend' },
      { depth: 2, name: 'feat/beta', sub: 'web · shared backend' },
      { depth: 1, name: 'feat/gamma', sub: 'web · own backend' },
    ];
    const match = rows.length === expected.length && expected.every((e, i) => rows[i].depth === e.depth && rows[i].name === e.name && (e.sub == null || rows[i].sub === e.sub));
    const perResourceRows = await ui.eval(() => document.querySelectorAll('[data-section="lanes"] [data-res-row], [data-section="lanes"] .depends-on').length);
    await shot('tree-isolated');
    await panelShot('tree-isolated-panel');
    ok = record('U3', '(a) DOM: Infrastructure → Protected → backend (started by Plenum) → alpha, beta nested → gamma; plain lane rows', {
      rendered: fmt(rows), perResourceRows,
    }, match && perResourceRows === 0) && ok;

    await theme(ui, 'light');
    await panelShot('tree-isolated-panel-light');
    await theme(ui, 'dark');
    const size = await ui.eval(() => ({ width: window.innerWidth, height: window.innerHeight }));
    await ui.page.setViewportSize({ width: 760, height: 640 });
    await ui.page.waitForTimeout(400);
    await shot('tree-isolated-narrow');
    await ui.page.setViewportSize(size);
    await ui.page.waitForTimeout(400);

    // Per-instance logs for alpha: web (own) first, then infra and backend (borrowed); this run's output only.
    await ui.page.locator('.lane-row[title="feat/alpha"]').first().click();
    await ui.click('.panel .lane-run [data-act="logs"]');
    await waitFor(() => ui.eval(() => document.querySelectorAll('.run-log-res [data-log-inst]').length === 3), { label: 'log tabs' });
    await waitFor(() => ui.eval(() => /web listening/.test(document.querySelector('.run-term')?.textContent || '')), { label: 'web log' });
    const tabs = await ui.eval(() => [...document.querySelectorAll('.run-log-res [data-log-inst]')].map((b) => ({ text: b.textContent.trim(), on: b.classList.contains('on'), title: b.title })));
    const webText = await ui.eval(() => document.querySelector('.run-term')?.textContent || '');
    await shot('log-tabs-web');
    await ui.page.locator('.run-log-res [data-log-inst]', { hasText: 'backend' }).click();
    await waitFor(() => ui.eval(() => /backend listening/.test(document.querySelector('.run-term')?.textContent || '')), { label: 'backend log' });
    const backendText = await ui.eval(() => document.querySelector('.run-term')?.textContent || '');
    await shot('log-tabs-backend');
    ok = record('U3', '(a) resource lane terminal: one tab per instance (own web first, borrowed infra and backend), each showing that instance\'s log', {
      tabs, web: webText.slice(0, 300), backend: backendText.slice(0, 300),
    }, tabs.map((t) => t.text).join() === 'web,infra,backend' && tabs[0].on && /runs in this lane/.test(tabs[0].title)
      && /the shared one, read only/.test(tabs[2].title)
      && new RegExp(`web listening on ${portFor('web', alpha.slot)}`).test(webText) && !/backend listening/.test(webText)
      && new RegExp(`backend listening on ${portFor('api', bslot)}`).test(backendText)) && ok;
    await ui.click('[data-close-run-log]');

    // Stop the baseline: the confirm names alpha and beta; Cancel stops nothing.
    await ui.click('[data-baseline]');
    await ui.click('[data-baseline-act="down"]');
    await waitFor(() => ui.eval(() => Boolean(document.querySelector('form.baseline-stop'))), { label: 'stop confirm' });
    const sheet = await ui.eval(() => ({
      title: document.querySelector('form.baseline-stop h1')?.textContent,
      body: document.querySelector('form.baseline-stop p')?.textContent,
      lanes: [...document.querySelectorAll('form.baseline-stop [data-bl-lanes] .name')].map((n) => n.textContent.trim()),
      submit: document.querySelector('form.baseline-stop [type=submit]')?.textContent.trim(),
    }));
    await ui.page.waitForTimeout(500); // sheet fade-in
    await shot('stop-confirm');
    await theme(ui, 'light');
    await shot('stop-confirm-light');
    await theme(ui, 'dark');
    await ui.click('form.baseline-stop [data-close]');
    await ui.page.waitForTimeout(800);
    const afterCancel = {
      baseline: alive(basePid), alphaWeb: !(await isPortFree(portFor('web', alpha.slot))), betaWeb: !(await isPortFree(portFor('web', beta.slot))),
      sheetGone: await ui.eval(() => !document.querySelector('form.baseline-stop')),
    };
    ok = record('U3', '(a) stopping the baseline asks first and names both lanes; Cancel stops nothing', { sheet, afterCancel },
      sheet.title === 'Stop the shared backend?' && sheet.lanes.join() === 'feat/alpha,feat/beta' && /stop first/.test(sheet.body) && /Their web stops; their code and logs stay\./.test(sheet.body)
      && sheet.submit === 'Stop the shared backend and 2 lanes'
      && afterCancel.baseline && afterCancel.alphaWeb && afterCancel.betaWeb && afterCancel.sheetGone) && ok;

    // Confirm: alpha and beta stop, then the baseline; Protected, gamma and infra keep running.
    await ui.click('[data-baseline-act="down"]');
    await waitFor(() => ui.eval(() => Boolean(document.querySelector('form.baseline-stop'))), { label: 'stop confirm again' });
    await ui.click('form.baseline-stop [type=submit]');
    await waitFor(async () => !alive(basePid) && await isPortFree(portFor('api', bslot)), { timeoutMs: 20_000, label: 'baseline stopped' });
    await waitFor(() => ui.eval(() => !document.querySelector('[data-baseline]')), { timeoutMs: 20_000, label: 'baseline row gone' });
    const afterStop = {
      alphaWeb: await isPortFree(portFor('web', alpha.slot)), betaWeb: await isPortFree(portFor('web', beta.slot)),
      protectedApi: !(await isPortFree(portFor('api', 0))), gammaApi: !(await isPortFree(portFor('api', gamma.slot))), db: !(await isPortFree(portFor('db', 0))),
      instances: Object.keys(registry().instances).map((k) => path.relative(top(), k) || k),
      backends: serviceProcs('backend').length,
      rendered: fmt(await domTree(ui)),
    };
    // Stopped alpha: its strip shows the saved selection (the board carries it while stopped).
    await ui.page.locator('.lane-row[title="feat/alpha"]').first().click();
    await waitFor(() => ui.eval(() => document.querySelector('.panel .lane-run .lane-resset')?.title), { label: 'stopped strip set' });
    afterStop.stoppedStrip = await ui.eval(() => document.querySelector('.panel .lane-run .lane-resset')?.title);
    await shot('after-stop');
    ok = record('U3', '(a) confirming stops alpha and beta, then the baseline; Protected, gamma and infra keep running; stopped alpha\'s strip shows its saved selection', afterStop,
      afterStop.alphaWeb && afterStop.betaWeb && afterStop.protectedApi && afterStop.gammaApi && afterStop.db && afterStop.backends === 2
      && afterStop.stoppedStrip === 'web') && ok;
  } finally {
    await ui.stop();
  }

  // ---- (b) protected: shared, Protected running backend: borrowers nest under Protected ----
  await sup.down(REPO, gamma.path);
  const lane = path.join(REPO, '.plenum/lane.yaml');
  fs.writeFileSync(lane, `${fs.readFileSync(lane, 'utf8').trimEnd()}\nprotected: shared\n`);
  git(REPO, 'commit', '-qam', 'protected may share');
  await upLane(alpha.path, { wait: true });
  await upLane(beta.path, { wait: true });
  const board2 = await loadBoard(REPO, { tier: 'light' });
  const t2 = board2.resourceTree;
  ok = record('U3', '(b) board payload with protected: shared: alpha + beta under Protected, no baseline', {
    tree: t2, alpha: board2.lanes[idx(alpha.path)]?.resources, instances: Object.keys(registry().instances).map((k) => path.relative(top(), k) || k),
  }, t2?.protected.sharing === true && JSON.stringify(t2.protected.lanes) === JSON.stringify([idx(alpha.path), idx(beta.path)].sort())
    && t2.baseline === null && JSON.stringify(t2.lanes) === JSON.stringify([idx(gamma.path)])) && ok;

  ui = await launchUi({ build: false, prefs });
  try {
    await waitFor(() => ui.eval(() => document.querySelectorAll('[data-section="lanes"] .tree-kid2').length === 2), { timeoutMs: 30_000, label: 'nested under Protected' });
    await ui.page.waitForTimeout(400);
    const rows = await domTree(ui);
    const expected = [
      { depth: 0, name: 'Infrastructure' },
      { depth: 1, name: 'main' },
      { depth: 2, name: 'feat/alpha', sub: 'web · Protected’s backend' },
      { depth: 2, name: 'feat/beta', sub: 'web · Protected’s backend' },
      { depth: 1, name: 'feat/gamma' },
    ];
    const match = rows.length === expected.length && expected.every((e, i) => rows[i].depth === e.depth && rows[i].name === e.name && (e.sub == null || rows[i].sub === e.sub));
    await shot('tree-sharing');
    const file = shots.at(-1).replace('.png', '-panel.png');
    await ui.page.locator('.panel').first().screenshot({ path: file });
    shots.push(file);
    await theme(ui, 'light');
    const fileL = shots.at(-1).replace('-panel.png', '-panel-light.png');
    await ui.page.locator('.panel').first().screenshot({ path: fileL });
    shots.push(fileL);
    ok = record('U3', '(b) DOM: alpha and beta nest under Protected; gamma stays at the top level', { rendered: fmt(rows) }, match) && ok;

    // ---- (c) Infrastructure power: stop asks and names what runs on it, then stops all of it; Start brings infra back ----
    await theme(ui, 'dark');
    await ui.click('[data-infra]');
    await waitFor(() => ui.eval(() => Boolean(document.querySelector('[data-infra-act="down"]'))), { label: 'infra stop button' });
    const btn = await ui.eval(() => document.querySelector('[data-infra-act="down"]').className);
    await panelShot('infra-strip-dark');
    await theme(ui, 'light');
    await panelShot('infra-strip-light');
    await theme(ui, 'dark');
    await ui.click('[data-infra-act="down"]');
    await waitFor(() => ui.eval(() => Boolean(document.querySelector('form.infra-stop'))), { label: 'infra stop confirm' });
    const sheet = await ui.eval(() => ({
      title: document.querySelector('form.infra-stop h1')?.textContent,
      rows: [...document.querySelectorAll('form.infra-stop .list .name')].map((n) => n.textContent.trim()),
      submit: document.querySelector('form.infra-stop [type=submit]')?.textContent.trim(),
    }));
    await shot('infra-stop-sheet');
    await ui.click('form.infra-stop [type=submit]');
    await waitFor(async () => await isPortFree(portFor('db', 0)) && !Object.keys(registry()?.instances ?? {}).length, { timeoutMs: 30_000, label: 'infra stopped' });
    // The row stays selected after the stop, so Start is right there.
    await waitFor(() => ui.eval(() => Boolean(document.querySelector('[data-infra-act="up"]'))), { label: 'infra start button' });
    const afterInfraStop = {
      protectedApi: await isPortFree(portFor('api', 0)), alphaWeb: await isPortFree(portFor('web', alpha.slot)), betaWeb: await isPortFree(portFor('web', beta.slot)),
      instances: Object.keys((registry()?.instances ?? {})),
    };
    ok = record('U3', '(c) Infrastructure power: the confirm names main, alpha and beta; confirming stops them and the infra', { btn, sheet, afterInfraStop },
      /\bpower\b/.test(btn) && /\bon\b/.test(btn) && sheet.title === 'Stop infrastructure?' && sheet.rows.join() === 'main,feat/alpha,feat/beta'
      && afterInfraStop.protectedApi && afterInfraStop.alphaWeb && afterInfraStop.betaWeb && afterInfraStop.instances.length === 0) && ok;

    await panelShot('after-infra-stop');
    await ui.click('[data-infra-act="up"]');
    await waitFor(async () => !(await isPortFree(portFor('db', 0))), { timeoutMs: 30_000, label: 'infra started' });
    await waitFor(() => ui.eval(() => Boolean(document.querySelector('[data-infra-act="down"]'))), { timeoutMs: 20_000, label: 'infra reads running' });
    const infraRow = (registry()?.instances ?? {})[sup.instanceKey(top(), 'infra')];
    await panelShot('infra-started');
    ok = record('U3', '(c) Infrastructure power: Start runs infra on its own, started by you', { startedBy: infraRow?.startedBy, instances: Object.keys((registry()?.instances ?? {})) },
      infraRow?.startedBy === 'user' && Object.keys((registry()?.instances ?? {})).length === 1) && ok;
  } finally {
    record('U3', 'screenshots', { screenshots: shots }, shots.length > 0);
    await ui.stop();
  }
  return ok;
}

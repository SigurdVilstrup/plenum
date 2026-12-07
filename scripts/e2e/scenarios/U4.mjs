// U4 — Load state and live selection editing (real window, real services).
// (a) Run strip "Resources…" on a running lane (`web` → `backend + web`, with READY_DELAY_MS so steps
//     are observed mid-flight): guide says Apply, closes immediately, inline load state lists each step,
//     then clears into a notice toast and settled tree; then back (`backend + web` → `web`).
// (b) Settings → Lane Protected select (`Isolated` ↔ `Shares`) applies live with visible load state.
// (c) Failing new backend on switch keeps the lane running on its old binding and renders the inline
//     switch-failed notice with its log tail, then clears when narrowed back to `web`.
import fs from 'node:fs';
import path from 'node:path';
import { E2E, REPO, portFor, record, registry, resultsDir, serviceProcs, sup, waitFor } from '../lib.mjs';
import { launchUi } from '../ui.mjs';
import { baselineSlot, startStack, top, webStatus, whoami } from './stack.mjs';

export const title = 'Load state during reconcile';

const READY_DELAY_MS = 2500;

async function theme(ui, mode) {
  await ui.eval((m) => { document.documentElement.dataset.theme = m; }, mode);
  await ui.page.waitForTimeout(500);
}

const domSteps = (ui) => ui.eval(() => {
  const box = document.querySelector('[data-reconcile-progress]');
  if (!box) return null;
  return {
    title: box.querySelector('.reconcile-title')?.textContent.trim(),
    count: box.querySelector('.reconcile-count')?.textContent.trim(),
    steps: [...box.querySelectorAll('.reconcile-step')].map((li) => ({
      state: li.dataset.stepState,
      text: li.querySelector('.reconcile-msg')?.textContent.trim(),
    })),
  };
});

const guideRows = (ui) => ui.eval(() => [...document.querySelectorAll('.start-guide .sg-row')].map((r) => ({
  name: r.querySelector('[data-sg-res]')?.dataset.sgRes,
  checked: r.querySelector('input').checked,
  line: r.querySelector('.name small')?.textContent,
})));

export default async function U4() {
  const { lanes: { alpha } } = await startStack([{ name: 'alpha', resources: ['web'] }]);
  const bslot = baselineSlot();
  const basePid = (await whoami(bslot)).body?.pid;

  const prevDelay = process.env.READY_DELAY_MS;
  process.env.READY_DELAY_MS = String(READY_DELAY_MS);
  const ui = await launchUi();
  const shots = [];
  const shot = async (name) => { shots.push(await ui.screenshot(`U4-${name}.png`)); };
  const panelShot = async (name) => {
    const file = path.join(resultsDir() || E2E, `U4-${name}.png`);
    await ui.page.locator('.panel').first().screenshot({ path: file });
    shots.push(file);
  };

  let ok = true;
  try {
    await waitFor(() => ui.eval(() => Boolean(document.querySelector('.lane-row[title="feat/alpha"]'))), { timeoutMs: 30_000, label: 'alpha row' });
    await ui.page.locator('.lane-row[title="feat/alpha"]').first().click();
    await waitFor(() => ui.eval(() => {
      const b = document.querySelector('.panel .lane-run [data-act="resources"]');
      return b && !b.disabled;
    }), { label: 'enabled Resources… button' });

    // ---- (a) Live selection edit: web -> backend + web ----
    await ui.click('.panel .lane-run [data-act="resources"]');
    await waitFor(() => ui.eval(() => document.querySelectorAll('.start-guide [data-sg-res]').length === 3), { label: 'guide open' });
    await waitFor(async () => (await guideRows(ui)).find((r) => r.name === 'backend')?.line === 'uses the shared backend', { label: 'running plan' });
    const submitLabel = await ui.eval(() => document.querySelector('.start-guide [data-sg-start]')?.textContent.trim());
    await ui.click('.start-guide [data-sg-res="backend"]');
    await waitFor(async () => (await guideRows(ui)).find((r) => r.name === 'backend')?.line === 'runs in this lane', { label: 'expanded plan' });
    const expanded = await guideRows(ui);
    await shot('guide-running');

    await ui.click('.start-guide [data-sg-start]');
    await waitFor(() => ui.eval(() => !document.querySelector('.start-guide')), { timeoutMs: 5_000, label: 'guide closed immediately' });
    const mid = await waitFor(async () => {
      const s = await domSteps(ui);
      return s?.steps?.some((x) => x.state === 'running') ? s : null;
    }, { timeoutMs: 15_000, intervalMs: 50, label: 'live reconcile steps' });
    await shot('reconcile-selection');
    await panelShot('reconcile-selection-panel');
    await theme(ui, 'light');
    await panelShot('reconcile-selection-panel-light');
    await theme(ui, 'dark');

    await waitFor(() => ui.eval(() => !document.querySelector('[data-reconcile-progress]')), { timeoutMs: 30_000, label: 'reconcile cleared' });
    await waitFor(() => ui.eval(() => document.querySelector('.lane-row[title="feat/alpha"] .protected-sub')?.textContent.trim() === 'web · own backend'), { timeoutMs: 20_000, label: 'settled tree after expand' });
    const settledToast = await waitFor(() => ui.eval(() => {
      const t = document.querySelector('#toast');
      return t && !t.hidden ? t.textContent.trim() : '';
    }), { timeoutMs: 10_000, intervalMs: 50, label: 'settled toast' });
    const afterExpand = await webStatus(alpha.slot);
    ok = record('U4', '(a) live Resources… (web → backend+web): Apply label, guide closes immediately, inline steps shown mid-flight, then settled tree + notice', {
      submitLabel, expanded, mid, settledToast, afterExpand,
    }, submitLabel === 'Apply'
      && mid?.title === 'Applying changes'
      && mid.steps.length === 2
      && mid.steps[0].state === 'running'
      && /^Starting backend for feat\/alpha/.test(mid.steps[0].text)
      && mid.steps[1].state === 'pending'
      && /^Restarting web on feat\/alpha/.test(mid.steps[1].text)
      && /Updated resources/.test(settledToast)
      && afterExpand.status === 200 && afterExpand.body?.api?.slot === alpha.slot) && ok;

    // Narrow back: backend+web -> web
    await ui.click('.panel .lane-run [data-act="resources"]');
    await waitFor(async () => (await guideRows(ui)).find((r) => r.name === 'backend')?.line === 'runs in this lane', { label: 'narrow plan start' });
    await ui.click('.start-guide [data-sg-res="backend"]');
    await waitFor(async () => (await guideRows(ui)).find((r) => r.name === 'backend')?.line === 'uses the shared backend', { label: 'narrow plan borrows' });
    await ui.click('.start-guide [data-sg-start]');
    await waitFor(() => ui.eval(() => document.querySelector('.lane-row[title="feat/alpha"] .protected-sub')?.textContent.trim() === 'web · shared backend'), { timeoutMs: 25_000, label: 'settled tree after narrow' });
    const afterNarrow = await webStatus(alpha.slot);
    ok = record('U4', '(a) narrow back (backend+web → web): alpha nests under baseline backend again', {
      afterNarrow, backends: serviceProcs('backend').length,
    }, afterNarrow.status === 200 && afterNarrow.body?.api?.slot === bslot && afterNarrow.body?.api?.pid === basePid) && ok;

    // ---- (b) Settings -> Lane Protected Isolated <-> Shares ----
    await ui.click('[data-settings]');
    await waitFor(() => ui.eval(() => Boolean(document.querySelector('[data-page="lane"]'))), { label: 'settings nav' });
    await ui.click('[data-page="lane"]');
    await waitFor(() => ui.eval(() => Boolean(document.querySelector('.res-protected .pl-select-trigger'))), { label: 'protected select' });
    await ui.click('.res-protected .pl-select-trigger');
    await ui.page.locator('.pl-select-menu .pl-select-option', { hasText: 'Shares' }).click();
    await waitFor(() => ui.eval(() => !document.querySelector('.lane-foot')?.hidden), { label: 'save bar shown' });
    await ui.click('[data-lane-save]');
    await waitFor(() => ui.eval(() => document.querySelector('[data-lane-state]')?.textContent.trim() === 'Saved'), { timeoutMs: 15_000, label: 'saved manifest' });
    await ui.click('[data-board]');
    await waitFor(() => ui.eval(() => document.querySelector('.lane-row[title="feat/alpha"] .protected-sub')?.textContent.trim() === 'web · Protected’s backend'), { timeoutMs: 25_000, label: 'alpha under Protected' });
    // The row label follows the new binding as soon as web restarts; the ON plan (stop the baseline) is still
    // running then. Let it settle, or the Isolated check below would read the ON plan's steps.
    const protOnSteps = await domSteps(ui);
    const baseKey = sup.instanceKey(sup.baselineOwner(top()), 'backend');
    await waitFor(async () => !registry()?.instances?.[baseKey] && !registry()?.reconcile
      && !(await ui.eval(() => Boolean(document.querySelector('[data-reconcile-progress]')))), { timeoutMs: 30_000, label: 'protected on reconcile settled (baseline stopped)' });
    const afterProtOn = await webStatus(alpha.slot);
    ok = record('U4', '(b) Settings → Lane Protected=Shares applies live and nests alpha under Protected', {
      protOnSteps, afterProtOn, baseline: registry()?.instances?.[baseKey] ?? null,
    }, afterProtOn.status === 200 && afterProtOn.body?.api?.slot === 0) && ok;

    // Switch Protected back to Isolated: baseline starts with READY_DELAY_MS so load state is visible on board
    await ui.eval(() => { const t = document.querySelector('#toast'); if (t) t.hidden = true; });
    await ui.click('[data-settings]');
    await waitFor(() => ui.eval(() => Boolean(document.querySelector('.res-protected .pl-select-trigger'))), { label: 'protected select again' });
    await ui.click('.res-protected .pl-select-trigger');
    await ui.page.locator('.pl-select-menu .pl-select-option', { hasText: 'Isolated' }).click();
    await waitFor(() => ui.eval(() => !document.querySelector('.lane-foot')?.hidden), { label: 'save bar shown again' });
    await ui.click('[data-lane-save]');
    await ui.click('[data-board]');
    const midProt = await waitFor(async () => {
      const s = await domSteps(ui);
      return s?.steps?.some((x) => x.state === 'running') ? s : null;
    }, { timeoutMs: 15_000, intervalMs: 50, label: 'protected off reconcile steps' });
    await shot('reconcile-protected');
    await waitFor(() => ui.eval(() => !document.querySelector('[data-reconcile-progress]')), { timeoutMs: 30_000, label: 'protected reconcile cleared' });
    await waitFor(() => ui.eval(() => document.querySelector('.lane-row[title="feat/alpha"] .protected-sub')?.textContent.trim() === 'web · shared backend'), { timeoutMs: 25_000, label: 'alpha back under baseline' });
    ok = record('U4', '(b) Protected=Isolated shows load state ("Starting a shared backend") then settles back to baseline', {
      midProt,
    }, Boolean(midProt?.steps?.length) && midProt.steps.some((s) => /Starting a shared backend/.test(s.text))) && ok;

    // ---- (c) Failing new backend on switch keeps old binding + inline notice with log tail ----
    const alphaBackend = path.join(alpha.path, 'services/backend.mjs');
    const origBackend = fs.readFileSync(alphaBackend, 'utf8');
    try {
      fs.writeFileSync(alphaBackend, `console.error('boom-alpha-backend cannot start');\nprocess.exit(1);\n${origBackend}`);
      await ui.page.locator('.lane-row[title="feat/alpha"]').first().click();
      await ui.click('.panel .lane-run [data-act="resources"]');
      await waitFor(() => ui.eval(() => document.querySelectorAll('.start-guide [data-sg-res]').length === 3), { label: 'guide for fail' });
      await ui.click('.start-guide [data-sg-res="backend"]');
      await ui.click('.start-guide [data-sg-start]');
      await waitFor(() => ui.eval(() => Boolean(document.querySelector('[data-lane-notice="switch-failed"]'))), { timeoutMs: 25_000, label: 'switch-failed notice' });
      await ui.page.waitForTimeout(300);
      const notice = await ui.eval(() => ({
        title: document.querySelector('[data-lane-notice="switch-failed"] .lane-notice-title')?.textContent.trim(),
        tail: document.querySelector('[data-lane-notice="switch-failed"] [data-lane-notice-tail]')?.textContent.trim() || '',
        rowMeta: document.querySelector('.lane-row[title="feat/alpha"] .meta')?.textContent.trim() || '',
      }));
      await panelShot('switch-failed-panel');
      await theme(ui, 'light');
      await panelShot('switch-failed-panel-light');
      await theme(ui, 'dark');
      const stillServing = await webStatus(alpha.slot);
      ok = record('U4', '(c) failing switch keeps old binding running and shows inline switch-failed notice with log tail', {
        notice, stillServing,
      }, /Couldn't switch/.test(notice.title)
        && /boom-alpha-backend/.test(notice.tail)
        && notice.rowMeta === 'notice'
        && stillServing.status === 200) && ok;

      // Narrow back to web: clears the switch-failed notice cleanly
      await ui.click('.panel .lane-run [data-act="resources"]');
      await waitFor(() => ui.eval(() => document.querySelectorAll('.start-guide [data-sg-res]').length === 3), { label: 'guide for clear' });
      await ui.click('.start-guide [data-sg-res="backend"]');
      await ui.click('.start-guide [data-sg-start]');
      await waitFor(() => ui.eval(() => !document.querySelector('[data-lane-notice="switch-failed"]')), { timeoutMs: 20_000, label: 'notice cleared' });
      ok = record('U4', '(c) narrowing back to web clears the switch-failed notice', {
        cleared: await ui.eval(() => !document.querySelector('[data-lane-notice]')),
      }, true) && ok;
    } finally {
      fs.writeFileSync(alphaBackend, origBackend);
    }
  } finally {
    if (prevDelay == null) delete process.env.READY_DELAY_MS;
    else process.env.READY_DELAY_MS = prevDelay;
    record('U4', 'screenshots', { screenshots: shots }, shots.length > 0);
    await ui.stop();
  }
  return ok;
}

// U5 — Resources page (real window, real services):
// Memory budget bar, per-instance table (icon, resource, owner/Plenum, memory, CPU, uptime, startedBy),
// heavy-lane flag (> 25% budget), 5s polling ONLY while Resources page is visible,
// and "Show numbers in the lane list" toggle adding memory per lane row + panel footer total.
import path from 'node:path';
import { REPO, record, resultsDir, E2E, waitFor } from '../lib.mjs';
import { launchUi } from '../ui.mjs';
import { startLane, startStack } from './stack.mjs';

export const title = 'Resources page';

async function theme(ui, mode) {
  await ui.eval((m) => { document.documentElement.dataset.theme = m; }, mode);
  await ui.page.waitForTimeout(450);
}

export default async function U5() {
  const prevHog = process.env.HOG_MB;
  const shots = [];
  let ui;

  try {
    // Protected (5 MB) + alpha web-only (5 MB, borrows Plenum baseline backend) + beta full stack (300 MB -> heavy vs 384 MB budget).
    process.env.HOG_MB = '5';
    await startStack([], { protectedUp: true });
    await startLane({ name: 'alpha', resources: ['web'] });
    process.env.HOG_MB = '300';
    await startLane({ name: 'beta', resources: ['backend', 'web'] });
    process.env.HOG_MB = '5';

    ui = await launchUi();
    const shot = async (name) => { shots.push(await ui.screenshot(`U5-${name}.png`)); };
    const panelShot = async (name) => {
      const file = path.join(resultsDir() || E2E, `U5-${name}.png`);
      await ui.page.locator('.panel').first().screenshot({ path: file });
      shots.push(file);
    };

    await waitFor(() => ui.eval(() => document.querySelectorAll('[data-section="lanes"] .lane-row').length >= 4), {
      timeoutMs: 30_000,
      label: 'lanes tree',
    });

    // Verify showLaneResources is OFF by default: no memory numbers on lane rows or panel footer.
    const defaultHidden = await ui.eval(() => ({
      laneMemCount: document.querySelectorAll('[data-lane-mem]').length,
      panelTotalCount: document.querySelectorAll('[data-panel-usage-total]').length,
    }));

    // Lower budget to 384 MB (25% = 96 MB) so feat/beta crosses heavy while feat/alpha and infra stay calm.
    await ui.eval(() => window.plenum.invoke('prefs.set', { resourcesBudgetBytes: 384 * 1024 * 1024 }));

    // Track 5000ms polling intervals created/cleared across page transitions.
    await ui.eval(() => {
      const origSet = window.setInterval.bind(window);
      const origClear = window.clearInterval.bind(window);
      window.__u5Poll = { created: 0, cleared: 0, active: [] };
      window.setInterval = (fn, ms, ...rest) => {
        const id = origSet(fn, ms, ...rest);
        if (ms === 5000) {
          window.__u5Poll.created += 1;
          window.__u5Poll.active.push(id);
        }
        return id;
      };
      window.clearInterval = (id) => {
        if (window.__u5Poll.active.includes(id)) {
          window.__u5Poll.cleared += 1;
          window.__u5Poll.active = window.__u5Poll.active.filter((x) => x !== id);
        }
        return origClear(id);
      };
    });

    // Open Settings -> Resources.
    await ui.click('[data-settings]');
    await waitFor(() => ui.eval(() => Boolean(document.querySelector('[data-page="resources"]'))), { label: 'Resources nav item' });
    await ui.click('[data-page="resources"]');
    await waitFor(() => ui.eval(() => document.querySelectorAll('[data-resources-table] [data-usage-row]').length >= 5), {
      timeoutMs: 15_000,
      label: 'Resources table rows',
    });
    await ui.page.waitForTimeout(300);

    const pollOnResources = await ui.eval(() => ({
      created: window.__u5Poll.created,
      cleared: window.__u5Poll.cleared,
      activeCount: window.__u5Poll.active.length,
    }));

    const pageState = await ui.eval(() => {
      const rows = [...document.querySelectorAll('[data-resources-table] [data-usage-row]')].map((row) => ({
        resource: row.dataset.resource,
        ownerLabel: row.dataset.ownerLabel,
        iconHref: row.querySelector('.usage-inst-icon use')?.getAttribute('href') || '',
        subtitle: row.querySelector('.usage-inst-text small')?.textContent.trim() || '',
        memory: row.querySelector('[data-usage-mem]')?.textContent.trim() || '',
        cpu: row.querySelector('[data-usage-cpu]')?.textContent.trim() || '',
        up: row.querySelector('[data-usage-up]')?.textContent.trim() || '',
        by: row.querySelector('[data-usage-by]')?.textContent.trim() || '',
        hot: row.classList.contains('hot'),
        heavyBadge: row.querySelector('[data-heavy-badge]')?.textContent.trim() || '',
        heavyTip: row.querySelector('[data-heavy-badge]')?.title || '',
      }));
      return {
        heading: document.querySelector('.settings-body.resources h1')?.textContent.trim(),
        toggleChecked: document.querySelector('#res-show-lane-resources')?.getAttribute('aria-checked'),
        total: document.querySelector('[data-resources-total]')?.textContent.trim(),
        budget: document.querySelector('[data-resources-budget]')?.textContent.trim(),
        cpuTotal: document.querySelector('[data-resources-cpu]')?.textContent.trim(),
        segmentCount: document.querySelectorAll('[data-resources-budget-box] .usage-bar i').length,
        heavySegments: [...document.querySelectorAll('[data-resources-budget-box] .usage-bar i.heavy')].map((i) => ({ bg: i.style.background, shadow: getComputedStyle(i).boxShadow })),
        serviceHead: document.querySelector('.usage-thead span')?.textContent.trim(),
        rows,
      };
    });

    await shot('resources-dark');
    await theme(ui, 'light');
    await shot('resources-light');
    await theme(ui, 'dark');

    // Verify 5s poll actually runs while Resources page stays open (uptime or refresh tick).
    const prevUp = pageState.rows.map((r) => r.up).join(',');
    await ui.page.waitForTimeout(5400);
    const afterPollUp = await ui.eval(() => [...document.querySelectorAll('[data-resources-table] [data-usage-row] [data-usage-up]')].map((n) => n.textContent.trim()).join(','));

    // Verify visibilitychange stops polling immediately when hidden and resumes + refreshes when visible again.
    await ui.eval(() => {
      window.__u5TableBeforeHide = document.querySelector('[data-resources-table]');
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const pollWhenHidden = await ui.eval(() => ({
      created: window.__u5Poll.created,
      cleared: window.__u5Poll.cleared,
      activeCount: window.__u5Poll.active.length,
    }));
    await ui.eval(() => {
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => ui.eval(() => window.__u5Poll.active.length === 1
      && document.querySelector('[data-resources-table]') !== window.__u5TableBeforeHide), {
      timeoutMs: 10_000,
      label: 'Resources polling and refresh after visibility restore',
    });
    const pollAfterRestore = await ui.eval(() => ({
      created: window.__u5Poll.created,
      cleared: window.__u5Poll.cleared,
      activeCount: window.__u5Poll.active.length,
    }));
    await ui.eval(() => { delete window.__u5TableBeforeHide; });

    // Navigate to another Settings page (General) -> polling MUST stop immediately.
    await ui.click('[data-page="general"]');
    await waitFor(() => ui.eval(() => document.querySelector('.settings-body h1')?.textContent.trim() === 'General'), { label: 'General page' });
    const pollOnGeneral = await ui.eval(() => ({
      created: window.__u5Poll.created,
      cleared: window.__u5Poll.cleared,
      activeCount: window.__u5Poll.active.length,
    }));

    // Navigate back to Resources, toggle "Show numbers in the lane list" ON, then return to Board -> polling MUST stop.
    await ui.click('[data-page="resources"]');
    await waitFor(() => ui.eval(() => Boolean(document.querySelector('#res-show-lane-resources'))), { label: 'Resources toggle' });
    await ui.click('#res-show-lane-resources');
    await waitFor(() => ui.eval(() => document.querySelector('#res-show-lane-resources')?.getAttribute('aria-checked') === 'true'), { label: 'toggle ON' });

    await ui.click('.settings-nav [data-board]');
    await waitFor(() => ui.eval(() => document.querySelectorAll('.panel [data-lane-mem]').length >= 3 && Boolean(document.querySelector('[data-panel-usage-total]'))), {
      timeoutMs: 10_000,
      label: 'lane memory numbers and footer total on Board',
    });
    await ui.page.waitForTimeout(300);

    const pollOnBoard = await ui.eval(() => ({
      created: window.__u5Poll.created,
      cleared: window.__u5Poll.cleared,
      activeCount: window.__u5Poll.active.length,
    }));

    const boardWithNumbers = await ui.eval(() => ({
      lanes: [...document.querySelectorAll('[data-section="lanes"] .lane-row')].map((r) => ({
        name: r.querySelector('.name')?.textContent.trim(),
        mem: r.querySelector('[data-lane-mem]')?.textContent.trim() || null,
        heavy: r.querySelector('[data-lane-mem]')?.classList.contains('heavy') || false,
      })),
      footerLabel: document.querySelector('[data-panel-usage-total] .panel-usage-label')?.textContent.trim() || null,
      footerValue: document.querySelector('[data-panel-usage-total] .mono')?.textContent.trim() || null,
    }));

    await shot('board-numbers-dark');
    await panelShot('board-numbers-panel-dark');
    await theme(ui, 'light');
    await shot('board-numbers-light');
    await panelShot('board-numbers-panel-light');
    await theme(ui, 'dark');

    // Toggle OFF again and verify Board hides numbers cleanly.
    await ui.click('[data-settings]');
    await waitFor(() => ui.eval(() => Boolean(document.querySelector('#res-show-lane-resources'))), { label: 'Resources toggle again' });
    await ui.click('#res-show-lane-resources');
    await waitFor(() => ui.eval(() => document.querySelector('#res-show-lane-resources')?.getAttribute('aria-checked') === 'false'), { label: 'toggle OFF' });
    await ui.click('.settings-nav [data-board]');
    await waitFor(() => ui.eval(() => document.querySelectorAll('[data-lane-mem], [data-panel-usage-total]').length === 0), {
      timeoutMs: 10_000,
      label: 'lane memory numbers hidden when toggle OFF',
    });

    const hasAllRows = pageState.rows.some((r) => r.resource === 'infra' && /shared/i.test(r.subtitle))
      && pageState.rows.some((r) => r.resource === 'backend' && /Plenum/i.test(r.subtitle) && r.by === 'Plenum')
      && pageState.rows.some((r) => r.ownerLabel === 'feat/alpha')
      && pageState.rows.some((r) => r.ownerLabel === 'feat/beta');
    const rowFormatsValid = pageState.rows.every((r) => r.iconHref.startsWith('#i-')
      && /\d+(\.\d+)? (KB|MB|GB)/.test(r.memory)
      && /\d+(\.\d+)?%/.test(r.cpu)
      && /\d+ [smhd]/.test(r.up)
      && Boolean(r.by));
    const heavyBeta = pageState.rows.some((r) => r.ownerLabel === 'feat/beta' && r.hot && r.heavyBadge === 'Heavy');
    const calmAlpha = pageState.rows.filter((r) => r.ownerLabel === 'feat/alpha').every((r) => !r.hot && !r.heavyBadge);

    const calmInfra = pageState.rows.filter((r) => r.resource === 'infra').every((r) => !r.hot && !r.heavyBadge);

    let ok = record('U5', 'showLaneResources is OFF by default and polling runs strictly while Resources page is visible', {
      defaultHidden, pollOnResources, pollWhenHidden, pollAfterRestore, pollOnGeneral, pollOnBoard, prevUp, afterPollUp,
    }, defaultHidden.laneMemCount === 0
      && defaultHidden.panelTotalCount === 0
      && pollOnResources.created === 1 && pollOnResources.activeCount === 1
      && pollWhenHidden.activeCount === 0 && pollWhenHidden.cleared >= 1
      && pollAfterRestore.created === 2 && pollAfterRestore.activeCount === 1
      && pollOnGeneral.activeCount === 0 && pollOnGeneral.cleared >= 2
      && pollOnBoard.activeCount === 0
      && afterPollUp !== prevUp);

    ok = record('U5', 'Resources page shows budget bar, instance table (icon, resource, owner/Plenum, memory, CPU, uptime, startedBy), and heavy flag', {
      pageState, hasAllRows, rowFormatsValid, heavyBeta, calmAlpha, calmInfra,
    }, pageState.heading === 'Resources'
      && pageState.toggleChecked === 'false'
      && pageState.budget === '384 MB'
      && pageState.segmentCount >= 5
      && /% CPU/.test(pageState.cpuTotal || '')
      && hasAllRows && rowFormatsValid && heavyBeta && calmAlpha && calmInfra
      && pageState.serviceHead === 'Service'
      && pageState.rows.filter((r) => r.ownerLabel === 'feat/beta' && r.heavyBadge).every((r) => /^Uses \d+% of the budget\. Does it need its own backend\? Use Resources… on this lane\.$/.test(r.heavyTip))
      && pageState.heavySegments.length > 0
      && pageState.heavySegments.every((x) => !/warning/.test(x.bg) && /inset/.test(x.shadow))) && ok;

    const betaBoard = boardWithNumbers.lanes.find((l) => l.name === 'feat/beta');
    const alphaBoard = boardWithNumbers.lanes.find((l) => l.name === 'feat/alpha');
    const mainBoard = boardWithNumbers.lanes.find((l) => l.name === 'main');
    ok = record('U5', 'Show numbers in the lane list adds per-lane memory and footer total, and hides them when turned off', {
      boardWithNumbers, screenshots: shots,
    }, Boolean(mainBoard?.mem && alphaBoard?.mem && betaBoard?.mem && betaBoard?.heavy && !alphaBoard?.heavy)
      && boardWithNumbers.footerLabel === 'Memory'
      && /^\d+(\.\d+)? (MB|GB) \/ 384 MB$/.test(boardWithNumbers.footerValue || '')) && ok;

    return ok;
  } finally {
    if (ui) await ui.stop();
    if (prevHog == null) delete process.env.HOG_MB;
    else process.env.HOG_MB = prevHog;
  }
}

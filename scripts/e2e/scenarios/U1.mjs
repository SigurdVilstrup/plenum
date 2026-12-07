// U1 — Settings → Lane builds the resource graph (real window): on the legacy recipe (no resources), add
// infra, backend and web, set needs with the picker, icons and Shared, pick the Protected mode, Save.
// Pass: the graph draws three nodes and two edges with icons, the file on disk has the resources block and
// its comments, reopening the page shows the same graph, and a hand-edited cycle shows the problem row.
import fs from 'node:fs';
import path from 'node:path';
import { REPO, buildRepo, manifest, record, waitFor } from '../lib.mjs';
import { launchUi } from '../ui.mjs';

export const title = 'Settings → Lane: build the resource graph';

const FILE = () => path.join(REPO, '.plenum/lane.yaml');

async function theme(ui, mode) {
  await ui.eval((m) => { document.documentElement.dataset.theme = m; }, mode);
  await ui.page.waitForTimeout(600);
}

const graph = (ui) => ui.eval(() => {
  const box = document.querySelector('[data-lane-graph]');
  return {
    nodes: [...(box?.querySelectorAll('.rg-n') || [])].map((g) => ({
      name: g.querySelector('.rg-name')?.textContent,
      icon: g.querySelector('use')?.getAttribute('href'),
      expose: g.querySelector('.rg-expose')?.textContent ?? null,
      shared: g.classList.contains('rg-shared'),
    })),
    edges: box?.querySelectorAll('.rg-edge').length ?? 0,
    svg: box?.innerHTML ?? '',
  };
});

/** Leave the Lane page and come back: a clean draft is re-read from disk. */
async function reopen(ui) {
  await ui.click('[data-page="general"]');
  await waitFor(() => ui.eval(() => document.querySelector('.settings-body h1')?.textContent.trim() === 'General'), { label: 'General page' });
  await ui.click('[data-page="lane"]');
  await waitFor(() => ui.eval(() => Boolean(document.querySelector('[data-lane-add-res]'))), { label: 'Lane page' });
}

export default async function U1() {
  buildRepo({ recipe: 'legacy' });
  const before = fs.readFileSync(FILE(), 'utf8');
  const comments = before.split('\n').filter((l) => l.trim().startsWith('#'));
  const ui = await launchUi();
  const shots = [];
  const shot = async (name) => { shots.push(await ui.screenshot(`U1-${name}.png`)); };
  let ok = true;
  try {
    await ui.click('[data-settings]');
    await ui.click('[data-page="lane"]');
    await waitFor(() => ui.eval(() => Boolean(document.querySelector('[data-lane-add-res]'))), { timeoutMs: 20_000, label: 'Lane page' });
    const emptyGraph = await graph(ui);

    // Three resources: name, run, ready, icon; infra shared.
    const specs = [
      { name: 'infra', run: 'node services/db.mjs', ready: '4600', icon: 'database', shared: true },
      { name: 'backend', run: 'node services/backend.mjs', ready: 'http://localhost:{port.api}/health', icon: 'hard-drives', needs: 'infra', exposes: 'api' },
      { name: 'web', run: 'node services/web.mjs', ready: 'http://localhost:{port.web}/status', icon: 'browser', needs: 'backend', exposes: 'web' },
    ];
    for (const [i, s] of specs.entries()) {
      await ui.click('[data-lane-add-res]');
      const name = ui.page.locator(`[data-lane-res-name="${i}"]`);
      await name.fill(s.name);
      await ui.page.keyboard.press('Tab');
      await ui.page.locator(`[data-lane-res-run="${i}"]`).fill(s.run);
      await ui.page.locator(`[data-lane-res-ready="${i}"]`).fill(s.ready);
      await ui.page.locator(`[data-lane-res-icon="${i}"]`).selectOption(s.icon);
      if (s.shared) await ui.click(`[data-lane-res-shared="${i}"]`);
    }
    // needs / exposes with the chip picker (a context menu of the other resources / exposed ports).
    for (const [i, s] of specs.entries()) {
      for (const kind of ['needs', 'exposes']) {
        if (!s[kind]) continue;
        await ui.click(`[data-lane-res-chips="${kind}"][data-lane-res-at="${i}"] [data-chip-add]`);
        await ui.page.locator('.ctx-menu button', { hasText: s[kind] }).first().click({ timeout: 8000 });
        await waitFor(() => ui.eval(([k, at, v]) => Boolean(document.querySelector(`[data-lane-res-chips="${k}"][data-lane-res-at="${at}"] [data-chip-remove="${v}"]`)), [kind, i, s[kind]]), { label: `${kind} chip ${s[kind]}` });
      }
    }
    await ui.page.locator('[data-lane-field="protectedMode"]').selectOption('shared');
    await ui.page.waitForTimeout(300);
    const drawn = await graph(ui);
    const unsaved = await ui.eval(() => document.querySelector('[data-lane-state]')?.textContent);
    await ui.eval(() => document.querySelector('[data-lane-graph]')?.scrollIntoView({ block: 'start' }));
    await shot('editor-unsaved');

    const byName = Object.fromEntries(drawn.nodes.map((n) => [n.name, n]));
    ok = record('U1', 'graph draws three nodes with their icons and two edges before Save', { emptyGraph: { nodes: emptyGraph.nodes.length }, drawn: { nodes: drawn.nodes, edges: drawn.edges }, unsaved },
      emptyGraph.nodes.length === 0 && drawn.nodes.length === 3 && drawn.edges === 2
      && byName.infra?.icon === '#i-database' && byName.infra?.shared
      && byName.backend?.icon === '#i-hard-drives' && byName.backend?.expose === 'api'
      && byName.web?.icon === '#i-browser' && byName.web?.expose === 'web'
      && unsaved === 'Unsaved changes') && ok;

    await ui.click('[data-lane-save]');
    await waitFor(() => fs.readFileSync(FILE(), 'utf8').includes('resources:'), { label: 'saved file' });
    await waitFor(() => ui.eval(() => document.querySelector('[data-lane-state]')?.textContent === 'Saved'), { label: 'Saved state' });
    const after = fs.readFileSync(FILE(), 'utf8');
    const parsed = await manifest.getManifest(REPO);
    const res = parsed.manifest?.resources || {};
    ok = record('U1', 'Save writes the resources block and keeps the file\'s comments', {
      file: after, keptComments: comments.filter((c) => after.includes(c)), lostComments: comments.filter((c) => !after.includes(c)),
      resources: res, protected: parsed.manifest?.protected, problems: parsed.problems,
    }, comments.length > 0 && comments.every((c) => after.includes(c))
      && JSON.stringify(Object.keys(res)) === '["infra","backend","web"]'
      && res.infra.shared === true && res.infra.icon === 'database' && JSON.stringify(res.infra.ready) === '[4600]'
      && JSON.stringify(res.backend.needs) === '["infra"]' && JSON.stringify(res.backend.expose) === '["api"]'
      && JSON.stringify(res.web.needs) === '["backend"]' && JSON.stringify(res.web.expose) === '["web"]' && res.web.icon === 'browser'
      && parsed.manifest?.protected === 'shared' && !(parsed.problems || []).length) && ok;
    await shot('editor-saved');

    await reopen(ui);
    const again = await graph(ui);
    const protectedSel = await ui.eval(() => document.querySelector('[data-lane-field="protectedMode"]')?.value);
    await ui.eval(() => document.querySelector('[data-lane-graph]')?.scrollIntoView({ block: 'start' }));
    await shot('editor-reopened');
    await theme(ui, 'light');
    await shot('editor-reopened-light');
    await theme(ui, 'dark');
    const size = await ui.eval(() => ({ width: window.innerWidth, height: window.innerHeight }));
    await ui.page.setViewportSize({ width: 760, height: 640 });
    await ui.page.waitForTimeout(400);
    await ui.eval(() => document.querySelector('[data-lane-graph]')?.scrollIntoView({ block: 'start' }));
    await shot('editor-narrow');
    await ui.page.setViewportSize(size);
    await ui.page.waitForTimeout(400);
    ok = record('U1', 'reopening the page shows the same graph and Protected mode from disk', { nodes: again.nodes, edges: again.edges, protectedSel, sameSvg: again.svg === drawn.svg },
      again.svg === drawn.svg && again.nodes.length === 3 && again.edges === 2 && protectedSel === 'shared') && ok;

    // Hand edit: backend needs web → cycle. The page shows it as a problem row.
    fs.writeFileSync(FILE(), after.replace(/(\n {2}backend:\n(?: {4}.*\n)*? {4}needs: )\[infra\]/, '$1[infra, web]'));
    const edited = fs.readFileSync(FILE(), 'utf8');
    await reopen(ui);
    await waitFor(() => ui.eval(() => Boolean(document.querySelector('.res-problems'))), { label: 'problem row' }).catch(() => {});
    const problem = await ui.eval(() => document.querySelector('.res-problems')?.textContent.replace(/\s+/g, ' ').trim() ?? null);
    await ui.eval(() => document.querySelector('.res-problems')?.scrollIntoView({ block: 'start' }));
    await shot('editor-cycle');
    ok = record('U1', 'a hand-edited cycle shows the warning row', { edit: edited.match(/backend:[\s\S]*?needs: .*/)?.[0], problem },
      /needs: \[infra, web\]/.test(edited) && /cycle/i.test(problem || '')) && ok;
  } finally {
    record('U1', 'screenshots', { screenshots: shots }, shots.length > 0);
    await ui.stop();
  }
  return ok;
}

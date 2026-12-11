// Guide loops for record.mjs: out dir, before (off camera), frame (opening shot), run (recorded).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { SHOT } from './cdp.mjs';
import { chat } from './chat.mjs';
import { openMcp } from './mcp.mjs';

const LANE = 'invoice-pdf';
const HARBOR = path.join(SHOT, 'harbor');
const row = `[data-lane]:has-text("${LANE}")`;
const lanes = '[data-section=lanes]';
const strip = '.lane-block.selected';
const oauth = '[data-lane]:has-text("oauth")';
const OAUTH_TIP = 'exact-match redirect URI allowlist';
const MAIN_PICK = 'wire rate limiter into the router';

// File pane and commit panel both stay open across clips; start the git clips from the bare graph.
async function closeGitPanes(r) {
  await closeSheets(r);
  for (const q of ['[data-file-pane-back]', '[data-close-changes]']) {
    if (await r.page.locator(q).count()) await r.sel(q).click().catch(() => {});
    await r.wait(300);
  }
}

function laneWorktree() {
  const list = execFileSync('git', ['-C', path.join(SHOT, 'harbor'), 'worktree', 'list', '--porcelain'], { encoding: 'utf8' });
  const wt = list.split('\n\n').find((b) => b.includes(`branch refs/heads/feat/${LANE}`))?.match(/^worktree (.+)$/m)?.[1];
  if (!wt) throw new Error(`no worktree for feat/${LANE}; record new-lane first`);
  return wt;
}

async function closeSheets(r) {
  await r.page.keyboard.press('Escape').catch(() => {});
  await r.page.evaluate(() => {
    document.querySelector('#sheet-layer [data-close]')?.click();
    document.querySelector('[data-close-changes]')?.click();
    document.querySelector('[data-file-pane-back]')?.click();
    document.querySelector('[data-board]')?.click();
  });
  await r.wait(400);
}

export const CLIPS = {
  // --- Lanes (existing) ---
  'new-lane': {
    out: 'site/guides/lanes',
    frame: (r) => r.focus(lanes, '[data-new-lane]'),
    async run(r) {
      await r.click('[data-new-lane]');
      await r.page.waitForSelector('#sheet-layer [name=name]');
      await r.focus('#sheet-layer form');
      await r.wait(500);
      await r.type('#sheet-layer [name=name]', LANE);
      await r.wait(500);
      await r.click('#sheet-layer [type=submit]');
      await r.focus(lanes);
      await r.page.waitForSelector(row, { timeout: 60000 });
      await r.wait(1500);
    },
  },

  'start-lane': {
    out: 'site/guides/lanes',
    async before(r) {
      await r.sel(row).click();
      await r.wait(800);
      if (await r.page.locator(`${strip} [data-act="up"]`).count()) {
        await r.sel(`${strip} [data-act="up"]`).click();
        const go = await r.page.waitForSelector('.start-guide [data-sg-start]:not([disabled])', { timeout: 5000 }).catch(() => null);
        if (go) await go.click();
        await r.page.waitForSelector(`${strip} [data-act="down"]`, { timeout: 60000 });
        await r.wait(1500);
      }
      await r.sel(`${strip} [data-act="down"]`).click();
      await r.page.waitForSelector(`${strip} [data-act="up"]`, { timeout: 60000 });
      await r.wait(1500);
    },
    frame: (r) => r.focus(lanes),
    async run(r) {
      await r.click(`${strip} [data-act="up"]`);
      await r.page.waitForSelector(`${strip} [data-act="down"]`, { timeout: 60000 });
      await r.wait(1800);
      await r.click(`${strip} [data-act="servicesMenu"]`);
      await r.page.waitForSelector('.services-menu');
      await r.focus(lanes, '.services-menu');
      await r.wait(900);
      await r.to('.services-menu button');
      await r.wait(900);
    },
  },

  'finish-lane': {
    out: 'site/guides/lanes',
    async before(r) {
      const wt = laneWorktree();
      const git = (...a) => execFileSync('git', ['-C', wt, ...a], { encoding: 'utf8' });
      if (!git('log', '--oneline', 'origin/main..HEAD').trim()) {
        execFileSync('node', ['-e', `require('fs').writeFileSync(${JSON.stringify(path.join(wt, 'docs/invoices.md'))}, '# Invoices\\n\\nPDF export for paid invoices.\\n')`]);
        git('add', '-A');
        git('-c', 'user.name=Maya Lind', '-c', 'user.email=maya@harbor.dev', 'commit', '-q', '-m', 'feat(invoices): export paid invoices as PDF');
      }
      if (await r.page.locator(`${strip} [data-act="down"]`).count()) await r.sel(`${strip} [data-act="down"]`).click();
      await r.sel(row).click();
      await r.wait(3000);
    },
    frame: (r) => r.focus(lanes),
    async run(r) {
      await r.to(row);
      await r.sel(row).click({ button: 'right' });
      await r.page.waitForSelector('.ctx-menu');
      await r.focus(row, '.ctx-menu');
      await r.wait(900);
      await r.click('.ctx-menu button:has-text("Finish")');
      await r.page.waitForSelector('#sheet-layer [name=into]');
      await r.focus('#sheet-layer form');
      await r.wait(2200);
      await r.click('#sheet-layer [type=submit]');
      await r.focus(lanes);
      await r.page.waitForSelector(row, { state: 'detached', timeout: 60000 });
      await r.wait(1500);
    },
  },

  // --- Git ---
  'git-clone': {
    out: 'site/guides/git',
    async before(r) {
      await closeSheets(r);
      // New Tab screen has Clone — leave harbor tab in the strip so later clips still work.
      await r.page.keyboard.press('Meta+t');
      await r.page.waitForSelector('#clone-repo', { state: 'visible', timeout: 10000 });
      await r.wait(400);
    },
    async after(r) {
      // Back to harbor board (close the new-tab screen).
      await r.page.keyboard.press('Escape').catch(() => {});
      await r.page.keyboard.press('Meta+w').catch(() => {});
      await r.wait(400);
      if (!(await r.page.locator('.graph').count())) {
        const harbor = path.join(SHOT, 'harbor');
        await r.page.evaluate(async (dir) => {
          await window.plenum.invoke('tabs.open', dir);
        }, harbor);
        await r.page.waitForSelector('.graph', { timeout: 30000 });
      }
      await r.wait(600);
    },
    frame: (r) => r.focus('#clone-repo', '#open-repo'),
    async run(r) {
      await r.click('#clone-repo');
      await r.page.waitForSelector('#clone-title', { timeout: 8000 });
      await r.focus('#sheet-layer form');
      await r.wait(700);
      const url = r.page.locator('#sheet-layer [name=url]');
      await url.waitFor({ state: 'visible', timeout: 5000 });
      await r.to('#sheet-layer [name=url]');
      await url.click();
      await url.pressSequentially('https://github.com/example/harbor', { delay: 45 });
      await r.wait(1500);
    },
  },

  // Board: sidebar + graph, one checkout's tip, then its changes.
  'git-graph': {
    out: 'site/guides/git',
    async before(r) {
      await closeGitPanes(r);
    },
    frame: async (r) => r.focus(await r.part('#panel', 300, 330), await r.part('.graph', 640, 330)),
    async run(r) {
      await r.wait(800);
      await r.to(`${lanes} ${oauth}`);
      await r.wait(700);
      await r.to(`.graph .row.clickable:has-text("${OAUTH_TIP}") [data-col="labels"]`);
      await r.wait(600);
      await r.click(`.graph .row.clickable:has-text("${OAUTH_TIP}") [data-col="commit"]`);
      await r.page.waitForSelector('.changes [data-file]', { timeout: 10000 });
      await r.wait(300);
      await r.focus(await r.part('.changes', 380, 260), `.graph .row.clickable:has-text("${OAUTH_TIP}") [data-col="commit"]`);
      await r.wait(1800);
      await r.click(`.graph .row.clickable:has-text("${MAIN_PICK}") [data-col="commit"]`);
      await r.page.waitForSelector('.changes:has-text("wire rate limiter")', { timeout: 10000 });
      await r.wait(300);
      await r.focus(await r.part('.changes', 380, 260), `.graph .row.clickable:has-text("${MAIN_PICK}") [data-col="commit"]`);
      await r.wait(2000);
    },
  },

  // Changes panel → one file → Diff, Blame, History. router.mjs has several authors.
  'git-diff-blame': {
    out: 'site/guides/git',
    async before(r) {
      await closeGitPanes(r);
      await r.sel(`.graph .row.clickable:has-text("${MAIN_PICK}")`).click();
      await r.page.waitForSelector('.changes [data-file="src/router.mjs"]', { timeout: 10000 });
      await r.wait(500);
    },
    frame: async (r) => r.focus(await r.part('.changes', 380, 260)),
    async run(r) {
      await r.wait(700);
      await r.click('.changes [data-file="src/router.mjs"]');
      await r.page.waitForSelector('.file-pane-diff', { timeout: 10000 });
      await r.wait(300);
      await r.focus(await r.part('.file-pane-head', 1020, 56), await r.part('.file-pane-body', 1020, 300));
      await r.wait(2200);
      for (const mode of ['blame', 'history']) {
        await r.click(`[data-file-mode="${mode}"]`);
        await r.wait(400);
        await r.focus(await r.part('.file-pane-head', 1020, 56), await r.part('.file-pane-body', 1020, 360));
        await r.wait(2200);
      }
      await r.click('[data-file-mode="diff"]');
      await r.wait(1200);
    },
    async after(r) {
      await closeGitPanes(r);
    },
  },

  // --- Stacks ---
  // Fresh profile only (setup.mjs): the Start guide shows on a lane's first Start.
  // Doubles as the oauth part of scene.mjs, so record it before scene.
  'stacks-pick': {
    out: 'site/guides/stacks',
    async before(r) {
      await closeSheets(r);
      await r.sel('[data-lane="0"]').click();
      await r.wait(600);
      if (await r.page.locator(`${strip} [data-act="up"]`).count()) {
        await r.sel(`${strip} [data-act="up"]`).click();
        await r.page.waitForSelector(`${strip} [data-act="down"]`, { timeout: 90000 });
        await r.wait(4000);
      }
      await r.sel(oauth).click();
      await r.wait(800);
      if (!(await r.page.locator(`${strip} [data-act="up"]`).count())) throw new Error('oauth is already running; run setup.mjs first');
    },
    frame: (r) => r.focus(lanes),
    async run(r) {
      await r.click(`${strip} [data-act="up"]`);
      await r.page.waitForSelector('.start-guide [data-sg-res="backend"]', { timeout: 15000 });
      await r.wait(500);
      await r.focus('.start-guide');
      await r.wait(1600);
      await r.click('.start-guide [data-sg-row="backend"]');
      await r.page.waitForFunction(() => {
        const line = document.querySelector('.start-guide [data-sg-row="backend"] [data-sg-line]');
        return line && /shared backend/i.test(line.textContent || '');
      }, { timeout: 8000 }).catch(() => {});
      await r.wait(2200);
      await r.click('.start-guide [data-sg-start]');
      await r.page.waitForSelector('.start-guide', { state: 'detached', timeout: 8000 }).catch(() => {});
      await r.focus(lanes);
      await r.page.waitForSelector(`${strip} [data-act="down"]`, { timeout: 90000 });
      await r.wait(5000);
    },
    hold: 2000,
  },

  // --- Agents ---
  // The chat window is drawn; lane.create and lane.up are real MCP calls, and the board reacts to them.
  'agents-chat': {
    out: 'site/guides/agents',
    async before(r) {
      await closeSheets(r);
      const mcp = await openMcp();
      const st = await mcp.call('lane.status', { path: HARBOR });
      const old = st.lanes?.find((l) => l.branch === `feat/${LANE}`);
      if (old?.running) await mcp.call('lane.down', { path: HARBOR, lane: old.index });
      mcp.close();
      // Agents can't force-remove an unmerged lane; reset as the user would, with the CLI.
      if (old) {
        execFileSync(process.execPath, [path.join(import.meta.dirname, '../../../../bin/plenum.mjs'), 'remove', String(old.index), '--force', HARBOR], {
          env: { ...process.env, HOME: path.join(SHOT, 'home') }, stdio: 'ignore',
        });
      }
      try { execFileSync('git', ['-C', HARBOR, 'branch', '-D', `feat/${LANE}`], { stdio: 'ignore' }); } catch { /* already gone */ }
      await r.page.waitForSelector(row, { state: 'detached', timeout: 30000 });
      await r.sel('[data-lane="0"]').click();
      r.mcp = await openMcp();
      r.chat = chat(r.page);
      await r.chat.open();
    },
    frame: (r) => r.focus([0, 60, 870, 570]),
    async run(r) {
      const c = r.chat;
      await r.wait(400);
      await r.click(c.input);
      await c.type('Add PDF export for paid invoices. Start it in a new lane.');
      await r.wait(300);
      await r.click(c.sendButton);
      await c.send();
      await r.page.mouse.move(700, 700);
      await r.wait(800);
      await c.say("I'll work in a new lane so main keeps running.");
      await r.wait(900);
      const create = await c.tool('lane.create', `name: ${LANE}`);
      await r.mcp.call('lane.create', { path: HARBOR, name: LANE });
      await r.page.waitForSelector(row, { timeout: 30000 });
      await r.wait(400);
      await c.done(create, `feat/${LANE}`);
      await r.to(row);
      await r.wait(1300);
      const st = await r.mcp.call('lane.status', { path: HARBOR });
      const lane = st.lanes.find((l) => l.branch === `feat/${LANE}`).index;
      const up = await c.tool('lane.up', 'resources: [web]');
      const res = await r.mcp.call('lane.up', { path: HARBOR, lane, resources: ['web'] });
      await r.page.waitForSelector(`${row}:has-text("web")`, { timeout: 60000 });
      const port = new URL(res.urls.web).port;
      await c.done(up, `running · :${port}`);
      await r.wait(300);
      await r.to(row);
      await c.say(`Running on localhost:${port}. The API comes from the shared backend.`);
      await r.wait(2000);
    },
    async after(r) {
      await r.chat.close();
      r.mcp.close();
    },
    hold: 1000,
  },

  // --- Testing / secrets ---
  // Saves a dummy DATABASE_URL into the demo repo (demo keychain from setup.mjs).
  // Camera stays on whatever the cursor is working on: gear → Secrets → the two fields → the saved row.
  'secrets-settings': {
    out: 'site/guides/testing',
    size: [1180, 740],
    async before(r) {
      await closeSheets(r);
      fs.rmSync(path.join(SHOT, 'home/.plenum/secrets'), { recursive: true, force: true });
      execFileSync('git', ['-C', HARBOR, 'checkout', '--', '.plenum/lane.yaml']);
      await r.sel(oauth).click();
      await r.wait(600);
    },
    frame: (r) => r.focus([0, 470, 300, 270]),
    async run(r) {
      await r.wait(500);
      await r.click('[data-settings]');
      await r.page.waitForSelector('#settings-nav [data-page="secrets"]', { timeout: 8000 });
      await r.focus(await r.part('#settings-nav', 300, 420));
      await r.wait(700);
      await r.click('#settings-nav [data-page="secrets"]');
      const form = '[data-secret-add-form]';
      await r.page.waitForSelector(form, { timeout: 15000 });
      await r.wait(300);
      await r.focus('.settings-body h1', '.lane-env-head + .list', form);
      await r.wait(1200);
      await r.focus(form);
      await r.type(`${form} [name=key]`, 'DATABASE_URL');
      await r.wait(250);
      await r.type(`${form} [name=value]`, 'postgres://localhost/harbor');
      await r.wait(400);
      await r.click(`${form} [type=submit]`);
      const sw = '[data-secret-agent="DATABASE_URL"]';
      await r.page.waitForSelector(sw, { timeout: 15000 });
      await r.wait(300);
      const row = `.list-row.secrets:has(${sw})`;
      await r.focus(row);
      await r.wait(1400);
      await r.click(sw);
      await r.wait(1800);
    },
    async after(r) {
      await r.sel('#settings-nav [data-settings]').click().catch(() => {});
      await r.wait(500);
    },
  },

  // Test on a running lane: camera on the strip while it runs, then follows the cursor to the result toast.
  'lane-test': {
    out: 'site/guides/testing',
    async before(r) {
      await closeSheets(r);
      await r.sel(oauth).click();
      await r.wait(800);
      await r.page.waitForSelector(`${strip} [data-act="test"]`, { timeout: 10000 });
      await r.page.evaluate(() => document.querySelectorAll('#toast > *').forEach((e) => e.remove()));
    },
    frame: (r) => r.focus(oauth, strip),
    async run(r) {
      const test = `${strip} [data-act="test"]`;
      await r.wait(700);
      await r.click(test);
      await r.page.waitForSelector(`${test}:not(.busy)`, { timeout: 120000 });
      const toast = '#toast :text-matches("Tests (passed|failed)")';
      await r.page.waitForSelector(toast, { timeout: 15000 });
      await r.wait(500);
      await r.focus(toast);
      await r.to(toast);
      await r.wait(2200);
    },
  },
};

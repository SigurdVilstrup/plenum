#!/usr/bin/env node
// Real Electron window for UI scenarios: isolated HOME + --user-data-dir under tmp/e2e-stack, CDP on :9444
// (the screenshot skill uses :9333), the e2e repo opened as a tab via PLENUM_OPEN, driven with playwright-core.
//   node scripts/e2e/ui.mjs smoke   → launch, screenshot the repo tab to results/<ts>/ui-smoke.png, quit.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { E2E, ORIG_HOME, REPO, REPO_ROOT, isPortFree, noteCommand, resultsDir, waitFor } from './lib.mjs';

export const CDP_PORT = 9444;
const USER_DATA = path.join(E2E, 'userdata');

/** playwright-core lives in tmp/e2e-stack/node_modules (installed on first use, never in the repo's package.json). */
function playwright() {
  if (!fs.existsSync(path.join(E2E, 'node_modules/playwright-core'))) {
    fs.writeFileSync(path.join(E2E, 'package.json'), '{"private":true}\n');
    execFileSync('npm', ['install', '--prefix', E2E, '--no-audit', '--no-fund', '--silent', 'playwright-core'], {
      stdio: 'inherit', env: { ...process.env, HOME: ORIG_HOME },
    });
  }
  return createRequire(path.join(E2E, 'package.json'))('playwright-core');
}

/**
 * Launch Plenum on `repo` and connect over CDP.
 * @returns {Promise<{ page, browser, pid, click, eval, screenshot, stop }>}
 */
export async function launchUi({ repo = REPO, build = true, theme = 'dark', prefs = {} } = {}) {
  // Something else already on the CDP port would be driven (and its pid is not ours to stop): refuse.
  const taken = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`, { signal: AbortSignal.timeout(1000) }).then(() => true, () => false);
  if (taken || !(await isPortFree(CDP_PORT))) throw new Error(`CDP port ${CDP_PORT} is already in use; quit whatever holds it first`);
  const { chromium } = playwright();
  if (build) {
    noteCommand('npm run build');
    execFileSync('npm', ['run', 'build'], { cwd: REPO_ROOT, stdio: 'ignore', env: { ...process.env, HOME: ORIG_HOME } });
  }
  fs.rmSync(USER_DATA, { recursive: true, force: true });
  fs.mkdirSync(USER_DATA, { recursive: true });
  fs.writeFileSync(path.join(USER_DATA, 'prefs.json'), JSON.stringify({ version: 3, theme, tourDone: true, ...prefs }, null, 2));

  const electron = createRequire(path.join(REPO_ROOT, 'package.json'))('electron'); // path to the binary
  const log = fs.openSync(path.join(E2E, 'ui.log'), 'w');
  const env = { ...process.env, PLENUM_OPEN: repo, PLENUM_DISABLE_AUTO_UPDATE: '1' };
  delete env.PLENUM_DEV_URL;
  delete env.ELECTRON_RUN_AS_NODE;
  noteCommand(`electron . --user-data-dir=${path.relative(REPO_ROOT, USER_DATA)} --remote-debugging-port=${CDP_PORT} (HOME=${path.relative(REPO_ROOT, process.env.HOME)})`);
  const child = spawn(electron, ['.', `--user-data-dir=${USER_DATA}`, `--remote-debugging-port=${CDP_PORT}`], {
    cwd: REPO_ROOT, env, stdio: ['ignore', log, log],
  });
  const exited = new Promise((r) => child.once('exit', r));
  const stop = async () => {
    await browser?.close().catch(() => {});
    if (child.exitCode != null || child.signalCode) return;
    child.kill('SIGTERM');
    const t = setTimeout(() => child.kill('SIGKILL'), 8000);
    await exited;
    clearTimeout(t);
  };

  let browser;
  try {
    await waitFor(() => fetch(`http://127.0.0.1:${CDP_PORT}/json/version`).then((r) => r.ok), { timeoutMs: 30_000, label: 'CDP endpoint' });
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`);
    const page = await waitFor(() => browser.contexts()[0]?.pages().find((p) => p.url().startsWith('file:')), { timeoutMs: 20_000, label: 'app window' });
    await page.waitForLoadState('domcontentloaded');
    const ui = {
      page,
      browser,
      pid: child.pid,
      click: (sel) => page.locator(sel).first().click({ timeout: 8000 }),
      eval: (fnOrJs, arg) => page.evaluate(fnOrJs, arg),
      /** Web-contents screenshot into the current results dir (or tmp/e2e-stack); returns the absolute path. */
      async screenshot(name) {
        const file = path.join(resultsDir() || E2E, name.endsWith('.png') ? name : `${name}.png`);
        await page.screenshot({ path: file });
        return file;
      },
      stop,
    };
    return ui;
  } catch (err) {
    await stop();
    throw err;
  }
}

async function smoke() {
  const { buildRepo, cleanup, finishRun, record, startRun } = await import('./lib.mjs');
  buildRepo({ recipe: 'resources' });
  const dir = startRun({ command: 'node scripts/e2e/ui.mjs smoke', scenarios: { UI: 'UI smoke: launch, open the e2e repo, screenshot, quit' } });
  const ui = await launchUi();
  let ev = {};
  try {
    const name = path.basename(REPO);
    await waitFor(() => ui.eval((n) => document.body.innerText.includes(n), name), { timeoutMs: 20_000, label: 'repo name on screen' });
    await ui.page.waitForTimeout(1500);
    const shot = await ui.screenshot('ui-smoke.png');
    ev = { pid: ui.pid, screenshots: [shot], title: await ui.page.title(), text: (await ui.eval(() => document.body.innerText)).slice(0, 600) };
  } finally {
    await ui.stop();
  }
  const alive = (() => { try { process.kill(ui.pid, 0); return true; } catch { return false; } })();
  record('UI', 'Electron launched on the e2e repo, screenshot taken, quit', { ...ev, aliveAfterStop: alive }, !alive && ev.screenshots);
  const end = await cleanup();
  record('CLEANUP', 'end of run: no fixture process, fixture ports free', end, end.ok);
  finishRun();
  console.log(path.join(dir, 'ui-smoke.png'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] !== 'smoke') { console.error('usage: node scripts/e2e/ui.mjs smoke'); process.exit(2); }
  await smoke();
}

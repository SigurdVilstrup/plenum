#!/usr/bin/env node
// Stages the landing-page scene in the running app: Protected running its own
// stack, feat/oauth owning web only (Start guide) so Plenum starts a shared
// baseline backend, oauth terminal open, Worktrees/Remote collapsed, window
// 1700x1068. Does not flip Protected to Shares or pre-seed resource selections.
import { execFileSync } from 'node:child_process';
import { connect } from './cdp.mjs';

const { browser, page } = await connect();
const wait = (ms) => page.waitForTimeout(ms);
const sel = (q) => page.locator(q).first();
const pressed = (q) => sel(q).getAttribute('aria-pressed');
const listening = () => { try { return execFileSync('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN'], { encoding: 'utf8' }); } catch { return ''; } };
// Protected web+api, oauth web (slot 1), shared baseline api (next free slot after
// the three prepared lanes = slot 4), shared postgres/redis.
const need = [4300, 4301, 4400, 4701, 4379, 4432];

await page.getByRole('button', { name: 'Skip' }).click({ timeout: 1500 }).catch(() => {});
await sel('[data-lane="0"]').click();
await wait(800);
if (await page.locator('.lane-block.selected [data-act="up"]').count()) {
  await sel('.lane-block.selected [data-act="up"]').click();
  await wait(8000);
}
await sel('[data-lane]:has-text("feat/oauth")').click(); // the lane with WIP
await wait(800);
if (await page.locator('.lane-block.selected [data-act="up"]').count()) {
  await sel('.lane-block.selected [data-act="up"]').click();
  // First Start with no saved selection opens the Start guide — leave web checked,
  // uncheck backend so Plenum starts one shared backend for the lane.
  const guide = await page.waitForSelector('.start-guide', { timeout: 8000 }).catch(() => null);
  if (guide) {
    await wait(400);
    const backendBox = sel('.start-guide [data-sg-res="backend"]');
    if (await backendBox.isChecked()) await backendBox.click();
    await page.waitForFunction(() => {
      const line = document.querySelector('.start-guide [data-sg-row="backend"] [data-sg-line]');
      return line && /shared backend/i.test(line.textContent || '');
    }, { timeout: 8000 }).catch(() => {});
    await sel('.start-guide [data-sg-start]').click();
    await page.waitForSelector('.start-guide', { state: 'detached', timeout: 8000 }).catch(() => {});
  }
  await wait(7000);
}
if ((await pressed('.lane-block.selected [data-act="logs"]')) !== 'true') {
  await sel('.lane-block.selected [data-act="logs"]').click().catch(() => {});
}
for (const name of ['WORKTREES', 'REMOTE']) {
  const b = sel(`button.branch-toggle:has-text("${name}")`);
  if ((await b.getAttribute('aria-expanded')) === 'true') await b.click();
}
await page.evaluate(() => window.resizeTo(1700, 1068));
await wait(2000);

// Give the Lanes list the room it needs (a fresh profile starts with a short one).
const grow = await page.evaluate(() => {
  let el = document.querySelector('[data-res-infra], [data-shared-row], [data-lane="0"]');
  while (el && el.scrollHeight <= el.clientHeight) el = el.parentElement;
  const handle = document.querySelector('.section-resize');
  return el && handle ? { dy: el.scrollHeight - el.clientHeight + 6, y: handle.getBoundingClientRect().y + 3 } : null;
});
if (grow) {
  await page.mouse.move(150, grow.y);
  await page.mouse.down();
  await page.mouse.move(150, grow.y + grow.dy / 2, { steps: 6 });
  await page.mouse.move(150, grow.y + grow.dy, { steps: 6 });
  await page.mouse.up();
  await page.mouse.move(-1, -1); // park the pointer outside the page so no splitter or row looks hovered
  await wait(800);
}

const out = listening();
const missing = need.filter((p) => !out.includes(`:${p} `));
console.log(missing.length ? `MISSING ports: ${missing.join(', ')}` : 'scene ready: infra, protected stack, shared baseline backend, and feat/oauth web are listening');
// Do not browser.close() — over CDP that quits Electron.
process.exit(missing.length ? 1 : 0);

#!/usr/bin/env node
// Poke the running app over CDP:  drive.mjs click <sel> | eval <js> | html <sel> | drag <x> <y0> <y1> | resize <w> <h> | shot <file>
import { connect } from './cdp.mjs';

const [cmd, ...a] = process.argv.slice(2);
const { browser, page } = await connect();
const acts = {
  click: () => page.locator(a[0]).first().click({ timeout: 8000 }),
  eval: async () => console.log(JSON.stringify(await page.evaluate(a[0]))),
  html: async () => console.log((await page.locator(a[0]).first().evaluate((e) => e.outerHTML)).slice(0, 6000)),
  async drag() {
    const [x, y0, y1] = a.map(Number);
    await page.mouse.move(x, y0);
    await page.mouse.down();
    await page.mouse.move(x, (y0 + y1) / 2, { steps: 6 });
    await page.mouse.move(x, y1, { steps: 6 });
    await page.mouse.up();
  },
  async resize() {
    await page.evaluate(([w, h]) => window.resizeTo(w, h), [Number(a[0]), Number(a[1])]);
    await page.waitForTimeout(1500);
    console.log(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]));
  },
  shot: () => page.screenshot({ path: a[0] }), // web contents only; capture.sh takes the real window
};
if (!acts[cmd]) throw new Error(`unknown command: ${cmd}`);
await acts[cmd]();
await browser.close();

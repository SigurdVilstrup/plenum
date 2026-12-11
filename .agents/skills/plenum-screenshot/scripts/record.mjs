#!/usr/bin/env node
// Record short guide loops from the running demo app (launch.sh) over CDP screencast.
//   record.mjs <clip> [--out site/guides/<slug>]
// Web contents only, at the landing-shot window size, with a drawn cursor (CDP clicks
// don't move the real one) and a camera that eases between the things being used.
// Writes <clip>@<version>.mp4 and a .jpg poster, named for scripts/public-claims.test.mjs.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { connect, SHOT } from './cdp.mjs';
import { CLIPS } from './clips.mjs';

const REPO = path.resolve(import.meta.dirname, '../../../..');
const [name, ...rest] = process.argv.slice(2);
const clip = CLIPS[name];
if (!clip) throw new Error(`clip: ${Object.keys(CLIPS).join(' | ')}`);
const outDir = path.resolve(REPO, rest.includes('--out') ? rest[rest.indexOf('--out') + 1] : clip.out);
const version = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).version;

// Same window as site/board.jpg. Full-width pages (Settings) read better from a smaller window: clip.size.
const [W, H] = clip.size || [1700, 1068];
const MAX_READ_W = 1150;           // wider camera rects come out too small to read in the guide column
const OUT_W = 1120, OUT_H = 700;   // 2x the guide column, 16:10
const MIN_CAM_W = 720;             // never zoom past ~app size at 560px
const FPS = 30;

const { browser, page } = await connect();
await page.evaluate(([w, h]) => window.resizeTo(w, h), [W, H]);
await page.waitForTimeout(800);

// Getting-started tour, sticky prompts and old toasts don't belong in a clip.
async function tidy() {
  await page.getByRole('button', { name: 'Skip' }).click({ timeout: 800 }).catch(() => {});
  await page.locator('#toast button:has-text("Not now")').first().click({ timeout: 500 }).catch(() => {});
  await page.evaluate(() => {
    document.querySelector('#sheet-layer [data-close]')?.click();
    document.querySelectorAll('.ctx-menu, #toast .toast-note').forEach((e) => e.remove());
    // The demo lives under the real home folder; keep its absolute paths out of the clip.
    if (!document.getElementById('__redact')) {
      const s = document.createElement('style');
      s.id = '__redact';
      s.textContent = '.recent-path, .lane-env-head small { visibility: hidden !important; }';
      document.head.appendChild(s);
    }
  });
  await page.mouse.move(-1, -1);
}
await tidy();

await page.evaluate(() => {
  document.getElementById('__cur')?.remove();
  const c = document.createElement('div');
  c.id = '__cur';
  c.innerHTML = '<svg width="20" height="24" viewBox="0 0 20 24"><path d="M2 2v17l4.6-4.3 3.1 6.8 2.8-1.3-3.1-6.6 6.4-.4z" fill="#fff" stroke="#111" stroke-width="1.3" stroke-linejoin="round"/></svg><i></i>';
  Object.assign(c.style, { position: 'fixed', left: '0', top: '0', zIndex: '2147483647', pointerEvents: 'none', transform: 'translate(850px,600px)', transition: 'transform .6s cubic-bezier(.3,.7,.3,1)' });
  const s = document.createElement('style');
  s.textContent = '#__cur i{position:absolute;left:-12px;top:-12px;width:28px;height:28px;border-radius:50%;border:2px solid #7a84e0;opacity:0}#__cur.down i{animation:__ring .45s ease-out}@keyframes __ring{from{opacity:.9;transform:scale(.3)}to{opacity:0;transform:scale(1.2)}}';
  c.appendChild(s);
  document.body.appendChild(c);
});

// Camera: a rect in CSS px with the output aspect, kept inside the window.
const ASPECT = OUT_W / OUT_H;
function frameRect([x, y, w, h], pad = 36) {
  x -= pad; y -= pad; w += pad * 2; h += pad * 2;
  if (w / h < ASPECT) { const nw = h * ASPECT; x -= (nw - w) / 2; w = nw; } else { const nh = w / ASPECT; y -= (nh - h) / 2; h = nh; }
  if (w < MIN_CAM_W) { const s = MIN_CAM_W / w; x -= (w * s - w) / 2; y -= (h * s - h) / 2; w *= s; h *= s; }
  if (w > W) { w = W; h = W / ASPECT; }
  if (h > H) { h = H; w = H * ASPECT; }
  x = Math.min(Math.max(0, x), W - w);
  y = Math.min(Math.max(0, y), H - h);
  return [x, y, w, h];
}
const shots = [];
const r = {
  page,
  wait: (ms) => page.waitForTimeout(ms),
  sel: (q) => page.locator(q).first(),
  async box(q) {
    const b = await page.locator(q).first().boundingBox({ timeout: 8000 });
    if (!b) throw new Error(`not visible: ${q}`);
    return [b.x, b.y, b.width, b.height];
  },
  // Top-left w×h of an element, for framing part of a big container (a graph, a diff).
  async part(q, w, h) {
    const [x, y, bw, bh] = await r.box(q);
    return [x, y, Math.min(w, bw), Math.min(h, bh)];
  },
  // Point the camera at the union of these selectors (or [x,y,w,h] rects).
  async focus(...targets) {
    const boxes = await Promise.all(targets.map((t) => (Array.isArray(t) ? t : r.box(t))));
    const x0 = Math.min(...boxes.map((b) => b[0])), y0 = Math.min(...boxes.map((b) => b[1]));
    const x1 = Math.max(...boxes.map((b) => b[0] + b[2])), y1 = Math.max(...boxes.map((b) => b[1] + b[3]));
    const rect = frameRect([x0, y0, x1 - x0, y1 - y0]);
    if (rect[2] > MAX_READ_W) console.warn(`camera ${Math.round(rect[2])}px wide (> ${MAX_READ_W}): too small to read — frame less: ${targets.map(String).join(', ')}`);
    shots.push({ t: Date.now() / 1000, rect });
  },
  // Glide the drawn cursor to the target; the real pointer follows so :hover states show.
  async to(q) {
    const [x, y, w, h] = Array.isArray(q) ? q : await r.box(q);
    const cx = x + w / 2, cy = y + h / 2;
    await page.evaluate(([px, py]) => { document.getElementById('__cur').style.transform = `translate(${px}px,${py}px)`; }, [cx, cy]);
    await page.mouse.move(cx, cy, { steps: 12 });
    await page.waitForTimeout(700);
  },
  async click(q, opts = {}) {
    await r.to(q);
    await page.evaluate(() => { const c = document.getElementById('__cur'); c.classList.remove('down'); void c.offsetWidth; c.classList.add('down'); });
    await page.locator(q).first().click({ timeout: 8000, ...opts });
    await page.waitForTimeout(350);
  },
  async type(q, text) {
    await r.click(q);
    await page.locator(q).first().pressSequentially(text, { delay: 85 });
  },
};

await clip.before?.(r);
await tidy();
shots.length = 0;
await clip.frame?.(r); // opening camera

const dir = path.join(SHOT, 'rec', name);
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(path.join(dir, 'cfr'), { recursive: true });
fs.mkdirSync(path.join(dir, 'cam'), { recursive: true });
const cdp = await page.context().newCDPSession(page);
const got = [];
cdp.on('Page.screencastFrame', async ({ data, metadata, sessionId }) => {
  got.push({ data, t: metadata.timestamp });
  await cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
});
await cdp.send('Page.startScreencast', { format: 'png', maxWidth: W * 2, maxHeight: H * 2, everyNthFrame: 1 });
await r.wait(700);
await clip.run(r);
await r.wait(clip.hold ?? 1600);
await cdp.send('Page.stopScreencast');
await page.evaluate(() => document.getElementById('__cur')?.remove());
await clip.after?.(r);
await tidy();
// Do not browser.close() — over CDP that quits Electron. One launch.sh, many record.mjs.

// 1. Frames arrive only on repaint: resample to a constant frame rate.
const list = [];
got.forEach((f, i) => {
  const file = path.join(dir, `${String(i).padStart(5, '0')}.png`);
  fs.writeFileSync(file, Buffer.from(f.data, 'base64'));
  list.push(`file '${file}'`, `duration ${Math.max(0.001, (got[i + 1]?.t ?? f.t + 0.04) - f.t).toFixed(4)}`);
});
list.push(list.at(-2));
fs.writeFileSync(path.join(dir, 'list.txt'), `${list.join('\n')}\n`);
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(dir, 'list.txt'), '-vf', `fps=${FPS}`, path.join(dir, 'cfr', '%05d.png')]);

// 2. Camera: hold each rect, ease to the next over 0.7 s.
const t0 = got[0].t;
const start = shots[0]?.rect || frameRect(clip.crop || [0, 0, W, H], 0);
const keys = shots.map((s) => ({ t: s.t - t0, rect: s.rect }));
const ease = (p) => (p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2);
function cam(t) {
  let rect = start;
  for (const k of keys) {
    if (t < k.t) break;
    const p = Math.min(1, (t - k.t) / 0.7);
    rect = rect.map((v, i) => v + (k.rect[i] - v) * ease(p));
  }
  return rect;
}
const px = Number(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width', '-of', 'csv=p=0', path.join(dir, '00000.png')], { encoding: 'utf8' }).trim()) / W;
const frames = fs.readdirSync(path.join(dir, 'cfr')).sort();
frames.forEach((f, i) => {
  const [x, y, w, h] = cam(i / FPS).map((v) => Math.round(v * px));
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', path.join(dir, 'cfr', f), '-vf', `crop=${w}:${h}:${x}:${y},scale=${OUT_W}:${OUT_H}:flags=lanczos`, path.join(dir, 'cam', f)]);
});

// 3. Encode.
fs.mkdirSync(outDir, { recursive: true });
const base = path.join(outDir, `${name}@${version}`);
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(dir, 'cam', '%05d.png'), '-c:v', 'libx264', '-preset', 'slow', '-crf', '24', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an', `${base}.mp4`]);
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', path.join(dir, 'cam', frames.at(-1)), '-q:v', '4', `${base}.jpg`]);
const kb = (f) => Math.round(fs.statSync(f).size / 1024);
console.log(`${path.relative(REPO, base)}.mp4 ${kb(`${base}.mp4`)} KB, ${(frames.length / FPS).toFixed(1)} s, poster ${kb(`${base}.jpg`)} KB`);
process.exit(0);

import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createFeedbackIssueViaGh, feedbackIssueUrl } from './github-feedback.mjs';

const require = createRequire(import.meta.url);

// #5e6ad2 ≈ --primary; fill 25%, border stronger
const HL_R = 0x5e;
const HL_G = 0x6a;
const HL_B = 0xd2;
const FILL_A = 0.25;
const BORDER_A = 0.7;
const BORDER_PX = 2;

/** Blend lavender highlight into PNG. scaleX/Y map CSS rect → capture pixels. */
export function paintHighlight(pngBuffer, rect, { scaleX = 1, scaleY = 1 } = {}) {
  // ponytail: BGRA blend; drop if Electron gains a canvas/compositor API we prefer
  const { nativeImage } = require('electron');
  const img = nativeImage.createFromBuffer(pngBuffer);
  const { width, height } = img.getSize();
  const bitmap = Buffer.from(img.toBitmap()); // BGRA copy

  const x0 = Math.max(0, Math.floor(Number(rect.x) * scaleX));
  const y0 = Math.max(0, Math.floor(Number(rect.y) * scaleY));
  const x1 = Math.min(width, Math.ceil((Number(rect.x) + Number(rect.w)) * scaleX));
  const y1 = Math.min(height, Math.ceil((Number(rect.y) + Number(rect.h)) * scaleY));
  if (x1 <= x0 || y1 <= y0) return pngBuffer;

  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const onBorder =
        x < x0 + BORDER_PX || x >= x1 - BORDER_PX || y < y0 + BORDER_PX || y >= y1 - BORDER_PX;
      const a = onBorder ? BORDER_A : FILL_A;
      const i = (y * width + x) * 4;
      bitmap[i] = Math.round(bitmap[i] * (1 - a) + HL_B * a);
      bitmap[i + 1] = Math.round(bitmap[i + 1] * (1 - a) + HL_G * a);
      bitmap[i + 2] = Math.round(bitmap[i + 2] * (1 - a) + HL_R * a);
    }
  }
  return nativeImage.createFromBitmap(bitmap, { width, height }).toPNG();
}

export function buildMeta(input) {
  const target = input.target
    ? {
        label: String(input.target.label ?? ''),
        rect: {
          x: Number(input.target.rect.x),
          y: Number(input.target.rect.y),
          w: Number(input.target.rect.w),
          h: Number(input.target.rect.h),
        },
      }
    : null;
  const omitScreenshot = !!input.omitScreenshot;
  return {
    version: 2,
    createdAt: input.createdAt || new Date().toISOString(),
    comment: String(input.comment || '').trim(),
    target,
    appVersion: input.appVersion,
    platform: input.platform,
    arch: input.arch,
    osVersion: input.osVersion,
    electronVersion: input.electronVersion,
    locale: input.locale,
    screens: input.screens,
    windowSize: input.windowSize,
    omitScreenshot,
  };
}

export function collectFeedbackEnv(deps) {
  const primaryId = deps.primaryDisplayId;
  return {
    appVersion: String(deps.getVersion()),
    platform: deps.platform,
    arch: deps.arch,
    osVersion: String(deps.getSystemVersion()),
    electronVersion: String(deps.electronVersion),
    locale: String(deps.locale || ''),
    screens: (deps.getAllDisplays() || []).map((d) => ({
      width: Number(d.bounds?.width) || 0,
      height: Number(d.bounds?.height) || 0,
      scaleFactor: Number(d.scaleFactor) || 1,
      primary: d.id === primaryId,
    })),
    windowSize: {
      width: Number(deps.getContentSize()?.[0]) || 0,
      height: Number(deps.getContentSize()?.[1]) || 0,
    },
  };
}

export async function writeFeedbackReport(baseDir, opts) {
  const now = new Date().toISOString();
  const id = `${now.replace(/:/g, '-')}-${crypto.randomBytes(3).toString('hex')}`;
  const feedbackRoot = path.resolve(baseDir, 'feedback');
  const dir = path.resolve(feedbackRoot, id);
  if (!dir.startsWith(feedbackRoot + path.sep)) throw new Error('bad report path');
  fs.mkdirSync(dir, { recursive: true });
  const omitScreenshot = !!opts.omitScreenshot || !opts.png;
  const meta = buildMeta({
    ...opts,
    omitScreenshot,
    createdAt: opts.createdAt || now,
  });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta));
  if (!omitScreenshot && opts.png) {
    fs.writeFileSync(path.join(dir, 'window.png'), opts.png);
  }
  return dir;
}

export function readFeedbackReport(dir) {
  const metaPath = path.join(dir, 'meta.json');
  const pngPath = path.join(dir, 'window.png');
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const png = meta.omitScreenshot || !fs.existsSync(pngPath)
    ? null
    : fs.readFileSync(pngPath);
  return { meta, png };
}

/** Keep a screenshot for the user to drag into the issue (Finder opens on it); otherwise drop the folder. */
function revealOrDiscard(dir, showItemInFolder) {
  const png = path.join(dir, 'window.png');
  if (fs.existsSync(png)) {
    showItemInFolder(png);
    return true;
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return false;
}

/** File the public issue as the signed-in `gh` user. */
export async function sendFeedbackViaGh(dir, { showItemInFolder, ...ghOpts }) {
  const { meta } = readFeedbackReport(dir);
  let issue;
  try {
    issue = await createFeedbackIssueViaGh(meta, ghOpts);
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true }); // the sheet keeps the draft and saves afresh
    throw e;
  }
  return { ...issue, via: 'gh', screenshot: revealOrDiscard(dir, showItemInFolder) };
}

/** No `gh`: open a prefilled new-issue page in the user's browser. Plenum itself sends nothing. */
export async function openFeedbackInBrowser(dir, { openExternal, showItemInFolder }) {
  const { meta } = readFeedbackReport(dir);
  await openExternal(feedbackIssueUrl(meta));
  return { via: 'browser', screenshot: revealOrDiscard(dir, showItemInFolder) };
}

const KEEP_REPORTS_MS = 7 * 24 * 3600 * 1000;

/** Report folders only exist so a screenshot can be dragged into an issue; clear old ones on launch. */
export function pruneFeedbackReports(baseDir, now = Date.now()) {
  const root = path.resolve(baseDir, 'feedback');
  let names;
  try { names = fs.readdirSync(root); } catch { return; }
  for (const name of names) {
    const dir = path.join(root, name);
    try {
      if (now - fs.statSync(dir).mtimeMs > KEEP_REPORTS_MS) fs.rmSync(dir, { recursive: true, force: true });
    } catch { /* gone already */ }
  }
}

import { createRequire } from 'node:module';
import path from 'node:path';

const REPO = path.resolve(import.meta.dirname, '../../../..');
export const SHOT = path.resolve(process.env.PLENUM_SHOT_DIR || path.join(REPO, 'tmp/shot'));
const { chromium } = createRequire(path.join(SHOT, 'package.json'))('playwright-core');

export async function connect(port = 9333) {
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  return { browser, page: browser.contexts()[0].pages()[0] };
}

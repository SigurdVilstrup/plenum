// Test-only: point HOME (and PLENUM_HOME) at a throwaway dir so suites never touch the real ~/.plenum.
// Import it before anything that loads supervisor.mjs, which fixes its run dir at load time.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-test-home-')));
process.env.HOME = HOME;
process.env.PLENUM_HOME = HOME;
process.on('exit', () => {
  try { fs.rmSync(HOME, { recursive: true, force: true }); } catch {}
});

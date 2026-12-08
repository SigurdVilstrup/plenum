import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'vite';
import electronPath from 'electron';
import { loadRepoEnv } from '../electron/load-env.mjs';
import { resolveDevPort } from './dev-port.mjs';

loadRepoEnv();
spawnSync(process.execPath, ['scripts/stamp-build-info.mjs'], { stdio: 'inherit' });

const port = resolveDevPort();
const server = await createServer({
  configFile: 'vite.config.js',
  server: { port, strictPort: true },
});
try {
  await server.listen();
} catch (err) {
  const msg = err?.message || String(err);
  if (/already in use/i.test(msg)) {
    console.error(`[plenum] ${msg}`);
    console.error('[plenum] stop the other instance with: npm run dev:clean');
    process.exit(1);
  }
  throw err;
}
const url = server.resolvedUrls?.local?.[0] ?? `http://localhost:${port}/`;
console.log(`[plenum] vite ${url}`);

const child = spawn(electronPath, ['.'], {
  stdio: 'inherit',
  env: { ...process.env, PLENUM_DEV_URL: url },
});

const shutdown = async (code = 0) => {
  child.kill();
  await server.close();
  process.exit(code);
};
child.on('exit', async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

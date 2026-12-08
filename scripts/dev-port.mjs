/** Resolve the Vite listen port for `npm run dev` (lane `{port.web}` / PLENUM_PORT_WEB / default). */

export const DEFAULT_DEV_PORT = 5173;

/**
 * @param {{ argv?: string[], env?: NodeJS.ProcessEnv }} [opts]
 * @returns {number}
 */
export function resolveDevPort({ argv = process.argv.slice(2), env = process.env } = {}) {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port' && argv[i + 1]) {
      const n = Number(argv[i + 1]);
      if (Number.isFinite(n) && n > 0) return n;
    }
    const m = /^--port=(\d+)$/.exec(a);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  const fromEnv = Number(env.PLENUM_PORT_WEB);
  if (Number.isFinite(fromEnv) && fromEnv > 0) return fromEnv;
  return DEFAULT_DEV_PORT;
}

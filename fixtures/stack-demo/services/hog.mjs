// Holds HOG_MB of touched memory so the service's RSS is real and comparable.
export function hog(defaultMb) {
  const mb = Number(process.env.HOG_MB ?? defaultMb) || 0;
  globalThis.__hog = Buffer.allocUnsafe(mb * 1024 * 1024).fill(0x5a);
  return mb;
}

export const slot = () => Number(process.env.PLENUM_LANE ?? 0);

export function onStop(fn = () => {}) {
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => { fn(); process.exit(0); });
}

import path from 'node:path';

export function normalizeTier(tier) {
  if (tier === 'light' || tier === 'medium' || tier === 'local') return tier;
  return 'full';
}

export function boardCacheKey(root, opts = {}, seq = 0) {
  const tier = normalizeTier(opts?.tier);
  const limit = Math.max(50, Math.min(5000, Number(opts?.historyLimit) || 120));
  return `${path.resolve(root)}|${tier}|${limit}|${opts?.fetch ? 1 : 0}|${seq}`;
}

/**
 * Coordinates in-flight `loadBoard` deduplication and mutation sequencing per repo root.
 * - `'local'` is never aliased to `'full'`.
 * - Only a `'full'` load at the same `seq` satisfies `'light' | 'medium' | 'local'` waiters.
 * - `beginMutation(root)` bumps `mutationSeq` and evicts pre-mutation in-flight loads so
 *   subsequent reads never join stale pre-mutation work.
 */
export function createBoardCoordinator({ loader, onSuppress, onRelease, onInvalidate, cooldownMs = 400 } = {}) {
  const inflight = new Map();
  const seqByRoot = new Map();

  const keyRoot = (root) => path.resolve(String(root || ''));

  function getMutationSeq(root) {
    return seqByRoot.get(keyRoot(root)) || 0;
  }

  function evictRoot(absRoot) {
    const prefix = `${absRoot}|`;
    for (const k of [...inflight.keys()]) {
      if (k.startsWith(prefix)) inflight.delete(k);
    }
  }

  function beginMutation(root) {
    const abs = keyRoot(root);
    const next = getMutationSeq(abs) + 1;
    seqByRoot.set(abs, next);
    evictRoot(abs);
    onInvalidate?.(abs);
    onSuppress?.(abs);
    return next;
  }

  function endMutation(root, ms = cooldownMs) {
    const abs = keyRoot(root);
    seqByRoot.set(abs, getMutationSeq(abs) + 1);
    evictRoot(abs);
    onInvalidate?.(abs);
    onRelease?.(abs, ms);
  }

  async function withMutation(root, fn, ms = cooldownMs) {
    beginMutation(root);
    try {
      return await fn();
    } finally {
      endMutation(root, ms);
    }
  }

  function load(repo, opts = {}) {
    const o = { ...(opts || {}), tier: normalizeTier(opts?.tier) };
    const abs = keyRoot(repo);
    const seq = getMutationSeq(abs);
    const key = boardCacheKey(abs, o, seq);

    // If a Full for this root+limit+seq is already running, lighter waiters can share it.
    if (o.tier !== 'full') {
      const fullKey = boardCacheKey(abs, { ...o, tier: 'full' }, seq);
      if (inflight.has(fullKey)) return inflight.get(fullKey);
    }
    if (inflight.has(key)) return inflight.get(key);

    const pending = (async () => loader(repo, o))()
      .finally(() => {
        if (inflight.get(key) === pending) inflight.delete(key);
      });
    inflight.set(key, pending);
    return pending;
  }

  return {
    getMutationSeq,
    beginMutation,
    endMutation,
    withMutation,
    load,
    /** Diagnostics / tests */
    _inflightSize: () => inflight.size,
  };
}

/**
 * Pure optimistic WIP staging queue + monotonic board sequence guards.
 * Keeps rapid stage/unstage clicks instantaneous without blocking `state.opsByTab`
 * or dropping concurrent clicks, and ensures index/worktree ops drain the queue first.
 */

export function dirtyIsStaged(code) {
  const x = String(code || '  ')[0];
  return x !== ' ' && x !== '?';
}

export function dirtyIsUnstaged(code) {
  const c = String(code || '  ');
  if (c === '??' || c === '!') return true;
  return (c[1] || ' ') !== ' ';
}

/** Transform one file's porcelain status code optimistically for `stage` or `unstage`. */
export function transformDirtyCode(code, action) {
  const c = String(code || '  ').padEnd(2, ' ');
  if (action === 'stage') {
    if (!dirtyIsUnstaged(c)) return c;
    if (c === '??') return 'A ';
    const x = c[0] === ' ' ? c[1] : c[0];
    return `${x} `;
  }
  if (action === 'unstage') {
    if (!dirtyIsStaged(c)) return c;
    if (c[0] === 'A') return '??';
    const y = c[1] !== ' ' ? c[1] : c[0];
    return ` ${y}`;
  }
  return c;
}

/** Return a new `dirtyFiles` array with `{ action, paths }` applied optimistically. */
export function applyOptimisticDirtyFiles(dirtyFiles, { action, paths } = {}) {
  const list = Array.isArray(dirtyFiles) ? dirtyFiles : [];
  const target = Array.isArray(paths) && paths.length > 0 ? new Set(paths) : null;
  return list.map((f) => {
    if (target && !target.has(f.path)) return f;
    const nextCode = transformDirtyCode(f.code, action);
    return nextCode === f.code ? f : { ...f, code: nextCode };
  });
}

/** Return a shallow-cloned `board` with optimistic WIP status applied to `laneIndex`. */
export function applyOptimisticBoardOps(board, laneIndex, ops = []) {
  if (!board || !Array.isArray(board.lanes) || !ops.length) return board;
  let changed = false;
  const lanes = board.lanes.map((lane) => {
    if (lane.index !== laneIndex) return lane;
    let files = lane.dirtyFiles || [];
    for (const op of ops) {
      const next = applyOptimisticDirtyFiles(files, op);
      if (next !== files) changed = true;
      files = next;
    }
    return { ...lane, dirtyFiles: files, dirty: files.length };
  });
  return changed ? { ...board, lanes } : board;
}

/**
 * Merge a lighter-tier board (`light` / `medium` / `local`) onto a previous `board` snapshot.
 * - `'full'`: returned untouched.
 * - `'local'`: preserves full commits, branches, and real `isPatchMerged` readiness; only retains
 *   prior `origin` when `board.origin.status === 'unknown'`.
 * - `'light'` / `'medium'`: retains prior `commits`, `branches`, `origin`, and prior clean
 *   `readiness` when `old.head === l.head && old.dirty === 0`.
 */
export function mergeTieredBoard(board, prev) {
  if (!board || !prev || prev.root !== board.root) return board;
  if (board.tier === 'full' || !board.tier) return board;
  if (board.origin?.status === 'unknown' && prev.origin?.status && prev.origin.status !== 'unknown') {
    board.origin = prev.origin;
  }
  if (board.tier === 'local') return board;

  if (!board.commits && prev.commits) {
    board.commits = prev.commits;
    board.historyHasMore = prev.historyHasMore;
    board.historyLimit = board.historyLimit || prev.historyLimit;
  }
  if ((!board.branches || board.branches === undefined) && prev.branches) {
    board.branches = prev.branches;
  }
  const sameTeam = !board.teamRef || !prev.teamRef || board.teamRef === prev.teamRef;
  for (const l of board.lanes || []) {
    if (l.readiness !== 'pending') continue;
    const old = prev.lanes?.find((x) => x.path === l.path);
    if (
      sameTeam
      && old
      && old.head === l.head
      && old.dirty === 0
      && (old.readiness === 'safe' || old.readiness === 'unmerged')
    ) {
      l.readiness = old.readiness;
    } else {
      l.readiness = 'unmerged';
    }
  }
  return board;
}

/** Per-tab monotonic sequence guard so stale background refreshes never overwrite newer state. */
export function createBoardSeqGuard() {
  const seqs = new Map();
  return {
    current(tabId) {
      return seqs.get(tabId) || 0;
    },
    bump(tabId) {
      if (!tabId) return 0;
      const next = (seqs.get(tabId) || 0) + 1;
      seqs.set(tabId, next);
      return next;
    },
    accept(tabId, seq) {
      if (!tabId) return true;
      return seq >= (seqs.get(tabId) || 0);
    },
    clear(tabId) {
      if (tabId) seqs.delete(tabId);
    },
  };
}

/**
 * Per-(tabId, laneIndex) serialized WIP queue with optimistic UI projection,
 * deferred intermediate settles, failure rollback, and drain support.
 */
export function createWipQueueManager() {
  const queues = new Map(); // `${tabId}:${laneIndex}` -> entry

  const keyFor = (tabId, laneIndex) => `${tabId}:${laneIndex}`;

  function hasPendingTab(tabId) {
    if (!tabId) return false;
    const prefix = `${tabId}:`;
    for (const [k, q] of queues) {
      if (k.startsWith(prefix) && (q.running || q.items.length > 0)) return true;
    }
    return false;
  }

  function hasPendingLane(tabId, laneIndex) {
    if (!tabId) return false;
    const q = queues.get(keyFor(tabId, laneIndex));
    return Boolean(q && (q.running || q.items.length > 0));
  }

  function projectBoard(tabId, board) {
    if (!tabId || !board) return board;
    let out = board;
    const prefix = `${tabId}:`;
    for (const [k, q] of queues) {
      if (!k.startsWith(prefix) || !q.items.length) continue;
      out = applyOptimisticBoardOps(out, q.laneIndex, q.items);
    }
    return out;
  }

  function enqueue({
    tabId,
    laneIndex,
    op,
    baseBoard,
    runIpc,
    onOptimistic,
    onSettle,
    onRollback,
  }) {
    const key = keyFor(tabId, laneIndex);
    let q = queues.get(key);
    if (!q) {
      q = {
        tabId,
        laneIndex,
        items: [],
        running: false,
        lastConfirmedBoard: baseBoard || null,
        drainWaiters: [],
      };
      queues.set(key, q);
    } else if (!q.lastConfirmedBoard && baseBoard) {
      q.lastConfirmedBoard = baseBoard;
    }

    const entry = {
      action: op.action,
      paths: Array.isArray(op.paths) ? [...op.paths] : [],
      runIpc,
      onSettle,
      onRollback,
      resolve: null,
      reject: null,
    };
    const itemPromise = new Promise((resolve, reject) => {
      entry.resolve = resolve;
      entry.reject = reject;
    });
    q.items.push(entry);

    if (typeof onOptimistic === 'function' && q.lastConfirmedBoard) {
      onOptimistic(applyOptimisticBoardOps(q.lastConfirmedBoard, laneIndex, q.items), entry);
    }

    if (!q.running) {
      q.running = true;
      (async () => {
        let lastEntry = entry;
        try {
          while (q.items.length > 0) {
            const current = q.items[0];
            lastEntry = current;
            const board = await current.runIpc(current);
            q.items.shift();
            if (board) q.lastConfirmedBoard = board;
            current.resolve(board);
          }
          const finalBoard = q.lastConfirmedBoard;
          queues.delete(key);
          q.running = false;
          for (const w of q.drainWaiters.splice(0)) w.resolve(finalBoard);
          if (finalBoard && typeof lastEntry?.onSettle === 'function') lastEntry.onSettle(finalBoard);
        } catch (err) {
          const failed = q.items[0] || lastEntry;
          const aborted = q.items.splice(0);
          const rollbackBoard = q.lastConfirmedBoard;
          queues.delete(key);
          q.running = false;
          for (const item of aborted) item.reject(err);
          for (const w of q.drainWaiters.splice(0)) w.reject(err);
          if (typeof failed?.onRollback === 'function') failed.onRollback(rollbackBoard, err);
        }
      })();
    }

    return itemPromise;
  }

  async function drainLane(tabId, laneIndex) {
    if (!tabId) return;
    const q = queues.get(keyFor(tabId, laneIndex));
    if (!q || (!q.running && !q.items.length)) return;
    await new Promise((resolve, reject) => {
      q.drainWaiters.push({ resolve, reject });
    });
  }

  async function drainTab(tabId) {
    if (!tabId) return;
    const prefix = `${tabId}:`;
    const active = [];
    for (const [k, q] of queues) {
      if (k.startsWith(prefix) && (q.running || q.items.length > 0)) {
        active.push(new Promise((resolve, reject) => q.drainWaiters.push({ resolve, reject })));
      }
    }
    if (active.length) await Promise.all(active);
  }

  return {
    hasPendingTab,
    hasPendingLane,
    projectBoard,
    enqueue,
    drainLane,
    drainTab,
  };
}

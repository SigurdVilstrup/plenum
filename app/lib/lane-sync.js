/**
 * Pull and Push for a lane that spans repos: what each repo's half can do, read from that
 * repo's own board, and which halves a run should touch.
 */

/** The lane's local branch row in its own repo's board. */
export function laneTip(board, lane) {
  return (board?.branches || []).find((x) => !x.remote && (x.name === lane.branch || x.short === lane.branch)) || null;
}

/** Push and pull state of one half, the same rules the single-repo header uses. */
export function halfState(board, lane) {
  const tip = laneTip(board, lane);
  const upAhead = tip?.upstreamAhead || 0;
  const upBehind = tip?.upstreamBehind || 0;
  let hasPush = false;
  if (tip) {
    if (tip.upstream) hasPush = upAhead > 0;
    else if (!tip.hasRemote) hasPush = true; // first push creates the remote branch
    else if (tip.hasLane) hasPush = Boolean(lane.unpushed);
    else hasPush = (tip.ahead || 0) > 0;
  }
  const ffUpstream = Boolean(tip?.upstream) && !upAhead && upBehind > 0;
  return {
    hasUpstream: Boolean(tip?.upstream),
    hasPush,
    pushCount: tip?.upstream ? upAhead : (lane.unpushed || 0),
    behind: upBehind,
    diverged: upAhead > 0 && upBehind > 0,
    // Ahead and behind main with no fast-forward on its own upstream: merge or rebase is a choice.
    needsChoice: !ffUpstream && Number(lane.behind) > 0 && Number(lane.ahead) > 0,
  };
}

/**
 * One entry per half: `run` when the act should go there, else `reason` and `fix`
 * ('pull' = merge or rebase sheet, 'push' = push choice, 'open' = go there) or `quiet`
 * when there is simply nothing to do. Halves are `{ repo, lane, board, missing }`.
 */
export function planLaneSync(act, halves, branch) {
  return halves.map((h) => {
    const base = { repo: h.repo, lane: h.lane };
    if (h.missing || !h.board) return { ...base, reason: 'folder not found' };
    if (h.lane.detached || !h.lane.branch) return { ...base, reason: 'not on a branch', fix: 'open' };
    if (h.lane.branch !== branch) return { ...base, reason: `on ${h.lane.branch}`, fix: 'open' };
    if (h.board.bisecting) return { ...base, reason: 'bisecting', fix: 'open' };
    if (h.lane.operation) return { ...base, reason: `${h.lane.operation} in progress`, fix: 'open' };
    const s = halfState(h.board, h.lane);
    if (act === 'push') {
      if (s.diverged) return { ...base, reason: 'diverged from its remote', fix: 'push' };
      if (!s.hasPush) return { ...base, quiet: true };
    } else if (s.needsChoice) {
      return { ...base, reason: 'needs merge or rebase', fix: 'pull' };
    } else if (!s.hasUpstream) {
      return { ...base, quiet: true }; // not on the remote yet: nothing to pull
    }
    return { ...base, run: true };
  });
}

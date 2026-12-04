/**
 * Presentation model for the Protected (primary) row's second identity line.
 * Keeps missing `.plenum/lane.yaml` calm ("Protected · Git only") and avoids
 * claiming isolated DBs before per-lane data isolation exists.
 */

const DATA_MODE_COPY = Object.freeze({
  snapshot: {
    label: 'Snapshot data',
    title: 'Snapshot data: seeds its own copy via services.*.snapshot before Start.',
  },
  shared: {
    label: 'Shared data',
    title: 'Shared data: local throwaway DBs shared across lanes — not staging or production.',
  },
  isolated: {
    label: null,
    title: 'Protected · Root workspace.',
  },
});

/**
 * @param {{ runnable?: boolean, running?: boolean, dataMode?: string | null } | null | undefined} lane
 * @returns {{ text: string, title: string, running: boolean }}
 */
export function protectedRowSubtitle(lane) {
  if (!lane?.runnable) {
    return {
      text: 'Protected · Git only',
      title: 'Root workspace. Commit and push here; set up a lane runner to Start and Test.',
      running: false,
    };
  }

  const modeKey = lane.dataMode && DATA_MODE_COPY[lane.dataMode] ? lane.dataMode : 'shared';
  const mode = DATA_MODE_COPY[modeKey];
  const rs = laneRunState(lane);
  const running = rs === 'running' || rs === 'starting';
  const parts = ['Protected'];
  // rs is never null here: the !runnable branch returned above.
  if (rs !== 'stopped') parts.push({ running: 'Running', starting: 'Starting', failed: 'Failed' }[rs]);
  if (mode.label) parts.push(mode.label);

  return {
    text: parts.join(' · '),
    title: mode.title,
    running,
  };
}

/**
 * Run state shown on every lane row. A process that is alive but failed its
 * ready check is `failed`, not running — failed always wins.
 * @returns {'running' | 'starting' | 'failed' | 'stopped' | null} null when the lane can't run.
 */
export function laneRunState(lane) {
  if (!lane?.runnable) return null;
  if (lane.state === 'failed') return 'failed';
  if (!lane.running) return 'stopped';
  return lane.state === 'starting' ? 'starting' : 'running';
}

/** Infrastructure (`shared:` status) → the same row run states. Ready one-shots and outside-Plenum count as running. */
export function infraRunState(sh) {
  if (sh?.state === 'failed') return 'failed';
  if (sh?.state === 'starting') return 'starting';
  if (sh?.state === 'ready' || sh?.state === 'external') return 'running';
  return 'stopped';
}

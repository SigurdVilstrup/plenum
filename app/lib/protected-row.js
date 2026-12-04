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
  const running = Boolean(lane.running);
  const parts = ['Protected'];
  if (running) parts.push(lane.state === 'starting' ? 'Starting' : 'Running');
  if (mode.label) parts.push(mode.label);

  return {
    text: parts.join(' · '),
    title: mode.title,
    running,
  };
}

/**
 * #198: when lane focus changes, the right-side WIP changes pane should follow.
 * Commit inspection stays put (not lane-scoped the same way).
 *
 * @param {{ kind?: string, laneIndex?: number } | null | undefined} changes
 * @param {number} selectedLane
 * @param {{ index: number, dirty?: number | boolean } | null | undefined} lane
 * @returns {{ changes: { kind: 'wip', laneIndex: number } | null, switched: boolean, closed: boolean }}
 */
export function followWipChangesToLane(changes, selectedLane, lane) {
  if (!changes || changes.kind !== 'wip') {
    return { changes: changes || null, switched: false, closed: false };
  }
  if (changes.laneIndex === selectedLane) {
    return { changes, switched: false, closed: false };
  }
  if (lane?.dirty) {
    return {
      changes: { kind: 'wip', laneIndex: lane.index },
      switched: true,
      closed: false,
    };
  }
  return { changes: null, switched: false, closed: true };
}

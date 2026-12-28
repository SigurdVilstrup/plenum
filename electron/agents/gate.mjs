const TAIL = ' The user can change this in Plenum → Settings → Agents.';

/**
 * Decide whether an MCP tool call is allowed under the agent settings.
 * @returns {string | null} null when allowed, else the message to return to the agent.
 */
export function refusal(name, args, settings) {
  if (name === 'lane.up' && args?.force) {
    return "Refused: agents can't start a lane with force, because that skips the migration check. Ask the user to start this lane from the Plenum board.";
  }
  if (name === 'lane.remove' && args?.force) {
    return "Refused: agents can't remove a lane with force, because that discards uncommitted work. Ask the user to remove this lane from the Plenum board.";
  }
  if ((name === 'lane.up' || name === 'lane.down' || name === 'lane.test' || name === 'lane.exec') && !settings.run) {
    return 'Refused: starting, stopping, testing and running commands in lanes is turned off for agents.' + TAIL;
  }
  if ((name === 'shared.up' || name === 'shared.down') && !settings.run) {
    return 'Refused: starting and stopping shared infrastructure is turned off for agents.' + TAIL;
  }
  if (name === 'lane.create' && !settings.create) {
    return 'Refused: creating lanes is turned off for agents.' + TAIL;
  }
  if (name === 'lane.remove' && settings.remove !== 'allow') {
    return 'Refused: removing lanes is turned off for agents.' + TAIL;
  }
  if (name === 'lane.finish' && settings.merge !== 'allow') {
    return 'Refused: merging lanes into the team branch is turned off for agents.' + TAIL;
  }
  if (name === 'lane.finish' && settings.remove !== 'allow') {
    return 'Refused: finishing a lane removes it, and removing lanes is turned off for agents.' + TAIL;
  }
  if (name === 'lane.finish' && args?.mode === 'merge' && settings.mergeCommits !== 'allow') {
    return 'Refused: agents can only squash lanes. Keeping lane history (merge commits) is turned off for agents.' + TAIL;
  }
  if (name === 'repo.doctor' && args?.write && settings.writeSetup !== 'allow') {
    return 'Refused: writing lane setup is turned off for agents.' + TAIL;
  }
  if (name === 'secrets.get' && settings.readSecrets !== 'allow') {
    return 'Refused: reading secrets is turned off for agents. Set Expose secret values to agents to Allow in Plenum → Settings → Agents (Start/Test still inject secrets into lane processes without exposing them).';
  }
  return null;
}

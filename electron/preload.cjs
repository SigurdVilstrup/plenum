const { contextBridge, ipcRenderer, webFrame, webUtils } = require('electron');

const ALLOWED = new Set([
  'tabs.list', 'tabs.open', 'tabs.select', 'tabs.close', 'tabs.rename', 'tabs.setIcon',
  'tabs.listImages', 'tabs.setImage', 'tabs.reorder', 'tabs.restore', 'tabs.recents', 'tabs.removeRecent', 'gh.repos',
  'project.detect', 'project.lanes', 'tabs.openProject', 'tabs.selectRepo',
  'undo.snapshot', 'undo.restorePaths', 'undo.restoreLane', 'undo.uncommit', 'undo.restoreBranch', 'undo.restoreReset',
  'edit.native', 'clipboard.write',
  'board.get', 'stats.get', 'repo.refresh', 'repo.fetch', 'repo.doctor', 'repo.acceptManifest', 'repo.getManifest', 'repo.writeManifest', 'repo.migrateResources', 'repo.allowlistPort', 'repo.setTeamBranch', 'repo.setBaselines',
  'repo.clone', 'repo.init',
  'os.pickFolder', 'os.reveal', 'os.openExternal', 'os.openEditor', 'os.openTerminal', 'os.displayPath', 'os.platform', 'os.savePatch',
  'lane.create', 'lane.remove', 'lane.commit', 'lane.stage', 'lane.unstage', 'lane.revert', 'lane.push', 'lane.pull', 'lane.follow', 'lane.autoPull', 'lane.longLived',
  'lane.rebase', 'lane.merge', 'lane.mergeBranch', 'lane.finish', 'lane.finishCleanup', 'lane.repair', 'lane.conflicts',
  'lane.amend', 'lane.reset', 'lane.revertCommit', 'lane.cherryPick', 'lane.checkoutCommit',
  'lane.branchAtCommit', 'lane.copyBranch', 'lane.rebaseInteractive', 'lane.rebaseRange',
  'lane.applyHunk', 'lane.clean', 'lane.restoreFile', 'lane.pushTags', 'lane.pushAll',
  'branch.checkout', 'branch.update', 'branch.push', 'branch.rename', 'branch.delete', 'branch.overview',
  'lane.conflictStage', 'lane.conflictContinue', 'lane.conflictAbort', 'lane.conflictSkip',
  'lane.stash', 'lane.stashPop', 'lane.stashApply', 'lane.stashDrop', 'lane.stashClear', 'lane.stashShow',
  'lane.up', 'lane.down', 'lane.test', 'lane.status', 'lane.logs', 'lane.clearLogs',
  'lane.applyMigrations', 'lane.reassignSlot', 'lane.setResources', 'lane.plan', 'lane.suggest',
  'ports.killListeners',
  'lane.logSources', 'lane.instanceLogs', 'baseline.stop', 'infra.stop', 'infra.start', 'reconcile.state', 'resources.usage',
  'shared.up', 'shared.down', 'shared.restart', 'shared.status', 'shared.logs', 'shared.clearLogs',
  'term.attach', 'term.shell', 'term.status', 'term.write', 'term.resize',
  'tag.create', 'tag.delete', 'tag.push', 'tag.signingAvailable',
  'remote.list', 'remote.add', 'remote.rename', 'remote.setUrl', 'remote.remove',
  'reflog.list', 'reflog.recover',
  'bisect.status', 'bisect.start', 'bisect.mark', 'bisect.end',
  'submodule.status', 'submodule.init', 'submodule.update', 'submodule.sync', 'submodule.deinit',
  'commit.changes', 'commit.facts', 'repo.excludePaths', 'repo.unexcludeLines', 'commit.formatPatch', 'file.workingDiff', 'file.workingShow',
  'file.diff', 'file.history', 'file.blame', 'file.show', 'file.preview',
  'accounts.list', 'accounts.setHttps', 'accounts.removeHttps', 'accounts.ghSetup',
  'secrets.list', 'secrets.gaps', 'secrets.set', 'secrets.declare', 'secrets.rename', 'secrets.remove', 'secrets.agentAccess',
  'prefs.get', 'prefs.set', 'git.identity.get', 'git.identity.set',
  'feedback.capture', 'feedback.save', 'feedback.sendViaGh', 'feedback.ghStatus', 'feedback.openInBrowser',
  'github.star', 'github.hasStarred', 'reminders.list', 'reminders.snooze',
  'app.version', 'app.update.state', 'app.update.check', 'app.update.download',
  'app.update.install', 'app.update.act',
  'os.editors', 'os.diffMergeTools', 'os.shells',
  'team.status', 'team.start', 'team.sendCode', 'team.verifyCode', 'team.signOut', 'team.openUpgrade', 'team.call', 'team.devices', 'team.removeDevice', 'team.setConventions', 'team.createInvite', 'team.inviteLink', 'lane.checkCommit',
  'agents.get', 'agents.setSettings', 'agents.preview', 'agents.add', 'agents.remove', 'agents.linkOnPath', 'agents.requests', 'agents.decide',
]);

contextBridge.exposeInMainWorld('plenum', {
  platform: process.platform,
  isMac: process.platform === 'darwin',
  isWindows: process.platform === 'win32',
  invoke: (channel, ...args) => {
    if (!ALLOWED.has(channel)) throw new Error(`Blocked channel: ${channel}`);
    return ipcRenderer.invoke(channel, ...args);
  },
  onEdit: (cb) => ipcRenderer.on('edit', (_e, cmd, text) => cb(cmd, text)),
  onUpdate: (cb) => {
    const handler = (_e, state) => cb(state);
    ipcRenderer.on('update', handler);
    return () => ipcRenderer.removeListener('update', handler);
  },
  onLaneRemind: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('lane.remind', handler);
    return () => ipcRenderer.removeListener('lane.remind', handler);
  },
  onRemoveRequest: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('agents.removeRequest', handler);
    return () => ipcRenderer.removeListener('agents.removeRequest', handler);
  },
  onRepoChanged: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('repo.changed', handler);
    return () => ipcRenderer.removeListener('repo.changed', handler);
  },
  onTeam: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('team.changed', handler);
    return () => ipcRenderer.removeListener('team.changed', handler);
  },
  onOpProgress: (cb) => {
    const handler = (_e, payload) => cb(payload);
    ipcRenderer.on('op.progress', handler);
    return () => ipcRenderer.removeListener('op.progress', handler);
  },
  onTerm: (cb) => {
    const data = (_e, payload) => cb('data', payload);
    const exit = (_e, payload) => cb('exit', payload);
    ipcRenderer.on('term.data', data);
    ipcRenderer.on('term.exit', exit);
    return () => {
      ipcRenderer.removeListener('term.data', data);
      ipcRenderer.removeListener('term.exit', exit);
    };
  },
  // Electron 32+ dropped File.path; a dropped folder needs this to become a path.
  pathForFile: (file) => webUtils.getPathForFile(file),
  setZoom: (f) => webFrame.setZoomFactor(Math.min(1.25, Math.max(0.8, Number(f) || 1))),
});

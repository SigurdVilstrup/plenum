import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listWorktrees } from '../git/board.mjs';
import { loadManifest } from './manifest.mjs';
import * as supervisor from './supervisor.mjs';

function sh(args, cwd) {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
}

function fixture({ slots = null } = {}) {
  // Random high base so the free-port probe on slot 1/2 never hits a busy dev port.
  const port = 20000 + Math.floor(Math.random() * 20000);
  const root = supervisor.canonicalPath(fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-inst-')));
  const wt = path.join(os.tmpdir(), `ovl-inst-wt-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  sh(['init', '-b', 'main', root]);
  sh(['config', 'user.email', 't@e.com'], root);
  sh(['config', 'user.name', 'T'], root);
  sh(['config', 'commit.gpgsign', 'false'], root);
  fs.writeFileSync(path.join(root, 'README'), 'x\n');
  sh(['add', 'README'], root);
  sh(['commit', '-m', 'init'], root);
  sh(['worktree', 'add', '-b', 'feat/one', wt], root);
  fs.mkdirSync(path.join(root, '.plenum'));
  fs.writeFileSync(
    path.join(root, '.plenum', 'lane.yaml'),
    [
      'version: 1',
      'run: node -e "setInterval(()=>{}, 1000)"',
      'ports:',
      '  offset: 100',
      ...(slots ? [`  slots: ${slots}`] : []),
      '  expose:',
      `    web: ${port}`,
      '',
    ].join('\n'),
  );
  return { root, wt: supervisor.canonicalPath(wt) };
}

function cleanup({ root, wt }) {
  fs.rmSync(supervisor.registryPathFor(root), { force: true });
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(wt, { recursive: true, force: true });
}

function writeRaw(root, data) {
  fs.mkdirSync(path.dirname(supervisor.registryPathFor(root)), { recursive: true });
  fs.writeFileSync(supervisor.registryPathFor(root), JSON.stringify(data));
}

function readRaw(root) {
  return JSON.parse(fs.readFileSync(supervisor.registryPathFor(root), 'utf8'));
}

async function ctx(root) {
  const { trees } = await listWorktrees(root);
  const manifest = await loadManifest(path.join(root, '.plenum', 'lane.yaml'));
  return { trees, manifest };
}

function deadPid() {
  return spawnSync(process.execPath, ['-e', '']).pid;
}

function liveChild() {
  return spawn(process.execPath, ['-e', 'setInterval(()=>{}, 1000)'], { stdio: 'ignore' });
}

function inst(owner, resource, extra = {}) {
  return {
    resource, owner, slot: 0, pid: process.pid, startedAt: 1, ready: true, state: 'ready',
    startedBy: 'plenum', command: 'x', ports: { web: 5001 }, urls: {}, envSig: 'sig', ...extra,
  };
}

test('instanceKey and baselineOwner use canonical paths', () => {
  const { root, wt } = fixture();
  try {
    assert.equal(supervisor.instanceKey(`${wt}/`, 'web'), `${wt}::web`);
    assert.equal(supervisor.baselineOwner(root), path.join(root, '.plenum', 'baseline'));
  } finally {
    cleanup({ root, wt });
  }
});

test('instances, selections, active and baseline slot round-trip through a locked write', async () => {
  const { root, wt } = fixture();
  try {
    const key = supervisor.instanceKey(wt, 'web');
    const instances = { [key]: inst(wt, 'web', { readyEntries: [5101] }) };
    const baseline = supervisor.baselineOwner(root);
    writeRaw(root, {
      version: 2, root, lanes: {}, slots: { [wt]: 1, [baseline]: 2 },
      instances, selections: { [wt]: ['web'] }, active: { [wt]: true },
    });
    await supervisor.setActive(root, root, true);
    const raw = readRaw(root);
    assert.deepEqual(raw.instances, instances);
    assert.deepEqual(raw.selections, { [wt]: ['web'] });
    assert.deepEqual(raw.active, { [wt]: true, [root]: true });
    assert.deepEqual(raw.slots, { [wt]: 1, [baseline]: 2 });
    assert.deepEqual(supervisor.getSelection(root, wt), ['web']);
    const got = supervisor.getInstances(root);
    assert.deepEqual(Object.keys(got), [key]);
    assert.equal(got[key].running, true);
    assert.equal(got[key].resource, 'web');
  } finally {
    cleanup({ root, wt });
  }
});

test('an old v2 registry reads as empty sections and stays free of new keys', async () => {
  const { root, wt } = fixture();
  try {
    writeRaw(root, { version: 2, root, lanes: {}, slots: { [wt]: 1 }, prereqsDone: { a: 1 } });
    assert.deepEqual(supervisor.getInstances(root), {});
    assert.equal(supervisor.getSelection(root, wt), null);
    await supervisor.setActive(root, wt, false);
    const raw = readRaw(root);
    assert.deepEqual(Object.keys(raw).sort(), ['lanes', 'prereqsDone', 'root', 'slots', 'version']);
    assert.deepEqual(raw.slots, { [wt]: 1 });
  } finally {
    cleanup({ root, wt });
  }
});

test('setSelection(null) removes the entry and setActive(false) clears the flag', async () => {
  const { root, wt } = fixture();
  try {
    await supervisor.setSelection(root, wt, ['web', 'web', 'api']);
    assert.deepEqual(supervisor.getSelection(root, wt), ['web', 'api']);
    await supervisor.setSelection(root, wt, []);
    assert.deepEqual(supervisor.getSelection(root, wt), []);
    await supervisor.setActive(root, wt, true);
    assert.deepEqual(readRaw(root).active, { [wt]: true });
    await supervisor.setSelection(root, wt, null);
    await supervisor.setActive(root, wt, false);
    assert.equal(supervisor.getSelection(root, wt), null);
    const raw = readRaw(root);
    assert.equal('selections' in raw, false);
    assert.equal('active' in raw, false);
  } finally {
    cleanup({ root, wt });
  }
});

test('pruning drops dead-pid instances but keeps failed ones and external ones', async () => {
  const { root, wt } = fixture();
  try {
    const dead = deadPid();
    const live = supervisor.instanceKey(root, 'infra');
    const gone = supervisor.instanceKey(wt, 'web');
    const failed = supervisor.instanceKey(wt, 'api');
    const ext = supervisor.instanceKey(root, 'db');
    writeRaw(root, {
      version: 2, root, lanes: {}, slots: {},
      instances: {
        [live]: inst(root, 'infra'),
        [gone]: inst(wt, 'web', { pid: dead }),
        [failed]: inst(wt, 'api', { pid: dead, state: 'failed', ready: false, error: 'exit 1' }),
        [ext]: inst(root, 'db', { pid: null, external: true, startedBy: 'user' }),
      },
    });
    const { trees, manifest } = await ctx(root);
    await supervisor.ensurePortSlot(root, wt, { trees, manifest, checkFree: false });
    const got = supervisor.getInstances(root);
    assert.deepEqual(Object.keys(got).sort(), [ext, failed, live].sort());
    assert.equal(got[failed].pid, null);
    assert.equal(got[failed].running, false);
    assert.equal(got[failed].state, 'failed');
    assert.equal(got[live].running, true);
  } finally {
    cleanup({ root, wt });
  }
});

test('the baseline slot survives syncBoardSlots and is never handed to a worktree', async () => {
  const { root, wt } = fixture();
  try {
    const { trees, manifest } = await ctx(root);
    const baseSlot = await supervisor.ensureBaselineSlot(root, { manifest, trees });
    assert.equal(baseSlot, 1);
    assert.equal(await supervisor.ensureBaselineSlot(root, { manifest, trees }), 1);
    const map = await supervisor.syncBoardSlots(root, trees, manifest);
    assert.equal(map.get(wt), 2);
    await supervisor.syncBoardSlots(root, trees, manifest);
    await supervisor.releasePortSlot(root, supervisor.baselineOwner(root));
    const raw = readRaw(root);
    assert.equal(raw.slots[supervisor.baselineOwner(root)], 1);
    assert.equal(raw.slots[wt], 2);
  } finally {
    cleanup({ root, wt });
  }
});

test('ports.slots counts the baseline slot: Protected + baseline leaves no room for a lane', async () => {
  const { root, wt } = fixture({ slots: 2 });
  try {
    const { trees, manifest } = await ctx(root);
    assert.equal(await supervisor.ensureBaselineSlot(root, { manifest, trees }), 1);
    await assert.rejects(
      () => supervisor.ensurePortSlot(root, wt, { trees, manifest, checkFree: false }),
      (err) => err.code === 'SLOTS_EXHAUSTED',
    );
  } finally {
    cleanup({ root, wt });
  }
});

test('ports.slots: a lane holding the last slot leaves no room for the baseline', async () => {
  const { root, wt } = fixture({ slots: 2 });
  try {
    const { trees, manifest } = await ctx(root);
    assert.equal(await supervisor.ensurePortSlot(root, wt, { trees, manifest, checkFree: false }), 1);
    await assert.rejects(
      () => supervisor.ensureBaselineSlot(root, { manifest, trees }),
      (err) => err.code === 'SLOTS_EXHAUSTED',
    );
  } finally {
    cleanup({ root, wt });
  }
});

test('lowered ports.slots keeps the slot of a live baseline instance reserved', async () => {
  const { root, wt } = fixture({ slots: 3 });
  const child = liveChild();
  try {
    const { trees, manifest } = await ctx(root);
    const baseline = supervisor.baselineOwner(root);
    const key = supervisor.instanceKey(baseline, 'backend');
    writeRaw(root, {
      version: 2, root, lanes: {}, slots: { [baseline]: 3 },
      instances: { [key]: inst(baseline, 'backend', { slot: 3, pid: child.pid }) },
    });
    const map = await supervisor.syncBoardSlots(root, trees, manifest);
    assert.equal(map.get(wt), 1);
    assert.equal(readRaw(root).slots[baseline], 3);
    assert.equal(await supervisor.ensureBaselineSlot(root, { manifest, trees }), 3);
    assert.equal(readRaw(root).slots[baseline], 3);
  } finally {
    child.kill();
    cleanup({ root, wt });
  }
});

test('a live instance slot is never handed out, even without a stored slot', async () => {
  const { root, wt } = fixture();
  const child = liveChild();
  try {
    const { trees, manifest } = await ctx(root);
    const baseline = supervisor.baselineOwner(root);
    writeRaw(root, {
      version: 2, root, lanes: {}, slots: {},
      instances: { [supervisor.instanceKey(baseline, 'backend')]: inst(baseline, 'backend', { slot: 1, pid: child.pid }) },
    });
    const map = await supervisor.syncBoardSlots(root, trees, manifest);
    assert.equal(map.get(wt), 2);
    writeRaw(root, { ...readRaw(root), slots: {} });
    assert.equal(await supervisor.ensurePortSlot(root, wt, { trees, manifest, checkFree: false }), 2);
  } finally {
    child.kill();
    cleanup({ root, wt });
  }
});

test('prune keeps the slot of a live instance whose worktree is gone', async () => {
  const { root, wt } = fixture();
  const child = liveChild();
  try {
    const { trees, manifest } = await ctx(root);
    const gone = path.join(root, 'gone-wt');
    const key = supervisor.instanceKey(gone, 'web');
    writeRaw(root, {
      version: 2, root, lanes: {}, slots: { [gone]: 1 },
      instances: { [key]: inst(gone, 'web', { slot: 1, pid: child.pid }) },
    });
    assert.equal(await supervisor.ensurePortSlot(root, wt, { trees, manifest, checkFree: false }), 2);
    const raw = readRaw(root);
    assert.equal(raw.slots[gone], 1);
    assert.ok(raw.instances[key]);
  } finally {
    child.kill();
    cleanup({ root, wt });
  }
});

test('releasePortSlot clears selection, active flag and dead instances; live ones keep the slot', async () => {
  const { root, wt } = fixture();
  const child = liveChild();
  try {
    const dead = supervisor.instanceKey(wt, 'web');
    const failed = supervisor.instanceKey(wt, 'api');
    const other = supervisor.instanceKey(root, 'web');
    writeRaw(root, {
      version: 2, root, lanes: {}, slots: { [wt]: 1 },
      instances: {
        [dead]: inst(wt, 'web', { pid: deadPid() }),
        [failed]: inst(wt, 'api', { pid: null, state: 'failed', ready: false }),
        [other]: inst(root, 'web'),
      },
      selections: { [wt]: ['web'] }, active: { [wt]: true },
    });
    await supervisor.releasePortSlot(root, wt);
    let raw = readRaw(root);
    assert.deepEqual(Object.keys(raw.instances), [other]);
    assert.equal('selections' in raw, false);
    assert.equal('active' in raw, false);
    assert.equal(raw.slots[wt], undefined);
    assert.equal(supervisor.getSelection(root, wt), null);

    const live = supervisor.instanceKey(wt, 'web');
    writeRaw(root, { ...raw, slots: { [wt]: 1 }, instances: { [live]: inst(wt, 'web', { slot: 1, pid: child.pid }) } });
    await supervisor.releasePortSlot(root, wt);
    raw = readRaw(root);
    assert.equal(raw.slots[wt], 1);
    assert.ok(raw.instances[live]);
  } finally {
    child.kill();
    cleanup({ root, wt });
  }
});

test('a non-canonical instance key is canonicalized on read', async () => {
  const { root, wt } = fixture();
  try {
    const loose = `${path.dirname(wt)}/x/../${path.basename(wt)}`;
    writeRaw(root, {
      version: 2, root, lanes: {}, slots: {},
      instances: { [`${loose}::web`]: inst(loose, 'web') },
    });
    assert.deepEqual(Object.keys(supervisor.getInstances(root)), [`${wt}::web`]);
  } finally {
    cleanup({ root, wt });
  }
});

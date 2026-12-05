import { spawnSync } from 'node:child_process';
import { loadBoard } from '../git/board.mjs';
import { loadManifest, resolvePorts, sharedConfig } from './manifest.mjs';
import { checkTcp, isPortFree } from './probes.mjs';
import {
  collectProcessTree,
  down,
  getProc,
  sharedUp,
  up,
} from './supervisor.mjs';
import { manifestPath } from '../paths.mjs';

/**
 * Inspect listening TCP ports belonging to `rootPid` and its descendants using `lsof -a`.
 * Returns `{ supported: boolean, ports: Set<number> }`.
 */
export function inspectProcessTreeListeners(rootPid) {
  if (process.platform === 'win32' || !rootPid) {
    return { supported: false, ports: new Set() };
  }
  const tree = collectProcessTree(rootPid);
  const pids = tree.pids.length ? tree.pids : [Number(rootPid)];
  const res = spawnSync(
    'lsof',
    ['-n', '-P', '-a', '-iTCP', '-sTCP:LISTEN', '-p', pids.join(',')],
    { encoding: 'utf8', timeout: 5000 },
  );
  if (res.error && res.error.code === 'ENOENT') {
    return { supported: false, ports: new Set() };
  }
  // lsof exits 1 when no matching sockets are found; treat non-ENOENT output cleanly.
  const ports = new Set();
  for (const line of String(res.stdout || '').split(/\r?\n/)) {
    const m = /:(\d+)\s+\(LISTEN\)\s*$/.exec(line.trim());
    if (m) {
      const p = Number(m[1]);
      if (p >= 1 && p <= 65535) ports.add(p);
    }
  }
  return { supported: true, ports };
}

function parseLaneList(rawLanes, board) {
  if (rawLanes != null) {
    const list = String(rawLanes)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => {
        const n = Number(s);
        if (!Number.isInteger(n) || n < 0) throw new Error(`Invalid lane index in --lanes: ${s}`);
        return n;
      });
    if (!list.length) throw new Error('--lanes requires at least one lane index');
    return [...new Set(list)];
  }
  const preparedNonPrimary = board.lanes.filter((l) => !l.isPrimary && l.prepared !== false);
  if (!preparedNonPrimary.length) {
    throw new Error(
      'Need at least two lanes to verify parallel ports. Create one with `plenum create <name>`, or pass `--lanes 0` to verify Protected alone.',
    );
  }
  return [0, preparedNonPrimary[0].index];
}

/**
 * Verify that lanes resolve distinct free ports, start cleanly in parallel,
 * answer on every exposed port, and do not listen on unexpected fixed ports.
 * Stops only the lanes it started (never stops `shared`).
 */
export async function verifyLanes(repoPath, { lanes: rawLanes, timeoutMs = 120_000 } = {}) {
  const board = await loadBoard(repoPath, { tier: 'local' });
  const root = board.root;
  const manifest = await loadManifest(manifestPath(root));
  if (!manifest) throw new Error('No .plenum/lane.yaml found.');
  if (!manifest.run) throw new Error('lane.yaml has no run command.');

  const targetIndices = parseLaneList(rawLanes, board);
  const targetLanes = targetIndices.map((idx) => {
    const lane = board.lanes.find((l) => l.index === idx);
    if (!lane) throw new Error(`Lane ${idx} not found.`);
    if (!lane.isPrimary && lane.prepared === false) {
      throw new Error(`Lane ${idx} (${lane.name}) is not prepared. Open as lane or run \`plenum repair ${idx}\`.`);
    }
    if (lane.portSlot == null) {
      throw new Error(`Lane ${idx} (${lane.name}) has no assigned port slot.`);
    }
    return lane;
  });

  // 1. Check cross-lane port uniqueness and free ports for stopped lanes.
  const seenPorts = new Map();
  const crossLaneCollisions = [];
  const resolvedByLane = new Map();
  const alreadyRunning = new Set();

  for (const lane of targetLanes) {
    const ports = resolvePorts(manifest, lane.portSlot);
    resolvedByLane.set(lane.index, ports);
    if (getProc(root, lane.index)?.running) alreadyRunning.add(lane.index);
    for (const [name, port] of Object.entries(ports)) {
      if (seenPorts.has(port)) {
        const prev = seenPorts.get(port);
        crossLaneCollisions.push({ port, lanes: [`${prev.lane}:${prev.name}`, `${lane.index}:${name}`] });
      } else {
        seenPorts.set(port, { lane: lane.index, name });
      }
    }
  }

  const busyAtStart = [];
  for (const lane of targetLanes) {
    if (alreadyRunning.has(lane.index)) continue;
    const ports = resolvedByLane.get(lane.index);
    const checks = await Promise.all(
      Object.entries(ports).map(async ([name, port]) => ({ name, port, free: await isPortFree(port) })),
    );
    for (const c of checks) {
      if (!c.free) busyAtStart.push({ lane: lane.index, ...c });
    }
  }

  if (crossLaneCollisions.length || busyAtStart.length) {
    return {
      ok: false,
      root,
      crossLaneCollisions,
      busyAtStart,
      lanes: [],
      errors: [
        ...(crossLaneCollisions.length ? [`Port collision across lanes: ${crossLaneCollisions.map((c) => `${c.port} (${c.lanes.join(' vs ')})`).join(', ')}`] : []),
        ...(busyAtStart.length ? [`Ports already in use before verify: ${busyAtStart.map((b) => `lane ${b.lane} ${b.name}:${b.port}`).join(', ')}`] : []),
      ],
    };
  }

  const startedByVerify = [];
  const cleanup = async () => {
    for (const idx of [...startedByVerify].reverse()) {
      await down(root, idx).catch(() => {});
    }
  };
  const onSignal = () => {
    cleanup().finally(() => process.exit(130));
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  const laneResults = [];
  const errors = [];
  let shared = null;

  try {
    // 2. Start shared infrastructure first if configured.
    if (sharedConfig(manifest)) {
      shared = await sharedUp(root, { wait: true });
    }

    // 3. Start each target lane and wait for readiness.
    for (const lane of targetLanes) {
      const ports = resolvedByLane.get(lane.index);
      const expectedSet = new Set(Object.values(ports));
      if (!alreadyRunning.has(lane.index)) {
        await up(root, lane.index, { wait: false });
        startedByVerify.push(lane.index);
      }
      // Wait for readiness / exposed ports.
      let proc;
      try {
        proc = await up(root, lane.index, { wait: true, timeoutMs });
      } catch (err) {
        errors.push(`Lane ${lane.index} (${lane.name}): ${err.message}`);
        laneResults.push({
          index: lane.index,
          name: lane.name,
          slot: lane.portSlot,
          ports,
          ok: false,
          error: err.message,
          exposedNotListening: Object.entries(ports).map(([name, port]) => ({ name, port })),
          listeningNotExposed: [],
        });
        continue;
      }

      // Give freshly bound listeners a brief window if manifest had custom ready probes.
      const tcpChecks = await Promise.all(
        Object.entries(ports).map(async ([name, port]) => ({ name, port, listening: await checkTcp(port, 400) })),
      );
      const exposedNotListening = tcpChecks.filter((c) => !c.listening).map(({ name, port }) => ({ name, port }));

      const treeInspect = inspectProcessTreeListeners(proc?.pid);
      const listeningNotExposed = treeInspect.supported
        ? [...treeInspect.ports].filter((p) => !expectedSet.has(p)).sort((a, b) => a - b)
        : [];

      if (exposedNotListening.length) {
        errors.push(`Lane ${lane.index} (${lane.name}) exposed but not listening: ${exposedNotListening.map((x) => `${x.name}:${x.port}`).join(', ')}`);
      }
      if (listeningNotExposed.length) {
        errors.push(`Lane ${lane.index} (${lane.name}) listening on unexposed port(s): ${listeningNotExposed.join(', ')}`);
      }

      laneResults.push({
        index: lane.index,
        name: lane.name,
        slot: lane.portSlot,
        ports,
        pid: proc?.pid ?? null,
        lsofSupported: treeInspect.supported,
        exposedNotListening,
        listeningNotExposed,
        ok: exposedNotListening.length === 0 && listeningNotExposed.length === 0,
      });
    }
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await cleanup();
  }

  const ok = errors.length === 0 && laneResults.length === targetLanes.length && laneResults.every((r) => r.ok);
  return {
    ok,
    root,
    shared,
    crossLaneCollisions: [],
    busyAtStart: [],
    lanes: laneResults,
    errors,
  };
}

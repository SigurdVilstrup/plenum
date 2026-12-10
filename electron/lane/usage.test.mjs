import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Isolate run registry under a temporary HOME so tests never touch ~/.plenum.
const HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-usage-home-')));
process.env.HOME = HOME;

const supervisor = await import('./supervisor.mjs');
const {
  parsePsOutput,
  parsePsEtime,
  parseDockerSizeBytes,
  extractPortsFromProbes,
  parseLsofOutput,
  collectTreeFromMap,
  defaultBudgetBytes,
  sampleUsage,
} = await import('./usage.mjs');

const cleanups = [];
after(() => {
  while (cleanups.length) {
    const fn = cleanups.pop();
    try { fn(); } catch { /* ignore */ }
  }
  fs.rmSync(HOME, { recursive: true, force: true });
});

function git(args, cwd) {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
}

function makeTempGitRepo({ branches = [] } = {}) {
  const root = supervisor.canonicalPath(fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-usage-repo-')));
  git(['init', '-b', 'main', root]);
  git(['config', 'user.email', 'test@example.com'], root);
  git(['config', 'user.name', 'Test'], root);
  git(['config', 'commit.gpgsign', 'false'], root);
  fs.writeFileSync(path.join(root, 'README.md'), 'init\n');
  git(['add', 'README.md'], root);
  git(['commit', '-m', 'init'], root);

  const worktrees = {};
  for (const branch of branches) {
    const wt = path.join(os.tmpdir(), `ovl-usage-wt-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    git(['worktree', 'add', '-b', branch, wt], root);
    worktrees[branch] = supervisor.canonicalPath(wt);
  }

  cleanups.push(() => {
    fs.rmSync(supervisor.registryPathFor(root), { force: true });
    for (const wt of Object.values(worktrees)) fs.rmSync(wt, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  });

  return { root, worktrees };
}

function writeRegistry(root, data) {
  const file = supervisor.registryPathFor(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({
    version: 2,
    root,
    lanes: {},
    slots: {},
    instances: {},
    ...data,
  }));
}

test('parsePsOutput parses ps lines, ignores headers/malformed lines, and builds byParent', () => {
  const fixture = [
    '  PID  PPID   RSS %CPU',
    '    1     0 16688  0.1',
    '  420     1  4096  1.5',
    ' 1024   420 51200 12.4',
    ' 1025   420  2048  0,5',
    '',
    'garbage line here',
    '  abc   420  1000  0.0',
  ].join('\n');

  const { rows, byParent } = parsePsOutput(fixture);
  assert.equal(rows.size, 4);
  assert.deepEqual(rows.get(1), { pid: 1, ppid: 0, rssBytes: 16688 * 1024, cpuPercent: 0.1 });
  assert.deepEqual(rows.get(1024), { pid: 1024, ppid: 420, rssBytes: 51200 * 1024, cpuPercent: 12.4 });
  assert.deepEqual(rows.get(1025), { pid: 1025, ppid: 420, rssBytes: 2048 * 1024, cpuPercent: 0.5 });
  assert.deepEqual(byParent.get(420), [1024, 1025]);
});

test('collectTreeFromMap walks descendants and guards against cycles', () => {
  const byParent = new Map([
    [10, [20, 21]],
    [20, [30]],
    [30, [10, 1]], // cycle back to 10 and pid <= 1
  ]);
  assert.deepEqual(collectTreeFromMap(10, byParent), [10, 20, 21, 30]);
  assert.deepEqual(collectTreeFromMap(0, byParent), []);
});

test('sampleUsage returns unsupported: true on win32 without throwing', async () => {
  const { root } = makeTempGitRepo();
  const res = await sampleUsage(root, { platform: 'win32', budgetBytes: 1234 });
  assert.equal(res.unsupported, true);
  assert.equal(res.totalRssBytes, 0);
  assert.equal(res.budgetBytes, 1234);
  assert.deepEqual(res.instances, []);
  assert.deepEqual(res.lanes, []);
  assert.equal(typeof res.at, 'number');
});

test('defaultBudgetBytes is 70% of os.totalmem() and sampleUsage ignores unknown PIDs', async () => {
  assert.equal(defaultBudgetBytes(), Math.round(os.totalmem() * 0.7));

  const { root, worktrees } = makeTempGitRepo({ branches: ['feat/ghost'] });
  const wt = worktrees['feat/ghost'];
  writeRegistry(root, {
    instances: {
      [supervisor.instanceKey(wt, 'api')]: {
        resource: 'api',
        owner: wt,
        startedBy: 'plenum',
        startedAt: Date.now() - 1000,
        pid: 9876543,
      },
    },
  });

  const res = await sampleUsage(root, {
    psText: '  100     1  1024  0.0\n',
  });
  assert.equal(res.budgetBytes, defaultBudgetBytes());
  assert.equal(res.totalRssBytes, 0);
  assert.deepEqual(res.instances, []);
  assert.deepEqual(res.lanes, []);
});

test('sampleUsage measures real child process tree RSS (50 MB grandchild), CPU, and increasing uptime', async () => {
  const { root, worktrees } = makeTempGitRepo({ branches: ['feat/alpha'] });
  const wt = worktrees['feat/alpha'];

  const grandchildScript = [
    'const buf = Buffer.alloc(50 * 1024 * 1024, 1);',
    'process.stdout.write("GC_READY\\n");',
    'setInterval(() => { if (buf[0] === 0) console.log("never"); }, 1000);',
  ].join('\n');

  const childScript = [
    'const { spawn } = require("node:child_process");',
    `const gc = spawn(process.execPath, ["-e", ${JSON.stringify(grandchildScript)}], { stdio: ["ignore", "pipe", "inherit"] });`,
    'gc.stdout.on("data", (d) => {',
    '  if (String(d).includes("GC_READY")) process.stdout.write("READY " + gc.pid + "\\n");',
    '});',
    'process.on("SIGTERM", () => { try { gc.kill("SIGKILL"); } catch {} process.exit(0); });',
    'setInterval(() => {}, 1000);',
  ].join('\n');

  const child = spawn(process.execPath, ['-e', childScript], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let grandchildPid = null;

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for child/grandchild ready')), 10_000);
      let out = '';
      child.stdout.on('data', (chunk) => {
        out += String(chunk);
        const m = out.match(/READY (\d+)/);
        if (m) {
          grandchildPid = Number(m[1]);
          clearTimeout(timer);
          resolve();
        }
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Child exited early with code ${code}`));
      });
    });

    const key = supervisor.instanceKey(wt, 'api');
    writeRegistry(root, {
      instances: {
        [key]: {
          resource: 'api',
          owner: wt,
          startedBy: 'plenum',
          startedAt: Date.now() - 250,
          pid: child.pid,
        },
      },
    });

    const first = await sampleUsage(root, { budgetBytes: 4 * 1024 * 1024 * 1024 });
    assert.equal(first.unsupported, undefined);
    assert.equal(first.budgetBytes, 4 * 1024 * 1024 * 1024);
    assert.equal(first.instances.length, 1);

    const inst = first.instances[0];
    assert.equal(inst.key, key);
    assert.equal(inst.resource, 'api');
    assert.equal(inst.owner, wt);
    assert.equal(inst.lane, 'feat/alpha');
    assert.equal(inst.startedBy, 'plenum');
    assert.equal(inst.pid, child.pid);
    assert.ok(inst.rssBytes >= 45 * 1024 * 1024, `expected >= 45 MiB RSS including grandchild, got ${inst.rssBytes}`);
    assert.equal(typeof inst.cpuPercent, 'number');
    assert.ok(Number.isFinite(inst.cpuPercent));
    assert.ok(inst.uptimeMs >= 200);

    assert.equal(first.lanes.length, 1);
    assert.equal(first.lanes[0].lane, 'feat/alpha');
    assert.equal(first.lanes[0].rssBytes, inst.rssBytes);
    assert.equal(first.totalRssBytes, inst.rssBytes);

    await new Promise((r) => setTimeout(r, 60));
    const second = await sampleUsage(root);
    assert.equal(second.instances.length, 1);
    assert.ok(
      second.instances[0].uptimeMs > first.instances[0].uptimeMs,
      `expected uptimeMs to increase (${first.instances[0].uptimeMs} -> ${second.instances[0].uptimeMs})`,
    );
  } finally {
    if (grandchildPid) {
      try { process.kill(grandchildPid, 'SIGKILL'); } catch { /* gone */ }
    }
    try { child.kill('SIGKILL'); } catch { /* gone */ }
  }
});

test('sampleUsage resolves shared, baseline, lane, and legacy lanes without double-counting', async () => {
  const { root, worktrees } = makeTempGitRepo({ branches: ['feat/alpha', 'feat/beta'] });
  const alpha = worktrees['feat/alpha'];
  const beta = worktrees['feat/beta'];
  const baseOwner = supervisor.canonicalPath(supervisor.baselineOwner(root));
  const now = Date.now();

  writeRegistry(root, {
    instances: {
      [supervisor.instanceKey(root, 'db')]: {
        resource: 'db',
        owner: root,
        shared: true,
        startedBy: 'plenum',
        startedAt: now - 5000,
        pid: 100,
      },
      [supervisor.instanceKey(baseOwner, 'api')]: {
        resource: 'api',
        owner: baseOwner,
        startedBy: 'user',
        startedAt: now - 4000,
        pid: 200,
      },
      [supervisor.instanceKey(alpha, 'api')]: {
        resource: 'api',
        owner: alpha,
        startedBy: 'plenum',
        startedAt: now - 3000,
        pid: 300,
      },
      [supervisor.instanceKey(alpha, 'web')]: {
        resource: 'web',
        owner: alpha,
        startedBy: 'plenum',
        startedAt: now - 2000,
        pid: 400,
      },
    },
    lanes: {
      // Legacy entry on alpha should be ignored because alpha already has live instances.
      [alpha]: { pid: 300, startedAt: now - 3000 },
      // Legacy run-based lane on beta should be included.
      [beta]: { pid: 500, startedAt: now - 1000 },
    },
  });

  const psText = [
    '  100     1  1000  0.2',
    '  101   100   500  0.1',
    '  200     1  2000  1.0',
    '  300     1  3000  0.5',
    '  301   300  1000  0.2',
    '  400     1  4000  0.3',
    '  500     1  5000  2.0',
    '  501   500  1500  0.4',
  ].join('\n');

  const res = await sampleUsage(root, { psText, budgetBytes: 1024 * 1024 * 1024 });
  assert.equal(res.instances.length, 5);

  const byRes = new Map(res.instances.map((i) => [i.key, i]));
  assert.equal(byRes.get(supervisor.instanceKey(root, 'db')).lane, null);
  assert.equal(byRes.get(supervisor.instanceKey(root, 'db')).rssBytes, 1500 * 1024);
  assert.equal(byRes.get(supervisor.instanceKey(root, 'db')).cpuPercent, 0.3);

  assert.equal(byRes.get(supervisor.instanceKey(baseOwner, 'api')).lane, null);
  assert.equal(byRes.get(supervisor.instanceKey(baseOwner, 'api')).startedBy, 'user');
  assert.equal(byRes.get(supervisor.instanceKey(baseOwner, 'api')).rssBytes, 2000 * 1024);

  assert.equal(byRes.get(supervisor.instanceKey(alpha, 'api')).lane, 'feat/alpha');
  assert.equal(byRes.get(supervisor.instanceKey(alpha, 'api')).rssBytes, 4000 * 1024);

  assert.equal(byRes.get(supervisor.instanceKey(alpha, 'web')).lane, 'feat/alpha');
  assert.equal(byRes.get(supervisor.instanceKey(alpha, 'web')).rssBytes, 4000 * 1024);

  const legacy = byRes.get(`__run__:${beta}`);
  assert.ok(legacy);
  assert.equal(legacy.resource, 'run');
  assert.equal(legacy.lane, 'feat/beta');
  assert.equal(legacy.shared, false);
  assert.equal(legacy.rssBytes, 6500 * 1024);
  assert.equal(legacy.cpuPercent, 2.4);
  assert.ok(legacy.uptimeMs >= 1000);

  assert.deepEqual(
    res.lanes.map((l) => ({ lane: l.lane, rssBytes: l.rssBytes })),
    [
      { lane: 'feat/alpha', rssBytes: 8000 * 1024 },
      { lane: 'feat/beta', rssBytes: 6500 * 1024 },
    ],
  );
  // Total = 1500 + 2000 + 4000 + 4000 + 6500 = 18000 KiB
  assert.equal(res.totalRssBytes, 18000 * 1024);
  assert.equal(
    res.instances.reduce((n, i) => n + i.rssBytes, 0),
    res.totalRssBytes,
  );
});

test('sampleUsage lists legacy shared Infrastructure and run lanes as instances', async () => {
  const { root, worktrees } = makeTempGitRepo({ branches: ['feat/alpha'] });
  const alpha = worktrees['feat/alpha'];
  const now = Date.now();

  writeRegistry(root, {
    shared: {
      pid: 100,
      startedAt: now - 8000,
      command: 'docker compose up',
      state: 'ready',
      ready: true,
    },
    lanes: {
      [alpha]: { pid: 200, startedAt: now - 3000, command: 'npm run dev' },
    },
  });

  const psText = [
    '  100     1  2000  0.5',
    '  101   100  1000  0.1',
    '  200     1  4000  1.2',
    '  201   200  1500  0.3',
  ].join('\n');

  const res = await sampleUsage(root, { psText, budgetBytes: 1024 * 1024 * 1024 });
  assert.equal(res.instances.length, 2);

  const shared = res.instances.find((i) => i.key === '__shared__');
  assert.ok(shared);
  assert.equal(shared.resource, 'Infrastructure');
  assert.equal(shared.shared, true);
  assert.equal(shared.lane, null);
  assert.equal(shared.rssBytes, 3000 * 1024);
  assert.equal(shared.cpuPercent, 0.6);
  assert.ok(shared.uptimeMs >= 8000);

  const run = res.instances.find((i) => i.key === `__run__:${alpha}`);
  assert.ok(run);
  assert.equal(run.resource, 'run');
  assert.equal(run.lane, 'feat/alpha');
  assert.equal(run.rssBytes, 5500 * 1024);
  assert.equal(run.cpuPercent, 1.5);
  assert.ok(run.uptimeMs >= 3000);

  assert.equal(res.totalRssBytes, 8500 * 1024);
  assert.equal(
    res.instances.reduce((n, i) => n + i.rssBytes, 0),
    res.totalRssBytes,
  );
});

test('parsePsEtime, parseDockerSizeBytes, extractPortsFromProbes, and parseLsofOutput parse formats accurately', () => {
  assert.equal(parsePsEtime('05:23'), (5 * 60 + 23) * 1000);
  assert.equal(parsePsEtime('17:20:03'), (17 * 3600 + 20 * 60 + 3) * 1000);
  assert.equal(parsePsEtime('2-03:15:40'), ((2 * 86400) + 3 * 3600 + 15 * 60 + 40) * 1000);
  assert.equal(parsePsEtime('bad'), null);

  assert.equal(parseDockerSizeBytes('512KiB / 8GiB'), 512 * 1024);
  assert.equal(parseDockerSizeBytes('142.5MiB / 7.76GiB'), Math.round(142.5 * 1024 * 1024));
  assert.equal(parseDockerSizeBytes('1.5GB / 16GB'), Math.round(1.5 * 1000 ** 3));

  assert.deepEqual(
    extractPortsFromProbes([5432, '6379', 'http://localhost:8080/health', 'https://127.0.0.1/ready', 'https://example.com:9000'], { api: 4000 }),
    [443, 4000, 5432, 6379, 8080],
  );

  assert.deepEqual(
    parseLsofOutput('p500\ncpostgres\nf12\np600\ncredis-server\n'),
    [
      { pid: 500, comm: 'postgres' },
      { pid: 600, comm: 'redis-server' },
    ],
  );
});

test('sampleUsage surfaces external shared Infrastructure via listening port PIDs, docker compose, or unmeasured fallback', async () => {
  const { root, worktrees } = makeTempGitRepo({ branches: ['feat/alpha'] });
  const alpha = worktrees['feat/alpha'];
  const now = Date.now();
  writeRegistry(root, {
    lanes: {
      [alpha]: { pid: 200, startedAt: now - 3000, command: 'npm run dev' },
    },
  });

  const psText = [
    '  200     1  4000  1.0  00:05',
    '  500     1  8000  0.4  02:00:00',
    '  501   500  2000  0.2  02:00:00',
  ].join('\n');

  // 1) Native local daemon listening on shared.ready ports (measured via ps + etime).
  const nativeRes = await sampleUsage(root, {
    psText,
    budgetBytes: 1024 * 1024 * 1024,
    sharedStatus: {
      configured: true,
      running: false,
      ready: true,
      external: true,
      state: 'external',
      command: 'postgres -D db',
      readyProbes: [5432],
    },
    portPids: { 5432: [{ pid: 500, comm: 'postgres' }] },
  });
  const nativeInfra = nativeRes.instances.find((i) => i.key === '__shared__');
  assert.ok(nativeInfra);
  assert.equal(nativeInfra.resource, 'Infrastructure');
  assert.equal(nativeInfra.shared, true);
  assert.equal(nativeInfra.external, true);
  assert.equal(nativeInfra.measured, true);
  assert.equal(nativeInfra.startedBy, 'external');
  assert.equal(nativeInfra.rssBytes, 10000 * 1024);
  assert.equal(nativeInfra.cpuPercent, 0.6);
  assert.equal(nativeInfra.uptimeMs, 2 * 3600 * 1000);
  assert.equal(nativeRes.totalRssBytes, 14000 * 1024);

  // 2) Detached docker compose up -d (measured via dockerStats).
  const composeRes = await sampleUsage(root, {
    psText,
    budgetBytes: 1024 * 1024 * 1024,
    sharedStatus: {
      configured: true,
      running: false,
      ready: true,
      external: true,
      state: 'external',
      command: 'docker compose up -d',
      stopCommand: 'docker compose down',
      readyProbes: [5432, 6379],
    },
    dockerStats: async () => ({
      rssBytes: 256 * 1024 * 1024,
      cpuPercent: 1.4,
      uptimeMs: 600_000,
      containerCount: 2,
    }),
  });
  const composeInfra = composeRes.instances.find((i) => i.key === '__shared__');
  assert.ok(composeInfra);
  assert.equal(composeInfra.measured, true);
  assert.equal(composeInfra.rssBytes, 256 * 1024 * 1024);
  assert.equal(composeInfra.cpuPercent, 1.4);
  assert.equal(composeInfra.uptimeMs, 600_000);
  assert.equal(composeRes.totalRssBytes, 4000 * 1024 + 256 * 1024 * 1024);

  // 3) External VM proxy with no compose stats -> still surfaces Infrastructure as unmeasured.
  const unmeasuredRes = await sampleUsage(root, {
    psText,
    budgetBytes: 1024 * 1024 * 1024,
    sharedStatus: {
      configured: true,
      running: false,
      ready: true,
      external: true,
      state: 'external',
      command: '',
      readyProbes: [5432],
    },
    portPids: { 5432: [{ pid: 999, comm: 'com.docker.backend' }] },
  });
  const unmeasuredInfra = unmeasuredRes.instances.find((i) => i.key === '__shared__');
  assert.ok(unmeasuredInfra);
  assert.equal(unmeasuredInfra.resource, 'Infrastructure');
  assert.equal(unmeasuredInfra.shared, true);
  assert.equal(unmeasuredInfra.external, true);
  assert.equal(unmeasuredInfra.measured, false);
  assert.equal(unmeasuredInfra.rssBytes, null);
  assert.equal(unmeasuredInfra.cpuPercent, null);
  assert.equal(unmeasuredRes.totalRssBytes, 4000 * 1024);
});

test('sampleUsage surfaces external:true resource instances in resources mode', async () => {
  const { root } = makeTempGitRepo();
  const now = Date.now();
  writeRegistry(root, {
    instances: {
      [supervisor.instanceKey(root, 'infra')]: {
        resource: 'infra',
        owner: root,
        shared: true,
        external: true,
        startedBy: 'user',
        startedAt: now - 5000,
        ports: { db: 5432 },
        pid: null,
      },
    },
  });

  const res = await sampleUsage(root, {
    psText: '  700     1  3000  0.5  01:00\n',
    manifest: { resources: { infra: { shared: true, ready: [5432] } } },
    portPids: { 5432: [{ pid: 700, comm: 'postgres' }] },
  });
  assert.equal(res.instances.length, 1);
  assert.equal(res.instances[0].resource, 'infra');
  assert.equal(res.instances[0].shared, true);
  assert.equal(res.instances[0].external, true);
  assert.equal(res.instances[0].startedBy, 'external');
  assert.equal(res.instances[0].measured, true);
  assert.equal(res.instances[0].rssBytes, 3000 * 1024);
  assert.equal(res.totalRssBytes, 3000 * 1024);
});

test('processName shortens comm paths and names versioned installs by their tool', async () => {
  const { processName } = await import('./usage.mjs');
  assert.equal(processName('/usr/local/bin/node'), 'node');
  assert.equal(processName('/Users/x/.local/share/claude/versions/2.1.337'), 'claude');
  assert.equal(processName('zsh'), 'zsh');
});

test('attributeByCwd: own folder wins, nested lanes take the longest path, children inherit, Plenum and counted pids stop it', async () => {
  const { attributeByCwd } = await import('./usage.mjs');
  const main = '/r';
  const lane = '/r/.worktrees/a';
  // 10 agent in main → 11 server started inside lane a → 12 its child in /tmp
  // 20 Plenum app → 21 console shell in lane a; 22 Plenum helper (cwd /)
  // 30 already-counted run → 31 its child in lane a
  const { rows } = parsePsOutput([
    '10 1 1000 1.0 01:00 /bin/claude',
    '11 10 2000 2.0 01:00 /usr/bin/node',
    '12 11 3000 0.0 01:00 /usr/bin/esbuild',
    '20 1 9000 0.0 01:00 /Applications/Plenum.app/Contents/MacOS/Plenum',
    '21 20 100 0.0 01:00 /bin/zsh',
    '22 20 500 0.0 01:00 /Applications/Plenum.app/Contents/MacOS/Electron',
    '30 1 700 0.0 01:00 /usr/bin/node',
    '31 30 700 0.0 01:00 /usr/bin/node',
  ].join('\n'));
  const cwds = new Map([[10, main], [11, `${lane}/web`], [12, '/tmp'], [20, main], [21, lane], [22, '/'], [31, lane]]);
  const out = attributeByCwd({ cwds, rows, lanePaths: [main, lane], skip: new Set([30, 31]) });
  assert.deepEqual(out.get(main), { pids: [10], roots: [10] });
  assert.deepEqual(out.get(lane), { pids: [11, 12, 21], roots: [11, 21] });
});

test('attributeContainers: compose working dir, creator pid label, then bind mount; claimed ids skipped', async () => {
  const { attributeContainers } = await import('./usage.mjs');
  const lanePaths = ['/r', '/r/.worktrees/a'];
  const out = attributeContainers([
    { id: 'aaa', name: 'pg', labels: { 'com.docker.compose.project.working_dir': '/r/.worktrees/a' }, mounts: [] },
    { id: 'bbb', name: 'redis', labels: { 'com.example.creatorProcessId': '11' }, mounts: [] },
    { id: 'ccc', name: 'web', labels: {}, mounts: ['/r/src'] },
    { id: 'ddd', name: 'other', labels: {}, mounts: ['/elsewhere'] },
    { id: 'eee', name: 'claimed', labels: { 'com.docker.compose.project.working_dir': '/r' }, mounts: [] },
  ], { lanePaths, laneOfPid: new Map([[11, '/r/.worktrees/a']]), claimed: new Set(['eee']) });
  assert.deepEqual(out.get('/r/.worktrees/a').map((c) => c.name), ['pg', 'redis']);
  assert.deepEqual(out.get('/r').map((c) => c.name), ['web']);
  assert.equal(out.size, 2);
});

test('sampleUsage counts processes in a lane folder and its containers toward the lane', async () => {
  const { root, worktrees } = makeTempGitRepo({ branches: ['feat/side'] });
  const wt = worktrees['feat/side'];
  const res = await sampleUsage(root, {
    psText: ['500 1 2048 3.0 02:00 /usr/bin/node', '501 500 1024 1.0 01:00 /usr/bin/esbuild'].join('\n'),
    cwdText: `p500\nn${wt}\np501\nn/tmp\n`,
    containers: [{ id: 'c1', name: 'db', labels: { 'com.docker.compose.project.working_dir': wt }, mounts: [], startedAt: Date.now() - 5000 }],
    containerStats: new Map([['c1', { rssBytes: 10 * 1024 * 1024, cpuPercent: 0.5 }]]),
  });
  const lane = res.lanes.find((l) => l.path === wt);
  assert.equal(lane.rssBytes, 3072 * 1024 + 10 * 1024 * 1024);
  assert.equal(lane.cpuPercent, 4.5);
  const outside = res.instances.find((i) => i.kind === 'outside');
  assert.deepEqual(outside.processes.map((p) => p.name), ['node', 'esbuild']);
  assert.equal(res.instances.find((i) => i.kind === 'containers').processes[0].name, 'db');
  assert.equal(res.totalRssBytes, lane.rssBytes);
});

test('attributeByCwd never puts a container VM in a lane', async () => {
  const { attributeByCwd } = await import('./usage.mjs');
  const { rows } = parsePsOutput('40 1 9000000 5.0 01:00 /opt/homebrew/bin/limactl\n41 1 100 0.0 01:00 /bin/zsh');
  const out = attributeByCwd({ cwds: new Map([[40, '/r'], [41, '/r']]), rows, lanePaths: ['/r'] });
  assert.deepEqual(out.get('/r').pids, [41]);
});

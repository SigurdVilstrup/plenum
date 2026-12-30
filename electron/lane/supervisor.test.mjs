import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  alive as resAlive,
  cleanup as resCleanup,
  commitFile,
  fixture as resFixture,
  get as resGet,
  recipe as resRecipe,
  supervisor,
} from './resources-fixture.mjs';
import { loadBoard } from '../git/board.mjs';

function sh(args, cwd) {
  execFileSync('git', args, { cwd, stdio: 'pipe' });
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function fixture({
  run = 'node -e "setInterval(()=>{}, 1000)"',
  testCmd = 'node -e "process.exit(0)"',
} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-sup-'));
  const wt = path.join(os.tmpdir(), `ovl-sup-wt-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  sh(['init', '-b', 'main', root]);
  sh(['config', 'user.email', 't@e.com'], root);
  sh(['config', 'user.name', 'T'], root);
  sh(['config', 'commit.gpgsign', 'false'], root);
  fs.writeFileSync(path.join(root, 'README'), 'x\n');
  sh(['add', 'README'], root);
  sh(['commit', '-m', 'init'], root);
  sh(['worktree', 'add', '-b', 'feat/one', wt], root);

  const plenum = path.join(root, '.plenum');
  fs.mkdirSync(plenum);
  fs.writeFileSync(
    path.join(plenum, 'lane.yaml'),
    [
      'version: 1',
      `run: ${run}`,
      `test: ${testCmd}`,
      'ports:',
      '  offset: 100',
      '  expose:',
      '    web:',
      '      port: 5001',
      '',
    ].join('\n'),
  );
  return { root, wt };
}

test('up starts a long-lived command and down stops it', async () => {
  const { root, wt } = await fixture();
  try {
    const status = await supervisor.up(root, 1);
    assert.ok(status.pid);
    assert.equal(status.running, true);
    assert.ok(alive(status.pid));

    await supervisor.down(root, 1);
    assert.equal(alive(status.pid), false);
    assert.equal(supervisor.getProc(root, 1)?.running ?? false, false);
  } finally {
    try { await supervisor.down(root, 1); } catch { /* already down */ }
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('primary checkout can start when a manifest exists', async () => {
  const { root, wt } = await fixture();
  try {
    const status = await supervisor.up(root, 0);
    assert.ok(status.pid);
    assert.equal(status.running, true);
    assert.equal(status.urls?.web, 'http://localhost:5001');
    await supervisor.down(root, 0);
  } finally {
    try { await supervisor.down(root, 0); } catch { /* already down */ }
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('up templates {port.*} in run', async () => {
  const run = 'node -e "require(\'fs\').writeFileSync(\'port.txt\',\'{port.web}\'); setInterval(()=>{}, 1000)"';
  const { root, wt } = await fixture({ run });
  try {
    await supervisor.up(root, 1);
    const portFile = path.join(wt, 'port.txt');
    let written = '';
    for (let i = 0; i < 50; i++) {
      if (fs.existsSync(portFile)) {
        written = fs.readFileSync(portFile, 'utf8');
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(written, '5101');
  } finally {
    try { await supervisor.down(root, 1); } catch { /* already down */ }
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('test stores lastTest.ok on exit 0', async () => {
  const { root, wt } = await fixture({ testCmd: 'node -e "console.log(\'pass\'); process.exit(0)"' });
  try {
    const result = await supervisor.test(root, 1);
    assert.equal(result.ok, true);
    assert.equal(result.code, 0);
    assert.ok(typeof result.at === 'number');
    assert.ok(Array.isArray(result.log));
    assert.ok(result.log.some((l) => l.includes('pass')));
    assert.deepEqual(supervisor.getLastTest(root, 1), result);
    assert.equal(supervisor.getProc(root, 1), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('test stores lastTest not ok on non-zero exit', async () => {
  const { root, wt } = await fixture({ testCmd: 'node -e "console.error(\'boom\'); process.exit(2)"' });
  try {
    const result = await supervisor.test(root, 1);
    assert.equal(result.ok, false);
    assert.equal(result.code, 2);
    assert.ok(result.log.some((l) => l.includes('boom')));
    assert.equal(supervisor.getLastTest(root, 1)?.ok, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('test runs on primary checkout when a manifest exists', async () => {
  const { root, wt } = await fixture({ testCmd: 'node -e "process.exit(0)"' });
  try {
    const result = await supervisor.test(root, 0);
    assert.equal(result.ok, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('test timeout kills hang and stores failure', async () => {
  const { root, wt } = await fixture({ testCmd: 'node hang.mjs' });
  fs.writeFileSync(
    path.join(wt, 'hang.mjs'),
    "import fs from 'node:fs'; fs.writeFileSync('pid.txt', String(process.pid)); setInterval(() => {}, 1000);\n",
  );
  // Mirror hang script on primary in case prepareLane uses another cwd.
  fs.writeFileSync(
    path.join(root, 'hang.mjs'),
    "import fs from 'node:fs'; fs.writeFileSync('pid.txt', String(process.pid)); setInterval(() => {}, 1000);\n",
  );
  try {
    const result = await supervisor.test(root, 1, { timeoutMs: 400 });
    assert.equal(result.ok, false);
    assert.equal(result.code, null);
    assert.deepEqual(supervisor.getLastTest(root, 1), result);

    const pidFile = path.join(wt, 'pid.txt');
    let pid = null;
    for (let i = 0; i < 50; i++) {
      if (fs.existsSync(pidFile)) {
        pid = Number(fs.readFileSync(pidFile, 'utf8'));
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(pid);
    // Give killGroup a beat to reap descendants on slow Linux runners.
    for (let i = 0; i < 25 && alive(pid); i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(alive(pid), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('loadBoard surfaces lastTest after test', async () => {
  const { root, wt } = await fixture({ testCmd: 'node -e "process.exit(0)"' });
  try {
    await supervisor.test(root, 1);
    const board = await loadBoard(root);
    const lane = board.lanes[1];
    assert.equal(lane.lastTest.ok, true);
    assert.equal(lane.lastTest.code, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('test rejects overlapping run for same lane', async () => {
  const { root, wt } = await fixture({
    testCmd: 'node -e "setTimeout(()=>process.exit(0), 800)"',
  });
  try {
    const first = supervisor.test(root, 1, { timeoutMs: 5000 });
    await new Promise((r) => setTimeout(r, 50));
    await assert.rejects(() => supervisor.test(root, 1), /already in progress/);
    const result = await first;
    assert.equal(result.ok, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('up throws DRIFT when shared migrations pending', async () => {
  const { root, wt } = await fixture();
  try {
    const mig = path.join(wt, 'migrations');
    fs.mkdirSync(mig);
    fs.writeFileSync(path.join(mig, '20260101_a.sql'), '--\n');
    fs.appendFileSync(
      path.join(root, '.plenum', 'lane.yaml'),
      ['services:', '  db:', '    mode: shared', 'data:', '  migrations: migrations', ''].join('\n'),
    );
    await assert.rejects(
      () => supervisor.up(root, 1),
      (err) => {
        assert.equal(err.code, 'DRIFT');
        assert.deepEqual(err.pending, ['20260101_a.sql']);
        return true;
      },
    );
    assert.equal(supervisor.getProc(root, 1), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('up force: true skips drift gate', async () => {
  const { root, wt } = await fixture();
  try {
    const mig = path.join(wt, 'migrations');
    fs.mkdirSync(mig);
    fs.writeFileSync(path.join(mig, '20260101_a.sql'), '--\n');
    fs.appendFileSync(
      path.join(root, '.plenum', 'lane.yaml'),
      ['data:', '  migrations: migrations', ''].join('\n'),
    );
    const status = await supervisor.up(root, 1, { force: true });
    assert.equal(status.running, true);
  } finally {
    try { await supervisor.down(root, 1); } catch { /* already down */ }
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('up DRIFT when migration exists only in lane worktree', async () => {
  const { root, wt } = await fixture();
  try {
    fs.mkdirSync(path.join(root, 'migrations'));
    fs.mkdirSync(path.join(wt, 'migrations'));
    fs.writeFileSync(path.join(wt, 'migrations', '20260104_branch.sql'), '--\n');
    fs.appendFileSync(
      path.join(root, '.plenum', 'lane.yaml'),
      ['data:', '  migrations: migrations', ''].join('\n'),
    );
    await assert.rejects(
      () => supervisor.up(root, 1),
      (err) => {
        assert.equal(err.code, 'DRIFT');
        assert.deepEqual(err.pending, ['20260104_branch.sql']);
        return true;
      },
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('up runs services.*.snapshot before run when mode is snapshot', async () => {
  const { root, wt } = await fixture();
  try {
    fs.appendFileSync(
      path.join(root, '.plenum', 'lane.yaml'),
      [
        'services:',
        '  db:',
        '    mode: snapshot',
        '    snapshot: node -e "require(\'fs\').writeFileSync(\'snap.ok\',\'1\')"',
        '',
      ].join('\n'),
    );
    const status = await supervisor.up(root, 1);
    assert.equal(status.running, true);
    assert.equal(fs.readFileSync(path.join(wt, 'snap.ok'), 'utf8'), '1');
  } finally {
    try { await supervisor.down(root, 1); } catch { /* already down */ }
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('up falls back to data.snapshot for snapshot services', async () => {
  const { root, wt } = await fixture();
  try {
    fs.appendFileSync(
      path.join(root, '.plenum', 'lane.yaml'),
      [
        'services:',
        '  db:',
        '    mode: snapshot',
        'data:',
        '  snapshot: node -e "require(\'fs\').writeFileSync(\'data-snap.ok\',\'1\')"',
        '',
      ].join('\n'),
    );
    await supervisor.up(root, 1);
    assert.equal(fs.readFileSync(path.join(wt, 'data-snap.ok'), 'utf8'), '1');
  } finally {
    try { await supervisor.down(root, 1); } catch { /* already down */ }
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('up does not start run when snapshot command fails', async () => {
  const { root, wt } = await fixture();
  try {
    fs.appendFileSync(
      path.join(root, '.plenum', 'lane.yaml'),
      [
        'services:',
        '  db:',
        '    mode: snapshot',
        '    snapshot: node -e "console.error(\'snap-boom\'); process.exit(2)"',
        '',
      ].join('\n'),
    );
    await assert.rejects(() => supervisor.up(root, 1), /snap-boom/);
    assert.equal(supervisor.getProc(root, 1), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('up skips drift gate when all services are snapshot', async () => {
  const { root, wt } = await fixture();
  try {
    const mig = path.join(wt, 'migrations');
    fs.mkdirSync(mig);
    fs.writeFileSync(path.join(mig, '20260101_a.sql'), '--\n');
    fs.appendFileSync(
      path.join(root, '.plenum', 'lane.yaml'),
      [
        'services:',
        '  db:',
        '    mode: snapshot',
        '    snapshot: node -e "require(\'fs\').writeFileSync(\'snap.ok\',\'1\')"',
        'data:',
        '  migrations: migrations',
        '',
      ].join('\n'),
    );
    const status = await supervisor.up(root, 1);
    assert.equal(status.running, true);
    assert.equal(fs.readFileSync(path.join(wt, 'snap.ok'), 'utf8'), '1');
  } finally {
    try { await supervisor.down(root, 1); } catch { /* already down */ }
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('readLogs tails durable file and keeps content after down', async () => {
  const run = 'node -e "process.stdout.write(\'hello-log\\n\'); process.stderr.write(\'warn-line\\n\'); setInterval(()=>{}, 1000)"';
  const { root, wt } = await fixture({ run });
  try {
    await supervisor.up(root, 1);
    let logs = { lines: [] };
    for (let i = 0; i < 80; i++) {
      logs = supervisor.readLogs(root, 1);
      if (logs.lines.some((l) => l.includes('hello-log')) && logs.lines.some((l) => l.includes('warn-line'))) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(logs.running);
    assert.ok(logs.lines.some((l) => l.includes('hello-log')));
    assert.ok(logs.lines.some((l) => l.includes('warn-line')));
    assert.ok(logs.lines.some((l) => /^\d{2}:\d{2}:\d{2} /.test(l)), 'lines are timestamp-prefixed');
    assert.match(String(logs.command), /hello-log|node/);

    const logFile = supervisor.logPathFor(root, 1);
    assert.ok(fs.existsSync(logFile));

    await supervisor.down(root, 1);
    const after = supervisor.readLogs(root, 1);
    assert.equal(after.running, false);
    assert.ok(after.lines.some((l) => l.includes('hello-log')));
    assert.ok(after.command);
  } finally {
    try { await supervisor.down(root, 1); } catch { /* already down */ }
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('new up truncates prior run log; idempotent up does not', async () => {
  const runA = 'node -e "console.log(\'FIRST-RUN-MARKER\'); setInterval(()=>{}, 1000)"';
  const { root, wt } = await fixture({ run: runA });
  try {
    const first = await supervisor.up(root, 1);
    for (let i = 0; i < 80; i++) {
      const logs = supervisor.readLogs(root, 1);
      if (logs.lines.some((l) => l.includes('FIRST-RUN-MARKER'))) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(supervisor.readLogs(root, 1).lines.some((l) => l.includes('FIRST-RUN-MARKER')));

    const again = await supervisor.up(root, 1);
    assert.equal(again.pid, first.pid);
    assert.ok(supervisor.readLogs(root, 1).lines.some((l) => l.includes('FIRST-RUN-MARKER')));

    await supervisor.down(root, 1);
    fs.writeFileSync(
      path.join(root, '.plenum', 'lane.yaml'),
      [
        'version: 1',
        'run: node -e "console.log(\'SECOND-RUN-MARKER\'); setInterval(()=>{}, 1000)"',
        'test: node -e "process.exit(0)"',
        'ports:',
        '  offset: 100',
        '  expose:',
        '    web:',
      '      port: 5001',
        '',
      ].join('\n'),
    );
    await supervisor.up(root, 1);
    let second = { lines: [] };
    for (let i = 0; i < 80; i++) {
      second = supervisor.readLogs(root, 1);
      if (second.lines.some((l) => l.includes('SECOND-RUN-MARKER'))) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(second.lines.some((l) => l.includes('SECOND-RUN-MARKER')));
    assert.equal(second.lines.some((l) => l.includes('FIRST-RUN-MARKER')), false);
  } finally {
    try { await supervisor.down(root, 1); } catch { /* already down */ }
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('clearLogs truncates durable file while keeping meta', async () => {
  const run = 'node -e "console.log(\'KEEP-THEN-CLEAR\'); setInterval(()=>{}, 1000)"';
  const { root, wt } = await fixture({ run });
  try {
    await supervisor.up(root, 1);
    for (let i = 0; i < 80; i++) {
      if (supervisor.readLogs(root, 1).lines.some((l) => l.includes('KEEP-THEN-CLEAR'))) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(supervisor.readLogs(root, 1).lines.some((l) => l.includes('KEEP-THEN-CLEAR')));
    const cleared = supervisor.clearLogs(root, 1);
    assert.equal(cleared.lines.length, 0);
    assert.ok(cleared.command);
    assert.equal(fs.readFileSync(supervisor.logPathFor(root, 1), 'utf8'), '');
  } finally {
    try { await supervisor.down(root, 1); } catch { /* already down */ }
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('shared command runs only for the first running lane in primary checkout', async () => {
  const { root, wt } = await fixture();
  const wt2 = path.join(os.tmpdir(), `ovl-sup-wt2-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  try {
    sh(['worktree', 'add', '-b', 'feat/two', wt2], root);
    const marker = path.join(root, 'shared-count.txt');
    fs.writeFileSync(
      path.join(root, '.plenum', 'lane.yaml'),
      [
        'version: 1',
        `shared: node -e "require('fs').appendFileSync('${marker.replace(/\\/g, '\\\\')}', process.cwd()+'\\n')"`,
        'run: node -e "setInterval(()=>{}, 1000)"',
        'ports:',
        '  offset: 100',
        '  expose:',
        '    web:',
      '      port: 5001',
        '',
      ].join('\n'),
    );
    await supervisor.up(root, 1);
    for (let i = 0; i < 60 && !fs.existsSync(marker); i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(fs.readFileSync(marker, 'utf8').trim().split('\n').length, 1);
    assert.equal(fs.realpathSync(fs.readFileSync(marker, 'utf8').trim()), fs.realpathSync(root));

    // Second lane starts while lane 1 is running: shared must not run again.
    await supervisor.up(root, 2);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(fs.readFileSync(marker, 'utf8').trim().split('\n').length, 1);
  } finally {
    await supervisor.down(root, 1).catch(() => {});
    await supervisor.down(root, 2).catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
    fs.rmSync(wt2, { recursive: true, force: true });
  }
});

test('down terminates spawned descendant processes cleanly', async () => {
  const { root, wt } = await fixture();
  const pidFile = path.join(wt, 'grandchild.pid');
  try {
    fs.writeFileSync(
      path.join(root, '.plenum', 'lane.yaml'),
      [
        'version: 1',
        `run: node -e "const { spawn } = require('child_process'); const c = spawn(process.execPath, ['-e', 'setInterval(()=>{}, 1000)'], { detached: true, stdio: 'ignore' }); require('fs').writeFileSync('${pidFile.replace(/\\/g, '\\\\')}', String(c.pid)); c.unref(); setInterval(()=>{}, 1000)"`,
        '',
      ].join('\n'),
    );
    await supervisor.up(root, 1);
    let grandchildPid = 0;
    for (let i = 0; i < 80; i++) {
      if (fs.existsSync(pidFile)) {
        grandchildPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
        if (grandchildPid > 0) break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(grandchildPid > 0 && alive(grandchildPid), 'grandchild should be running');
    await supervisor.down(root, 1);
    assert.equal(alive(grandchildPid), false, 'grandchild must be terminated on down');
  } finally {
    try {
      if (fs.existsSync(pidFile)) process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 'SIGKILL');
    } catch { /* gone */ }
    await supervisor.down(root, 1).catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('failing shared command aborts run and rejects with SHARED_ERROR', async () => {
  const { root, wt } = await fixture();
  const leaked = path.join(root, 'leaked.txt');
  try {
    fs.writeFileSync(
      path.join(root, '.plenum', 'lane.yaml'),
      [
        'version: 1',
        'shared: exit 1',
        `run: "true; node -e \\"require('fs').writeFileSync('${leaked.replace(/\\/g, '\\\\')}', 'ran')\\""`,
        '',
      ].join('\n'),
    );
    await assert.rejects(() => supervisor.up(root, 1), { code: 'SHARED_ERROR' });
    assert.equal(fs.existsSync(leaked), false, 'run must not execute when shared fails');
  } finally {
    await supervisor.sharedDown(root).catch(() => {});
    await supervisor.down(root, 1).catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('supervised shared runs long-lived in primary with clean env, waits for ready, and survives lane down', async () => {
  const { root, wt } = await fixture();
  const wt2 = path.join(os.tmpdir(), `ovl-sup-wt2-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const net = await import('node:net');
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const sharedPort = srv.address().port;
  await new Promise((r) => srv.close(r));

  const sharedEnvOut = path.join(root, 'shared-env.json');
  const sharedScript = path.join(root, 'shared-srv.cjs');
  fs.writeFileSync(
    sharedScript,
    [
      "const net = require('net'), fs = require('fs');",
      `fs.writeFileSync(${JSON.stringify(sharedEnvOut)}, JSON.stringify({ lane: process.env.PLENUM_LANE || null, offset: process.env.PLENUM_OFFSET || null, appVar: process.env.APP_ONLY || null, shVar: process.env.SHARED_ONLY || null }));`,
      `const s = net.createServer(); setTimeout(() => s.listen(${sharedPort}, '127.0.0.1'), 120);`,
      'setInterval(() => {}, 1000);',
    ].join('\n'),
  );

  try {
    sh(['worktree', 'add', '-b', 'feat/two', wt2], root);
    fs.writeFileSync(
      path.join(root, '.plenum', 'lane.yaml'),
      [
        'version: 1',
        'shared:',
        `  run: node ${JSON.stringify(sharedScript)}`,
        `  ready: [${sharedPort}]`,
        '  env:',
        '    SHARED_ONLY: yes',
        'run: node -e "setInterval(()=>{}, 1000)"',
        'env:',
        '  set:',
        '    APP_ONLY: lane-{slot}',
        'ports:',
        '  offset: 100',
        '  expose:',
        '    web: 16001',
        '',
      ].join('\n'),
    );

    // Simulate a CLI run from inside a lane terminal: lane vars must not reach shared.
    Object.assign(process.env, { PLENUM_LANE: '7', PLENUM_OFFSET: '700', APP_ONLY: 'lane-7' });
    // Concurrent start of two lanes must spawn shared only once and wait for ready port.
    const [u1, u2] = await Promise.all([supervisor.up(root, 1), supervisor.up(root, 2)]);
    assert.equal(u1.running, true);
    assert.equal(u2.running, true);
    assert.notEqual(u1.portSlot, u2.portSlot);

    const shStatus = await supervisor.sharedStatus(root);
    assert.equal(shStatus.running, true);
    assert.equal(shStatus.ready, true);
    assert.equal(shStatus.state, 'ready');

    const envSeen = JSON.parse(fs.readFileSync(sharedEnvOut, 'utf8'));
    assert.equal(envSeen.lane, null);
    assert.equal(envSeen.offset, null);
    assert.equal(envSeen.appVar, null);
    assert.equal(envSeen.shVar, 'yes');

    // Stopping lane 1 must leave shared and lane 2 alive.
    await supervisor.down(root, 1);
    assert.equal((await supervisor.sharedStatus(root)).running, true);
    assert.equal(supervisor.getProc(root, 2)?.running, true);

    // Stopping infrastructure asks for the lanes still on it, then stops them before shared.
    const lane2 = supervisor.getProc(root, 2).worktreePath;
    assert.deepEqual(await supervisor.stopInfra(root, { lanes: [] }), { confirm: [supervisor.canonicalPath(lane2)] });
    assert.equal((await supervisor.sharedStatus(root)).running, true, 'nothing stopped without confirmation');
    const done = await supervisor.stopInfra(root, { lanes: [lane2] });
    assert.deepEqual(done.lanes, [supervisor.canonicalPath(lane2)]);
    assert.equal(supervisor.getProc(root, 2)?.running ?? false, false, 'lane stopped');
    assert.equal((await supervisor.sharedStatus(root)).running, false, 'shared stopped');
  } finally {
    for (const k of ['PLENUM_LANE', 'PLENUM_OFFSET', 'APP_ONLY']) delete process.env[k];
    await supervisor.down(root, 1).catch(() => {});
    await supervisor.down(root, 2).catch(() => {});
    await supervisor.sharedDown(root).catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
    fs.rmSync(wt2, { recursive: true, force: true });
  }
});

test('supervised shared skips spawn when ready ports already answer externally', async () => {
  const { root, wt } = await fixture();
  const net = await import('node:net');
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const extPort = srv.address().port;
  const ranMarker = path.join(root, 'should-not-run.txt');
  try {
    fs.writeFileSync(
      path.join(root, '.plenum', 'lane.yaml'),
      [
        'version: 1',
        'shared:',
        `  run: node -e "require('fs').writeFileSync(${JSON.stringify(ranMarker)}, '1')"`,
        `  ready: [${extPort}]`,
        `  stop: node -e "require('fs').writeFileSync('stopped.txt', '1')"`,
        'run: node -e "setInterval(()=>{}, 1000)"',
        '',
      ].join('\n'),
    );
    await supervisor.up(root, 1);
    assert.equal(fs.existsSync(ranMarker), false);
    const st = await supervisor.sharedStatus(root, null, { probeExternal: true });
    assert.equal(st.external, true);
    assert.equal(st.state, 'external');
    assert.ok(st.stopCommand);
    // shared.stop lets Plenum tear down a service it didn't spawn.
    await supervisor.sharedDown(root);
    assert.equal(fs.existsSync(path.join(root, 'stopped.txt')), true);
  } finally {
    await supervisor.down(root, 1).catch(() => {});
    await new Promise((r) => srv.close(r));
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('removing earlier worktree preserves running lane pid, log, and stored port slot', async () => {
  const { root, wt } = await fixture();
  const wt2 = path.join(os.tmpdir(), `ovl-sup-wt2-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  try {
    sh(['worktree', 'add', '-b', 'feat/two', wt2], root);
    const u2 = await supervisor.up(root, 2);
    const slotBefore = u2.portSlot;
    const pidBefore = u2.pid;
    const logBefore = supervisor.logPathFor(root, 2);

    // Remove worktree 1 (wt) directly with git; wt2 shifts from index 2 to index 1.
    sh(['worktree', 'remove', '--force', wt], root);
    const pAfter = supervisor.getProc(root, 1);
    assert.equal(pAfter?.pid, pidBefore);
    assert.equal(pAfter?.running, true);
    assert.equal(pAfter?.portSlot, slotBefore);
    assert.equal(supervisor.logPathFor(root, 1), logBefore);
  } finally {
    await supervisor.down(root, wt2).catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
    fs.rmSync(wt2, { recursive: true, force: true });
  }
});

test('board load stops a lane whose worktree was removed while running, then frees its slot', async () => {
  const { root, wt } = await fixture();
  try {
    const u = await supervisor.up(root, 1);
    assert.ok(alive(u.pid));
    sh(['worktree', 'remove', '--force', wt], root);
    await loadBoard(root);
    for (let i = 0; i < 70 && alive(u.pid); i += 1) await new Promise((r) => setTimeout(r, 100));
    assert.equal(alive(u.pid), false);
    await loadBoard(root);
    const reg = JSON.parse(fs.readFileSync(supervisor.registryPathFor(root), 'utf8'));
    assert.equal(Object.keys(reg.slots).length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('up checks port availability (PORT_IN_USE) and reassignSlot moves non-primary lane', async () => {
  const { root, wt } = await fixture();
  const net = await import('node:net');
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const busyPort = srv.address().port;
  try {
    await supervisor.ensurePortSlot(root, wt, { checkFree: false });
    fs.writeFileSync(
      path.join(root, '.plenum', 'lane.yaml'),
      [
        'version: 1',
        'run: node -e "setInterval(()=>{}, 1000)"',
        'ports:',
        '  offset: 100',
        '  expose:',
        `    web: ${busyPort - 100}`,
        '',
      ].join('\n'),
    );
    await assert.rejects(() => supervisor.up(root, 1), (err) => err.code === 'PORT_IN_USE' && err.canReassign === true);
    const moved = await supervisor.reassignSlot(root, 1);
    assert.notEqual(moved.portSlot, 1);
    const started = await supervisor.up(root, 1);
    assert.equal(started.portSlot, moved.portSlot);
  } finally {
    await supervisor.down(root, 1).catch(() => {});
    await new Promise((r) => srv.close(r));
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('lane ready probe tracks starting -> ready and up({ wait: true }) awaits it', async () => {
  const { root, wt } = await fixture();
  const net = await import('node:net');
  const probeSrv = net.createServer();
  await new Promise((r) => probeSrv.listen(0, '127.0.0.1', r));
  const basePort = probeSrv.address().port - 100;
  await new Promise((r) => probeSrv.close(r));
  const script = path.join(wt, 'delayed-web.cjs');
  fs.writeFileSync(
    script,
    `const net = require('net'); const s = net.createServer(); setTimeout(() => s.listen(${basePort + 100}, '127.0.0.1'), 220); setInterval(()=>{}, 1000);`,
  );
  try {
    fs.writeFileSync(
      path.join(root, '.plenum', 'lane.yaml'),
      [
        'version: 1',
        `run: node ${JSON.stringify(script)}`,
        'ready: ["{port.web}"]',
        'ports:',
        '  offset: 100',
        '  expose:',
        `    web: ${basePort}`,
        '',
      ].join('\n'),
    );
    const initial = await supervisor.up(root, 1);
    assert.equal(initial.state, 'starting');
    assert.equal(initial.ready, false);
    const ready = await supervisor.up(root, 1, { wait: true });
    assert.equal(ready.state, 'ready');
    assert.equal(ready.ready, true);
  } finally {
    await supervisor.down(root, 1).catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('v1 index-keyed registry keeps a live lane tracked after upgrade', async () => {
  const { root, wt } = await fixture();
  const child = (await import('node:child_process')).spawn(process.execPath, ['-e', 'setInterval(()=>{}, 1000)'], { stdio: 'ignore' });
  try {
    fs.mkdirSync(path.dirname(supervisor.registryPathFor(root)), { recursive: true });
    fs.writeFileSync(supervisor.registryPathFor(root), JSON.stringify({ root, lanes: { 1: { pid: child.pid, command: 'x' } } }));
    const p = supervisor.getProc(root, wt);
    assert.equal(p?.pid, child.pid);
    assert.equal(p?.running, true);
    assert.equal(p?.portSlot, 1);
  } finally {
    child.kill();
    fs.rmSync(supervisor.registryPathFor(root), { force: true });
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('ports.slots caps slots on up without crashing loadBoard', async () => {
  const { root, wt } = await fixture();
  const wt2 = path.join(os.tmpdir(), `ovl-slots-wt2-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  try {
    const { execFileSync } = await import('node:child_process');
    execFileSync('git', ['worktree', 'add', '-b', 'feat/two', wt2], { cwd: root, stdio: 'pipe' });
    fs.mkdirSync(path.join(root, '.plenum'), { recursive: true });
    fs.writeFileSync(
      path.join(root, '.plenum', 'lane.yaml'),
      [
        'version: 1',
        'run: node -e "setInterval(()=>{}, 1000)"',
        'ports:',
        '  offset: 100',
        '  slots: 2',
        '  expose:',
        '    web:',
        '      port: 5001',
        '',
      ].join('\n'),
    );
    const board = await loadBoard(root, { tier: 'local' });
    assert.equal(board.lanes[1].portSlot, 1);
    assert.equal(board.lanes[2].portSlot, null);
    assert.equal(board.lanes[2].slotOverflow, true);
    await assert.rejects(() => supervisor.up(root, 2), /All 2 port slots/);
  } finally {
    await supervisor.down(root, 1).catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
    fs.rmSync(wt2, { recursive: true, force: true });
  }
});

test('up rejects unprepared worktree, warns on recipe mismatch, and keeps fast-fail log tail', async () => {
  const { root, wt } = await fixture();
  try {
    const { execFileSync } = await import('node:child_process');
    fs.mkdirSync(path.join(root, '.plenum'), { recursive: true });
    fs.writeFileSync(
      path.join(root, '.plenum', 'lane.yaml'),
      [
        'version: 1',
        'setup: echo ok',
        'run: node -e "console.error(\'crash-reason\'); process.exit(2)"',
        'ready: [59991]',
        'ports:',
        '  offset: 100',
        '  expose:',
        '    web:',
        '      port: 59991',
        '',
      ].join('\n'),
    );
    execFileSync('git', ['add', '.plenum/lane.yaml'], { cwd: root, stdio: 'pipe' });
    execFileSync('git', ['commit', '-m', 'add manifest'], { cwd: root, stdio: 'pipe' });

    await assert.rejects(() => supervisor.up(root, 1), (err) => err?.code === 'UNPREPARED');

    // Mark prepared manually without copying .plenum/lane.yaml to test recipe-mismatch + fast-fail.
    fs.mkdirSync(path.join(wt, '.plenum'), { recursive: true });
    fs.writeFileSync(path.join(wt, '.plenum', 'prepared'), '1\n');
    const started = await supervisor.up(root, 1);
    assert.ok(started.warnings?.some((w) => w.code === 'recipe-mismatch'));
    await assert.rejects(() => supervisor.up(root, 1, { wait: true }), /crash-reason/);
    const proc = supervisor.getProc(root, 1);
    assert.equal(proc?.state, 'failed');
    assert.match(proc?.error || '', /crash-reason/);
  } finally {
    await supervisor.down(root, 1).catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('down on Protected while lanes borrow its backend asks for confirmation without stopping anything; confirm: true moves borrowers to baseline first', async () => {
  const f = await resFixture();
  try {
    fs.writeFileSync(path.join(f.root, '.plenum', 'lane.yaml'), `${resRecipe(f.base)}protected: shared\n`);
    const prot = await supervisor.up(f.root, f.root, { wait: true });
    assert.equal(prot.state, 'ready', prot.error);
    const a = await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    const b = await supervisor.up(f.root, f.lanes.b, { resources: ['web'], wait: true });
    assert.equal(a.state, 'ready', a.error);
    assert.equal(b.state, 'ready', b.error);

    const protBackendKey = supervisor.instanceKey(f.root, 'backend');
    const protWebKey = supervisor.instanceKey(f.root, 'web');
    const aWebKey = supervisor.instanceKey(f.lanes.a, 'web');
    const bWebKey = supervisor.instanceKey(f.lanes.b, 'web');
    const before = supervisor.getInstances(f.root);
    const protBackendPid = before[protBackendKey].pid;
    const protWebPid = before[protWebKey].pid;
    const aWebPid = before[aWebKey].pid;
    const bWebPid = before[bWebKey].pid;

    assert.equal((await resGet(f.port('web', a.portSlot))).env.API, String(f.port('api', 0)));
    assert.equal((await resGet(f.port('web', b.portSlot))).env.API, String(f.port('api', 0)));

    // Without confirm: returns { needsConfirm: true, dependents } and stops NOTHING.
    const refused = await supervisor.down(f.root, 0);
    assert.equal(refused?.needsConfirm, true);
    assert.deepEqual(refused?.dependents, [f.lanes.a, f.lanes.b].sort());
    const afterRefusal = supervisor.getInstances(f.root);
    assert.equal(afterRefusal[protBackendKey]?.pid, protBackendPid);
    assert.equal(afterRefusal[protWebKey]?.pid, protWebPid);
    assert.equal(afterRefusal[aWebKey]?.pid, aWebPid);
    assert.equal(afterRefusal[bWebKey]?.pid, bWebPid);
    assert.equal(resAlive(protBackendPid), true);
    assert.equal(resAlive(aWebPid), true);
    assert.equal(resAlive(bWebPid), true);

    // With confirm: true: starts baseline, repoints borrowers, then stops Protected.
    const stopped = await supervisor.down(f.root, 0, { confirm: true });
    assert.equal(stopped?.state, 'stopped');
    assert.equal(resAlive(protBackendPid), false);
    assert.equal(resAlive(protWebPid), false);
    const afterConfirm = supervisor.getInstances(f.root);
    assert.equal(afterConfirm[protBackendKey], undefined);
    assert.equal(afterConfirm[protWebKey], undefined);
    const baseKey = supervisor.instanceKey(supervisor.baselineOwner(f.root), 'backend');
    assert.ok(afterConfirm[baseKey]?.running, 'baseline backend started');
    const bslot = afterConfirm[baseKey].slot;
    assert.equal((await resGet(f.port('web', a.portSlot))).env.API, String(f.port('api', bslot)));
    assert.equal((await resGet(f.port('web', b.portSlot))).env.API, String(f.port('api', bslot)));
    assert.equal(supervisor.getProc(f.root, f.lanes.a)?.state, 'ready');
    assert.equal(supervisor.getProc(f.root, f.lanes.b)?.state, 'ready');
  } finally {
    await resCleanup(f);
  }
});

test('down on Protected with confirm: true refuses to stop Protected if baseline fails to start', async () => {
  const f = await resFixture();
  try {
    fs.writeFileSync(path.join(f.root, '.plenum', 'lane.yaml'), `${resRecipe(f.base)}protected: shared\n`);
    const prot = await supervisor.up(f.root, f.root, { wait: true });
    assert.equal(prot.state, 'ready', prot.error);
    const a = await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    assert.equal(a.state, 'ready', a.error);

    const protBackendKey = supervisor.instanceKey(f.root, 'backend');
    const aWebKey = supervisor.instanceKey(f.lanes.a, 'web');
    const protBackendPid = supervisor.getInstances(f.root)[protBackendKey].pid;
    const aWebPid = supervisor.getInstances(f.root)[aWebKey].pid;

    fs.writeFileSync(path.join(f.root, 'fail-API'), '1\n');
    commitFile(f.root, 'fail-API');
    await assert.rejects(() => supervisor.down(f.root, 0, { confirm: true }), /Protected was left running|baseline/i);

    const after = supervisor.getInstances(f.root);
    assert.equal(after[protBackendKey]?.pid, protBackendPid);
    assert.equal(resAlive(protBackendPid), true);
    assert.equal(after[aWebKey]?.pid, aWebPid);
    assert.equal(resAlive(aWebPid), true);
    assert.equal((await resGet(f.port('web', a.portSlot))).env.API, String(f.port('api', 0)));
    assert.equal(supervisor.getProc(f.root, f.root)?.state, 'ready');
    assert.equal(supervisor.getProc(f.root, f.lanes.a)?.state, 'ready');
  } finally {
    await resCleanup(f);
  }
});

test('env.from secrets block up/test/sharedUp/sharedRestart when missing, inject when set, and allow down when removed', async () => {
  const { setDefaultKeyProviderForTests, set: setSecret, remove: removeSecret } = await import('./secrets.mjs');
  let masterKey = Buffer.alloc(32, 9);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-sup-secrets-home-'));
  const prevHome = process.env.HOME;
  process.env.HOME = home;
  setDefaultKeyProviderForTests({
    async readMasterKey() { return masterKey; },
    async createMasterKey(k) { masterKey = Buffer.from(k); return { created: true }; },
  });

  const { root, wt } = await fixture();
  const outRun = path.join(wt, 'seen-run.json');
  const outTest = path.join(wt, 'seen-test.json');
  const outShared = path.join(root, 'seen-shared.json');
  const runJs = path.join(wt, 'run-dump.cjs');
  const testJs = path.join(wt, 'test-dump.cjs');
  const sharedJs = path.join(root, 'shared-dump.cjs');
  fs.writeFileSync(runJs, `require('fs').writeFileSync(${JSON.stringify(outRun)}, JSON.stringify({val: process.env.DB_PASS || null})); console.log('run pw=' + process.env.DB_PASS); setInterval(()=>{}, 1000);`);
  fs.writeFileSync(testJs, `require('fs').writeFileSync(${JSON.stringify(outTest)}, JSON.stringify({val: process.env.DB_PASS || null})); process.stdout.write('test pw=' + process.env.DB_PASS.slice(0, 4)); setTimeout(() => { console.log(process.env.DB_PASS.slice(4)); process.exit(0); }, 20);`);
  fs.writeFileSync(sharedJs, `require('fs').writeFileSync(${JSON.stringify(outShared)}, JSON.stringify({val: process.env.DB_PASS || null})); console.log('shared pw=' + process.env.DB_PASS); setInterval(()=>{}, 1000);`);

  try {
    fs.writeFileSync(
      path.join(root, '.plenum', 'lane.yaml'),
      [
        'version: 1',
        'shared:',
        `  run: node ${JSON.stringify(sharedJs)}`,
        `run: node ${JSON.stringify(runJs)}`,
        `test: node ${JSON.stringify(testJs)}`,
        'env:',
        '  from:',
        '    - DB_PASS',
        'ports:',
        '  offset: 100',
        '  expose: {}',
        '',
      ].join('\n'),
    );

    // Missing secret refuses up, test, and sharedUp without spawning
    await assert.rejects(() => supervisor.up(root, 1), (err) => err?.code === 'SECRETS_MISSING' && err.missingKeys.includes('DB_PASS'));
    await assert.rejects(() => supervisor.test(root, 1), (err) => err?.code === 'SECRETS_MISSING' && err.missingKeys.includes('DB_PASS'));
    await assert.rejects(() => supervisor.sharedUp(root), (err) => err?.code === 'SECRETS_MISSING' && err.missingKeys.includes('DB_PASS'));
    assert.equal(fs.existsSync(outRun), false);
    assert.equal(fs.existsSync(outShared), false);

    // Set secret: up, test, and sharedUp succeed and processes receive the secret value
    await setSecret(root, 'DB_PASS', 's3cr3t-pass');
    await supervisor.up(root, 1);
    const deadline = Date.now() + 4000;
    while ((!fs.existsSync(outRun) || !fs.existsSync(outShared)) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.equal(JSON.parse(fs.readFileSync(outRun, 'utf8')).val, 's3cr3t-pass');
    assert.equal(JSON.parse(fs.readFileSync(outShared, 'utf8')).val, 's3cr3t-pass');

    const testRes = await supervisor.test(root, 1);
    assert.equal(testRes.ok, true);
    assert.equal(JSON.parse(fs.readFileSync(outTest, 'utf8')).val, 's3cr3t-pass');
    // A value split across two output chunks is still hidden.
    assert.ok(testRes.log.includes('test pw=[secret:DB_PASS]'), testRes.log.join('\n'));

    // Logs on disk carry [secret:NAME], never the value.
    const logDeadline = Date.now() + 4000;
    const logged = () => [...supervisor.readLogs(root, 1).lines, ...supervisor.readSharedLogs(root).lines].join('\n');
    while (!/run pw=.*shared pw=|shared pw=.*run pw=/s.test(logged()) && Date.now() < logDeadline) {
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.match(logged(), /run pw=\[secret:DB_PASS\]/);
    assert.match(logged(), /shared pw=\[secret:DB_PASS\]/);
    assert.doesNotMatch(logged(), /s3cr3t-pass/);

    // exec: injected, redacted, never recorded as a test run.
    const before = supervisor.getLastTest(root, 1);
    const ex = await supervisor.exec(root, 1, 'echo "pw=$DB_PASS"; exit 3');
    assert.equal(ex.ok, false);
    assert.equal(ex.code, 3);
    assert.deepEqual(ex.log.filter(Boolean), ['pw=[secret:DB_PASS]']);
    assert.equal(supervisor.getLastTest(root, 1), before);
    // A value inside one very long line (no newline) is still hidden across the 64 KB cut.
    const long = await supervisor.exec(root, 1, `node -e "process.stdout.write('x'.repeat(65530) + process.env.DB_PASS + 'y'.repeat(70000))"`);
    assert.equal(long.log.join('').includes('s3cr3t-pass'), false);
    assert.ok(long.log.join('').includes('[secret:DB_PASS]'));

    // Removing secret refuses sharedRestart BEFORE stopping running shared, while down still works
    await removeSecret(root, 'DB_PASS');
    await assert.rejects(() => supervisor.sharedRestart(root), (err) => err?.code === 'SECRETS_MISSING');
    assert.equal((await supervisor.sharedStatus(root)).running, true);

    await supervisor.down(root, 1);
    await supervisor.sharedDown(root);
    assert.equal(supervisor.getProc(root, 1)?.running ?? false, false);
  } finally {
    await supervisor.down(root, 1).catch(() => {});
    await supervisor.sharedDown(root).catch(() => {});
    setDefaultKeyProviderForTests(null);
    process.env.HOME = prevHome;
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test('resource mode injects env.from into shared:true resources and reconcile refuses restart before killing on missing secret', async () => {
  const { setDefaultKeyProviderForTests, set: setSecret, remove: removeSecret } = await import('./secrets.mjs');
  let masterKey = Buffer.alloc(32, 11);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-res-secrets-home-'));
  const prevHome = process.env.HOME;
  process.env.HOME = home;
  setDefaultKeyProviderForTests({
    async readMasterKey() { return masterKey; },
    async createMasterKey(k) { masterKey = Buffer.from(k); return { created: true }; },
  });

  const f = await resFixture();
  try {
    const srvWithSecret = `import http from 'node:http'; const name = process.argv[2]; const s = http.createServer((q, r) => r.end(JSON.stringify({ name, secret: process.env.RES_SECRET || null }))); s.listen(Number(process.env['PLENUM_PORT_' + name]));\n`;
    fs.writeFileSync(path.join(f.root, 'sec-srv.mjs'), srvWithSecret);
    commitFile(f.root, 'sec-srv.mjs');
    fs.writeFileSync(path.join(f.lanes.a, 'sec-srv.mjs'), srvWithSecret);
    const customRecipe = resRecipe(f.base)
      .replaceAll('node server.mjs', 'node sec-srv.mjs')
      + 'env:\n  from:\n    - RES_SECRET\n';
    fs.writeFileSync(path.join(f.root, '.plenum', 'lane.yaml'), customRecipe);
    await setSecret(f.root, 'RES_SECRET', 'infra-token');
    const upRes = await supervisor.up(f.root, f.lanes.a, { resources: ['web'], wait: true });
    assert.equal(upRes.state, 'ready', upRes.error);

    // Both shared:true (infra on db port) and lane-owned (web) receive RES_SECRET
    assert.equal((await resGet(f.port('db', 0))).secret, 'infra-token');
    assert.equal((await resGet(f.port('web', upRes.portSlot))).secret, 'infra-token');

    // Remove secret while running: changing selection (which triggers a restart/start in reconcile) refuses BEFORE killing web
    const webKey = supervisor.instanceKey(f.lanes.a, 'web');
    const webPidBefore = supervisor.getInstances(f.root)[webKey].pid;
    await removeSecret(f.root, 'RES_SECRET');
    await assert.rejects(
      () => supervisor.setLaneResources(f.root, f.lanes.a, ['web', 'backend']),
      (err) => err?.code === 'SECRETS_MISSING',
    );
    assert.equal(supervisor.getInstances(f.root)[webKey]?.pid, webPidBefore);
    assert.equal(resAlive(webPidBefore), true);

    // Stop-only down still succeeds cleanly even with secret removed
    const stopped = await supervisor.down(f.root, f.lanes.a);
    assert.equal(stopped?.state, 'stopped');
  } finally {
    await resCleanup(f);
    setDefaultKeyProviderForTests(null);
    process.env.HOME = prevHome;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('resolveTarget resolves asynchronously and invalidates cache when worktrees dir changes', async () => {
  const { root, wt } = await fixture();
  const wt2 = fs.mkdtempSync(path.join(os.tmpdir(), 'plenum-wt2-'));
  fs.rmSync(wt2, { recursive: true, force: true });
  try {
    // Prime cache for slots 0 and 1.
    const r0 = await supervisor.resolveTarget(root, 0);
    const r1 = supervisor.resolveTargetSync(root, 1);
    assert.equal(fs.realpathSync(r0), fs.realpathSync(root));
    assert.equal(fs.realpathSync(r1), fs.realpathSync(wt));

    // Add a second worktree; .git/worktrees mtime change must bust the worktree path cache automatically.
    execFileSync('git', ['worktree', 'add', '-b', 'feat/second', wt2], { cwd: root });
    const r2 = await supervisor.resolveTarget(root, 2);
    assert.equal(fs.realpathSync(r2), fs.realpathSync(wt2));

    // Also verify explicit invalidation after modifying worktrees stays clean.
    supervisor.invalidateWorktreePathsCache(root);
    const r2b = supervisor.resolveTargetSync(root, 2);
    assert.equal(fs.realpathSync(r2b), fs.realpathSync(wt2));

    // 'index:N' fallbacks must stay slot-aware and never resolve as a relative path.
    assert.equal(fs.realpathSync(supervisor.resolveTargetSync(root, 'index:0')), fs.realpathSync(root));
    assert.equal(supervisor.resolveTargetSync(root, 'index:99'), 'index:99');
    assert.equal(await supervisor.resolveTarget(root, 99), 'index:99');
    await assert.rejects(() => supervisor.down(root, 'index:99'), /lane 99 not found/);
  } finally {
    try { execFileSync('git', ['worktree', 'remove', '--force', wt2], { cwd: root }); } catch { /* ignore */ }
    fs.rmSync(wt2, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

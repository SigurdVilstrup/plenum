import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadBoard } from '../git/board.mjs';
import * as supervisor from './supervisor.mjs';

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
      '    web: 5001',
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
    assert.equal(status.urls?.web, 'http://127.0.0.1:5001');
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
      if (logs.lines.some((l) => l.includes('hello-log'))) break;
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
        '    web: 5001',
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
        '    web: 5001',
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

test('failing shared command aborts run even with semicolon operators in run', async () => {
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
    await supervisor.up(root, 1);
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(fs.existsSync(leaked), false, 'run must not execute when shared fails');
  } finally {
    await supervisor.down(root, 1).catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

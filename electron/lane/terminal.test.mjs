import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as supervisor from './supervisor.mjs';
import * as terminal from './terminal.mjs';

const skip = process.platform === 'win32' || !terminal.loadPty()
  ? `node-pty unavailable: ${terminal.ptyLoadError()?.message || process.platform}`
  : false;
const SH = { file: '/bin/sh', args: ['-i'] };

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

function fixture(run) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ovl-term-')));
  const wt = path.join(path.dirname(root), `ovl-term-wt-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  sh(['init', '-b', 'main', root]);
  sh(['config', 'user.email', 't@e.com'], root);
  sh(['config', 'user.name', 'T'], root);
  sh(['config', 'commit.gpgsign', 'false'], root);
  fs.writeFileSync(path.join(root, 'README'), 'x\n');
  sh(['add', 'README'], root);
  sh(['commit', '-m', 'init'], root);
  sh(['worktree', 'add', '-b', 'feat/one', wt], root);
  fs.mkdirSync(path.join(root, '.plenum'));
  fs.writeFileSync(path.join(root, '.plenum', 'lane.yaml'), `version: 1\nrun: ${run}\n`);
  return { root, wt };
}

async function until(fn, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('timed out');
}

function cleanup({ root, wt }) {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(wt, { recursive: true, force: true });
}

test('stripAnsi drops colour, OSC titles and control bytes', () => {
  assert.equal(terminal.stripAnsi('\u001b[32mok\u001b[0m \u001b]0;title\u0007done\u0007'), 'ok done');
});

test('start runs the command in the lane worktree, tees plain text to the log, takes input', { skip }, async () => {
  const fx = fixture(`printf '\\033[31mRED\\033[0m %s\\n' "$PWD"; sleep 60`);
  const events = [];
  terminal.setEmitter((ev, p) => events.push([ev, p]));
  try {
    const snap = await terminal.start(fx.root, 1, { shell: SH });
    assert.ok(snap.pid);
    assert.equal(supervisor.getProc(fx.root, 1)?.running, true);

    const log = supervisor.logPathFor(fx.root, 1);
    await until(() => fs.readFileSync(log, 'utf8').includes(`RED ${fx.wt}`));
    assert.ok(!fs.readFileSync(log, 'utf8').includes('\u001b['), 'log has no escape codes');

    // Ctrl-C the command, then type into the shell.
    terminal.write(fx.root, 1, '\u0003');
    terminal.write(fx.root, 1, 'echo typed-$((40+2))\r');
    await until(() => terminal.attach(fx.root, 1).buffer.includes('typed-42'));
    assert.equal(terminal.attach(fx.root, 1).owned, true);
    assert.ok(events.some(([ev]) => ev === 'term.data'));

    // Stop: the interactive shell ignores SIGTERM, so this must not hang for the SIGKILL fallback.
    const t0 = Date.now();
    await supervisor.down(fx.root, 1);
    assert.ok(Date.now() - t0 < 4000, `stop took ${Date.now() - t0}ms`);
    assert.ok(!alive(snap.pid));
    await until(() => events.some(([ev]) => ev === 'term.exit'));
    assert.equal(terminal.attach(fx.root, 1).live, false);
    assert.equal(supervisor.getProc(fx.root, 1), null);
  } finally {
    await supervisor.down(fx.root, 1).catch(() => {});
    terminal.setEmitter(null);
    cleanup(fx);
  }
});

test('exit in the shell ends the session and frees the lane', { skip }, async () => {
  const fx = fixture('true');
  const events = [];
  terminal.setEmitter((ev, p) => events.push([ev, p]));
  try {
    await terminal.start(fx.root, 1, { shell: SH });
    terminal.write(fx.root, 1, 'exit 3\r');
    const ev = await until(() => events.find(([e]) => e === 'term.exit'));
    assert.equal(ev[1].code, 3);
    assert.equal(supervisor.getProc(fx.root, 1), null);
  } finally {
    terminal.setEmitter(null);
    cleanup(fx);
  }
});

test('the picked shell from settings is the one that runs', { skip }, async () => {
  const fx = fixture('echo "shell=$0"; sleep 60');
  terminal.setEmitter(null);
  try {
    await terminal.start(fx.root, 1, { shellPath: '/bin/bash' });
    await until(() => /shell=\S*bash/.test(terminal.attach(fx.root, 1).buffer.replace(/\r/g, '')) || null, 10000)
      .catch(() => assert.fail(`bash not used: ${terminal.attach(fx.root, 1).buffer.slice(-300)}`));
    assert.ok(terminal.listShells().shells.includes('/bin/bash'));
  } finally {
    await supervisor.down(fx.root, 1).catch(() => {});
    cleanup(fx);
  }
});

test('two starts at once give one session that Stop can still end', { skip }, async () => {
  const fx = fixture('sleep 60');
  terminal.setEmitter(null);
  try {
    const [a, b] = await Promise.all([
      terminal.start(fx.root, 1, { shell: SH }),
      terminal.start(fx.root, 1, { shell: SH }),
    ]);
    assert.equal(a.pid, b.pid);
    assert.equal(supervisor.getProc(fx.root, 1)?.pid, a.pid);
    await supervisor.down(fx.root, 1);
    assert.ok(!alive(a.pid));
  } finally {
    await supervisor.down(fx.root, 1).catch(() => {});
    cleanup(fx);
  }
});

test('destroy kills live terminal, clears session, and emits destroyed exit', { skip }, async () => {
  const fx = fixture('sleep 60');
  const events = [];
  terminal.setEmitter((ev, p) => events.push([ev, p]));
  try {
    const snap = await terminal.start(fx.root, 1, { shell: SH });
    assert.equal(terminal.attach(fx.root, 1).owned, true);
    terminal.markStopping(fx.root, 1);
    await supervisor.down(fx.root, 1);
    const destroyed = terminal.destroy(fx.root, 1);
    assert.equal(destroyed, true);
    assert.equal(terminal.attach(fx.root, 1).owned, false);
    assert.equal(terminal.status(fx.root, 1), null);
    assert.ok(events.some(([ev, p]) => ev === 'term.exit' && p.destroyed === true));
    assert.ok(!alive(snap.pid));
  } finally {
    await supervisor.down(fx.root, 1).catch(() => {});
    terminal.setEmitter(null);
    cleanup(fx);
  }
});

test('runSetup streams setup output and resolves/rejects by exit code', { skip }, async () => {
  const fx = fixture('sleep 60');
  const events = [];
  terminal.setEmitter((ev, p) => events.push([ev, p]));
  try {
    let readyCalled = false;
    await terminal.runSetup(fx.root, 1, {
      cwd: fx.wt,
      env: process.env,
      command: 'echo SETUP-STREAM-OK',
      shell: SH,
      onReady: () => {
        readyCalled = true;
        assert.equal(terminal.attach(fx.root, 1).owned, true);
      },
    });
    assert.equal(readyCalled, true);
    assert.ok(terminal.attach(fx.root, 1).buffer.includes('SETUP-STREAM-OK'));
    assert.ok(events.some(([ev, p]) => ev === 'term.exit' && p.mode === 'setup' && p.code === 0));

    await assert.rejects(
      () => terminal.runSetup(fx.root, 1, {
        cwd: fx.wt,
        env: process.env,
        command: 'echo SETUP-FAIL && exit 2',
        shell: SH,
      }),
      /setup failed \(exit 2\)/,
    );
  } finally {
    terminal.destroy(fx.root, 1);
    terminal.setEmitter(null);
    cleanup(fx);
  }
});

test('Session emits canonical lanePath and destroys safely by path after worktree removal', { skip }, async () => {
  const fx = fixture('echo LANE-PATH-OK; sleep 60');
  const events = [];
  terminal.setEmitter((ev, p) => events.push([ev, p]));
  try {
    await terminal.start(fx.root, 1, { shell: SH });
    const log = supervisor.logPathFor(fx.root, 1);
    await until(() => fs.readFileSync(log, 'utf8').includes('LANE-PATH-OK'));
    const dataEv = events.find(([ev]) => ev === 'term.data');
    assert.ok(dataEv);
    assert.equal(dataEv[1].lanePath, fs.realpathSync.native(fx.wt));
    terminal.markStopping(fx.root, fx.wt);
    await supervisor.down(fx.root, fx.wt);
    assert.equal(terminal.destroy(fx.root, fx.wt), true);
  } finally {
    await supervisor.down(fx.root, fx.wt).catch(() => {});
    terminal.destroy(fx.root, fx.wt);
    terminal.setEmitter(null);
    cleanup(fx);
  }
});

// `idle` compares the foreground process to the shell's name; macOS /bin/sh reports itself as bash.
const BASH = { file: '/bin/bash', args: ['--norc', '--noprofile', '-i'] };

test('openShell gives a stopped lane an interactive shell in its worktree; Start takes it over', { skip }, async () => {
  const fx = fixture('echo RUN-$((1+1)); sleep 60');
  terminal.setEmitter(null);
  try {
    const att = terminal.openShell(fx.root, 1, { shell: BASH, laneIndex: 1 });
    assert.equal(att.owned, true);
    assert.equal(att.live, true);
    assert.equal(att.mode, 'shell');
    assert.equal(supervisor.getProc(fx.root, 1), null, 'a shell does not start the lane');
    // Same session on a second open.
    assert.equal(terminal.openShell(fx.root, 1, { shell: BASH }).offset >= att.offset, true);

    terminal.write(fx.root, 1, 'echo "here=$PWD"\r');
    await until(() => terminal.attach(fx.root, 1).buffer.replace(/\r/g, '').includes(`here=${fx.wt}`));
    await until(() => terminal.status(fx.root, 1)?.idle);

    const snap = await terminal.start(fx.root, 1, { shell: BASH });
    assert.equal(terminal.status(fx.root, 1)?.mode, 'run');
    await until(() => terminal.attach(fx.root, 1).buffer.includes('RUN-2'));
    assert.ok(terminal.attach(fx.root, 1).buffer.includes(`here=${fx.wt}`), 'shell scrollback carries into the run');
    assert.equal(supervisor.getProc(fx.root, 1)?.pid, snap.pid);
  } finally {
    await supervisor.down(fx.root, 1).catch(() => {});
    terminal.destroy(fx.root, 1);
    cleanup(fx);
  }
});

test('Start refuses to kill a shell that is busy with something the user typed', { skip }, async () => {
  const fx = fixture('sleep 60');
  terminal.setEmitter(null);
  try {
    terminal.openShell(fx.root, 1, { shell: BASH });
    terminal.write(fx.root, 1, 'sleep 30\r');
    await until(() => terminal.status(fx.root, 1) && !terminal.status(fx.root, 1).idle);
    await assert.rejects(terminal.start(fx.root, 1, { shell: BASH }), { code: 'TERM_BUSY' });
    assert.equal(terminal.status(fx.root, 1)?.mode, 'shell');
    assert.equal(supervisor.getProc(fx.root, 1), null);
  } finally {
    terminal.destroy(fx.root, 1);
    cleanup(fx);
  }
});

test('Stop keeps scrollback for the shell that follows', { skip }, async () => {
  const fx = fixture('echo BEFORE-STOP; sleep 60');
  terminal.setEmitter(null);
  try {
    await terminal.start(fx.root, 1, { shell: BASH });
    await until(() => terminal.attach(fx.root, 1).buffer.includes('BEFORE-STOP'));
    await supervisor.down(fx.root, 1);
    terminal.destroy(fx.root, 1, { keepScrollback: true });
    const att = terminal.openShell(fx.root, 1, { shell: BASH });
    assert.equal(att.mode, 'shell');
    assert.ok(att.buffer.includes('BEFORE-STOP'));
    assert.ok(att.buffer.includes('[stopped]'));
    assert.equal(att.buffer.split('[stopped]').length, 2, 'one [stopped] line');
    // A second Stop-style destroy must not kill the shell that replaced the run.
    assert.equal(terminal.destroy(fx.root, 1, { keepScrollback: true }), false);
    assert.equal(terminal.status(fx.root, 1)?.live, true);
  } finally {
    terminal.destroy(fx.root, 1);
    cleanup(fx);
  }
});

test('Start after Clear keeps offsets growing so the drawer does not drop the run output', { skip }, async () => {
  const fx = fixture('echo RUN-OUT; sleep 60');
  terminal.setEmitter(null);
  try {
    terminal.openShell(fx.root, 1, { shell: BASH });
    await until(() => terminal.attach(fx.root, 1).offset > 0);
    const before = terminal.attach(fx.root, 1).offset;
    terminal.clear(fx.root, 1);
    await terminal.start(fx.root, 1, { shell: BASH });
    assert.ok(terminal.attach(fx.root, 1).offset >= before);
  } finally {
    await supervisor.down(fx.root, 1).catch(() => {});
    terminal.destroy(fx.root, 1);
    cleanup(fx);
  }
});

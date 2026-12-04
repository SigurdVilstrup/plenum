import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { assertPortsFree, checkAllReady, checkHttp, checkTcp, isPortFree, waitForReady } from './probes.mjs';

function listenTcp() {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      resolve({ srv, port: srv.address().port });
    });
  });
}

test('isPortFree and assertPortsFree detect occupied ports', async () => {
  const { srv, port } = await listenTcp();
  try {
    assert.equal(await isPortFree(port), false);
    await assert.rejects(
      () => assertPortsFree({ web: port }, { offset: 100, isPrimary: false }),
      (err) => {
        assert.equal(err.code, 'PORT_IN_USE');
        assert.equal(err.canReassign, true);
        assert.equal(err.isPrimary, false);
        assert.deepEqual(err.conflicts, [{ name: 'web', port }]);
        return true;
      },
    );
    await assert.rejects(
      () => assertPortsFree({ web: port }, { offset: 100, isPrimary: true }),
      (err) => {
        assert.equal(err.code, 'PORT_IN_USE');
        assert.equal(err.canReassign, false);
        assert.equal(err.isPrimary, true);
        return true;
      },
    );
  } finally {
    await new Promise((r) => srv.close(r));
  }
  assert.equal(await isPortFree(port), true);
  await assertPortsFree({ web: port }, { offset: 100, isPrimary: false });
});

test('checkTcp, checkHttp, and waitForReady handle async startup and failures', async () => {
  const srv = http.createServer((_req, res) => {
    res.writeHead(200);
    res.end('ok');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address();
  try {
    assert.equal(await checkTcp(port), true);
    assert.equal(await checkHttp(`http://127.0.0.1:${port}/health`), true);
    const res = await checkAllReady([port, `http://127.0.0.1:${port}/health`], { cwd: process.cwd(), env: process.env });
    assert.equal(res.ok, true);
  } finally {
    await new Promise((r) => srv.close(r));
  }

  // Fails fast when process exits non-zero before ready passes
  await assert.rejects(
    () => waitForReady([port], { cwd: process.cwd(), env: process.env, getExitCode: () => 2, intervalMs: 20 }),
    (err) => err.code === 'EXITED' && err.exitCode === 2,
  );

  // Times out cleanly when exit code is 0 (detached launcher) but port never answers
  await assert.rejects(
    () => waitForReady([port], { cwd: process.cwd(), env: process.env, getExitCode: () => 0, timeoutMs: 250, intervalMs: 40 }),
    (err) => err.code === 'READY_TIMEOUT',
  );
});

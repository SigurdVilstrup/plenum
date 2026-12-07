// The stack-demo services run standalone on free ports with only the env vars Plenum sets.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { after, test } from 'node:test';

const DIR = path.join(import.meta.dirname, 'services');
const kids = new Set();
after(() => { for (const c of kids) c.kill('SIGKILL'); });

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

/** Start a service and resolve once it prints its "listening" line. */
function start(file, env) {
  const child = spawn(process.execPath, [path.join(DIR, file)], {
    cwd: path.dirname(DIR),
    env: { PATH: process.env.PATH, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  kids.add(child);
  return new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`${file} did not start: ${out}`)), 10_000);
    const on = (d) => {
      out += d;
      if (out.includes('listening')) { clearTimeout(timer); resolve(child); }
    };
    child.stdout.on('data', on);
    child.stderr.on('data', on);
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`${file} exited ${code}: ${out}`)); });
  });
}

function stop(child) {
  kids.delete(child);
  return new Promise((r) => { child.once('exit', r); child.kill('SIGTERM'); });
}

function dbSay(port, line) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1', () => sock.write(`${line}\n`));
    sock.setEncoding('utf8');
    sock.once('data', (d) => { sock.end(); resolve(d.trim()); });
    sock.once('error', reject);
  });
}

const getJson = async (url) => {
  const res = await fetch(url);
  return { status: res.status, body: await res.json() };
};

test('db answers the line protocol', async () => {
  const port = await freePort();
  const db = await start('db.mjs', { PLENUM_PORT_DB: String(port), HOG_MB: '1' });
  assert.equal(await dbSay(port, 'PING'), 'PONG');
  assert.equal(await dbSay(port, 'SET k hello'), 'OK');
  assert.equal(await dbSay(port, 'GET k'), 'hello');
  await stop(db);
});

test('backend /health follows the db, /whoami reports where it runs', async () => {
  const [dbPort, apiPort] = [await freePort(), await freePort()];
  const env = { PLENUM_PORT_DB: String(dbPort), PLENUM_PORT_API: String(apiPort), PLENUM_LANE: '3', HOG_MB: '1' };
  const api = await start('backend.mjs', env);
  assert.equal((await fetch(`http://127.0.0.1:${apiPort}/health`)).status, 503);
  const db = await start('db.mjs', { ...env, HOG_MB: '1' });
  assert.equal((await fetch(`http://127.0.0.1:${apiPort}/health`)).status, 200);
  const who = await getJson(`http://127.0.0.1:${apiPort}/whoami`);
  assert.equal(who.body.service, 'backend');
  assert.equal(who.body.slot, 3);
  assert.equal(who.body.dbPort, dbPort);
  assert.equal(who.body.hogMb, 1);
  assert.equal(who.body.cwd, path.dirname(DIR));
  assert.ok(who.body.pid > 0);
  await stop(db);
  await stop(api);
});

test('web /status embeds the backend /whoami and the banner', async () => {
  const [dbPort, apiPort, webPort] = [await freePort(), await freePort(), await freePort()];
  const env = {
    PLENUM_PORT_DB: String(dbPort),
    PLENUM_PORT_API: String(apiPort),
    PLENUM_URL_API: `http://localhost:${apiPort}`,
    PLENUM_PORT_WEB: String(webPort),
    PLENUM_LANE: '0',
    HOG_MB: '1',
  };
  const api = await start('backend.mjs', env);
  const web = await start('web.mjs', env);
  const st = await getJson(`http://127.0.0.1:${webPort}/status`);
  assert.equal(st.status, 200);
  assert.equal(st.body.service, 'web');
  assert.equal(st.body.slot, 0);
  assert.match(st.body.banner, /\S/);
  assert.equal(st.body.api.service, 'backend');
  assert.equal(st.body.api.pid, api.pid);
  const html = await (await fetch(`http://127.0.0.1:${webPort}/`)).text();
  assert.ok(html.includes(st.body.banner));
  await stop(web);
  await stop(api);
});

test('all.mjs runs backend and web together', async () => {
  const [apiPort, webPort] = [await freePort(), await freePort()];
  const all = await start('all.mjs', {
    PLENUM_PORT_DB: String(await freePort()),
    PLENUM_PORT_API: String(apiPort),
    PLENUM_URL_API: `http://localhost:${apiPort}`,
    PLENUM_PORT_WEB: String(webPort),
    HOG_MB: '1',
  });
  // "listening" may come from either child first; wait for both.
  let st;
  for (let i = 0; i < 50; i += 1) {
    st = await getJson(`http://127.0.0.1:${webPort}/status`).catch(() => null);
    if (st?.body?.api?.service === 'backend') break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(st.body.api.service, 'backend');
  await stop(all);
  await new Promise((r) => setTimeout(r, 300));
  await assert.rejects(fetch(`http://127.0.0.1:${apiPort}/whoami`));
});

test('RSS grows with HOG_MB', async () => {
  const rss = async (mb) => {
    const db = await start('db.mjs', { PLENUM_PORT_DB: String(await freePort()), HOG_MB: String(mb) });
    const kb = Number(execFileSync('ps', ['-o', 'rss=', '-p', String(db.pid)], { encoding: 'utf8' }).trim());
    await stop(db);
    return kb / 1024;
  };
  const [small, big] = [await rss(10), await rss(80)];
  assert.ok(big - small >= 40, `HOG_MB=80 rss ${big.toFixed(1)} MB vs HOG_MB=10 rss ${small.toFixed(1)} MB`);
});

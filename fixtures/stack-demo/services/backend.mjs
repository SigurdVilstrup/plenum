// HTTP API: /health pings the db, /whoami says which checkout and slot this process runs from.
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import { hog, onStop, slot } from './hog.mjs';

const port = Number(process.env.PLENUM_PORT_API);
const dbPort = Number(process.env.PLENUM_PORT_DB);
const hogMb = hog(60);
let branch = null;
try { branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { /* not a checkout */ }

function pingDb() {
  return new Promise((resolve) => {
    const sock = net.connect(dbPort, '127.0.0.1', () => sock.write('PING\n'));
    const done = (ok) => { sock.destroy(); resolve(ok); };
    sock.setTimeout(1000, () => done(false));
    sock.once('data', (d) => done(String(d).trim() === 'PONG'));
    sock.once('error', () => done(false));
  });
}

const whoami = () => ({ service: 'backend', cwd: process.cwd(), slot: slot(), branch, hogMb, dbPort, pid: process.pid });

const server = http.createServer(async (req, res) => {
  const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (req.url === '/health') {
    const db = await pingDb();
    return send(db ? 200 : 503, { ok: db, db, dbPort });
  }
  if (req.url === '/whoami') return send(200, whoami());
  return send(404, { error: 'not found' });
});
// READY_DELAY_MS (tests): listen this much later, so a slow start can be observed.
setTimeout(() => {
  server.listen(port, () => console.log(`backend listening on ${port} (db ${dbPort}, hog ${hogMb} MB, pid ${process.pid})`));
}, Number(process.env.READY_DELAY_MS) || 0);
onStop(() => server.close());

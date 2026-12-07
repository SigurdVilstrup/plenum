// Tiny TCP key/value store: PING -> PONG, SET k v -> OK, GET k -> v (or NIL).
import net from 'node:net';
import { hog, onStop } from './hog.mjs';

const port = Number(process.env.PLENUM_PORT_DB);
const hogMb = hog(30);
const store = new Map();

const server = net.createServer((sock) => {
  let buf = '';
  sock.setEncoding('utf8');
  sock.on('data', (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const [cmd, key, ...rest] = buf.slice(0, nl).trim().split(' ');
      buf = buf.slice(nl + 1);
      const verb = cmd.toUpperCase();
      if (verb === 'PING') sock.write('PONG\n');
      else if (verb === 'SET') { store.set(key, rest.join(' ')); sock.write('OK\n'); }
      else if (verb === 'GET') sock.write(`${store.get(key) ?? 'NIL'}\n`);
      else sock.write('ERR\n');
    }
  });
  sock.on('error', () => {});
});
server.listen(port, () => console.log(`db listening on ${port} (hog ${hogMb} MB, pid ${process.pid})`));
onStop(() => server.close());

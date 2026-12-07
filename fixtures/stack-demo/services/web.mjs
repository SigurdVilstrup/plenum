// HTTP front end: / shows web/banner.txt, /status adds the backend's /whoami from PLENUM_URL_API.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { hog, onStop, slot } from './hog.mjs';

const port = Number(process.env.PLENUM_PORT_WEB);
const apiUrl = process.env.PLENUM_URL_API || '';
const hogMb = hog(50);
// The banner next to this code, so a response proves which checkout's code is running.
const bannerFile = path.join(import.meta.dirname, '..', 'web', 'banner.txt');
const banner = () => { try { return fs.readFileSync(bannerFile, 'utf8').trim(); } catch { return ''; } };
const esc = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

async function api() {
  if (!apiUrl) return { error: 'PLENUM_URL_API not set' };
  try {
    const res = await fetch(`${apiUrl}/whoami`, { signal: AbortSignal.timeout(2000) });
    return await res.json();
  } catch (err) {
    return { error: err.message };
  }
}

const server = http.createServer(async (req, res) => {
  if (req.url === '/status') {
    const body = { service: 'web', cwd: process.cwd(), slot: slot(), banner: banner(), hogMb, pid: process.pid, apiUrl, api: await api() };
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(body));
  }
  if (req.url === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(`<!doctype html><title>stack-demo</title><h1>${esc(banner())}</h1><p>slot ${slot()}</p>`);
  }
  res.writeHead(404);
  res.end();
});
server.listen(port, () => console.log(`web listening on ${port} (api ${apiUrl}, hog ${hogMb} MB, pid ${process.pid})`));
onStop(() => server.close());

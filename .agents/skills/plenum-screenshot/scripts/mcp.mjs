// Call Plenum's MCP tools the way an agent does: `plenum mcp` over stdio, with the demo HOME.
//   const mcp = await openMcp(); const out = await mcp.call('lane.create', {...}); mcp.close();
import { spawn } from 'node:child_process';
import path from 'node:path';
import { SHOT } from './cdp.mjs';

const REPO = path.resolve(import.meta.dirname, '../../../..');

export async function openMcp() {
  const child = spawn(process.execPath, [path.join(REPO, 'bin/plenum.mjs'), 'mcp'], {
    cwd: path.join(SHOT, 'harbor'),
    env: { ...process.env, HOME: path.join(SHOT, 'home'), PLENUM_DISABLE_AUTO_UPDATE: '1' },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const waiting = new Map();
  let buf = '';
  let id = 0;
  child.stdout.on('data', (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      waiting.get(msg.id)?.(msg);
      waiting.delete(msg.id);
    }
  });
  const send = (method, params) => new Promise((resolve) => {
    const n = ++id;
    waiting.set(n, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`);
  });
  await send('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'guide-clip', version: '1' } });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  return {
    async call(name, args) {
      const res = await send('tools/call', { name, arguments: args });
      if (res.error) throw new Error(`${name}: ${res.error.message}`);
      const text = res.result?.content?.map((c) => c.text).join('\n') ?? '';
      if (res.result?.isError) throw new Error(`${name}: ${text}`);
      try { return JSON.parse(text); } catch { return text; }
    },
    close: () => child.kill(),
  };
}

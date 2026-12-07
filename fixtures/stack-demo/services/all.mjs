// Control: the whole app stack (backend + web) in one process tree, the "legacy full stack" run.
import { spawn } from 'node:child_process';
import path from 'node:path';

const kids = ['backend.mjs', 'web.mjs'].map((f) => spawn(process.execPath, [path.join(import.meta.dirname, f)], { stdio: 'inherit' }));
const stop = (code) => { for (const k of kids) k.kill('SIGTERM'); process.exit(code); };
for (const k of kids) k.once('exit', (code) => stop(code ?? 1));
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => stop(0));

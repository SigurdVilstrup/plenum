// App entry. `Plenum --plenum-cli <args>` runs the CLI / MCP server inside this signed process
// (release builds fuse off ELECTRON_RUN_AS_NODE), so only Plenum itself can unwrap the secrets key.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, safeStorage } from 'electron';
import { useSafeStorage } from './lane/secrets.mjs';

// Dev builds share Electron's generic signature: they keep the legacy Keychain item instead.
if (app.isPackaged && process.platform === 'darwin') {
  useSafeStorage({ safeStorage, whenReady: () => app.whenReady(), deleteLegacy: true });
}

// Packaged: no DevTools endpoint in any mode (CLI included). Chromium's parser plus a loose match,
// since it also takes single-dash and `=`-less forms.
const DEBUG_SWITCHES = ['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address'];
const debugFlag = app.isPackaged && (DEBUG_SWITCHES.find((s) => app.commandLine.hasSwitch(s))
  || process.argv.find((a) => /^-{1,2}remote-debugging-/i.test(a)));
const cli = process.argv.indexOf('--plenum-cli');
if (debugFlag) {
  console.error(`Plenum doesn't start with ${String(debugFlag).split('=')[0]}.`);
  app.exit(1);
} else if (cli !== -1) {
  app.dock?.hide();
  app.disableHardwareAcceleration();
  // Own Chromium profile: never share Local State etc. with a running Plenum window.
  app.setPath('userData', path.join(app.getPath('userData'), 'cli'));
  const args = process.argv.slice(cli + 1);
  if (args[0] === 'self-check') {
    selfCheck();
  } else {
    const cliPath = fileURLToPath(new URL('../bin/plenum.mjs', import.meta.url));
    const { runCli } = await import('../bin/plenum.mjs');
    runCli([process.execPath, cliPath, ...args]);
  }
} else {
  if (app.isPackaged && !app.requestSingleInstanceLock()) {
    app.exit(0);
  } else {
    app.on('second-instance', () => {
      const win = BrowserWindow.getAllWindows()[0];
      if (!win) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    });
    await import('./main.mjs');
  }
}

/** release:check: the native terminal module loads and runs under library validation. */
async function selfCheck() {
  const out = { pty: false };
  try {
    const { loadPty, ptyLoadError } = await import('./lane/terminal.mjs');
    const pty = loadPty();
    if (!pty) throw ptyLoadError();
    out.pty = await new Promise((resolve) => {
      let text = '';
      const p = pty.spawn('/bin/echo', ['pty-ok'], { cols: 80, rows: 4 });
      p.onData((d) => { text += d; });
      p.onExit(() => resolve(text.includes('pty-ok')));
    });
  } catch (err) {
    out.ptyError = String(err?.message || err);
  }
  process.stdout.write(`${JSON.stringify(out)}\n`, () => app.exit(out.pty ? 0 : 1));
}

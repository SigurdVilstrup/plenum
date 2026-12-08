// Lane terminal view: one xterm instance, themed from the app's design tokens.
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { findUrlMatches, findWrappedBufferLinks, normalizeCssColor, safeOpenHttpUrl } from './lane-term-helpers.js';

export { findUrlMatches, findWrappedBufferLinks, normalizeCssColor, safeOpenHttpUrl };

function mix(a, b, pct) {
  return `color-mix(in srgb, ${a} ${pct}%, ${b})`;
}

/** Resolve any CSS colour (incl. color-mix / var) to rgb()/rgba() via the browser. */
function resolveColor(probe, value, ctx2d) {
  probe.style.color = '';
  probe.style.color = value;
  const computed = getComputedStyle(probe).color || value;
  return normalizeCssColor(computed, ctx2d);
}

/** xterm theme from tokens. ANSI hues come from the status colours; whites/blacks from ink + surfaces. */
export function themeFromTokens(probe, ctx2d = null) {
  const cs = getComputedStyle(document.documentElement);
  const t = (name) => cs.getPropertyValue(name).trim();
  const c = (v) => resolveColor(probe, v, ctx2d);
  const light = c(t('--canvas')).match(/\d+/g)?.slice(0, 3).reduce((s, n) => s + Number(n), 0) > 382;
  const ink = t('--ink');
  const bg = t('--surface-1');
  // On a light canvas, darken the bright hues so yellow / white stay readable.
  const tone = (v) => (light ? mix(v, '#000', 72) : v);
  // Fixed ANSI hues (lane colours change per theme, and programs colour output by meaning).
  // Red / green / yellow follow the status tokens; the rest are fixed, darker on a light canvas.
  const hue = (darkBg, lightBg) => c(light ? lightBg : darkBg);
  return {
    background: c(bg),
    foreground: c(t('--ink-muted')),
    cursor: c(ink),
    cursorAccent: c(bg),
    selectionBackground: c(mix(t('--primary'), 'transparent', light ? 38 : 44)),
    selectionInactiveBackground: c(mix(t('--primary'), 'transparent', light ? 22 : 26)),
    black: c(light ? t('--ink-muted') : t('--surface-3')),
    brightBlack: c(light ? t('--ink-subtle') : t('--ink-tertiary')),
    red: c(tone(t('--danger'))),
    brightRed: c(light ? mix(t('--danger'), '#000', 85) : t('--danger')),
    green: c(tone(t('--success'))),
    brightGreen: c(light ? mix(t('--success'), '#000', 85) : t('--success')),
    yellow: c(light ? mix(t('--warning'), '#000', 55) : t('--warning')),
    brightYellow: c(light ? mix(t('--warning'), '#000', 70) : t('--warning')),
    blue: hue('#6f8cff', '#2f4fd0'),
    brightBlue: hue('#9db1ff', '#3d5ee0'),
    magenta: hue('#c678dd', '#9a3fb3'),
    brightMagenta: hue('#e09cf0', '#b04fcc'),
    cyan: hue('#56b6c2', '#16808d'),
    brightCyan: hue('#7fd3dd', '#1a96a5'),
    white: c(light ? t('--ink-subtle') : t('--ink-muted')),
    brightWhite: c(light ? t('--ink') : ink),
  };
}

/**
 * @param {HTMLElement} host
 * @param {{ onInput: (data: string) => void, onResize: (cols: number, rows: number) => void, onOpenLink?: (url: string) => void }} hooks
 */
export function createLaneTerm(host, { onInput, onResize, onOpenLink }) {
  const probe = document.createElement('span');
  probe.hidden = true;
  host.parentElement.appendChild(probe);
  const ctx2d = document.createElement('canvas').getContext('2d');
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const cs = getComputedStyle(document.documentElement);
  const term = new Terminal({
    fontFamily: cs.getPropertyValue('--mono').trim() || 'monospace',
    fontSize: 12,
    lineHeight: 1.2,
    scrollback: 5000,
    cursorBlink: !reduced.matches,
    allowProposedApi: false,
    macOptionIsMeta: true,
    theme: themeFromTokens(probe, ctx2d),
    linkHandler: {
      activate: (_event, uri) => safeOpenHttpUrl(uri, onOpenLink),
    },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(host);
  term.registerLinkProvider({
    provideLinks(bufferLineNumber, callback) {
      const buf = term.buffer.active;
      const cur = buf.getLine(bufferLineNumber - 1);
      if (!cur) { callback(undefined); return; }
      // Emit links once on the first line of any wrapped block so wrapped URLs stay whole.
      if (cur.isWrapped) { callback(undefined); return; }
      const rows = [];
      let y = bufferLineNumber;
      while (y <= buf.length) {
        const line = buf.getLine(y - 1);
        if (!line) break;
        if (y > bufferLineNumber && !line.isWrapped) break;
        const cells = [];
        for (let col = 0; col < line.length; col += 1) {
          const cell = line.getCell(col);
          cells.push({ chars: cell ? cell.getChars() : '', width: cell ? cell.getWidth() : 1 });
        }
        rows.push({ y, cells });
        y += 1;
      }
      const links = findWrappedBufferLinks(rows);
      if (!links.length) { callback(undefined); return; }
      callback(links.map((l) => ({
        range: l.range,
        text: l.text,
        decorations: { pointerCursor: true, underline: true },
        activate: (_event, uri) => safeOpenHttpUrl(uri, onOpenLink),
      })));
    },
  });
  term.onData((d) => onInput(d));
  term.onResize(({ cols, rows }) => onResize(cols, rows));
  // ⌘ shortcuts belong to the app (palette, tabs, menu copy/paste); let them bubble.
  term.attachCustomKeyEventHandler((e) => !e.metaKey);

  const refit = () => {
    // Hidden drawer (new tab, closed) has no size; fitting would collapse to 0×0.
    if (!host.offsetWidth || !host.offsetHeight) return;
    try { fit.fit(); } catch { /* not rendered yet */ }
  };
  const ro = new ResizeObserver(refit);
  ro.observe(host);
  const retheme = () => {
    term.options.theme = themeFromTokens(probe, ctx2d);
    term.options.fontFamily = getComputedStyle(document.documentElement).getPropertyValue('--mono').trim() || 'monospace';
  };
  const mo = new MutationObserver(retheme);
  // applyTheme / applyPrefs set these on <html>; system dark-mode flips land here too.
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-chroma', 'data-font'] });
  let paused = false;
  const syncCursorBlink = () => {
    // Blinking cursor schedules paints forever; stop when the window/drawer is
    // hidden or the user asked for reduced motion.
    const hide = typeof document !== 'undefined' && document.hidden;
    term.options.cursorBlink = !reduced.matches && !hide && !paused;
  };
  reduced.addEventListener('change', syncCursorBlink);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', syncCursorBlink);
  }
  syncCursorBlink();

  return {
    term,
    refit,
    syncCursorBlink,
    setPaused(next) {
      paused = Boolean(next);
      syncCursorBlink();
    },
    /** Wipe screen + scrollback and set input mode for the lane being shown. */
    reset({ input }) {
      term.reset();
      term.options.disableStdin = !input;
      // Output-only view: hide the cursor so it doesn't read as a prompt.
      if (!input) term.write('\u001b[?25l');
    },
    write: (d) => {
      if (paused) return;
      term.write(d);
    },
    hasFocus: () => host.contains(document.activeElement),
    selection: () => term.getSelection(),
    paste: (text) => term.paste(text),
    focus: () => term.focus(),
  };
}

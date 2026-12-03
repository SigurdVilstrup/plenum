// Lane terminal view: one xterm instance, themed from the app's design tokens.
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';

function mix(a, b, pct) {
  return `color-mix(in srgb, ${a} ${pct}%, ${b})`;
}

/** Resolve any CSS colour (incl. color-mix / var) to rgb() via the browser. */
function resolveColor(probe, value) {
  probe.style.color = '';
  probe.style.color = value;
  return getComputedStyle(probe).color || value;
}

/** xterm theme from tokens. ANSI hues come from the status colours; whites/blacks from ink + surfaces. */
export function themeFromTokens(probe) {
  const cs = getComputedStyle(document.documentElement);
  const t = (name) => cs.getPropertyValue(name).trim();
  const light = resolveColor(probe, t('--canvas')).match(/\d+/g)?.slice(0, 3).reduce((s, n) => s + Number(n), 0) > 382;
  const ink = t('--ink');
  const bg = t('--surface-1');
  const c = (v) => resolveColor(probe, v);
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
    selectionBackground: c(mix(t('--primary'), 'transparent', 35)),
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
 * @param {{ onInput: (data: string) => void, onResize: (cols: number, rows: number) => void }} hooks
 */
export function createLaneTerm(host, { onInput, onResize }) {
  const probe = document.createElement('span');
  probe.hidden = true;
  host.parentElement.appendChild(probe);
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
    theme: themeFromTokens(probe),
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(host);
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
    term.options.theme = themeFromTokens(probe);
    term.options.fontFamily = getComputedStyle(document.documentElement).getPropertyValue('--mono').trim() || 'monospace';
  };
  const mo = new MutationObserver(retheme);
  // applyTheme / applyPrefs set these on <html>; system dark-mode flips land here too.
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-chroma', 'data-font'] });
  reduced.addEventListener('change', () => { term.options.cursorBlink = !reduced.matches; });

  return {
    term,
    refit,
    /** Wipe screen + scrollback and set input mode for the lane being shown. */
    reset({ input }) {
      term.reset();
      term.options.disableStdin = !input;
      // Output-only view: hide the cursor so it doesn't read as a prompt.
      if (!input) term.write('\u001b[?25l');
    },
    write: (d) => term.write(d),
    hasFocus: () => host.contains(document.activeElement),
    selection: () => term.getSelection(),
    paste: (text) => term.paste(text),
    focus: () => term.focus(),
  };
}

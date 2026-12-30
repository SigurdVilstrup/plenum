// Colours for the Plenum mark: gradient stops that follow the accent (--primary) and theme.

const DEFAULT_DARK_STOPS = [
  [0, 0xdb, 0xe4, 0xff],
  [0.5, 0x63, 0x66, 0xf1],
  [1, 0x7c, 0x3a, 0xed],
];

const DEFAULT_LIGHT_STOPS = [
  [0, 0x7b, 0x84, 0xf2],
  [0.5, 0x4f, 0x46, 0xe5],
  [1, 0x5b, 0x21, 0xb6],
];

/** Parse `#rgb`, `#rrggbb`, or `rgb(r, g, b)` into `[r, g, b]`, or `null`. */
export function parseCssColor(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return null;
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3 && /^[0-9a-f]{3}$/.test(hex)) {
      return [
        parseInt(hex[0] + hex[0], 16),
        parseInt(hex[1] + hex[1], 16),
        parseInt(hex[2] + hex[2], 16),
      ];
    }
    if (hex.length === 6 && /^[0-9a-f]{6}$/.test(hex)) {
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
      ];
    }
    return null;
  }
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(s);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])].map((n) => Math.max(0, Math.min(255, n)));
}

function mixRgb(a, b, t) {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

/**
 * Derive 3 vertical gradient stops (`[pos, r, g, b]`) for the Plenum mark.
 * Uses the canonical lavender forge stops when `--primary` is `#5e6ad2`,
 * and harmonizes cleanly with all other Plenum chromas.
 */
export function deriveMarkStops(primaryCss, theme = 'dark') {
  const isLight = theme === 'light';
  const rgb = parseCssColor(primaryCss);
  if (!rgb || (rgb[0] === 0x5e && rgb[1] === 0x6a && rgb[2] === 0xd2)) {
    return isLight ? DEFAULT_LIGHT_STOPS : DEFAULT_DARK_STOPS;
  }
  const top = isLight ? mixRgb(rgb, [255, 255, 255], 0.16) : mixRgb(rgb, [255, 255, 255], 0.34);
  const mid = isLight ? mixRgb(rgb, [0, 0, 0], 0.08) : rgb;
  const bot = isLight ? mixRgb(rgb, [0, 0, 0], 0.34) : mixRgb(rgb, [0, 0, 0], 0.30);
  return [
    [0, ...top],
    [0.48, ...mid],
    [1, ...bot],
  ];
}

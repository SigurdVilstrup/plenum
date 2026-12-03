// Standalone Plenum glyph dot-field animation (welcome coalesce + loading pulse).
// Pure math/sampling helpers live here so unit tests run cleanly in Node without DOM.

export const MARK_PATH = 'M12.50,6.00 L11.24,6.29 L9.98,6.97 L8.91,8.13 L8.23,10.27 L8.23,12.01 L8.91,14.05 L9.88,15.22 L11.63,16.09 L12.99,16.28 L30.74,16.19 L32.58,16.57 L33.55,17.16 L53.54,17.16 L51.50,16.38 L41.22,16.38 L38.99,15.60 L37.63,14.44 L36.75,12.99 L36.17,9.78 L35.40,8.13 L34.33,7.07 L32.49,6.19 L31.42,6.00 Z M10.07,15.31 L11.04,15.90 L12.99,16.28 L30.74,16.19 L32.00,16.38 L33.75,17.25 L34.72,18.22 L35.49,19.68 L35.78,21.04 L35.69,22.88 L35.20,24.24 L34.13,25.60 L32.68,26.47 L31.81,26.66 L12.99,26.66 L11.63,26.96 L10.17,27.83 L37.72,27.83 L38.99,26.96 L40.73,26.47 L51.60,26.47 L53.05,26.08 L54.22,25.31 L55.28,23.85 L55.67,22.69 L55.77,20.84 L55.09,18.71 L53.44,17.06 L51.50,16.38 L41.22,16.38 L39.76,15.99 L38.60,15.31 Z M33.55,25.99 L31.81,26.66 L12.99,26.66 L11.92,26.86 L9.98,27.93 L9.01,29.09 L8.23,31.32 L8.43,33.75 L9.01,35.01 L9.88,35.98 L11.14,36.75 L12.79,37.14 L31.22,37.14 L32.39,37.43 L33.65,38.21 L53.63,38.21 L52.57,37.63 L51.40,37.34 L40.73,37.34 L39.47,37.04 L38.31,36.46 L37.14,35.49 L36.27,34.23 L35.78,32.58 L35.88,30.74 L36.56,29.09 L37.63,27.83 L39.47,26.76 L40.73,26.47 L51.60,26.47 L53.15,25.99 Z M10.46,36.37 L11.14,36.75 L12.79,37.14 L31.22,37.14 L32.10,37.34 L33.84,38.31 L35.10,39.86 L35.69,41.41 L35.78,43.54 L35.40,45.00 L34.52,46.36 L33.55,47.13 L32.00,47.72 L12.31,47.81 L11.24,48.10 L10.27,48.69 L38.01,48.69 L39.28,47.91 L40.83,47.52 L51.79,47.52 L53.83,46.75 L54.99,45.49 L55.67,43.84 L55.67,41.31 L54.90,39.47 L53.25,37.92 L51.40,37.34 L40.73,37.34 L39.47,37.04 L38.21,36.37 Z M33.94,46.84 L32.78,47.52 L31.13,47.81 L11.82,47.91 L9.98,48.88 L8.72,50.53 L8.23,52.47 L8.52,54.80 L9.10,55.96 L10.27,57.13 L11.63,57.81 L12.60,58.00 L31.13,58.00 L32.10,57.81 L33.26,57.32 L34.72,56.06 L35.59,54.41 L36.27,50.82 L37.04,49.56 L38.50,48.30 L40.83,47.52 L51.79,47.52 L53.63,46.84 Z';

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

export function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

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
 * Derive 3 vertical gradient stops (`[pos, r, g, b]`) for the dot glyph.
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

export function lerpMarkColor(t, stops = DEFAULT_DARK_STOPS) {
  const clamped = Math.max(0, Math.min(1, t));
  let a = stops[0];
  let b = stops[1];
  if (clamped > stops[1][0]) {
    a = stops[1];
    b = stops[2];
  }
  const u = (clamped - a[0]) / (b[0] - a[0] || 1);
  const r = (a[1] + (b[1] - a[1]) * u) | 0;
  const g = (a[2] + (b[2] - a[2]) * u) | 0;
  const bl = (a[3] + (b[3] - a[3]) * u) | 0;
  return `rgb(${r},${g},${bl})`;
}

function rgba(rgb, alpha) {
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`;
}

/**
 * Derive wide, low-intensity radial bloom layers matching the active mark palette.
 */
export function deriveGlowLayers(stops = DEFAULT_DARK_STOPS, theme = 'dark') {
  const isLight = theme === 'light';
  const mid = stops[1].slice(1, 4);
  const bot = stops[2].slice(1, 4);
  const bridge = stops === DEFAULT_DARK_STOPS ? [0x5e, 0x6a, 0xd2] : mixRgb(mid, bot, 0.35);
  return [
    {
      radius: 340,
      stops: [
        [0, rgba(mid, isLight ? 0.08 : 0.12)],
        [0.35, rgba(bridge, isLight ? 0.048 : 0.075)],
        [0.68, rgba(bot, isLight ? 0.018 : 0.03)],
        [1, rgba(bot, 0)],
      ],
    },
    {
      radius: 460,
      stops: [
        [0, rgba(bot, isLight ? 0.03 : 0.045)],
        [0.55, rgba(bridge, isLight ? 0.012 : 0.018)],
        [1, rgba(bridge, 0)],
      ],
    },
  ];
}

function markColorAt(lx, ly, stops) {
  return lerpMarkColor(ly * 0.75 + lx * 0.25, stops);
}

/** Sample normalized glyph coordinates (`0..1`) from an RGBA bitmap buffer. */
export function sampleHomesFromData(data, pixelSize, step) {
  const homes = [];
  const half = step / 2;
  for (let y = half; y < pixelSize; y += step) {
    for (let x = half; x < pixelSize; x += step) {
      const i = (((y | 0) * pixelSize) + (x | 0)) * 4;
      if (data[i + 3] < 128) continue;
      homes.push({ lx: x / pixelSize, ly: y / pixelSize });
    }
  }
  return homes;
}

function sampleBrowserHomes(pixelSize, step) {
  const off = document.createElement('canvas');
  off.width = pixelSize;
  off.height = pixelSize;
  const o = off.getContext('2d');
  if (!o || typeof Path2D === 'undefined') return [];
  o.setTransform(pixelSize / 64, 0, 0, pixelSize / 64, 0, 0);
  o.fillStyle = '#fff';
  o.fill(new Path2D(MARK_PATH));
  const data = o.getImageData(0, 0, pixelSize, pixelSize).data;
  return sampleHomesFromData(data, pixelSize, step);
}

const NOOP_FIELD = {
  setActive() {},
  setMode() {},
  playAssemble() {},
  refreshTheme() {},
  isActive() { return false; },
  isRunning() { return false; },
  destroy() {},
};

/**
 * Create a lifecycle-managed dot-glyph field for `#empty` or `#loading`.
 * Stops rAF whenever hidden, settled, or under `prefers-reduced-motion: reduce`.
 */
export function createMarkField({
  stage,
  slot,
  canvas,
  mode: initialMode = 'welcome',
  getPrimaryColor = () => {
    if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return '#5e6ad2';
    return getComputedStyle(document.documentElement).getPropertyValue('--primary') || '#5e6ad2';
  },
  getTheme = () => (typeof document !== 'undefined' ? document.documentElement.dataset.theme || 'dark' : 'dark'),
  reducedMotion,
  raf = (cb) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : 0),
  cancelRaf = (id) => { if (typeof cancelAnimationFrame === 'function' && id) cancelAnimationFrame(id); },
  now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  sampleHomes = sampleBrowserHomes,
} = {}) {
  const ctx = canvas?.getContext?.('2d', { alpha: true });
  if (!stage || !slot || !canvas || !ctx) return NOOP_FIELD;

  const mql = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;
  let reduce = typeof reducedMotion === 'function'
    ? Boolean(reducedMotion())
    : Boolean(reducedMotion ?? mql?.matches);

  let active = false;
  let mode = initialMode;
  let dpr = 1;
  let W = 0;
  let H = 0;
  let dots = [];
  let homesCache = null;
  let rafId = 0;
  let running = false;
  let curNow = now();
  let stops = deriveMarkStops(getPrimaryColor(), getTheme());
  let glowLayers = deriveGlowLayers(stops, getTheme());
  const mark = { cx: 0, cy: 0, scale: 96 };
  const pointer = { x: 0, y: 0, active: false };
  const intro = { t0: 0, active: false };

  let pendingActivate = false;

  function syncReducedMotion() {
    reduce = typeof reducedMotion === 'function'
      ? Boolean(reducedMotion())
      : Boolean(reducedMotion ?? mql?.matches);
    if (reduce) {
      intro.active = false;
      pointer.active = false;
      stopLoop();
      if (active) settleAndDraw();
    } else if (active && mode === 'loading') {
      startLoop();
    }
  }

  function stopLoop() {
    running = false;
    if (rafId) {
      cancelRaf(rafId);
      rafId = 0;
    }
  }

  function startLoop() {
    if (!active || reduce || running) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    running = true;
    rafId = raf(tick);
  }

  function ensureLayout({ resetPositions = false } = {}) {
    const sRect = stage.getBoundingClientRect();
    const gRect = slot.getBoundingClientRect();
    if (!sRect || sRect.width <= 0 || sRect.height <= 0) return false;

    W = sRect.width;
    H = sRect.height;
    dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    mark.scale = gRect && gRect.width > 0 ? gRect.width : 96;
    mark.cx = gRect && gRect.width > 0 ? (gRect.left - sRect.left) + mark.scale * 0.5 : W * 0.5;
    mark.cy = gRect && gRect.height > 0 ? (gRect.top - sRect.top) + mark.scale * 0.5 : H * 0.35;

    if (!homesCache) homesCache = sampleHomes(210, 3);
    if (!dots.length || resetPositions) {
      dots = homesCache.map((h, idx) => {
        const hx = mark.cx + (h.lx - 0.5) * mark.scale;
        const hy = mark.cy + (h.ly - 0.5) * mark.scale;
        return {
          lx: h.lx,
          ly: h.ly,
          hx,
          hy,
          sx: hx,
          sy: hy,
          x: hx,
          y: hy,
          phase: idx * 0.09 + Math.random() * 1.5,
          delay: Math.random() * 440,
          alpha: 1,
          color: markColorAt(h.lx, h.ly, stops),
        };
      });
    } else {
      for (let i = 0; i < dots.length; i += 1) {
        const d = dots[i];
        d.hx = mark.cx + (d.lx - 0.5) * mark.scale;
        d.hy = mark.cy + (d.ly - 0.5) * mark.scale;
        if (!intro.active && mode !== 'loading' && !pointer.active) {
          d.x = d.hx;
          d.y = d.hy;
        }
      }
    }
    return true;
  }

  function settleAndDraw() {
    if (!ensureLayout()) return;
    intro.active = false;
    for (let i = 0; i < dots.length; i += 1) {
      dots[i].x = dots[i].hx;
      dots[i].y = dots[i].hy;
      dots[i].alpha = 1;
    }
    draw();
  }

  function playAssemble() {
    if (!active) return;
    if (!ensureLayout({ resetPositions: true })) return;
    if (reduce) {
      settleAndDraw();
      return;
    }
    intro.t0 = now();
    intro.active = true;
    for (let i = 0; i < dots.length; i += 1) {
      const d = dots[i];
      const ang = Math.random() * Math.PI * 2;
      const rad = 90 + Math.random() * 200;
      d.sx = mark.cx + Math.cos(ang) * rad;
      d.sy = mark.cy + Math.sin(ang) * rad;
      d.delay = Math.random() * 440;
      d.x = d.sx;
      d.y = d.sy;
      d.alpha = 0.22;
    }
    draw();
    startLoop();
  }

  function drawGlow(strength) {
    if (strength <= 0.01 || typeof ctx.createRadialGradient !== 'function') return;
    const bloomScale = Math.max(1, Math.min(1.25, Math.min(W, H) / 600));
    ctx.globalAlpha = strength;
    for (let i = 0; i < glowLayers.length; i += 1) {
      const layer = glowLayers[i];
      const radius = layer.radius * bloomScale;
      const grad = ctx.createRadialGradient(mark.cx, mark.cy, 0, mark.cx, mark.cy, radius);
      for (let j = 0; j < layer.stops.length; j += 1) {
        grad.addColorStop(layer.stops[j][0], layer.stops[j][1]);
      }
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(mark.cx, mark.cy, radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function draw() {
    if (W <= 0 || H <= 0) return;
    ctx.clearRect(0, 0, W, H);
    const elapsed = curNow - intro.t0;
    let introDone = true;
    let glowStrength = 1;
    if (mode === 'loading' && !reduce) {
      glowStrength = 0.78 + 0.22 * Math.sin(curNow * 0.0022);
    } else if (intro.active && !reduce) {
      const raw = Math.max(0, Math.min(1, elapsed / 1300));
      glowStrength = 0.25 + 0.75 * easeOutCubic(raw);
    }
    drawGlow(glowStrength);

    const r = 90;
    const r2 = r * r;
    const pull = 6;

    for (let i = 0; i < dots.length; i += 1) {
      const d = dots[i];
      let tx = d.hx;
      let ty = d.hy;

      if (mode === 'loading' && !reduce) {
        const t = curNow * 0.0032;
        const wave = Math.sin(t + d.phase) * 3.2;
        const ang = t * 0.45 + d.phase;
        tx = d.hx + Math.cos(ang) * (2.5 + wave);
        ty = d.hy + Math.sin(ang) * (2.5 + wave);
        d.x += (tx - d.x) * 0.14;
        d.y += (ty - d.y) * 0.14;
        d.alpha = 0.72 + 0.28 * Math.sin(t + d.phase);
      } else if (intro.active && !reduce) {
        const local = (elapsed - d.delay) / 980;
        const p = local <= 0 ? 0 : local >= 1 ? 1 : easeOutCubic(local);
        if (p < 1) introDone = false;
        d.x = d.sx + (d.hx - d.sx) * p;
        d.y = d.sy + (d.hy - d.sy) * p;
        d.alpha = 0.22 + 0.78 * p;
      } else {
        if (pointer.active && !reduce && mode === 'welcome') {
          const dx = pointer.x - d.hx;
          const dy = pointer.y - d.hy;
          const dist2 = dx * dx + dy * dy;
          if (dist2 < r2 && dist2 > 0.001) {
            const dist = Math.sqrt(dist2);
            const s = pull * Math.pow(1 - dist / r, 0.8);
            tx = d.hx + (dx / dist) * s;
            ty = d.hy + (dy / dist) * s;
          }
        }
        d.tx = tx;
        d.ty = ty;
        d.x += (tx - d.x) * 0.12;
        d.y += (ty - d.y) * 0.12;
        d.alpha = 1;
      }

      if (d.alpha <= 0.01) continue;
      ctx.globalAlpha = d.alpha;
      ctx.beginPath();
      ctx.fillStyle = d.color;
      ctx.arc(d.x, d.y, 0.58, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    if (intro.active && introDone) intro.active = false;
  }

  function settled() {
    if (intro.active || (mode === 'loading' && !reduce)) return false;
    for (let i = 0; i < dots.length; i += 1) {
      const d = dots[i];
      const tx = d.tx ?? d.hx;
      const ty = d.ty ?? d.hy;
      const ox = d.x - tx;
      const oy = d.y - ty;
      if (ox * ox + oy * oy > 0.08) return false;
    }
    return true;
  }

  function tick(t) {
    if (!running || !active) return;
    curNow = typeof t === 'number' ? t : now();
    draw();
    if (!intro.active && (mode !== 'loading' || reduce) && settled()) {
      stopLoop();
      return;
    }
    rafId = raf(tick);
  }

  function setMode(nextMode) {
    if (mode === nextMode) return;
    mode = nextMode;
    if (!active) return;
    if (reduce || mode === 'settled') {
      stopLoop();
      settleAndDraw();
      return;
    }
    if (mode === 'loading') {
      intro.active = false;
      ensureLayout();
      startLoop();
      return;
    }
    playAssemble();
  }

  function activateCurrentMode() {
    if (reduce || mode === 'settled') {
      stopLoop();
      settleAndDraw();
    } else if (mode === 'loading') {
      intro.active = false;
      draw();
      startLoop();
    } else {
      playAssemble();
    }
  }

  function setActive(nextActive, { replay = false } = {}) {
    const next = Boolean(nextActive);
    if (!next) {
      pendingActivate = false;
      if (!active) return;
      active = false;
      pointer.active = false;
      intro.active = false;
      stopLoop();
      return;
    }
    if (active && !replay && !pendingActivate) return;
    active = true;
    curNow = now();
    if (!ensureLayout({ resetPositions: !dots.length })) {
      pendingActivate = true;
      return;
    }
    pendingActivate = false;
    activateCurrentMode();
  }

  function refreshTheme() {
    const theme = getTheme();
    stops = deriveMarkStops(getPrimaryColor(), theme);
    glowLayers = deriveGlowLayers(stops, theme);
    for (let i = 0; i < dots.length; i += 1) {
      dots[i].color = markColorAt(dots[i].lx, dots[i].ly, stops);
    }
    if (active && !running) draw();
  }

  const onPointerMove = (e) => {
    if (!active || reduce || mode !== 'welcome') return;
    const rect = stage.getBoundingClientRect();
    pointer.x = e.clientX - rect.left;
    pointer.y = e.clientY - rect.top;
    pointer.active = true;
    if (!intro.active) startLoop();
  };

  const onPointerLeave = () => {
    if (!pointer.active) return;
    pointer.active = false;
    if (active && !reduce && mode === 'welcome' && !intro.active) startLoop();
  };

  const onVisibilityChange = () => {
    if (typeof document === 'undefined') return;
    if (document.hidden) {
      stopLoop();
    } else if (active && !reduce && (intro.active || mode === 'loading' || pointer.active)) {
      curNow = now();
      startLoop();
    }
  };

  const onResize = () => {
    if (!active) return;
    if (!ensureLayout()) return;
    if (pendingActivate) {
      pendingActivate = false;
      activateCurrentMode();
      return;
    }
    if (!running) draw();
  };

  stage.addEventListener('pointermove', onPointerMove);
  stage.addEventListener('pointerleave', onPointerLeave);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  let ro = null;
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver((entries) => {
      if (!active) return;
      const entry = entries[0];
      if (!entry || entry.contentRect.width <= 0 || entry.contentRect.height <= 0) return;
      onResize();
    });
    ro.observe(stage);
  } else if (typeof window !== 'undefined') {
    window.addEventListener('resize', onResize);
  }
  mql?.addEventListener?.('change', syncReducedMotion);

  function destroy() {
    setActive(false);
    stage.removeEventListener('pointermove', onPointerMove);
    stage.removeEventListener('pointerleave', onPointerLeave);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    ro?.disconnect();
    if (typeof window !== 'undefined' && !ro) {
      window.removeEventListener('resize', onResize);
    }
    mql?.removeEventListener?.('change', syncReducedMotion);
  }

  return {
    setActive,
    setMode,
    playAssemble,
    refreshTheme,
    isActive: () => active,
    isRunning: () => running,
    destroy,
  };
}

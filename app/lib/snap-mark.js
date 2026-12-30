// The animated Plenum mark used on the New Tab, loading and launch screens.
// The glyph is cut into its five rows. Rows arrive as plain pills, then the joints between
// them grow out of the contact point and snap the pills into the glyph. The loop undoes one
// row at a time on a steady beat; Out reverses the snap and sends the pills away.
// Geometry and keyframes are pure functions so tests can check them without a DOM.

export const MARK_PATH = 'M9.98,6.97 L8.91,8.13 L8.23,10.27 L8.23,12.01 L8.91,14.05 L9.88,15.22 L10.11,15.33 L11.04,15.90 L11.38,15.97 L11.63,16.09 L12.99,16.28 L30.74,16.19 L32.24,16.50 L33.75,17.25 L34.72,18.22 L35.49,19.68 L35.78,21.04 L35.69,22.88 L35.20,24.24 L34.13,25.60 L33.35,26.07 L31.81,26.66 L12.99,26.66 L11.92,26.86 L11.81,26.92 L11.63,26.96 L9.98,27.93 L9.01,29.09 L8.23,31.32 L8.43,33.75 L9.01,35.01 L9.88,35.98 L10.52,36.37 L10.46,36.37 L11.14,36.75 L12.79,37.14 L31.22,37.14 L32.16,37.37 L33.84,38.31 L35.10,39.86 L35.69,41.41 L35.78,43.54 L35.40,45.00 L34.52,46.36 L33.85,46.90 L33.25,47.24 L32.31,47.60 L31.63,47.72 L12.31,47.81 L11.94,47.91 L11.82,47.91 L11.69,47.98 L11.24,48.10 L10.27,48.69 L10.34,48.69 L9.98,48.88 L8.72,50.53 L8.23,52.47 L8.52,54.80 L9.10,55.96 L10.27,57.13 L11.63,57.81 L12.60,58.00 L31.13,58.00 L32.10,57.81 L33.26,57.32 L34.72,56.06 L35.59,54.41 L36.27,50.82 L37.04,49.56 L38.14,48.61 L38.82,48.19 L40.83,47.52 L51.79,47.52 L53.63,46.84 L53.60,46.84 L53.83,46.75 L54.99,45.49 L55.67,43.84 L55.67,41.31 L54.90,39.47 L53.56,38.21 L53.63,38.21 L53.46,38.12 L53.25,37.92 L52.90,37.81 L52.57,37.63 L51.40,37.34 L40.73,37.34 L39.47,37.04 L38.20,36.37 L37.14,35.49 L36.27,34.23 L35.78,32.58 L35.88,30.74 L36.56,29.09 L37.63,27.83 L37.72,27.83 L38.23,27.48 L39.25,26.89 L40.73,26.47 L51.60,26.47 L53.05,26.08 L54.22,25.31 L55.28,23.85 L55.67,22.69 L55.77,20.84 L55.09,18.71 L53.44,17.06 L51.50,16.38 L41.22,16.38 L39.25,15.69 L38.76,15.40 L37.63,14.44 L36.75,12.99 L36.17,9.78 L35.40,8.13 L34.33,7.07 L32.49,6.19 L31.42,6.00 L12.50,6.00 L11.24,6.29 Z';

// Rows read off MARK_PATH: top, bottom, which side the pill sits on, and where its inner round
// end can sit while staying inside the glyph (the notch tips are at x = 35.78).
export const ROWS = [
  { top: 6.0, bottom: 16.28, side: 'L', inner: 36.3 },
  { top: 16.38, bottom: 26.47, side: 'R', inner: 35.78 },
  { top: 26.66, bottom: 37.14, side: 'L', inner: 35.78 },
  { top: 37.34, bottom: 47.52, side: 'R', inner: 35.78 },
  { top: 47.81, bottom: 58.0, side: 'L', inner: 35.9 },
];
/** Left pills arrive from the left, right pills from the right. */
export const DIR = ROWS.map((r) => (r.side === 'L' ? -1 : 1));
/** Where two neighbouring pills touch. */
export const JOINS = ROWS.slice(0, -1).map((r, j) => (r.bottom + ROWS[j + 1].top) / 2);
const CENTRES = ROWS.map((r) => (r.top + r.bottom) / 2);
// Flat mask edges sit this far out in empty space so they never draw a hairline along the glyph.
const MARGIN = 0.8;

const n2 = (v) => Number(v.toFixed(2));

/** Mask outline for one pill: square past the glyph's outer end, round at the inner end. */
export function pillPath({ top, bottom, side, inner }) {
  const r = n2((bottom - top) / 2);
  const t = n2(top - MARGIN);
  const b = n2(bottom + MARGIN);
  if (side === 'L') {
    const cx = n2(inner - r);
    return `M4,${t} L${cx},${t} L${cx},${top} A${r},${r} 0 0 1 ${cx},${bottom} L${cx},${b} L4,${b}Z`;
  }
  const cx = n2(inner + r);
  return `M60,${t} L${cx},${t} L${cx},${top} A${r},${r} 0 0 0 ${cx},${bottom} L${cx},${b} L60,${b}Z`;
}

const tx = (x) => `translate(${x}px, 0px)`;
const B = (v) => `brightness(${v})`;
const REST = { transform: tx(0), opacity: 1, filter: B(1) };
const LAND = 'cubic-bezier(.5,0,.1,1)';
const SNAP = 'cubic-bezier(.2,.9,.25,1)';
const LEAVE = 'cubic-bezier(.6,0,.9,.5)';
const SINE = 'cubic-bezier(.45,0,.55,1)';
const RETRACT = 'cubic-bezier(.5,0,.75,0)';

export const PILL_IN_MS = 480;
export const LOOP_BEAT_MS = 240;
const PILLS = [0, 1, 2, 3, 4];
const JOINTS = [0, 1, 2, 3];
const arrive = (i) => i * 70 + PILL_IN_MS * 0.65;

/**
 * Keyframes per state, as [part, index, keyframes, timing]. Parts: 'pill', 'joint' (the mask
 * that grows a joint) and 'jointFill' (the joint itself, which flashes).
 */
export function snapStates() {
  const beat = LOOP_BEAT_MS;
  const period = 5 * beat;
  const f = (beats) => beats / 5;
  const loopTiming = (delay) => ({ duration: period, iterations: Infinity, delay });
  const outJoint = (j) => j * 45;
  const outPill = (i) => outJoint(Math.min(i, 3)) + 170;
  return {
    // Pills land 70ms apart; a joint snaps once both of its pills are in.
    in: [
      ...PILLS.map((i) => ['pill', i, [
        { transform: tx(DIR[i] * 22), opacity: 0, filter: B(1), easing: LAND },
        { ...REST, filter: B(1.5), offset: 0.65, easing: 'ease-out' },
        REST,
      ], { duration: PILL_IN_MS, delay: i * 70 }]),
      ...JOINTS.map((j) => ['joint', j, [{ transform: 'scale(0)' }, { transform: 'scale(1)' }],
        { duration: 240, delay: arrive(j + 1), easing: SNAP }]),
      ...JOINTS.map((j) => ['jointFill', j, [{ filter: B(1.9) }, { filter: B(1) }],
        { duration: 300, delay: arrive(j + 1), easing: 'ease-out' }]),
    ],
    // A steady beat per row with no pause. Pill i moves only while joints i-1 and i are open;
    // joint j opens with a flash on pill j's beat and snaps shut once pill j+1 has landed.
    loop: [
      ...PILLS.map((i) => ['pill', i, [
        REST,
        { ...REST, offset: f(0.15), easing: 'cubic-bezier(.3,0,.2,1)' },
        { transform: tx(DIR[i] * 4), opacity: 1, filter: B(1.1), offset: f(0.5), easing: 'cubic-bezier(.6,0,.9,.6)' },
        { ...REST, filter: B(1.3), offset: f(0.85), easing: 'ease-out' },
        { ...REST, offset: f(1.6) },
        REST,
      ], loopTiming(i * beat)]),
      ...JOINTS.map((j) => ['joint', j, [
        { transform: 'scale(1)', easing: RETRACT },
        { transform: 'scale(0)', offset: f(0.15) },
        { transform: 'scale(0)', offset: f(1.85), easing: SNAP },
        { transform: 'scale(1)', offset: f(2.1) },
        { transform: 'scale(1)' },
      ], loopTiming(j * beat)]),
      ...JOINTS.map((j) => ['jointFill', j, [
        { filter: B(1) },
        { filter: B(1.4), offset: f(0.08) },
        { filter: B(1), offset: f(0.3) },
        { filter: B(1), offset: f(1.85) },
        { filter: B(1.4), offset: f(1.95) },
        { filter: B(1), offset: f(2.5) },
        { filter: B(1) },
      ], loopTiming(j * beat)]),
    ],
    // From wherever the loop is, every piece eases home and the joints snap shut.
    settle: [
      ...PILLS.map((i) => ['pill', i, [{}, REST], { duration: 260, easing: SNAP }]),
      ...JOINTS.map((j) => ['joint', j, [{}, { transform: 'scale(1)' }], { duration: 240, easing: SNAP }]),
      ...JOINTS.map((j) => ['jointFill', j, [{}, { filter: B(1) }], { duration: 300, easing: 'ease-out' }]),
    ],
    // Joints flash and pull back top to bottom, then each pill leaves once its joints are gone.
    out: [
      ...JOINTS.map((j) => ['jointFill', j, [{ filter: B(1) }, { filter: B(1.9), offset: 0.3 }, { filter: B(1) }],
        { duration: 180, delay: outJoint(j) }]),
      ...JOINTS.map((j) => ['joint', j, [{}, { transform: 'scale(0)' }],
        { duration: 150, delay: outJoint(j) + 40, easing: RETRACT }]),
      ...PILLS.map((i) => ['pill', i, [
        { filter: B(1), easing: 'ease-out' },
        { filter: B(1.5), offset: 0.18, easing: LEAVE },
        { transform: tx(DIR[i] * 22), opacity: 0, filter: B(1) },
      ], { duration: 300, delay: outPill(i) }]),
    ],
  };
}

const SVG_NS = 'http://www.w3.org/2000/svg';
let uid = 0;

function markup(id) {
  const pills = ROWS.map(pillPath);
  const maskPills = pills.map((d) => `<path d="${d}"/>`).join('');
  let defs = `<linearGradient id="${id}g" gradientUnits="userSpaceOnUse" x1="32" y1="6" x2="32" y2="58">`
    + '<stop offset="0"/><stop offset=".5"/><stop offset="1"/></linearGradient>'
    + `<path id="${id}m" d="${MARK_PATH}" fill="url(#${id}g)"/>`;
  pills.forEach((d, i) => { defs += `<clipPath id="${id}p${i}"><path d="${d}"/></clipPath>`; });
  // Joint material only: what lies between two rows and is not already a pill. The pills are
  // cut out 0.4 short of their edge so a joint tucks just over them and leaves no seam.
  defs += `<mask id="${id}np" maskUnits="userSpaceOnUse"><rect width="64" height="64" fill="#fff"/>`
    + `<g fill="#000">${maskPills}</g><g fill="none" stroke="#fff" stroke-width=".8">${maskPills}</g></mask>`;
  JOINS.forEach((y, j) => {
    defs += `<clipPath id="${id}z${j}"><rect x="22" y="${n2(CENTRES[j])}" width="26" height="${n2(CENTRES[j + 1] - CENTRES[j])}"/></clipPath>`
      + `<mask id="${id}j${j}" maskUnits="userSpaceOnUse"><ellipse class="snap-joint" transform-origin="36 ${n2(y)}" cx="36" cy="${n2(y)}" rx="11" ry="7" fill="#fff"/></mask>`;
  });
  const pillEls = pills.map((_, i) => `<g class="snap-pill"><g clip-path="url(#${id}p${i})"><use href="#${id}m"/></g></g>`).join('');
  const jointEls = JOINS.map((_, j) => `<g class="snap-joint-fill" mask="url(#${id}j${j})"><g mask="url(#${id}np)"><g clip-path="url(#${id}z${j})"><use href="#${id}m"/></g></g></g>`).join('');
  return `<defs>${defs}</defs>${pillEls}${jointEls}<use class="snap-whole" href="#${id}m"/>`;
}

const toRgb = ([, r, g, b]) => `rgb(${r}, ${g}, ${b})`;

/**
 * Build the mark inside `slot` and return its controller. `getStops()` returns three
 * [position, r, g, b] gradient stops (see deriveMarkStops).
 */
export function createSnapMark({ slot, getStops, reducedMotion } = {}) {
  if (!slot || typeof document === 'undefined') return NOOP_MARK;
  const id = `snap${uid += 1}-`;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('class', 'snap-mark');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = markup(id);
  slot.replaceChildren(svg);
  const parts = {
    pill: [...svg.querySelectorAll('.snap-pill')],
    joint: [...svg.querySelectorAll('.snap-joint')],
    jointFill: [...svg.querySelectorAll('.snap-joint-fill')],
  };
  const whole = svg.querySelector('.snap-whole');
  const stopEls = [...svg.querySelectorAll('stop')];
  const all = [...parts.pill, ...parts.joint, ...parts.jointFill];
  const states = snapStates();
  const mql = typeof reducedMotion === 'function' ? null : window.matchMedia?.('(prefers-reduced-motion: reduce)');
  // Nobody sees an animation in a hidden window: jump to where it would end instead.
  const reduce = () => (typeof reducedMotion === 'function' ? Boolean(reducedMotion()) : Boolean(mql?.matches))
    || Boolean(document.hidden);
  let current = 'rest';
  let seq = 0;

  function refreshTheme() {
    const stops = getStops?.() || [];
    stopEls.forEach((el, i) => {
      if (!stops[i]) return;
      el.setAttribute('offset', String(stops[i][0]));
      el.setAttribute('stop-color', toRgb(stops[i]));
    });
  }

  // Freeze every piece where it is, so the next state starts from there.
  function freeze() {
    for (const el of all) {
      for (const a of el.getAnimations()) {
        try { a.commitStyles(); } catch { /* not rendered */ }
        a.cancel();
      }
    }
  }

  function showAtRest(visible) {
    freeze();
    for (const el of all) el.removeAttribute('style');
    for (const el of parts.pill) el.style.opacity = visible ? '' : '0';
    for (const el of parts.joint) el.style.transform = visible ? '' : 'scale(0)';
    whole.style.opacity = visible ? '1' : '0';
    current = visible ? 'rest' : 'hidden';
  }

  /** Play 'in' | 'loop' | 'settle' | 'out'. Resolves when it ends ('loop' resolves at once). */
  function play(state) {
    const run = (seq += 1);
    if (reduce()) {
      showAtRest(state !== 'out');
      return Promise.resolve(true);
    }
    freeze();
    whole.style.opacity = '0';
    current = state;
    const anims = states[state].map(([part, i, keyframes, timing]) => parts[part][i].animate(keyframes, { fill: 'both', ...timing }));
    if (state === 'loop') return Promise.resolve(true);
    return Promise.all(anims.map((a) => a.finished)).then(() => {
      if (run !== seq) return false;
      // At rest the real glyph takes over from the pieces.
      if (state !== 'out') showAtRest(true);
      else current = 'hidden';
      return true;
    }, () => false);
  }

  // Turning on reduced motion stops a running animation where it would end.
  mql?.addEventListener?.('change', () => {
    if (!mql.matches || current === 'rest' || current === 'hidden') return;
    seq += 1;
    showAtRest(current !== 'out');
  });

  refreshTheme();
  return {
    play,
    rest: () => { seq += 1; showAtRest(true); },
    hide: () => { seq += 1; showAtRest(false); },
    refreshTheme,
    state: () => current,
  };
}

const NOOP_MARK = {
  play: () => Promise.resolve(false),
  rest() {},
  hide() {},
  refreshTheme() {},
  state: () => 'rest',
};

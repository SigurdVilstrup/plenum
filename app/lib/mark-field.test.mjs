import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MARK_PATH,
  easeOutCubic,
  parseCssColor,
  deriveMarkStops,
  deriveGlowLayers,
  lerpMarkColor,
  sampleHomesFromData,
  createMarkField,
} from './mark-field.js';

function fakeStage(width = 640, height = 420) {
  const listeners = new Map();
  let rect = { left: 0, top: 0, width, height };
  return {
    getBoundingClientRect: () => rect,
    setRect(next) { rect = { left: 0, top: 0, ...next }; },
    addEventListener(type, fn) {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type) || [];
      listeners.set(type, list.filter((x) => x !== fn));
    },
    emit(type, evt) {
      for (const fn of listeners.get(type) || []) fn(evt);
    },
  };
}

function fakeSlot() {
  return {
    getBoundingClientRect: () => ({ left: 272, top: 96, width: 96, height: 96 }),
  };
}

function fakeCanvas({ withGradient = false } = {}) {
  const calls = [];
  const arcs = [];
  const gradients = [];
  const ctx = {
    setTransform() {},
    clearRect() { calls.push('clearRect'); },
    beginPath() {},
    arc(x, y, r) { arcs.push({ x, y, r }); },
    fill() { calls.push('fill'); },
    globalAlpha: 1,
    fillStyle: '',
  };
  if (withGradient) {
    ctx.createRadialGradient = (x0, y0, r0, x1, y1, r1) => {
      const stops = [];
      const grad = { addColorStop(pos, col) { stops.push([pos, col]); } };
      gradients.push({ x0, y0, r0, x1, y1, r1, stops });
      return grad;
    };
  }
  return {
    width: 0,
    height: 0,
    getContext: () => ctx,
    calls,
    arcs,
    gradients,
  };
}

test('MARK_PATH and easeOutCubic endpoints', () => {
  assert.ok(MARK_PATH.startsWith('M12.50,6.00'));
  assert.equal(easeOutCubic(0), 0);
  assert.equal(easeOutCubic(1), 1);
  assert.ok(easeOutCubic(0.5) > 0.5);
});

test('parseCssColor and deriveMarkStops handle default and custom chromas', () => {
  assert.deepEqual(parseCssColor('#5e6ad2'), [94, 106, 210]);
  assert.deepEqual(parseCssColor('#abc'), [0xaa, 0xbb, 0xcc]);
  assert.deepEqual(parseCssColor('rgb(226, 184, 90)'), [226, 184, 90]);
  assert.equal(parseCssColor('invalid'), null);

  const darkDefault = deriveMarkStops('#5e6ad2', 'dark');
  const lightDefault = deriveMarkStops('#5e6ad2', 'light');
  assert.equal(lerpMarkColor(0, darkDefault), 'rgb(219,228,255)');
  assert.equal(lerpMarkColor(0.5, darkDefault), 'rgb(99,102,241)');
  assert.equal(lerpMarkColor(1, darkDefault), 'rgb(124,58,237)');
  assert.notEqual(lerpMarkColor(0, lightDefault), lerpMarkColor(0, darkDefault));

  const darkGlow = deriveGlowLayers(darkDefault, 'dark');
  const lightGlow = deriveGlowLayers(lightDefault, 'light');
  assert.equal(darkGlow.length, 2);
  assert.equal(darkGlow[0].radius, 340);
  assert.equal(darkGlow[1].radius, 460);
  assert.ok(darkGlow[0].stops[0][1].includes(',0.12)'));
  assert.ok(lightGlow[0].stops[0][1].includes(',0.08)'));

  const fairytale = deriveMarkStops('#e2b85a', 'dark');
  assert.deepEqual(fairytale[1], [0.48, 226, 184, 90]);
  assert.ok(fairytale[0][1] >= 226);
  assert.ok(fairytale[2][1] < 226);
});

test('sampleHomesFromData samples opaque pixels at grid centers', () => {
  const size = 4;
  const data = new Uint8ClampedArray(size * size * 4);
  // Make pixel (1,1) and (3,3) opaque; others transparent.
  data[(1 * size + 1) * 4 + 3] = 255;
  data[(3 * size + 3) * 4 + 3] = 200;
  const homes = sampleHomesFromData(data, size, 2);
  assert.deepEqual(homes, [
    { lx: 1 / 4, ly: 1 / 4 },
    { lx: 3 / 4, ly: 3 / 4 },
  ]);
});

test('createMarkField gates rAF and pointer events on active and reducedMotion', () => {
  const stage = fakeStage(640, 420);
  const slot = fakeSlot();
  const canvas = fakeCanvas();
  let nextRafId = 1;
  const scheduled = new Map();
  const cancelled = [];
  let clock = 100;

  const field = createMarkField({
    stage,
    slot,
    canvas,
    mode: 'welcome',
    reducedMotion: () => false,
    sampleHomes: () => [{ lx: 0.5, ly: 0.5 }],
    now: () => clock,
    raf: (cb) => {
      const id = nextRafId++;
      scheduled.set(id, cb);
      return id;
    },
    cancelRaf: (id) => {
      cancelled.push(id);
      scheduled.delete(id);
    },
  });

  // Pointer moves while inactive must not start rAF.
  stage.emit('pointermove', { clientX: 100, clientY: 100 });
  assert.equal(field.isRunning(), false);
  assert.equal(scheduled.size, 0);

  // Activating schedules rAF; repeated setActive(true) is idempotent.
  field.setActive(true);
  assert.equal(field.isActive(), true);
  assert.equal(field.isRunning(), true);
  const firstCount = scheduled.size;
  field.setActive(true);
  assert.equal(scheduled.size, firstCount);

  // Deactivating cancels rAF immediately and stays stopped on pointermove.
  field.setActive(false);
  assert.equal(field.isActive(), false);
  assert.equal(field.isRunning(), false);
  assert.ok(cancelled.length >= 1);
  stage.emit('pointermove', { clientX: 120, clientY: 120 });
  assert.equal(field.isRunning(), false);

  field.destroy();
});

test('createMarkField draws once and never starts rAF under reducedMotion', () => {
  const stage = fakeStage(640, 420);
  const slot = fakeSlot();
  const canvas = fakeCanvas();
  let rafCount = 0;

  const field = createMarkField({
    stage,
    slot,
    canvas,
    mode: 'loading',
    reducedMotion: true,
    sampleHomes: () => [{ lx: 0.25, ly: 0.5 }],
    raf: () => ++rafCount,
    cancelRaf: () => {},
  });

  field.setActive(true);
  assert.equal(field.isActive(), true);
  assert.equal(field.isRunning(), false);
  assert.equal(rafCount, 0);
  assert.ok(canvas.calls.includes('fill'));
  field.destroy();
});

test('createMarkField handles zero-dimension stage safely and activates on non-zero ResizeObserver', () => {
  const stage = fakeStage(0, 0);
  const slot = fakeSlot();
  const canvas = fakeCanvas();
  let roCb = null;
  const prevRo = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(cb) { roCb = cb; }
    observe() {}
    disconnect() {}
  };
  try {
    const field = createMarkField({
      stage,
      slot,
      canvas,
      mode: 'loading',
      reducedMotion: false,
      sampleHomes: () => [{ lx: 0.5, ly: 0.5 }],
      raf: () => 1,
      cancelRaf: () => {},
    });

    field.setActive(true);
    assert.equal(field.isRunning(), false);

    stage.setRect({ width: 640, height: 420 });
    roCb?.([{ contentRect: { width: 640, height: 420 } }]);
    assert.equal(field.isRunning(), true);

    field.setMode('settled');
    assert.equal(field.isRunning(), false);

    field.setMode('loading');
    assert.equal(field.isRunning(), true);

    field.destroy();
    assert.equal(field.isActive(), false);
    assert.equal(field.isRunning(), false);
  } finally {
    globalThis.ResizeObserver = prevRo;
  }
});

test('createMarkField stops rAF after welcome intro settles and after pointer settles', () => {
  const stage = fakeStage(640, 420);
  const slot = fakeSlot();
  const canvas = fakeCanvas();
  let nextRafId = 1;
  const scheduled = new Map();
  let clock = 0;

  const field = createMarkField({
    stage,
    slot,
    canvas,
    mode: 'welcome',
    reducedMotion: false,
    sampleHomes: () => [{ lx: 0.5, ly: 0.5 }],
    now: () => clock,
    raf: (cb) => {
      const id = nextRafId++;
      scheduled.set(id, cb);
      return id;
    },
    cancelRaf: (id) => { scheduled.delete(id); },
  });

  field.setActive(true);
  assert.equal(field.isRunning(), true);

  // Advance clock past max delay (440) + duration (980) so intro settles and stops rAF.
  clock = 2000;
  const firstCb = [...scheduled.values()][0];
  scheduled.clear();
  firstCb(clock);
  assert.equal(field.isRunning(), false);

  // Moving pointer starts rAF, then stops again once dots converge even while pointer rests inside stage.
  stage.emit('pointermove', { clientX: 300, clientY: 140 });
  assert.equal(field.isRunning(), true);
  for (let i = 0; i < 120 && field.isRunning(); i += 1) {
    clock += 16;
    const cb = [...scheduled.values()][0];
    scheduled.clear();
    cb?.(clock);
  }
  assert.equal(field.isRunning(), false);

  field.refreshTheme();
  field.destroy();
});

test('createMarkField renders wide radial glow layers and 0.58px stardust dots', () => {
  const stage = fakeStage(800, 600);
  const slot = fakeSlot();
  const canvas = fakeCanvas({ withGradient: true });

  const field = createMarkField({
    stage,
    slot,
    canvas,
    mode: 'settled',
    reducedMotion: false,
    sampleHomes: () => [{ lx: 0.5, ly: 0.5 }],
    raf: () => 1,
    cancelRaf: () => {},
  });

  field.setActive(true);
  assert.equal(canvas.gradients.length, 2);
  assert.equal(canvas.gradients[0].r1, 340);
  assert.equal(canvas.gradients[1].r1, 460);
  assert.ok(canvas.arcs.some((a) => a.r === 0.58));
  field.destroy();
});

test('createMarkField returns safe NOOP controller when DOM elements are missing', () => {
  const field = createMarkField({});
  assert.equal(field.isActive(), false);
  assert.equal(field.isRunning(), false);
  field.setActive(true);
  field.setMode('loading');
  field.refreshTheme();
  field.destroy();
});

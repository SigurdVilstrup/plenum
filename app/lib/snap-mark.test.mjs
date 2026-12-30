import test from 'node:test';
import assert from 'node:assert/strict';
import { snapStates, pillPath, ROWS, JOINS, DIR, LOOP_BEAT_MS, createSnapMark } from './snap-mark.js';

const states = snapStates();

// Linear read of one keyframe list at local progress p (0..1). Easing never moves a value off a
// flat segment, so this is exact for "is it at rest" checks. Missing values fall back to `rest`.
function valueAt(keyframes, p, prop, rest) {
  const n = keyframes.length;
  const offs = keyframes.map((k, i) => (k.offset ?? (n === 1 ? 1 : i / (n - 1))));
  const vals = keyframes.map((k) => (k[prop] === undefined ? rest : k[prop]));
  if (p <= offs[0]) return vals[0];
  for (let i = 1; i < n; i += 1) {
    if (p <= offs[i]) {
      const span = offs[i] - offs[i - 1] || 1;
      return vals[i - 1] + (vals[i] - vals[i - 1]) * ((p - offs[i - 1]) / span);
    }
  }
  return vals[n - 1];
}
const num = (v, re) => (typeof v === 'number' ? v : Number(re.exec(String(v))?.[1] ?? NaN));
const shift = (kf) => kf.map((k) => ({ ...k, x: k.transform === undefined ? undefined : num(k.transform, /translate\(([-\d.]+)px/) }));
const scale = (kf) => kf.map((k) => ({ ...k, s: k.transform === undefined ? undefined : num(k.transform, /scale\(([-\d.]+)\)/) }));

function sampleLoop(part, index, t, prop, rest, map) {
  const [, , keyframes, timing] = states.loop.find(([p, i]) => p === part && i === index);
  const local = t < timing.delay ? 0 : ((t - timing.delay) % timing.duration) / timing.duration;
  return valueAt(map(keyframes), local, prop, rest);
}

test('every state keeps keyframe offsets in order and inside 0..1', () => {
  for (const [name, list] of Object.entries(states)) {
    for (const [part, i, keyframes] of list) {
      let last = 0;
      for (const k of keyframes) {
        if (k.offset === undefined) continue;
        assert.ok(k.offset >= last && k.offset <= 1, `${name} ${part}[${i}] offset ${k.offset}`);
        last = k.offset;
      }
    }
  }
});

test('in and settle end at rest; out ends with every pill gone', () => {
  for (const name of ['in', 'settle']) {
    for (const [part, , keyframes] of states[name]) {
      const end = keyframes[keyframes.length - 1];
      if (part === 'pill') assert.match(end.transform, /translate\(0px/);
      if (part === 'joint') assert.equal(end.transform, 'scale(1)');
      if ('filter' in end) assert.equal(end.filter, 'brightness(1)');
    }
  }
  for (const [part, , keyframes] of states.out) {
    const end = keyframes[keyframes.length - 1];
    if (part === 'pill') assert.equal(end.opacity, 0);
    if (part === 'joint') assert.equal(end.transform, 'scale(0)');
  }
});

test('loop: a pill only moves while both of its joints are open', () => {
  const period = 5 * LOOP_BEAT_MS;
  for (let t = 0; t <= 2 * period + 4 * LOOP_BEAT_MS; t += 5) {
    for (let i = 0; i < ROWS.length; i += 1) {
      const x = sampleLoop('pill', i, t, 'x', 0, shift);
      if (Math.abs(x) < 1e-6) continue;
      for (const j of [i - 1, i]) {
        if (j < 0 || j >= JOINS.length) continue;
        const s = sampleLoop('joint', j, t, 's', 1, scale);
        assert.ok(s < 1e-6, `t=${t}: pill ${i} is out (${x.toFixed(2)}) while joint ${j} is at ${s.toFixed(2)}`);
      }
    }
  }
});

test('pills slide toward their own side and their masks stay inside the frame', () => {
  assert.deepEqual(DIR, [-1, 1, -1, 1, -1]);
  for (const row of ROWS) {
    const d = pillPath(row);
    assert.match(d, /^M(4|60),/);
    assert.ok(!/NaN/.test(d));
  }
  assert.equal(JOINS.length, 4);
});

test('createSnapMark is a no-op without a slot', async () => {
  const mark = createSnapMark({});
  assert.equal(await mark.play('in'), false);
  assert.equal(mark.state(), 'rest');
});

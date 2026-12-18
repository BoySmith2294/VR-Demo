// ขั้น 24: commands must trigger every time. Synthetic hands; the limits themselves come from real hands (README).
import { describe, expect, it } from 'vitest';
import { createCommandGestures, pinchLimits, COMMAND_GESTURES, COMMAND_TRACKING } from '../src/ui/gesture-profile.js';
import { createVrController, AIM_MEMORY_MS, PINCH_HOLD_MS } from '../src/ui/vr-controller.js';
import { createGestureEngine, DEFAULT_GESTURE_CONFIG } from '../src/core/gesture/index.js';
import { resolveConfig } from '../src/core/contract/config.js';
import { createHandTracker } from '../src/core/tracking/index.js';
import { computePalmCenter } from '../src/core/contract/index.js';
import { createLandmarkFilter } from '../src/core/filter/index.js';
import { checkPlausibility } from '../src/core/validation/index.js';
import { nextHandState } from '../src/core/tracking/state.js';
import { blendHands, createRng, makeFrame, makeHand, makeHandOutput } from './fixtures/synthetic-hand.js';

const DT = 33;
/** Play [landmarks | null (camera missed the hand)] at 30 fps. */
function play(engine, frames, t0 = 0) {
  const events = [];
  let seen = t0;
  frames.forEach((lm, i) => {
    const ts = t0 + i * DT;
    if (lm) seen = ts;
    const hand = makeHandOutput('Right', lm ? 'TRACKED' : 'TEMPORARILY_LOST', lm ?? makeHand('open'), { trackId: 1, timestampMs: seen });
    events.push(...engine.update(makeFrame(ts, { right: hand })).map((e) => `${e.name}:${e.phase}`));
  });
  return events;
}
const rep = (lm, n) => Array(n).fill(lm);
const starts = (ev) => ev.filter((e) => e === 'pinch:start' || e === 'fist:start');

describe('command gestures', () => {
  it('a real-sized pinch (fingertip points ~0.28 palm widths apart) starts; the core limits miss it', () => {
    const lm = makeHand('pinch', { pinchGap: 0 });
    const palm = Math.max(...[[5, 17, 1], [0, 9, 0.7]].map(([a, b, k]) => k * Math.hypot((lm[a].x - lm[b].x) * (16 / 9), lm[a].y - lm[b].y)));
    lm[4] = { ...lm[8], y: lm[8].y + 0.28 * palm };
    expect(starts(play(createGestureEngine(DEFAULT_GESTURE_CONFIG), rep(lm, 10)))).toEqual([]);
    expect(starts(play(createCommandGestures(), rep(lm, 10)))).toEqual(['pinch:start']);
  });

  it('every pose reads right over hand shapes, turns, tilts and noise; open and pointing hands never fire', () => {
    const want = { open: [], point: [], fist: ['fist:start'], fist_thumb_side: ['fist:start'], pinch: ['pinch:start'], pinch_curled: ['pinch:start'] };
    for (const [pose, expected] of Object.entries(want)) {
      let wrong = 0;
      for (let seed = 1; seed <= 100; seed++) {
        const r = createRng(seed);
        const o = { vary: 0.5, yawDeg: r.range(-30, 30), pitchDeg: r.range(-25, 25), rollDeg: r.range(-40, 40), noise: 0.01 };
        const got = starts(play(createCommandGestures(), Array.from({ length: 12 }, (_, i) => makeHand(pose, { ...o, seed, rng: undefined, cx: 0.5 + i * 0.001 }))));
        if (String(got) !== String(expected)) wrong++;
      }
      expect(wrong, pose).toBeLessThanOrEqual(pose === 'open' || pose === 'point' ? 0 : 3);
    }
  });

  it('opening and closing a fist never passes through a pinch', () => {
    const open = makeHand('open');
    for (const kind of ['fist', 'fist_thumb_side']) {
      const fist = makeHand(kind);
      for (const n of [3, 6, 12]) {
        const path = Array.from({ length: n }, (_, i) => blendHands(open, fist, (i + 1) / n));
        const ev = play(createCommandGestures(), [...rep(open, 5), ...path, ...rep(fist, 8), ...path.slice().reverse(), ...rep(open, 5)]);
        expect(starts(ev), `${kind} ${n}`).toEqual(['fist:start']);
        expect(ev.filter((e) => e === 'fist:end')).toHaveLength(1);
      }
    }
  });

  it('a quick pinch (0.2 s at 15 fps) counts although the smoothed points have not closed yet; one shaky raw frame does not drop a held one', () => {
    const open = makeHand('open');
    const pinch = makeHand('pinch');
    const tracker = createHandTracker(resolveConfig(), { createLandmarkFilter, checkPlausibility });
    const engine = createCommandGestures();
    const events = [];
    const feed = (/** @type {any[]} */ lms) => {
      for (const lm of lms) {
        const ts = (frameNo += 1) * 66;
        const det = { sourceIndex: 0, landmarks: lm, worldLandmarks: null, handedness: 'Right', handednessScore: 0.95, wrist: lm[0], palmCenter: computePalmCenter(lm) };
        const { left, right } = tracker.update(/** @type {any} */ ([det]), /** @type {any} */ ({ frameId: frameNo, timestampMs: ts, sourceTimeMs: ts, sourceTimeKind: 'callback', frameWidth: 1280, frameHeight: 720 }));
        events.push(...engine.update(makeFrame(ts, { left, right })).map((e) => `${e.name}:${e.phase}`));
      }
    };
    let frameNo = 0;
    for (let i = 0; i < 10; i++) feed([...rep(open, 8), ...rep(pinch, 3)]);
    feed(rep(open, 4));
    expect(starts(events)).toEqual(Array(10).fill('pinch:start'));

    events.length = 0;
    const shaky = blendHands(pinch, open, 0.35);
    feed([...rep(pinch, 12), shaky, ...rep(pinch, 6), shaky, ...rep(pinch, 6)]);
    expect(events.filter((e) => e.startsWith('pinch'))).toEqual(['pinch:start']);
  });

  it('a held pinch does not turn into a fist while its fingers curl; a clear fist still ends it', () => {
    const open = makeHand('open');
    let dropped = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const r = createRng(seed);
      const o = { vary: 0.5, yawDeg: r.range(-20, 20), pitchDeg: r.range(-20, 20), seed };
      const ev = play(createCommandGestures(), [...rep(open, 4), ...rep(makeHand('pinch', o), 6), ...Array.from({ length: 40 }, (_, i) => makeHand('pinch_curled', { ...o, noise: 0.01, seed: seed * 100 + i }))]);
      if (ev.includes('pinch:end') || ev.includes('fist:start')) dropped++;
    }
    expect(dropped).toBeLessThanOrEqual(2);
    expect(starts(play(createCommandGestures(), [...rep(makeHand('pinch'), 8), ...rep(makeHand('fist'), 8)]))).toEqual(['pinch:start', 'fist:start']);
  });

  it('a hand the camera misses for a moment keeps its gesture; missed for longer it ends; a missed hand starts nothing', () => {
    const fist = makeHand('fist');
    expect(play(createCommandGestures(), [...rep(fist, 5), null, null, null, ...rep(fist, 5)])).toEqual(['fist:start']);
    expect(play(createCommandGestures(), [...rep(fist, 5), ...rep(null, Math.ceil(COMMAND_GESTURES.bridgeMs / DT) + 1)])).toEqual(['fist:start', 'fist:end']);
    expect(play(createCommandGestures(), [fist, ...rep(null, 20)])).toEqual([]);
  });

  it('a hand with an unsure left/right label can give commands; crossing hands still cannot', () => {
    const cfg = resolveConfig({ tracking: { ...COMMAND_TRACKING } }).tracking;
    const at = (prev, confidence, ambiguous) => nextHandState(prev, { observed: true, confidence, ambiguous, gapMs: 33 }, cfg).state;
    expect(at(null, 0.52, false)).toBe('TRACKED');
    expect(at('LOW_CONFIDENCE', 0.52, false)).toBe('TRACKED');
    expect(at('TRACKED', 0.99, true)).toBe('LOW_CONFIDENCE');
  });

  it('calibration only tightens the pinch, and never ends a running gesture', () => {
    expect(pinchLimits({ openPinchRatio: 1.1 })).toEqual(pinchLimits(null));
    const tight = pinchLimits({ openPinchRatio: 0.5 });
    expect(tight.enter).toBeGreaterThanOrEqual(COMMAND_GESTURES.pinchEnterMin);
    expect(tight.exit).toBeLessThan(0.5);
    expect(tight.enter).toBeLessThan(tight.exit);
    const g = createCommandGestures();
    play(g, rep(makeHand('fist'), 5));
    g.setCalibration({ openPinchRatio: 1.1 });
    expect(play(g, rep(makeHand('fist'), 5), 5 * DT)).toEqual([]);
    expect(g.getActive().Right?.name).toBe('fist');
  });
});

describe('aim memory', () => {
  const H = { isObserved: true, trackId: 1 };
  const frame = (ts) => ({ timestampMs: ts, left: H, right: H });
  const start = (name) => [{ name, hand: 'Right', phase: 'start', trackId: 1 }];
  /** A pinch that closes at `ts` and stays closed for `ms`. */
  const pinch = (c, ts, ms = 100) => {
    c.handle(frame(ts), start('pinch'));
    c.handle(frame(ts + ms), []);
    c.handle(frame(ts + ms), [{ ...start('pinch')[0], phase: 'end' }]);
  };
  function setup(o = {}) {
    let hover = null;
    const log = [];
    const scene = {
      hoverOf: (s) => (s === 'Right' ? hover : null),
      shoot: (id) => log.push(`shoot ${id}`) > 0,
      grab: (id) => log.push(`grab ${id}`) > 0,
      release: () => true, relayout: () => log.push('relayout'), setMenu() {}, grabMenu: () => true, releaseMenu: () => true,
    };
    const c = createVrController({ scene, ...o });
    return { c, log, see: (h, ts) => { hover = h; c.watchAim(ts); }, set: (h) => { hover = h; } };
  }
  const box = { kind: 'target', id: 't1' };

  it('a pinch, short or held, just after the ray slid off a box still gets it; later it does not', () => {
    for (const [ms, what] of [[100, 'shoot t1'], [PINCH_HOLD_MS, 'grab t1']]) {
      const a = setup();
      a.see(box, 1000);
      a.see(null, 1033);
      pinch(a.c, 1000 + AIM_MEMORY_MS, ms);
      expect(a.log).toEqual([what]);
      const b = setup();
      b.see(box, 1000);
      b.see(null, 1033);
      pinch(b.c, 1001 + AIM_MEMORY_MS, ms);
      expect(b.log).toEqual([]);
    }
  });

  it('what is under the ray now wins, and a shot box is not shot again after it moved', () => {
    const a = setup();
    a.see(box, 1000);
    a.set({ kind: 'target', id: 't2' });
    pinch(a.c, 1033);
    expect(a.log).toEqual(['shoot t2']);
    const b = setup();
    b.see(box, 1000);
    pinch(b.c, 1033);
    b.see(box, 1300);
    b.set(null);
    pinch(b.c, 1400);
    expect(b.log).toEqual(['shoot t1']);
  });

  it('sliding from a menu button into the gap next to it still presses it; a box behind the bar is left alone', () => {
    const a = setup({ startOpen: true });
    a.see({ kind: 'menu', id: 'relayout' }, 1000);
    a.set({ kind: 'menu', id: 'bar' });
    a.c.handle(frame(1100), start('pinch'));
    expect(a.log).toEqual(['relayout']);
    const b = setup({ startOpen: true });
    b.see(box, 1000);
    b.set({ kind: 'menu', id: 'bar' });
    pinch(b.c, 1100);
    expect(b.log).toEqual([]);
  });
});

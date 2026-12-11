// Gesture features, pose classification, calibration and deriveConfig (owner Data).
// All hands are SYNTHETIC (tests/fixtures/synthetic-hand.js). Accuracy numbers here are not real-hand results.

import { describe, it, expect } from 'vitest';
import { computeHandFeatures, classifyPose, FIST_RELATIVE_WEIGHT } from '../src/core/gesture/features.js';
import { createCalibrator } from '../src/core/gesture/calibration.js';
import { DEFAULT_GESTURE_CONFIG, CALIBRATION_LIMITS, deriveConfig } from '../src/core/gesture/config.js';
import { createLandmarkFilter } from '../src/core/filter/index.js';
import { DEFAULT_CONFIG } from '../src/core/contract/index.js';
import {
  POSES,
  EXPECTED_POSE,
  createRng,
  makeHand,
  blendHands,
  makeHandOutput,
  makeFrame,
} from './fixtures/synthetic-hand.js';

const CFG = DEFAULT_GESTURE_CONFIG;
const FRAME_MS = 1000 / 30;
const ASPECTS = { '16:9': 16 / 9, '4:3': 4 / 3, '9:16': 9 / 16 };
const NOISE_NORMAL = 0.01; // sigma per x/y as a fraction of palm length: ASSUMED, not measured
const NOISE_LOW_LIGHT = 0.04; // 4x normal: ASSUMED low-light jitter

const pose = (lm, aspect, prev = null, cfg = CFG) => classifyPose(computeHandFeatures(lm, { aspect }), prev, cfg);

/** Random but realistic viewing conditions. */
function randomView(rng, i, { tilt = 25, noise = 0 } = {}) {
  const aspect = Object.values(ASPECTS)[i % 3];
  return {
    hand: i % 2 ? 'Left' : 'Right',
    size: rng.range(0.06, 0.24),
    rollDeg: rng.range(-45, 45),
    yawDeg: rng.range(-tilt, tilt),
    pitchDeg: rng.range(-tilt, tilt),
    cx: rng.range(0.35, 0.65),
    cy: rng.range(0.35, 0.65),
    aspect,
    noise,
  };
}

describe('computeHandFeatures', () => {
  it('returns a frozen object with frozen arrays and the locked keys', () => {
    const f = computeHandFeatures(makeHand('open'), { aspect: 16 / 9 });
    expect(Object.isFrozen(f)).toBe(true);
    expect(Object.isFrozen(f.extended)).toBe(true);
    expect(Object.isFrozen(f.tipReach)).toBe(true);
    expect(f).toHaveProperty('palmWidth');
    expect(f).toHaveProperty('pinchRatio');
    expect(f.extended).toHaveLength(5);
    expect(f.extendedCount).toBe(f.extended.filter(Boolean).length);
  });

  it('never reads z', () => {
    const lm = makeHand('pinch', { vary: 1, seed: 3 });
    const zMoved = lm.map((p, i) => ({ ...p, z: (i % 2 ? 5 : -5) * p.z + i }));
    expect(computeHandFeatures(zMoved, { aspect: 4 / 3 })).toEqual(computeHandFeatures(lm, { aspect: 4 / 3 }));
  });

  it('palm width and pinch ratio follow the canonical geometry', () => {
    const f = computeHandFeatures(makeHand('open', { size: 0.1, aspect: 1 }), { aspect: 1 });
    // synthetic palm: |wrist-middleMcp| = 1 L, |indexMcp-pinkyMcp| = 0.703 L -> scale = max(0.703, 0.7) L
    expect(f.palmWidth).toBeCloseTo(0.1 * Math.hypot(0.7, 0.07), 6);
    expect(f.extended).toEqual([true, true, true, true, true]);
  });

  it('uses refPalmWidth as the pinch denominator when given', () => {
    const lm = makeHand('pinch');
    const a = computeHandFeatures(lm, { aspect: 16 / 9 });
    const b = computeHandFeatures(lm, { aspect: 16 / 9, refPalmWidth: a.palmWidth * 2 });
    expect(b.pinchRatio).toBeCloseTo(a.pinchRatio / 2, 12);
    expect(b.palmWidth).toBe(a.palmWidth);
  });

  it('rejects bad input', () => {
    const lm = makeHand('open');
    expect(() => computeHandFeatures(lm.slice(0, 20), { aspect: 1 })).toThrow(TypeError);
    expect(() => computeHandFeatures(lm.map((p, i) => (i === 7 ? { ...p, x: NaN } : p)), { aspect: 1 })).toThrow(TypeError);
    expect(() => computeHandFeatures(lm, { aspect: 0 })).toThrow(RangeError);
    expect(() => computeHandFeatures(lm, { aspect: NaN })).toThrow(RangeError);
    expect(() => computeHandFeatures(lm, /** @type {any} */ ({}))).toThrow(RangeError);
    expect(() => computeHandFeatures(lm, { aspect: 1, refPalmWidth: -1 })).toThrow(RangeError);
  });

  it('degenerate hand (all points equal) gives NaN ratio and pose none', () => {
    const lm = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
    const f = computeHandFeatures(lm, { aspect: 1 });
    expect(Number.isNaN(f.pinchRatio)).toBe(true);
    expect(classifyPose(f, null, CFG)).toBe('none');
    expect(classifyPose(f, 'pinch', CFG)).toBe('none');
  });
});

describe('invariance', () => {
  it('hand size / distance 0.5x..2x gives the same ratios and pose', () => {
    for (const p of POSES) {
      const rng = createRng(11);
      const ref = computeHandFeatures(makeHand(p, { vary: 1, seed: 5, size: 0.12 }), { aspect: 16 / 9 });
      for (const k of [0.5, 0.75, 1.5, 2]) {
        const lm = makeHand(p, { vary: 1, seed: 5, size: 0.12 * k, cx: rng.range(0.3, 0.7) });
        const f = computeHandFeatures(lm, { aspect: 16 / 9 });
        expect(f.pinchRatio).toBeCloseTo(ref.pinchRatio, 9);
        expect(f.palmWidth).toBeCloseTo(ref.palmWidth * k, 9);
        expect(classifyPose(f, null, CFG)).toBe(EXPECTED_POSE[p]);
      }
    }
  });

  it('frame aspect 16:9 vs 4:3 vs 9:16 gives the same ratios and pose', () => {
    for (const p of POSES) {
      const byAspect = Object.values(ASPECTS).map((aspect) =>
        computeHandFeatures(makeHand(p, { vary: 1, seed: 9, aspect }), { aspect }),
      );
      for (const f of byAspect) {
        expect(f.pinchRatio).toBeCloseTo(byAspect[0].pinchRatio, 9);
        expect(classifyPose(f, null, CFG)).toBe(EXPECTED_POSE[p]);
      }
    }
  });

  it('control: ignoring aspect (passing 1) distorts a rotated hand, so the aspect correction matters', () => {
    const lm = makeHand('open', { rollDeg: 45, aspect: 16 / 9 });
    const right = computeHandFeatures(lm, { aspect: 16 / 9 });
    const wrong = computeHandFeatures(lm, { aspect: 1 });
    expect(Math.abs(wrong.pinchRatio - right.pinchRatio) / right.pinchRatio).toBeGreaterThan(0.1);
  });

  it('in-plane rotation -45..45 deg keeps the pose (canonical and varied hands)', () => {
    for (const p of POSES) {
      for (let roll = -45; roll <= 45; roll += 5) {
        for (const seed of [1, 2, 3, 4]) {
          const lm = makeHand(p, { vary: seed === 1 ? 0 : 1, seed, rollDeg: roll, aspect: 4 / 3 });
          expect(pose(lm, 4 / 3), `${p} roll ${roll} seed ${seed}`).toBe(EXPECTED_POSE[p]);
        }
      }
    }
  });
});

/**
 * Accuracy over varied synthetic hands.
 * raw: one noisy frame per hand, no history (worst case).
 * filtered: 20-frame still sequence through the app's One Euro filter (DEFAULT_CONFIG.filter),
 * pose chained frame to frame like the engine; frames 4..20 are scored (first 100 ms skipped).
 */
function accuracy(p, { noise, tilt = 25, n = 300, seed = 1 }) {
  const rng = createRng(seed);
  let rawOk = 0;
  let filtOk = 0;
  let filtTotal = 0;
  let pinchWhenNot = 0;
  let pinchFrames = 0;
  for (let i = 0; i < n; i++) {
    const view = randomView(rng, i, { tilt, noise });
    const handSeed = Math.floor(rng.next() * 1e9);
    const raw = makeHand(p, { ...view, vary: 1, seed: handSeed, rng: undefined });
    if (pose(raw, view.aspect) === EXPECTED_POSE[p]) rawOk++;
    const filter = createLandmarkFilter(DEFAULT_CONFIG.filter);
    let prev = null;
    const noiseRng = createRng(handSeed ^ 0x5bd1e995);
    for (let k = 0; k < 20; k++) {
      // same anatomy and pose every frame, fresh noise each frame
      const local = makeHand(p, { ...view, vary: 1, seed: handSeed, noise: 0 });
      const noisy = local.map((q) => ({
        x: q.x + (noise * view.size * noiseRng.gauss()) / view.aspect,
        y: q.y + noise * view.size * noiseRng.gauss(),
        z: q.z,
      }));
      const out = filter.apply(noisy, 1000 + k * FRAME_MS);
      prev = pose(out, view.aspect, prev);
      if (k >= 3) {
        filtTotal++;
        if (prev === EXPECTED_POSE[p]) filtOk++;
        if (prev === 'pinch') pinchFrames++;
        if (prev === 'pinch' && EXPECTED_POSE[p] !== 'pinch') pinchWhenNot++;
      }
    }
  }
  return { raw: rawOk / n, filtered: filtOk / filtTotal, falsePinch: pinchWhenNot / filtTotal, pinchFrames };
}

describe('accuracy per pose on SYNTHETIC hands (not real hands)', () => {
  const rows = [];
  const conditions = [
    { name: 'normal', noise: NOISE_NORMAL, tilt: 25 },
    { name: 'low light', noise: NOISE_LOW_LIGHT, tilt: 25 },
  ];

  for (const c of conditions) {
    it(`${c.name}: filtered accuracy >= 95% for every pose`, () => {
      for (const p of POSES) {
        const r = accuracy(p, c);
        rows.push({ condition: c.name, pose: p, expected: EXPECTED_POSE[p], ...r });
        expect(r.filtered, `${c.name} ${p}`).toBeGreaterThanOrEqual(0.95);
        if (c.name === 'normal') expect(r.raw, `${c.name} ${p} raw`).toBeGreaterThanOrEqual(0.95);
      }
    });
  }

  it('prints the table', () => {
    const fmt = (x) => `${(x * 100).toFixed(1)}%`;
    const lines = rows.map(
      (r) =>
        `${r.condition.padEnd(9)} | ${r.pose.padEnd(15)} | ${r.expected.padEnd(9)} | raw ${fmt(r.raw).padStart(6)} | filtered ${fmt(r.filtered).padStart(6)} | false pinch ${fmt(r.falsePinch)}`,
    );
    console.log(['SYNTHETIC accuracy (n=300 hands per row, roll +-45, tilt +-25 deg, size 0.06-0.24 fh, aspects 16:9/4:3/9:16)', ...lines].join('\n'));
    expect(rows.length).toBe(POSES.length * conditions.length);
  });
});

describe('fist vs pinch vs open palm', () => {
  it('fist is never classified as pinch (normal noise, varied hands, even with prev = pinch)', () => {
    const rng = createRng(77);
    for (const p of ['fist', 'fist_thumb_side']) {
      for (let i = 0; i < 1000; i++) {
        const view = randomView(rng, i, { noise: NOISE_NORMAL });
        const lm = makeHand(p, { ...view, vary: 1, seed: i + 1 });
        expect(pose(lm, view.aspect, null), `${p} #${i}`).not.toBe('pinch');
        expect(pose(lm, view.aspect, 'pinch'), `${p} #${i} prev pinch`).not.toBe('pinch');
        expect(pose(lm, view.aspect, 'fist'), `${p} #${i} prev fist`).not.toBe('pinch');
        expect(pose(lm, view.aspect, 'open_palm'), `${p} #${i} prev open_palm`).not.toBe('pinch');
      }
    }
  });

  it('fist with the thumb tip next to the index tip has a pinch-like ratio but is still fist', () => {
    const f = computeHandFeatures(makeHand('fist_thumb_side'), { aspect: 16 / 9 });
    expect(f.pinchRatio).toBeLessThan(CFG.pinchEnter); // the trap
    expect(classifyPose(f, null, CFG)).toBe('fist');
  });

  it('open palm is never pinch and pinch is never open palm (normal noise)', () => {
    const rng = createRng(78);
    for (let i = 0; i < 1000; i++) {
      const view = randomView(rng, i, { noise: NOISE_NORMAL });
      expect(pose(makeHand('open', { ...view, vary: 1, seed: i + 1 }), view.aspect, 'pinch')).not.toBe('pinch');
      expect(pose(makeHand('pinch', { ...view, vary: 1, seed: i + 1 }), view.aspect)).not.toBe('open_palm');
    }
  });

  it('pointing is none, not a command', () => {
    expect(pose(makeHand('point'), 16 / 9)).toBe('none');
  });
});

describe('pinch hysteresis', () => {
  /** Blend factor t (pinch -> open) where pinchRatio crosses `target`. */
  function crossing(pinchLm, openLm, target, aspect) {
    let lo = 0;
    let hi = 1;
    for (let k = 0; k < 40; k++) {
      const mid = (lo + hi) / 2;
      const r = computeHandFeatures(blendHands(pinchLm, openLm, mid), { aspect }).pinchRatio;
      if (r < target) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  }

  it('enter < exit', () => {
    expect(CFG.pinchEnter).toBeLessThan(CFG.pinchExit);
  });

  it('noisy ratio around pinchEnter does not flicker; without hysteresis it does', () => {
    const aspect = 16 / 9;
    const a = makeHand('pinch', { aspect, pinchGap: 0 });
    const b = makeHand('open', { aspect });
    const t0 = crossing(a, b, CFG.pinchEnter, aspect);
    const rng = createRng(5);
    const run = (cfg) => {
      let prev = null;
      let flips = 0;
      let last = null;
      for (let k = 0; k < 300; k++) {
        const t = t0 + rng.range(-0.04, 0.04); // ratio wobbles around pinchEnter
        prev = classifyPose(computeHandFeatures(blendHands(a, b, t), { aspect }), prev, cfg);
        const isPinch = prev === 'pinch';
        if (last !== null && isPinch !== last) flips++;
        last = isPinch;
      }
      return flips;
    };
    const withHyst = run(CFG);
    const noHyst = run({ ...CFG, pinchExit: CFG.pinchEnter + 1e-9 });
    expect(withHyst).toBeLessThanOrEqual(1);
    expect(noHyst).toBeGreaterThan(20);
  });

  it('releases only above pinchExit', () => {
    const aspect = 16 / 9;
    const a = makeHand('pinch', { aspect, pinchGap: 0 });
    const b = makeHand('open', { aspect });
    const between = blendHands(a, b, (crossing(a, b, CFG.pinchEnter, aspect) + crossing(a, b, CFG.pinchExit, aspect)) / 2);
    const above = blendHands(a, b, crossing(a, b, CFG.pinchExit, aspect) + 0.02);
    expect(pose(between, aspect, null)).not.toBe('pinch');
    expect(pose(between, aspect, 'pinch')).toBe('pinch');
    expect(pose(above, aspect, 'pinch')).not.toBe('pinch');
  });
});

// ───────────── fist / open_palm hysteresis (U13) ─────────────

describe('fist and open_palm hysteresis (U13)', () => {
  const aspect = 16 / 9;
  const fistLm = makeHand('fist', { aspect });
  const openLm = makeHand('open', { aspect });
  /** Old behaviour: exit criteria equal enter criteria. */
  const NO_HYST = { ...CFG, fistExitScoreMax: CFG.fistScoreMax, fistExitMinCurled: 4, openExitMinExtended: 4 };
  const fistScore = (f) => {
    const r = f.tipReach;
    return r[1] + FIST_RELATIVE_WEIGHT * (r[1] - (r[2] + r[3] + r[4]) / 3);
  };
  /** Smallest blend t (fist -> open) where test(features) becomes true; test must be monotone on the path. */
  function crossing(test) {
    let lo = 0;
    let hi = 1;
    for (let k = 0; k < 40; k++) {
      const mid = (lo + hi) / 2;
      if (test(computeHandFeatures(blendHands(fistLm, openLm, mid), { aspect }))) hi = mid;
      else lo = mid;
    }
    return hi;
  }
  const tFistEnter = crossing((f) => fistScore(f) >= CFG.fistScoreMax);
  const tFistExit = crossing((f) => fistScore(f) >= CFG.fistExitScoreMax);
  const tOpenEnter = crossing((f) => f.extended.slice(1).every(Boolean));
  const tOpenExit = crossing((f) => f.extended.slice(1).filter(Boolean).length >= CFG.openExitMinExtended);

  /** 300 frames with the hand wobbling +-amp (blend t) around t0; flips of (pose === target). */
  function flips(target, t0, amp, cfg, seed) {
    const rng = createRng(seed);
    let prev = null;
    let last = null;
    let n = 0;
    for (let k = 0; k < 300; k++) {
      const lm = blendHands(fistLm, openLm, t0 + rng.range(-amp, amp));
      prev = classifyPose(computeHandFeatures(lm, { aspect }), prev, cfg);
      const is = prev === target;
      if (last !== null && is !== last) n++;
      last = is;
    }
    return n;
  }

  it('exit criteria are looser than enter criteria and sit before the hand really opens', () => {
    expect(CFG.fistExitScoreMax).toBeGreaterThan(CFG.fistScoreMax);
    expect(tFistEnter).toBeLessThan(tFistExit);
    expect(tOpenExit).toBeLessThan(tOpenEnter);
    // a held fist ends before the first finger reads extended; open_palm starts only with all four out
    expect(tFistExit).toBeLessThan(crossing((f) => f.extended.slice(1).some(Boolean)));
  });

  it('fist boundary: 300 noisy frames flip at most once; without hysteresis they flicker', () => {
    const withHyst = flips('fist', tFistEnter, 0.04, CFG, 11);
    const noHyst = flips('fist', tFistEnter, 0.04, NO_HYST, 11);
    console.log(`U13 SYNTHETIC fist band on fist->open path: t ${tFistEnter.toFixed(3)}..${tFistExit.toFixed(3)}`);
    console.log(`U13 SYNTHETIC fist boundary flips: with hysteresis ${withHyst}, without ${noHyst}`);
    expect(withHyst).toBeLessThanOrEqual(1);
    expect(noHyst).toBeGreaterThan(20);
  });

  it('open_palm boundary: 300 noisy frames flip at most once; without hysteresis they flicker', () => {
    // The finger-count band is narrow on this path (fingers straighten at nearly the same time),
    // so the wobble is 45% of the band; the noise test below covers independent per-finger jitter.
    const amp = 0.45 * (tOpenEnter - tOpenExit);
    console.log(`U13 SYNTHETIC open_palm band on fist->open path: t ${tOpenExit.toFixed(3)}..${tOpenEnter.toFixed(3)}`);
    const withHyst = flips('open_palm', tOpenEnter, amp, CFG, 12);
    const noHyst = flips('open_palm', tOpenEnter, amp, NO_HYST, 12);
    console.log(`U13 SYNTHETIC open_palm boundary flips: with hysteresis ${withHyst}, without ${noHyst}`);
    expect(withHyst).toBeLessThanOrEqual(1);
    expect(noHyst).toBeGreaterThan(20);
  });

  /** Held pose, varied hands, fresh landmark noise every frame; count frames where the held pose is lost. */
  function heldExits(p, target, cfg, { noise, filtered, hands = 100, frames = 150 }) {
    const rng = createRng(3);
    let exits = 0;
    for (let i = 0; i < hands; i++) {
      const view = randomView(rng, i, { noise: 0 });
      const seed = Math.floor(rng.next() * 1e9);
      const nr = createRng(seed ^ 7);
      const filter = createLandmarkFilter(DEFAULT_CONFIG.filter);
      const local = makeHand(p, { ...view, vary: 1, seed, noise: 0 });
      let prev = null;
      let was = false;
      for (let k = 0; k < frames; k++) {
        let lm = local.map((q) => ({
          x: q.x + (noise * view.size * nr.gauss()) / view.aspect,
          y: q.y + noise * view.size * nr.gauss(),
          z: q.z,
        }));
        if (filtered) lm = filter.apply(lm, 1000 + k * FRAME_MS);
        prev = classifyPose(computeHandFeatures(lm, { aspect: view.aspect }), prev, cfg);
        if (was && prev !== target) exits++;
        was = prev === target;
      }
    }
    return exits;
  }

  it('held fist / open palm under noise: far fewer lost frames with hysteresis', () => {
    const lines = [];
    const results = [];
    for (const [p, target] of [
      ['fist', 'fist'],
      ['open', 'open_palm'],
    ]) {
      for (const c of [
        { name: 'filtered low light', noise: NOISE_LOW_LIGHT, filtered: true },
        { name: 'raw low light', noise: NOISE_LOW_LIGHT, filtered: false },
      ]) {
        const nw = heldExits(p, target, CFG, c);
        const old = heldExits(p, target, NO_HYST, c);
        lines.push(`${p.padEnd(5)} ${c.name.padEnd(18)} lost-pose frames: with hysteresis ${nw}, without ${old}`);
        results.push({ p, c, nw, old });
      }
    }
    console.log(['U13 SYNTHETIC held pose, 100 hands x 150 frames (raw = no filter, worst case):', ...lines].join('\n'));
    for (const { p, c, nw, old } of results) {
      if (c.filtered) expect(nw, `${p} ${c.name}`).toBe(0);
      else expect(nw * 3, `${p} ${c.name}`).toBeLessThan(old);
    }
    // the bug U13 is about: a held fist is lost on filtered input without hysteresis
    expect(results.find((r) => r.p === 'fist' && r.c.filtered).old).toBeGreaterThan(0);
  });

  it('one finger flickering to "extended" does not end a held fist; two fingers do', () => {
    const f = computeHandFeatures(fistLm, { aspect });
    const oneOut = { ...f, extended: [false, false, false, true, false] };
    const twoOut = { ...f, extended: [false, false, true, true, false] };
    expect(classifyPose(oneOut, null, CFG)).not.toBe('fist');
    expect(classifyPose(oneOut, 'fist', CFG)).toBe('fist');
    expect(classifyPose(twoOut, 'fist', CFG)).not.toBe('fist');
  });

  it('intentional fist -> open and open -> fist still switch within 3 frames', () => {
    for (const [from, to, target] of [
      [0, 1, 'open_palm'],
      [1, 0, 'fist'],
    ]) {
      let prev = from === 0 ? 'fist' : 'open_palm';
      const seen = [];
      // 3-frame move (100 ms at 30 fps), then hold
      for (const t of [from + (to - from) / 3, from + (2 * (to - from)) / 3, to]) {
        prev = classifyPose(computeHandFeatures(blendHands(fistLm, openLm, t), { aspect }), prev, CFG);
        seen.push(prev);
      }
      expect(seen[2], `${from}->${to}: ${seen.join(',')}`).toBe(target);
    }
    // the first frame past the exit criterion already leaves the held pose
    const past = (t) => computeHandFeatures(blendHands(fistLm, openLm, t), { aspect });
    expect(classifyPose(past(tFistExit + 0.005), 'fist', CFG)).not.toBe('fist');
    expect(classifyPose(past(tOpenExit - 0.005), 'open_palm', CFG)).not.toBe('open_palm');
  });

  it('a held fist does not swallow a pinch with the other fingers curled (prev = fist), normal noise', () => {
    const rng = createRng(79);
    let pinch = 0;
    const n = 1000;
    for (let i = 0; i < n; i++) {
      const view = randomView(rng, i, { noise: NOISE_NORMAL });
      if (pose(makeHand('pinch_curled', { ...view, vary: 1, seed: i + 1 }), view.aspect, 'fist') === 'pinch') pinch++;
    }
    console.log(`U13 SYNTHETIC pinch_curled read as pinch right after a held fist: ${((100 * pinch) / n).toFixed(1)}%`);
    expect(pinch / n).toBeGreaterThanOrEqual(0.95);
  });
});

// ───────────── calibration ─────────────

const openLm = (o = {}) => makeHand('open', { aspect: 16 / 9, ...o });

function frameWith(ts, { right, left } = {}) {
  return makeFrame(ts, { right, left });
}

function feed(cal, n, { start = 0, make }) {
  let st = null;
  for (let k = 0; k < n; k++) {
    const ts = start + k * FRAME_MS;
    st = cal.push(make(ts, k));
  }
  return st;
}

describe('createCalibrator', () => {
  const tracked = (ts, lm = openLm()) => frameWith(ts, { right: makeHandOutput('Right', 'TRACKED', lm, { timestampMs: ts }) });

  it('collects a still open palm for 3 s and returns a frozen median result', () => {
    const cal = createCalibrator({ durationMs: 3000 });
    // stillness needs a previous frame: frame 0 waits, frame 1 is usable, time counts from frame 2
    expect(cal.push(tracked(0)).phase).toBe('waiting');
    const mid = feed(cal, 45, { start: FRAME_MS, make: (ts) => tracked(ts) });
    expect(mid.phase).toBe('collecting');
    expect(mid.progress).toBeGreaterThan(0.45);
    expect(mid.progress).toBeLessThan(0.55);
    const st = feed(cal, 60, { start: 46 * FRAME_MS, make: (ts) => tracked(ts) });
    expect(st.phase).toBe('done');
    expect(st.progress).toBe(1);
    expect(Object.isFrozen(st)).toBe(true);
    expect(Object.isFrozen(st.result)).toBe(true);
    const expected = computeHandFeatures(openLm(), { aspect: 16 / 9 }).pinchRatio;
    expect(st.result.openPinchRatio).toBeCloseTo(expected, 9);
    expect(st.result.samples).toBeGreaterThanOrEqual(90);
  });

  it('never counts held (TEMPORARILY_LOST), LOST or LOW_CONFIDENCE hands', () => {
    for (const state of ['TEMPORARILY_LOST', 'LOW_CONFIDENCE']) {
      const cal = createCalibrator();
      const st = feed(cal, 200, {
        make: (ts) => frameWith(ts, { right: makeHandOutput('Right', state, openLm(), { timestampMs: ts }) }),
      });
      expect(st.phase, state).toBe('waiting');
      expect(st.progress, state).toBe(0);
    }
    const cal = createCalibrator();
    const st = feed(cal, 200, { make: (ts) => frameWith(ts) });
    expect(st.phase).toBe('waiting');
    expect(st.progress).toBe(0);
  });

  it('pauses (does not reset, does not credit the gap) when the hand is lost or not open', () => {
    const cal = createCalibrator({ durationMs: 3000 });
    let st = feed(cal, 31, { make: (ts) => tracked(ts) }); // 1000 ms
    const p1 = st.progress;
    expect(p1).toBeCloseTo((29 * FRAME_MS) / 3000, 9); // 31 frames -> 29 counted intervals
    st = feed(cal, 60, { start: 31 * FRAME_MS, make: (ts) => frameWith(ts) }); // 2 s no hand
    expect(st.phase).toBe('waiting');
    expect(st.progress).toBe(p1);
    st = feed(cal, 30, { start: 91 * FRAME_MS, make: (ts) => tracked(ts, makeHand('fist', { aspect: 16 / 9 })) });
    expect(st.phase).toBe('waiting');
    expect(st.progress).toBe(p1);
    st = cal.push(tracked(121 * FRAME_MS));
    expect(st.phase).toBe('collecting');
    expect(st.progress).toBe(p1); // first frame back adds no time
    st = cal.push(tracked(122 * FRAME_MS));
    expect(st.progress).toBeCloseTo(p1 + FRAME_MS / 3000, 9);
  });

  it('does not count a moving hand', () => {
    const cal = createCalibrator();
    // palm moves 0.3 fh per frame = 9 fh/s, far above maxSpeed for a 0.12 fh hand
    const st = feed(cal, 120, { make: (ts, k) => tracked(ts, openLm({ cx: 0.2 + ((k % 2) * 0.3) / (16 / 9) })) });
    expect(st.phase).toBe('waiting');
    expect(st.progress).toBe(0);
  });

  it('median ignores 30% outlier frames', () => {
    const cal = createCalibrator({ durationMs: 1000 });
    const normal = openLm({ seed: 1 });
    const wide = openLm({ vary: 1, seed: 99 }); // different thumb spread
    const st = feed(cal, 60, { make: (ts, k) => tracked(ts, k % 10 < 3 ? wide : normal) });
    expect(st.phase).toBe('done');
    expect(st.result.openPinchRatio).toBeCloseTo(computeHandFeatures(normal, { aspect: 16 / 9 }).pinchRatio, 9);
  });

  it('uses both hands; ignores bad and non-increasing timestamps; done is sticky until reset', () => {
    const cal = createCalibrator({ durationMs: 500 });
    const both = (ts) =>
      frameWith(ts, {
        right: makeHandOutput('Right', 'TRACKED', openLm(), { timestampMs: ts }),
        left: makeHandOutput('Left', 'TRACKED', openLm({ hand: 'Left', cx: 0.3 }), { timestampMs: ts, trackId: 2 }),
      });
    cal.push(both(0));
    const before = cal.push(both(FRAME_MS));
    expect(cal.push(both(FRAME_MS)).progress).toBe(before.progress); // duplicate
    expect(cal.push(both(0)).progress).toBe(before.progress); // backwards
    expect(cal.push(both(NaN)).progress).toBe(before.progress);
    const st = feed(cal, 20, { start: 2 * FRAME_MS, make: both });
    expect(st.phase).toBe('done');
    expect(st.result.samples % 2).toBe(0); // two hands per usable frame
    expect(cal.push(frameWith(9999))).toBe(st); // sticky
    cal.reset();
    expect(cal.push(frameWith(10000)).phase).toBe('waiting');
    expect(cal.push(frameWith(10001)).progress).toBe(0);
  });

  it('frame with bad size is waiting', () => {
    const cal = createCalibrator();
    const f = { ...tracked(0), frameHeight: 0 };
    expect(cal.push(f).phase).toBe('waiting');
  });

  it('rejects bad options', () => {
    expect(() => createCalibrator({ durationMs: 0 })).toThrow(RangeError);
    expect(() => createCalibrator({ durationMs: NaN })).toThrow(RangeError);
  });
});

describe('deriveConfig', () => {
  it('null calibration returns base unchanged', () => {
    expect(deriveConfig(CFG, null)).toBe(CFG);
  });

  it('typical open hand keeps the defaults; result is a new frozen object', () => {
    const open = computeHandFeatures(openLm(), { aspect: 16 / 9 }).pinchRatio;
    const d = deriveConfig(CFG, { openPinchRatio: open });
    expect(d).not.toBe(CFG);
    expect(Object.isFrozen(d)).toBe(true);
    expect(d).toEqual(CFG);
  });

  it('a person whose open thumb stays close to the index gets tighter thresholds', () => {
    const d = deriveConfig(CFG, { openPinchRatio: 0.4 });
    expect(d.pinchExit).toBeCloseTo(0.2, 9);
    expect(d.pinchEnter).toBeCloseTo(0.138, 9);
    expect(d.confirmFrames).toBe(CFG.confirmFrames);
  });

  it('clamps: never below the minimum, never above base, band always >= minHysteresis', () => {
    const L = CALIBRATION_LIMITS;
    for (const open of [1e-6, 0.01, 0.05, 0.1, 0.2, 0.3, 0.44, 0.5, 0.64, 0.8, 1, 2, 10, 1e6]) {
      const d = deriveConfig(CFG, { openPinchRatio: open });
      expect(d.pinchEnter, `open ${open}`).toBeGreaterThanOrEqual(L.pinchEnterMin);
      expect(d.pinchEnter).toBeLessThanOrEqual(CFG.pinchEnter);
      expect(d.pinchExit).toBeLessThanOrEqual(CFG.pinchExit);
      expect(d.pinchExit - d.pinchEnter).toBeGreaterThanOrEqual(L.minHysteresis - 1e-9);
    }
    const tiny = deriveConfig(CFG, { openPinchRatio: 0.01 });
    expect(tiny.pinchEnter).toBe(L.pinchEnterMin);
    expect(tiny.pinchExit).toBeCloseTo(L.pinchEnterMin + L.minHysteresis, 9);
  });

  it('rejects broken calibration or base', () => {
    for (const bad of [{}, { openPinchRatio: NaN }, { openPinchRatio: -1 }, { openPinchRatio: Infinity }]) {
      expect(() => deriveConfig(CFG, /** @type {any} */ (bad))).toThrow(RangeError);
    }
    expect(() => deriveConfig(/** @type {any} */ ({ ...CFG, pinchExit: 0.1 }), null)).toThrow(RangeError);
    expect(() => deriveConfig(/** @type {any} */ ({ ...CFG, cooldownMs: undefined }), null)).toThrow(RangeError);
  });

  it('validates the fist/open hysteresis keys and passes them through unchanged', () => {
    for (const bad of [
      { fistExitScoreMax: CFG.fistScoreMax - 0.01 },
      { fistExitScoreMax: NaN },
      { fistExitScoreMax: undefined },
      { fistExitMinCurled: 0 },
      { fistExitMinCurled: 5 },
      { fistExitMinCurled: 2.5 },
      { openExitMinExtended: 0 },
      { openExitMinExtended: 5 },
      { openExitMinExtended: undefined },
    ]) {
      expect(() => deriveConfig(/** @type {any} */ ({ ...CFG, ...bad }), null), JSON.stringify(bad)).toThrow(RangeError);
    }
    const d = deriveConfig(CFG, { openPinchRatio: 0.4 });
    expect(d).toMatchObject({
      fistScoreMax: CFG.fistScoreMax,
      fistExitScoreMax: CFG.fistExitScoreMax,
      fistExitMinCurled: CFG.fistExitMinCurled,
      openExitMinExtended: CFG.openExitMinExtended,
    });
  });

  it('end to end: calibrated config still classifies the same person correctly', () => {
    const cal = createCalibrator({ durationMs: 1000 });
    const st = feed(cal, 40, {
      make: (ts) => frameWith(ts, { right: makeHandOutput('Right', 'TRACKED', openLm({ vary: 1, seed: 4 }), { timestampMs: ts }) }),
    });
    expect(st.phase).toBe('done');
    const cfg = deriveConfig(CFG, st.result);
    for (const p of POSES) {
      expect(pose(makeHand(p, { vary: 1, seed: 4, aspect: 16 / 9 }), 16 / 9, null, cfg), p).toBe(EXPECTED_POSE[p]);
    }
  });
});

describe('DEFAULT_GESTURE_CONFIG', () => {
  it('is frozen and has the locked keys', () => {
    expect(Object.isFrozen(CFG)).toBe(true);
    expect(CFG).toMatchObject({ confirmFrames: 3, cooldownMs: 250, fistHoldMs: 500, calibrationMs: 3000 });
    expect(CFG.pinchEnter).toBeLessThan(CFG.pinchExit);
    expect(CFG).toMatchObject({ fistExitScoreMax: 1.9, fistExitMinCurled: 3, openExitMinExtended: 3 });
  });
});

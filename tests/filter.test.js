import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, LANDMARK_COUNT } from '../src/core/contract/index.js';
import { OneEuroFilter, createLandmarkFilter, DEFAULT_MAX_GAP_MS } from '../src/core/filter/index.js';

// Deterministic noise so the numbers below are reproducible.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}
function gaussian(r) {
  const u = Math.max(r(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
}

const FPS = 30;
const DT = 1000 / FPS;
// Assumed landmark noise: 0.002 normalized ~= 1.4 px at 720p. Not measured on MediaPipe yet.
const SIGMA = 0.002;
const cfg = DEFAULT_CONFIG.filter;

const hand = (fn) => Array.from({ length: LANDMARK_COUNT }, (_, i) => fn(i));

/** RMS frame-to-frame change over all 63 channels. */
function frameToFrameRms(frames) {
  let sum = 0;
  let n = 0;
  for (let f = 1; f < frames.length; f++) {
    for (let i = 0; i < LANDMARK_COUNT; i++) {
      const a = frames[f][i];
      const b = frames[f - 1][i];
      sum += (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;
      n += 3;
    }
  }
  return Math.sqrt(sum / n);
}

/** Steady-state lag (ms) of a scalar filter following a ramp at `speed` units/s. */
function rampLagMs(params, speed, noise = 0) {
  const r = rng(7);
  const f = new OneEuroFilter(params);
  let err = 0;
  let n = 0;
  for (let i = 0; i < 120; i++) {
    const truth = 0.1 + (speed * i * DT) / 1000;
    const y = f.filter(truth + noise * gaussian(r), i * DT);
    if (i >= 60) {
      err += truth - y;
      n++;
    }
  }
  return (err / n / speed) * 1000;
}

describe('createLandmarkFilter: jitter on a still hand', () => {
  it('cuts frame-to-frame jitter of all 63 channels by more than 70% with the default config', () => {
    const r = rng(1);
    const base = hand((i) => ({ x: 0.3 + i * 0.01, y: 0.4 + i * 0.005, z: -0.02 * (i % 5) }));
    const f = createLandmarkFilter(cfg);
    const raw = [];
    const out = [];
    for (let k = 0; k < 150; k++) {
      const noisy = base.map((p) => ({ x: p.x + SIGMA * gaussian(r), y: p.y + SIGMA * gaussian(r), z: p.z + SIGMA * gaussian(r) }));
      const y = f.apply(noisy, k * DT);
      if (k >= 30) {
        raw.push(noisy);
        out.push(y);
      }
    }
    const rawRms = frameToFrameRms(raw);
    const filtRms = frameToFrameRms(out);
    console.log(`[filter] still jitter rms raw=${rawRms.toExponential(2)} filtered=${filtRms.toExponential(2)} ratio=${(filtRms / rawRms).toFixed(3)}`);
    expect(filtRms / rawRms).toBeLessThan(0.3);
    // and stays centred on the true position (no drift)
    const last = out[out.length - 1];
    for (let i = 0; i < LANDMARK_COUNT; i++) expect(Math.abs(last[i].x - base[i].x)).toBeLessThan(3 * SIGMA);
  });
});

describe('OneEuroFilter: beta lets a fast signal through', () => {
  it('beta=0 lags a 1 fh/s ramp by > 100 ms, default beta keeps lag < 30 ms', () => {
    const lagNoBeta = rampLagMs({ ...cfg, beta: 0 }, 1);
    const lagDefault = rampLagMs(cfg, 1);
    console.log(`[filter] ramp 1/s lag: beta=0 -> ${lagNoBeta.toFixed(1)} ms, beta=${cfg.beta} -> ${lagDefault.toFixed(1)} ms`);
    expect(lagNoBeta).toBeGreaterThan(100);
    expect(lagDefault).toBeLessThan(30);
  });

  it('higher beta = less lag at the same speed (monotonic), also with noise', () => {
    const lags = [0, 1, 3, 10, 40].map((beta) => rampLagMs({ ...cfg, beta }, 1, SIGMA));
    console.log(`[filter] lag ms by beta [0,1,3,10,40] = ${lags.map((l) => l.toFixed(1)).join(', ')}`);
    for (let i = 1; i < lags.length; i++) expect(lags[i]).toBeLessThan(lags[i - 1]);
  });

  it('faster motion = less lag with beta > 0 (adaptive cutoff)', () => {
    const slow = rampLagMs(cfg, 0.3);
    const fast = rampLagMs(cfg, 3);
    console.log(`[filter] default lag: 0.3/s -> ${slow.toFixed(1)} ms, 3/s -> ${fast.toFixed(1)} ms`);
    expect(fast).toBeLessThan(slow);
  });
});

describe('OneEuroFilter: reset and gaps', () => {
  it('first sample passes through unchanged', () => {
    const f = new OneEuroFilter(cfg);
    expect(f.filter(0.42, 1000)).toBe(0.42);
  });

  it('reset() makes the next sample pass through, no pull from old state', () => {
    const f = new OneEuroFilter(cfg);
    for (let i = 0; i < 30; i++) f.filter(0.2, i * DT);
    expect(f.filter(0.8, 30 * DT)).toBeLessThan(0.8); // smoothing active
    f.reset();
    expect(f.filter(0.9, 31 * DT)).toBe(0.9);
  });

  it('a gap longer than maxGapMs restarts from the new sample; a shorter gap still smooths', () => {
    const run = (gapMs) => {
      const f = new OneEuroFilter(cfg);
      for (let i = 0; i < 30; i++) f.filter(0.2, i * DT);
      return f.filter(0.8, 29 * DT + gapMs);
    };
    expect(run(DEFAULT_MAX_GAP_MS + 1)).toBe(0.8);
    expect(run(DEFAULT_MAX_GAP_MS - 1)).toBeLessThan(0.8);
  });

  it('maxGapMs is configurable', () => {
    const f = new OneEuroFilter({ ...cfg, maxGapMs: 50 });
    f.filter(0.2, 0);
    f.filter(0.2, DT);
    expect(f.filter(0.8, DT + 60)).toBe(0.8);
  });

  it('landmark filter reset() passes the next frame through exactly', () => {
    const f = createLandmarkFilter(cfg);
    const a = hand(() => ({ x: 0.2, y: 0.2, z: 0 }));
    const b = hand((i) => ({ x: 0.7, y: 0.6, z: 0.01 * i }));
    for (let k = 0; k < 10; k++) f.apply(a, k * DT);
    f.reset();
    expect(f.apply(b, 10 * DT)).toEqual(b);
  });
});

describe('OneEuroFilter: bad timestamps', () => {
  /** 10 samples at 30 fps; returns the filter and its last output. */
  const primed = () => {
    const f = new OneEuroFilter(cfg);
    let last = NaN;
    for (let i = 0; i < 10; i++) last = f.filter(0.2 + 0.01 * i, i * DT);
    return { f, last };
  };

  it.each([
    ['duplicate', 9 * DT],
    ['going back', 5 * DT],
    ['NaN', NaN],
    ['Infinity', Infinity],
    ['string', /** @type {any} */ ('400')],
    ['undefined', /** @type {any} */ (undefined)],
  ])('%s timestamp returns the last output and leaves state untouched', (_name, ts) => {
    const { f, last } = primed();
    const { f: ref } = primed();
    expect(f.filter(0.9, ts)).toBe(last);
    expect(f.filter(0.9, ts)).toBe(last);
    // next valid sample behaves exactly as if the bad calls never happened
    expect(f.filter(0.31, 10 * DT)).toBe(ref.filter(0.31, 10 * DT));
  });

  it('bad timestamp before any sample returns NaN and keeps the filter unprimed', () => {
    const f = new OneEuroFilter(cfg);
    expect(f.filter(0.5, NaN)).toBeNaN();
    expect(f.filter(0.5, 0)).toBe(0.5);
  });

  it('non-finite value returns last output and does not poison state', () => {
    const { f, last } = primed();
    const { f: ref } = primed();
    expect(f.filter(NaN, 10 * DT)).toBe(last);
    expect(f.filter(Infinity, 10 * DT)).toBe(last);
    expect(f.filter(0.31, 11 * DT)).toBe(ref.filter(0.31, 11 * DT));
  });

  it('never returns NaN for finite input with tiny dt', () => {
    const f = new OneEuroFilter(cfg);
    f.filter(0.5, 0);
    for (let i = 1; i < 100; i++) expect(Number.isFinite(f.filter(0.5 + (i % 2) * 0.1, i * 1e-6))).toBe(true);
  });

  it('landmark filter: duplicate timestamp returns a copy of the last output', () => {
    const f = createLandmarkFilter(cfg);
    const a = hand((i) => ({ x: 0.3, y: 0.3 + i * 0.01, z: 0 }));
    const first = f.apply(a, 100);
    const again = f.apply(hand(() => ({ x: 0.9, y: 0.9, z: 0.1 })), 100);
    expect(again).toEqual(first);
    expect(again).not.toBe(first);
  });
});

describe('OneEuroFilter: runtime config', () => {
  it('setParams applies on the next sample without reset', () => {
    const run = (change) => {
      const f = new OneEuroFilter({ ...cfg, beta: 0 });
      for (let i = 0; i < 30; i++) f.filter(0.2, i * DT);
      if (change) f.setParams({ minCutoff: 30 });
      return f.filter(0.8, 30 * DT);
    };
    const slow = run(false);
    const fast = run(true);
    expect(fast).toBeGreaterThan(slow); // higher cutoff follows more
    expect(fast).toBeLessThan(0.8); // but not a reset (no pass-through)
  });

  it('landmark filter setParams changes all 63 channels', () => {
    const f = createLandmarkFilter({ ...cfg, beta: 0 });
    const a = hand(() => ({ x: 0.2, y: 0.2, z: 0 }));
    const b = hand(() => ({ x: 0.8, y: 0.8, z: 0.1 }));
    for (let k = 0; k < 10; k++) f.apply(a, k * DT);
    f.setParams({ minCutoff: 1000 });
    const out = f.apply(b, 10 * DT);
    for (const p of out) {
      expect(p.x).toBeCloseTo(0.8, 1);
      expect(p.z).toBeCloseTo(0.1, 1);
    }
    expect(f.getParams().minCutoff).toBe(1000);
  });

  it.each([
    [{ minCutoff: 0 }],
    [{ minCutoff: -1 }],
    [{ dCutoff: 0 }],
    [{ beta: -0.1 }],
    [{ beta: NaN }],
    [{ maxGapMs: 0 }],
  ])('rejects invalid params %j and keeps the old ones', (bad) => {
    const f = new OneEuroFilter(cfg);
    expect(() => f.setParams(bad)).toThrow(RangeError);
    expect(f.getParams()).toMatchObject(cfg);
    expect(() => new OneEuroFilter({ ...cfg, ...bad })).toThrow(RangeError);
  });
});

describe('createLandmarkFilter: shape and independence', () => {
  it('returns a new array of 21 new points and does not touch the input', () => {
    const f = createLandmarkFilter(cfg);
    const input = hand((i) => ({ x: 0.1 + i * 0.01, y: 0.5, z: 0 }));
    const copy = structuredClone(input);
    const out1 = f.apply(input, 0);
    const out2 = f.apply(input, DT);
    expect(out1).toHaveLength(LANDMARK_COUNT);
    expect(out1).not.toBe(input);
    expect(out1).not.toBe(out2);
    expect(out1[0]).not.toBe(input[0]);
    expect(input).toEqual(copy);
  });

  it('each axis of each landmark is filtered independently', () => {
    const f = createLandmarkFilter({ ...cfg, beta: 0 });
    const still = hand(() => ({ x: 0.5, y: 0.5, z: 0 }));
    for (let k = 0; k < 10; k++) f.apply(still, k * DT);
    const moved = hand(() => ({ x: 0.5, y: 0.5, z: 0 }));
    moved[8] = { x: 0.9, y: 0.5, z: 0 }; // only index-tip x moves
    const out = f.apply(moved, 10 * DT);
    expect(out[8].x).toBeGreaterThan(0.5);
    expect(out[8].y).toBe(0.5);
    expect(out[8].z).toBe(0);
    for (let i = 0; i < LANDMARK_COUNT; i++) if (i !== 8) expect(out[i]).toEqual({ x: 0.5, y: 0.5, z: 0 });
  });

  it('matches 63 scalar OneEuroFilters exactly', () => {
    const r = rng(3);
    const lf = createLandmarkFilter(cfg);
    const scalars = Array.from({ length: LANDMARK_COUNT * 3 }, () => new OneEuroFilter(cfg));
    for (let k = 0; k < 40; k++) {
      const pts = hand((i) => ({ x: 0.5 + 0.05 * gaussian(r), y: 0.4 + i * 0.01 + 0.02 * gaussian(r), z: 0.01 * gaussian(r) }));
      const ts = k * DT + (k % 3); // uneven dt
      const out = lf.apply(pts, ts);
      for (let i = 0; i < LANDMARK_COUNT; i++) {
        expect(out[i].x).toBe(scalars[i * 3].filter(pts[i].x, ts));
        expect(out[i].y).toBe(scalars[i * 3 + 1].filter(pts[i].y, ts));
        expect(out[i].z).toBe(scalars[i * 3 + 2].filter(pts[i].z, ts));
      }
    }
  });

  it('wrong count throws (contract: validate first)', () => {
    const f = createLandmarkFilter(cfg);
    expect(() => f.apply(hand(() => ({ x: 0, y: 0, z: 0 })).slice(0, 20), 0)).toThrow(TypeError);
  });

  it('non-finite coordinate: ignored frame if primed, throws if nothing to fall back to', () => {
    const f = createLandmarkFilter(cfg);
    const bad = hand(() => ({ x: 0.5, y: 0.5, z: 0 }));
    bad[3] = { x: NaN, y: 0.5, z: 0 };
    expect(() => f.apply(bad, 0)).toThrow(TypeError);
    const good = hand(() => ({ x: 0.5, y: 0.5, z: 0 }));
    const first = f.apply(good, 0);
    expect(f.apply(bad, DT)).toEqual(first);
  });
});

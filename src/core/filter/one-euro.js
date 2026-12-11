// One Euro Filter (Casiez, Roussel, Vogel, CHI 2012), contract: docs/CONTRACT.md §7 "OneEuroFilter".
//
// One implementation, two shapes:
// - OneEuroFilter: one scalar channel.
// - createLandmarkFilter: 63 independent channels (21 landmarks x x/y/z) sharing one timestamp.
// Both run the same step() over a typed-array state, so the per-frame path allocates nothing
// except the output array the contract requires (published frames are frozen, see CONTRACT §2.2).
//
// Time rules (CONTRACT §4.2: dt comes from the frame timestamp, never from wall clock):
// - first sample, or first after reset(): passes through unchanged.
// - timestamp not finite, or dt <= 0 (duplicate / going back): return the last output, state untouched.
// - dt > maxGapMs: the old state is stale, so restart from this sample (same as reset() + first sample).

import { LANDMARK_COUNT } from '../contract/constants.js';

/** @typedef {import('../contract/types.js').Point3} Point3 */
/** @typedef {import('../contract/config.js').AppConfig['filter']} FilterConfig */
/** @typedef {FilterConfig & {maxGapMs?: number}} FilterParams */

/**
 * Gap after which the filter restarts instead of smoothing across it.
 * Same value as tracking.recoveryTimeoutMs: a gap that long ends the track anyway, and
 * the derivative estimated across it is meaningless. Not an AppConfig key (contract unchanged);
 * pass `maxGapMs` in params to override.
 */
export const DEFAULT_MAX_GAP_MS = 300;

const TWO_PI = 2 * Math.PI;

/**
 * Smoothing factor of a first-order low-pass at `cutoffHz` for a step of `dtS` seconds.
 * @param {number} cutoffHz
 * @param {number} dtS
 */
function smoothingFactor(cutoffHz, dtS) {
  const r = TWO_PI * cutoffHz * dtS;
  return r / (r + 1);
}

/**
 * Validated, mutable copy of the params. Throws on values that would make the filter emit NaN
 * or run backwards; resolveConfig() only checks "finite number".
 * @param {Partial<FilterParams>} p
 * @param {Required<FilterParams>} into
 */
function applyParams(p, into) {
  const next = { ...into, ...p };
  if (!(next.minCutoff > 0)) throw new RangeError(`filter.minCutoff must be > 0 Hz, got ${next.minCutoff}`);
  if (!(next.dCutoff > 0)) throw new RangeError(`filter.dCutoff must be > 0 Hz, got ${next.dCutoff}`);
  if (!(next.beta >= 0) || !Number.isFinite(next.beta)) throw new RangeError(`filter.beta must be >= 0, got ${next.beta}`);
  if (!(next.maxGapMs > 0)) throw new RangeError(`filter.maxGapMs must be > 0 ms, got ${next.maxGapMs}`);
  into.minCutoff = next.minCutoff;
  into.dCutoff = next.dCutoff;
  into.beta = next.beta;
  into.maxGapMs = next.maxGapMs;
}

/** @param {FilterParams} params */
function initialParams(params) {
  /** @type {Required<FilterParams>} */
  const p = { minCutoff: NaN, beta: NaN, dCutoff: NaN, maxGapMs: DEFAULT_MAX_GAP_MS };
  applyParams(params, p);
  return p;
}

/**
 * Channel state in parallel typed arrays. x = last filtered value, dx = last filtered derivative.
 * @param {number} n
 */
function createState(n) {
  return { n, x: new Float64Array(n), dx: new Float64Array(n), lastTs: NaN, primed: false };
}

/**
 * One filter step for channel i. Caller guarantees value finite and dtS > 0.
 * @param {ReturnType<typeof createState>} s
 * @param {number} i
 * @param {number} value
 * @param {number} dtS
 * @param {Required<FilterParams>} p
 */
function step(s, i, value, dtS, p) {
  const rawDx = (value - s.x[i]) / dtS;
  const aD = smoothingFactor(p.dCutoff, dtS);
  const dx = s.dx[i] + aD * (rawDx - s.dx[i]);
  const cutoff = p.minCutoff + p.beta * Math.abs(dx);
  const a = smoothingFactor(cutoff, dtS);
  s.dx[i] = dx;
  s.x[i] += a * (value - s.x[i]);
  return s.x[i];
}

/**
 * Decide what a new timestamp means for the shared clock of a state.
 * @param {ReturnType<typeof createState>} s
 * @param {number} timestampMs
 * @param {Required<FilterParams>} p
 * @returns {'restart' | 'skip' | number}  number = dt in seconds
 */
function classifyTime(s, timestampMs, p) {
  if (!Number.isFinite(timestampMs)) return 'skip';
  if (!s.primed) return 'restart';
  const dtMs = timestampMs - s.lastTs;
  if (!(dtMs > 0)) return 'skip';
  if (dtMs > p.maxGapMs) return 'restart';
  return dtMs / 1000;
}

/** Scalar One Euro Filter. */
export class OneEuroFilter {
  /** @param {FilterParams} params  {minCutoff Hz, beta, dCutoff Hz, maxGapMs?} */
  constructor(params) {
    this._p = initialParams(params);
    this._s = createState(1);
  }

  /**
   * @param {number} value
   * @param {number} timestampMs  performance.now() domain
   * @returns {number}  Filtered value; last output on bad time/value; NaN only if nothing valid was seen yet.
   */
  filter(value, timestampMs) {
    const s = this._s;
    if (!Number.isFinite(value)) return s.primed ? s.x[0] : NaN;
    const t = classifyTime(s, timestampMs, this._p);
    if (t === 'skip') return s.primed ? s.x[0] : NaN;
    if (t === 'restart') {
      s.x[0] = value;
      s.dx[0] = 0;
    } else {
      step(s, 0, value, t, this._p);
    }
    s.lastTs = timestampMs;
    s.primed = true;
    return s.x[0];
  }

  reset() {
    this._s.primed = false;
    this._s.lastTs = NaN;
  }

  /** @param {Partial<FilterParams>} params  Applies from the next sample; state kept. */
  setParams(params) {
    applyParams(params, this._p);
  }

  /** @returns {Readonly<Required<FilterParams>>} */
  getParams() {
    return { ...this._p };
  }
}

const CHANNELS = LANDMARK_COUNT * 3;

/** @param {ReadonlyArray<Point3>} points */
function allFinite(points) {
  for (let i = 0; i < points.length; i++) {
    const q = points[i];
    if (!Number.isFinite(q.x) || !Number.isFinite(q.y) || !Number.isFinite(q.z)) return false;
  }
  return true;
}

/**
 * 63 independent One Euro channels (landmark i: x -> 3i, y -> 3i+1, z -> 3i+2).
 * Only the timestamp is shared, because all 63 values come from the same frame.
 * @param {FilterParams} params
 */
export function createLandmarkFilter(params) {
  const p = initialParams(params);
  const s = createState(CHANNELS);

  /** @returns {Point3[]} */
  function snapshot() {
    const out = new Array(LANDMARK_COUNT);
    for (let i = 0; i < LANDMARK_COUNT; i++) {
      const k = i * 3;
      out[i] = { x: s.x[k], y: s.x[k + 1], z: s.x[k + 2] };
    }
    return out;
  }

  return {
    /**
     * @param {ReadonlyArray<Point3>} points  21 validated landmarks (validateLandmarks ok)
     * @param {number} timestampMs
     * @returns {Point3[]}  NEW array of 21 new points; input untouched.
     *   Bad/duplicate timestamp -> copy of the last output (or of the input if nothing was seen yet).
     *   Any non-finite coordinate -> whole frame ignored like a bad timestamp (validation should have
     *   rejected it); throws if there is no previous output to return.
     */
    apply(points, timestampMs) {
      if (points.length !== LANDMARK_COUNT) {
        throw new TypeError(`createLandmarkFilter.apply: expected ${LANDMARK_COUNT} points, got ${points.length}`);
      }
      const t = allFinite(points) ? classifyTime(s, timestampMs, p) : 'bad-input';
      if (t === 'bad-input' && !s.primed) {
        throw new TypeError('createLandmarkFilter.apply: non-finite coordinate; run validateLandmarks first');
      }
      if (t === 'skip' || t === 'bad-input') {
        return s.primed ? snapshot() : points.map((q) => ({ x: q.x, y: q.y, z: q.z }));
      }
      for (let i = 0; i < LANDMARK_COUNT; i++) {
        const q = points[i];
        const k = i * 3;
        channel(k, q.x, t);
        channel(k + 1, q.y, t);
        channel(k + 2, q.z, t);
      }
      s.lastTs = timestampMs;
      s.primed = true;
      return snapshot();
    },

    reset() {
      s.primed = false;
      s.lastTs = NaN;
    },

    /** @param {Partial<FilterParams>} next  Applies from the next frame; state kept. */
    setParams(next) {
      applyParams(next, p);
    },

    /** @returns {Readonly<Required<FilterParams>>} */
    getParams() {
      return { ...p };
    },
  };

  /**
   * @param {number} k
   * @param {number} value
   * @param {'restart' | number} t
   */
  function channel(k, value, t) {
    if (t === 'restart') {
      s.x[k] = value;
      s.dx[k] = 0;
    } else {
      step(s, k, value, t, p);
    }
  }
}

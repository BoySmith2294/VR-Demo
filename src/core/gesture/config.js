// Gesture thresholds (owner Data). There is no settings UI: these are the shipped values.
// Every distance threshold is a ratio to the hand scale `palmWidth` (see features.js), never pixels.
// Values were chosen on SYNTHETIC hands (tests/fixtures/synthetic-hand.js), not on real MediaPipe output.

/**
 * @typedef {Object} GestureConfig
 * @property {number} pinchEnter  pinchRatio below this starts a pinch.
 * @property {number} pinchExit  An active pinch ends only when pinchRatio rises above this (hysteresis).
 * @property {number} fistScoreMax  With all four fingers curled, fist when
 *   indexReach + FIST_RELATIVE_WEIGHT * (indexReach - mean(middle, ring, pinky reach)) < this (see features.js).
 *   Separates a fist (thumb lies near the curled index tip) from a pinch with the other fingers curled.
 * @property {number} fistExitScoreMax  While the previous pose was fist, it stays fist while the fist score is below this
 *   (hysteresis, >= fistScoreMax). 1.90: on the synthetic fist->open path the score passes 1.72 at t~0.46 and the
 *   first finger reads extended at t~0.615 (score ~1.98); 1.90 sits between, so a real opening always exits.
 * @property {number} fistExitMinCurled  While the previous pose was fist, this many of index..pinky curled is enough
 *   (integer 1..4; 4 = no hysteresis on finger count). 3 = one finger may flicker to "extended" for a frame.
 * @property {number} openExitMinExtended  While the previous pose was open_palm, this many of index..pinky extended is
 *   enough (integer 1..4). 3 = one finger may flicker to "curled" for a frame.
 * @property {number} confirmFrames  Same pose this many frames in a row before 'start' (engine).
 * @property {number} releaseFrames  Another pose this many observed frames in a row before 'end' (engine, integer >= 1).
 *   1 = the first other frame ends it.
 * @property {number} cooldownMs  After 'end', same gesture on the same hand is ignored this long (engine).
 * @property {number} fistHoldMs  Fist held this long -> fist_hold (engine).
 * @property {number} calibrationMs  Open, still palm time needed by the calibrator.
 * @property {number} calibrationMaxSpeed  Palm speed (palmWidths per second) above which a calibration frame is not "still".
 * @property {number} calibrationMaxGapMs  Gap between valid frames counted as calibration time is capped at this.
 */

/** @type {Readonly<GestureConfig>} */
export const DEFAULT_GESTURE_CONFIG = Object.freeze({
  pinchEnter: 0.22,
  pinchExit: 0.32,
  fistScoreMax: 1.72,
  fistExitScoreMax: 1.9,
  fistExitMinCurled: 3,
  openExitMinExtended: 3,
  confirmFrames: 3,
  releaseFrames: 1,
  cooldownMs: 250,
  fistHoldMs: 500,
  calibrationMs: 3000,
  calibrationMaxSpeed: 1.0,
  calibrationMaxGapMs: 100,
});

/**
 * Bounds that deriveConfig() never leaves, whatever the calibration says.
 * pinchEnter >= 0.12: below it a real touching pinch (tip landmarks sit ~1 cm apart) may never register.
 * pinchExit - pinchEnter >= 0.06: smaller bands flicker under noise (see hysteresis test).
 */
export const CALIBRATION_LIMITS = Object.freeze({
  pinchEnterMin: 0.12,
  pinchEnterMax: 0.22,
  minHysteresis: 0.06,
  /** pinchExit may not exceed this fraction of the user's own open-hand pinchRatio. */
  exitFractionOfOpen: 0.5,
});

const KEYS = Object.keys(DEFAULT_GESTURE_CONFIG);

function checkConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') throw new TypeError('gesture config must be an object');
  for (const k of KEYS) {
    if (typeof cfg[k] !== 'number' || !Number.isFinite(cfg[k]) || cfg[k] < 0) {
      throw new RangeError(`gesture config ${k} must be a finite number >= 0, got ${String(cfg[k])}`);
    }
  }
  if (!(cfg.pinchExit > cfg.pinchEnter)) throw new RangeError('pinchExit must be > pinchEnter');
  if (!(cfg.fistExitScoreMax >= cfg.fistScoreMax)) throw new RangeError('fistExitScoreMax must be >= fistScoreMax');
  if (!Number.isInteger(cfg.releaseFrames) || cfg.releaseFrames < 1) {
    throw new RangeError(`gesture config releaseFrames must be an integer >= 1, got ${String(cfg.releaseFrames)}`);
  }
  for (const k of ['fistExitMinCurled', 'openExitMinExtended']) {
    if (!Number.isInteger(cfg[k]) || cfg[k] < 1 || cfg[k] > 4) {
      throw new RangeError(`gesture config ${k} must be an integer 1..4, got ${String(cfg[k])}`);
    }
  }
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * Personal config from a calibration result. Only ever TIGHTENS pinch thresholds (a person whose open
 * hand keeps thumb and index close gets lower thresholds so the open hand never reads as a pinch);
 * never loosens them past the base values, and always stays inside CALIBRATION_LIMITS.
 * @param {Readonly<GestureConfig>} base
 * @param {{openPinchRatio: number} | null} calibration  createCalibrator(...).push(...).result
 * @returns {Readonly<GestureConfig>} new frozen object; `base` itself when calibration is null
 */
export function deriveConfig(base, calibration) {
  checkConfig(base);
  if (calibration === null || calibration === undefined) return base;
  const open = calibration.openPinchRatio;
  if (typeof open !== 'number' || !Number.isFinite(open) || open <= 0) {
    throw new RangeError(`calibration.openPinchRatio must be a finite number > 0, got ${String(open)}`);
  }
  const L = CALIBRATION_LIMITS;
  const ratio = base.pinchEnter / base.pinchExit;
  const exitCap = Math.min(base.pinchExit, open * L.exitFractionOfOpen);
  let pinchEnter = clamp(exitCap * ratio, L.pinchEnterMin, Math.min(L.pinchEnterMax, base.pinchEnter));
  let pinchExit = Math.max(exitCap, pinchEnter + L.minHysteresis);
  pinchEnter = Math.round(pinchEnter * 1000) / 1000;
  pinchExit = Math.round(pinchExit * 1000) / 1000;
  return Object.freeze({ ...base, pinchEnter, pinchExit });
}

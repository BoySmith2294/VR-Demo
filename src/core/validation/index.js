// Validation (CONTRACT.md §1, §7). Pure functions, no allocation on the accept path.
// Two checkpoints only:
// - validateLandmarks: structure, at normalization (src/mediapipe), data from MediaPipe is untrusted.
// - checkPlausibility: time continuity, after association, detection vs the track it was matched to.
// Everything downstream trusts the types.

import { LANDMARK_COUNT, REJECT_REASONS } from '../contract/constants.js';
import { aspectDistance } from '../contract/geometry.js';

/** @typedef {import('../contract/types.js').ValidationResult} ValidationResult */
/** @typedef {import('../contract/types.js').Detection} Detection */
/** @typedef {import('../contract/types.js').TrackSnapshot} TrackSnapshot */
/** @typedef {import('../contract/config.js').AppConfig['validation']} ValidationConfig */

/** @type {ValidationResult} */
const OK = Object.freeze({ ok: true });

/**
 * @param {import('../contract/types.js').RejectReason} reason
 * @param {string} detail
 * @returns {ValidationResult}
 */
function reject(reason, detail) {
  return { ok: false, reason, detail };
}

/** @param {unknown} v @returns {v is number} */
const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * Structural check of one hand's image landmarks.
 * Order of checks: count, then per point non-finite, then range (first failure wins).
 * @param {unknown} landmarks
 * @param {ValidationConfig} cfg  uses coordMargin
 * @returns {ValidationResult}
 */
export function validateLandmarks(landmarks, cfg) {
  if (!Array.isArray(landmarks)) return reject(REJECT_REASONS.WRONG_COUNT, 'landmarks is not an array');
  if (landmarks.length !== LANDMARK_COUNT) {
    return reject(REJECT_REASONS.WRONG_COUNT, `expected ${LANDMARK_COUNT} landmarks, got ${landmarks.length}`);
  }
  const lo = -cfg.coordMargin;
  const hi = 1 + cfg.coordMargin;
  for (let i = 0; i < LANDMARK_COUNT; i++) {
    const p = landmarks[i];
    if (typeof p !== 'object' || p === null) return reject(REJECT_REASONS.NON_FINITE, `landmark ${i} is not a point`);
    if (!isFiniteNumber(p.x) || !isFiniteNumber(p.y) || !isFiniteNumber(p.z)) {
      return reject(REJECT_REASONS.NON_FINITE, `landmark ${i} = (${p.x}, ${p.y}, ${p.z})`);
    }
    if (p.x < lo || p.x > hi || p.y < lo || p.y > hi) {
      return reject(REJECT_REASONS.OUT_OF_RANGE, `landmark ${i} = (${p.x}, ${p.y}) outside [${lo}, ${hi}]`);
    }
  }
  return OK;
}

/**
 * Frame timestamp vs the previous accepted one. Rejects non-numbers, NaN/Infinity and time that
 * does not move forward (duplicate or backwards). Upstream nextMonotonicTimestamp() should already
 * guarantee this; a failure here is a pipeline bug, counted not hidden.
 * @param {number | null} prevMs  null = no previous timestamp
 * @param {unknown} timestampMs
 * @returns {ValidationResult}
 */
export function validateTimestamp(prevMs, timestampMs) {
  if (!isFiniteNumber(timestampMs)) return reject(REJECT_REASONS.BAD_TIMESTAMP, `timestamp ${String(timestampMs)} is not a finite number`);
  if (prevMs === null) return OK;
  if (!isFiniteNumber(prevMs)) return reject(REJECT_REASONS.BAD_TIMESTAMP, `previous timestamp ${String(prevMs)} is not a finite number`);
  if (timestampMs <= prevMs) {
    return reject(REJECT_REASONS.BAD_TIMESTAMP, `non-monotonic: ${timestampMs} <= previous ${prevMs}`);
  }
  return OK;
}

/**
 * Largest palm displacement (fh) accepted after `gapMs`.
 * @param {number} gapMs
 * @param {ValidationConfig} cfg
 */
export function allowedJumpFh(gapMs, cfg) {
  return cfg.minJumpAllowanceFh + cfg.maxPalmSpeedFh * (gapMs / 1000);
}

/**
 * Temporal check of a detection against the track it was matched to:
 * palm displacement (fh, aspect-corrected) <= minJumpAllowanceFh + maxPalmSpeedFh * gapSeconds.
 * @param {Detection} detection
 * @param {TrackSnapshot} track
 * @param {number} timestampMs  frame time of the detection
 * @param {number} aspect  frameWidth / frameHeight
 * @param {ValidationConfig} cfg
 * @returns {ValidationResult}
 */
export function checkPlausibility(detection, track, timestampMs, aspect, cfg) {
  if (!(aspect > 0) || !Number.isFinite(aspect)) throw new RangeError(`aspect must be a finite number > 0, got ${aspect}`);
  const time = validateTimestamp(track.lastSeenTimestamp, timestampMs);
  if (!time.ok) return time;
  const a = detection.palmCenter;
  const b = track.palmCenter;
  if (!isFiniteNumber(a.x) || !isFiniteNumber(a.y) || !isFiniteNumber(b.x) || !isFiniteNumber(b.y)) {
    return reject(REJECT_REASONS.NON_FINITE, 'palmCenter has a non-finite coordinate');
  }
  const gapMs = timestampMs - track.lastSeenTimestamp;
  const dist = aspectDistance(a, b, aspect);
  const allowed = allowedJumpFh(gapMs, cfg);
  if (dist > allowed) {
    return reject(
      REJECT_REASONS.IMPLAUSIBLE_JUMP,
      `palm moved ${dist.toFixed(3)} fh in ${gapMs.toFixed(0)} ms, allowed ${allowed.toFixed(3)} fh`,
    );
  }
  return OK;
}

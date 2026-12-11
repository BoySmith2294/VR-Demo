// Hand shape features and pose classification (owner Data). Pure: no DOM, no MediaPipe.
// Uses x,y only (x scaled by aspect, same as aspectDistance); z and worldLandmarks are never read.
// All lengths are divided by the hand scale, so results do not depend on hand size, distance to the
// camera, in-plane rotation or frame aspect.

import { LANDMARK_COUNT } from '../contract/constants.js';
import { DEFAULT_GESTURE_CONFIG } from './config.js';

/**
 * Hand scale = max(|INDEX_MCP - PINKY_MCP|, PALM_LENGTH_TO_WIDTH * |WRIST - MIDDLE_MCP|).
 * Both are palm bones that do not move with the fingers; taking the larger one keeps the scale when
 * the hand turns sideways (width shrinks) or tilts (length shrinks).
 */
export const PALM_LENGTH_TO_WIDTH = 0.7;
/** Finger counts as extended when |wrist-tip| > this * |wrist-pip|. Straight ~1.3, curled < 1. */
export const FINGER_EXTENDED_RATIO = 1.12;
/** Thumb counts as extended when |tip-pinkyMcp| > this * |ip-pinkyMcp|. */
export const THUMB_EXTENDED_RATIO = 1.08;
/**
 * Weight of the index tip reach relative to the other curled fingers in the fist score. Tilting the hand
 * moves all curled tips together, so the relative part stays small in a fist but not in a pinch.
 */
export const FIST_RELATIVE_WEIGHT = 1.5;
/** Below this hand scale (fh) the hand is degenerate: no ratios are computed. */
export const MIN_PALM_WIDTH_FH = 1e-4;

const FINGERS = Object.freeze([
  // [mcp, pip, tip]
  [5, 6, 8],
  [9, 10, 12],
  [13, 14, 16],
  [17, 18, 20],
]);

/**
 * @typedef {Object} HandFeatures
 * @property {number} palmWidth  Hand scale in fh (see PALM_LENGTH_TO_WIDTH).
 * @property {number} pinchRatio  |THUMB_TIP - INDEX_TIP| / (refPalmWidth ?? palmWidth). NaN if degenerate.
 * @property {ReadonlyArray<boolean>} extended  [thumb, index, middle, ring, pinky]
 * @property {number} extendedCount  Number of true values in `extended` (0..5).
 * @property {ReadonlyArray<number>} tipReach  |WRIST - tip| / palmWidth for [thumb, index, middle, ring, pinky].
 */

function dist(lm, i, j, aspect) {
  const dx = (lm[i].x - lm[j].x) * aspect;
  const dy = lm[i].y - lm[j].y;
  return Math.sqrt(dx * dx + dy * dy);
}

function checkInput(landmarks, aspect, refPalmWidth) {
  if (!Array.isArray(landmarks) || landmarks.length !== LANDMARK_COUNT) {
    throw new TypeError(`landmarks must be an array of ${LANDMARK_COUNT} points`);
  }
  for (let i = 0; i < LANDMARK_COUNT; i++) {
    const p = landmarks[i];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
      throw new TypeError(`landmark ${i} has a non-finite x/y`);
    }
  }
  if (typeof aspect !== 'number' || !Number.isFinite(aspect) || aspect <= 0) {
    throw new RangeError(`aspect must be a finite number > 0, got ${String(aspect)}`);
  }
  if (refPalmWidth !== undefined && refPalmWidth !== null) {
    if (typeof refPalmWidth !== 'number' || !Number.isFinite(refPalmWidth) || refPalmWidth <= 0) {
      throw new RangeError(`refPalmWidth must be a finite number > 0, got ${String(refPalmWidth)}`);
    }
  }
}

const NO_EXTENDED = Object.freeze([false, false, false, false, false]);
const NAN5 = Object.freeze([NaN, NaN, NaN, NaN, NaN]);

/**
 * @param {ReadonlyArray<{x:number,y:number,z?:number}>} landmarks  21 normalized image landmarks
 * @param {{aspect: number, refPalmWidth?: number|null}} opts  aspect = frameWidth / frameHeight;
 *   refPalmWidth (fh) replaces this frame's palmWidth as the pinchRatio denominator when given.
 * @returns {Readonly<HandFeatures>}
 */
export function computeHandFeatures(landmarks, opts) {
  const aspect = opts?.aspect;
  const refPalmWidth = opts?.refPalmWidth;
  checkInput(landmarks, aspect, refPalmWidth);

  const width = dist(landmarks, 5, 17, aspect);
  const length = dist(landmarks, 0, 9, aspect);
  const palmWidth = Math.max(width, PALM_LENGTH_TO_WIDTH * length);
  if (!(palmWidth > MIN_PALM_WIDTH_FH)) {
    return Object.freeze({ palmWidth, pinchRatio: NaN, extended: NO_EXTENDED, extendedCount: 0, tipReach: NAN5 });
  }

  const extended = [false, false, false, false, false];
  const tipReach = [0, 0, 0, 0, 0];
  extended[0] = dist(landmarks, 4, 17, aspect) > THUMB_EXTENDED_RATIO * dist(landmarks, 3, 17, aspect);
  tipReach[0] = dist(landmarks, 0, 4, aspect) / palmWidth;
  for (let f = 0; f < 4; f++) {
    const [, pip, tip] = FINGERS[f];
    const dTip = dist(landmarks, 0, tip, aspect);
    extended[f + 1] = dTip > FINGER_EXTENDED_RATIO * dist(landmarks, 0, pip, aspect);
    tipReach[f + 1] = dTip / palmWidth;
  }
  let extendedCount = 0;
  for (const e of extended) if (e) extendedCount++;

  const den = refPalmWidth ?? palmWidth;
  return Object.freeze({
    palmWidth,
    pinchRatio: dist(landmarks, 4, 8, aspect) / den,
    extended: Object.freeze(extended),
    extendedCount,
    tipReach: Object.freeze(tipReach),
  });
}

/**
 * Pose of one frame. Order matters:
 * 1. fist: index..pinky all curled AND the index tip is not reaching out (fist score < fistScoreMax).
 *    Checked first because in a fist the thumb tip can lie right next to the index tip.
 *    Hysteresis: while the previous pose was fist, it stays fist with only fistExitMinCurled fingers
 *    curled and fist score < fistExitScoreMax, so a 1-frame wobble does not end a held fist.
 * 2. pinch: pinchRatio < pinchEnter, or < pinchExit while the previous pose was pinch (hysteresis).
 * 3. open_palm: index..pinky all extended (thumb not required). Hysteresis: while the previous pose
 *    was open_palm, openExitMinExtended extended fingers are enough.
 * 4. otherwise none (pointing, half-closed, degenerate).
 * @param {Readonly<HandFeatures> | null | undefined} features
 * @param {'pinch'|'fist'|'open_palm'|'none'|null|undefined} prevPose
 * @param {Readonly<import('./config.js').GestureConfig>} [cfg]
 * @returns {'pinch'|'fist'|'open_palm'|'none'}
 */
export function classifyPose(features, prevPose, cfg = DEFAULT_GESTURE_CONFIG) {
  if (!features || !Number.isFinite(features.pinchRatio)) return 'none';
  const ext = features.extended;
  const reach = features.tipReach;
  let extendedFingers = 0;
  for (let f = 1; f <= 4; f++) if (ext[f]) extendedFingers++;
  const holdingFist = prevPose === 'fist';
  const minCurled = holdingFist ? cfg.fistExitMinCurled : 4;
  if (4 - extendedFingers >= minCurled && reach) {
    const relative = reach[1] - (reach[2] + reach[3] + reach[4]) / 3;
    const scoreMax = holdingFist ? cfg.fistExitScoreMax : cfg.fistScoreMax;
    if (reach[1] + FIST_RELATIVE_WEIGHT * relative < scoreMax) return 'fist';
  }
  const pinchLimit = prevPose === 'pinch' ? cfg.pinchExit : cfg.pinchEnter;
  if (features.pinchRatio < pinchLimit) return 'pinch';
  const minExtended = prevPose === 'open_palm' ? cfg.openExitMinExtended : 4;
  if (extendedFingers >= minExtended) return 'open_palm';
  return 'none';
}

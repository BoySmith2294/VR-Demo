// GestureRecognizerResult (HandLandmarkerResult + gestures) -> Detection[] (CONTRACT.md §1, §5). Pure, no MediaPipe import, so it is unit-testable.
// The only place that applies handedness.invertReported.

import { computePalmCenter, HANDEDNESS, LANDMARK_COUNT } from '../core/contract/index.js';
import { validateLandmarks } from '../core/validation/index.js';

/** @typedef {import('../core/contract/types.js').Detection} Detection */
/** @typedef {import('../core/contract/types.js').RejectReason} RejectReason */
/** @typedef {import('../core/contract/types.js').Point3} Point3 */

/** @param {any} p @returns {Point3} */
const toPoint = (p) => ({ x: p.x, y: p.y, z: p.z });

/** @param {any} arr @returns {Point3[] | null} */
function toWorld(arr) {
  if (!Array.isArray(arr) || arr.length !== LANDMARK_COUNT) return null;
  const out = new Array(LANDMARK_COUNT);
  for (let i = 0; i < LANDMARK_COUNT; i++) {
    const p = arr[i];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) return null;
    out[i] = toPoint(p);
  }
  return out;
}

/**
 * @param {any} categories  Category[] for one hand
 * @param {boolean} invert
 * @returns {{handedness: 'Left'|'Right'|null, handednessScore: number}}
 */
function readHandedness(categories, invert) {
  const top = Array.isArray(categories) ? categories[0] : undefined;
  const score = top && Number.isFinite(top.score) ? Math.min(1, Math.max(0, top.score)) : 0;
  const name = top?.categoryName;
  /** @type {'Left'|'Right'|null} */
  let label = name === HANDEDNESS.LEFT || name === HANDEDNESS.RIGHT ? name : null;
  if (label && invert) label = label === HANDEDNESS.LEFT ? HANDEDNESS.RIGHT : HANDEDNESS.LEFT;
  return { handedness: label, handednessScore: label ? score : 0 };
}

/**
 * Top pose of the pretrained classifier for one hand, or null (HandLandmarker results have none).
 * @param {any} categories  Category[] for one hand
 * @returns {{name: string, score: number} | null}
 */
function readGesture(categories) {
  const top = Array.isArray(categories) ? categories[0] : undefined;
  if (typeof top?.categoryName !== 'string' || !Number.isFinite(top.score)) return null;
  return { name: top.categoryName, score: Math.min(1, Math.max(0, top.score)) };
}

/**
 * @param {any} result  GestureRecognizerResult {landmarks, worldLandmarks, handedness, gestures}
 * @param {{invertReported: boolean}} handednessCfg
 * @param {import('../core/contract/types.js').AppConfig['validation']} validationCfg
 * @returns {{detections: Detection[], rejected: RejectReason[]}}
 */
export function normalizeResult(result, handednessCfg, validationCfg) {
  /** @type {Detection[]} */
  const detections = [];
  /** @type {RejectReason[]} */
  const rejected = [];
  const hands = Array.isArray(result?.landmarks) ? result.landmarks : [];
  for (let i = 0; i < hands.length; i++) {
    const v = validateLandmarks(hands[i], validationCfg);
    if (!v.ok) {
      rejected.push(v.reason);
      continue;
    }
    const landmarks = hands[i].map(toPoint);
    const { handedness, handednessScore } = readHandedness(result.handedness?.[i], handednessCfg.invertReported);
    detections.push({
      sourceIndex: i,
      landmarks,
      worldLandmarks: toWorld(result.worldLandmarks?.[i]),
      handedness,
      handednessScore,
      wrist: landmarks[0],
      palmCenter: computePalmCenter(landmarks),
      gesture: readGesture(result.gestures?.[i]),
    });
  }
  return { detections, rejected };
}

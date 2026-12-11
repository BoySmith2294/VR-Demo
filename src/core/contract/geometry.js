// Shared geometry conventions. Pure functions; every module that measures distance uses these
// so association, validation and metrics agree on units.

import { PALM_LANDMARKS } from './constants.js';

/** @typedef {import('./types.js').Point3} Point3 */

/**
 * Distance between two normalized image points in "frame heights" (fh):
 * x is scaled by aspect = frameWidth / frameHeight so 1 fh is the same pixel length on both axes.
 * Ignores z (relative depth is not a reliable distance).
 * @param {{x: number, y: number}} a
 * @param {{x: number, y: number}} b
 * @param {number} aspect  frameWidth / frameHeight
 * @returns {number}
 */
export function aspectDistance(a, b, aspect) {
  const dx = (a.x - b.x) * aspect;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * palmCenter = mean of PALM_LANDMARKS (wrist + 4 finger MCPs), all three axes.
 * @param {ReadonlyArray<Point3>} landmarks  21 points
 * @returns {Point3}
 */
export function computePalmCenter(landmarks) {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const i of PALM_LANDMARKS) {
    const p = landmarks[i];
    x += p.x;
    y += p.y;
    z += p.z;
  }
  const n = PALM_LANDMARKS.length;
  return { x: x / n, y: y / n, z: z / n };
}

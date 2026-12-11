// Synthetic hands, ticks and fake dependencies for association/tracking tests (owner Backend).
// Shapes follow src/core/contract/types.js so tests exercise the real contract.

import { computePalmCenter, DEFAULT_CONFIG, resolveConfig } from '../../src/core/contract/index.js';

export const FRAME_W = 1280;
export const FRAME_H = 720;
export const ASPECT = FRAME_W / FRAME_H;
export const FRAME_MS = 1000 / 30;

// Right-hand landmark offsets from the wrist, in units of hand scale (y down, fingers up).
const OFFSETS = [
  [0, 0],
  [-0.3, -0.2], [-0.5, -0.4], [-0.65, -0.6], [-0.8, -0.75],
  [-0.2, -0.9], [-0.22, -1.25], [-0.24, -1.5], [-0.25, -1.7],
  [0, -0.95], [0, -1.35], [0, -1.6], [0, -1.8],
  [0.18, -0.9], [0.2, -1.25], [0.21, -1.48], [0.22, -1.65],
  [0.35, -0.8], [0.4, -1.05], [0.43, -1.22], [0.45, -1.38],
];

/**
 * A Detection whose palmCenter is exactly at (x, y).
 * @param {{x: number, y: number, hand?: 'Left'|'Right', label?: 'Left'|'Right'|null, score?: number, scale?: number, sourceIndex?: number}} o
 *   hand = anatomical hand (shape), label = what MediaPipe reported (default = hand).
 */
export function makeDetection({ x, y, hand = 'Right', label, score = 0.95, scale = 0.12, sourceIndex = 0 }) {
  const flip = hand === 'Left' ? -1 : 1;
  const pts = OFFSETS.map(([dx, dy]) => ({ x: (flip * dx * scale) / ASPECT, y: dy * scale, z: -0.01 * Math.abs(dy) }));
  const pc = computePalmCenter(pts);
  const landmarks = pts.map((p) => ({ x: p.x - pc.x + x, y: p.y - pc.y + y, z: p.z }));
  return {
    sourceIndex,
    landmarks,
    worldLandmarks: null,
    handedness: label === undefined ? hand : label,
    handednessScore: score,
    wrist: landmarks[0],
    palmCenter: computePalmCenter(landmarks),
  };
}

/** @param {number} frameId @param {number} timestampMs */
export function makeTick(frameId, timestampMs, w = FRAME_W, h = FRAME_H) {
  return { frameId, timestampMs, sourceTimeMs: timestampMs, sourceTimeKind: 'callback', frameWidth: w, frameHeight: h };
}

/** Pass-through LandmarkFilter that records calls. Real One Euro is tested by Data. */
export function createFakeFilterFactory() {
  const stats = { created: 0, resets: 0, applies: 0, setParams: 0 };
  const factory = () => {
    stats.created++;
    return {
      apply: (/** @type {any[]} */ pts) => {
        stats.applies++;
        return pts.map((p) => ({ x: p.x, y: p.y, z: p.z }));
      },
      reset: () => {
        stats.resets++;
      },
      setParams: () => {
        stats.setParams++;
      },
    };
  };
  return { factory, stats };
}

export const acceptAll = () => ({ ok: true });

/** Deterministic PRNG (mulberry32) so "random" array orders are reproducible. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** @template T @param {T[]} arr @param {() => number} rand @returns {T[]} */
export function shuffled(arr, rand) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.map((d, i) => ({ ...d, sourceIndex: i }));
}

export { DEFAULT_CONFIG, resolveConfig };

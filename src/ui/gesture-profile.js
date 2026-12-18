// ขั้น 24: the gesture engine as the commands use it. The engine, its features and its classifier stay as they
// are (src/core/gesture); this file only passes its own thresholds and pose rule through the engine's options.
//
// Why: the core thresholds were picked on synthetic hands. Measured on real hand landmarks (HaGRIDv2 validation
// set, ~3,000 hands per pose, MediaPipe points) they miss 4-5 of 10 real pinches and 1-2 of 10 real fists:
//   pinch  touching fingertips read 0.11-0.35 of the palm width apart (median 0.21), the core wants < 0.22
//   fist   "are the index and middle tips back at their own knuckles" separates a fist (index 0.12-0.40 palm
//          widths) from a pinch with curled fingers (0.45-1.09) far better than the core score. The core score is
//          the better one for a hand tilted away from the camera, so either of them is enough.
// Only x,y are used, as in the core. Numbers before/after: README ขั้น 24.

import { classifyPose, computeHandFeatures, createGestureEngine, DEFAULT_GESTURE_CONFIG } from '../core/gesture/index.js';
import { shapeJump, SHAPE_SPIKE } from '../core/tracking/index.js';

/** @typedef {import('../core/contract/types.js').TrackingFrame} TrackingFrame */
/** @typedef {import('../core/contract/types.js').HandOutput} HandOutput */

export const COMMAND_GESTURES = Object.freeze({
  pinchEnter: 0.32,
  pinchExit: 0.45,
  /** Calibration may lower pinchEnter for a hand whose open thumb and index stay close, not below this. */
  pinchEnterMin: 0.24,
  /** All four fingers curled, index and middle tip closer than this to their own knuckle (palm widths)... */
  fistIndexMax: 0.5,
  fistMiddleMax: 0.55,
  /** ...and, with thumb and index tip closer than this, the index must not reach out at all (a pinch does). */
  fistThumbMin: 0.18,
  fistThumbScoreMax: 1.5,
  /** Or a core fist score below this, index tip not this far out: a fist tilted away from the camera. The core's
   *  own looser limit reads a pinch with curled fingers as a fist. */
  fistTiltScoreMax: 1.42,
  fistTiltIndexMax: 0.7,
  /** A fist stays a fist until the index tip is farther than this, or two fingers are straight. */
  fistExitIndexMax: 0.8,
  /** ขั้น 25: a held pinch carries things, so it only becomes a fist when that is clear: index tip this close to its
   *  knuckle and the thumb off the index tip. A pinch with curled fingers read as a fist drops what it holds. */
  pinchToFistIndexMax: 0.42,
  pinchToFistThumbMin: 0.25,
  /** ขั้น 27: pointing finger for pressing a button: index tip this far from its knuckle, and this much farther than
   *  the middle tip is from its own. Low enough for a finger that points partly away from the camera. */
  pokeIndexMin: 0.9,
  pokeIndexKeep: 0.75,
  pokeOverMiddle: 0.35,
  /** 2026-12-18, MediaPipe world landmarks (3D): the image shrinks the thumb-index gap of a hand tilted toward the
   *  camera, so a relaxed hand read as a pinch. A pinch also needs the 3D gap under this (palm widths), held under keep. */
  pinch3dMax: 0.5,
  pinch3dKeep: 0.6,
  /** ...and a finger pointing away from the camera is short on the image. In 3D: index straightness (tip-knuckle
   *  distance / the finger's length) at least this (keep while pointing), middle, ring and pinky at most curledMax. */
  point3dIndexMin: 0.9,
  point3dIndexKeep: 0.8,
  point3dCurledMax: 0.7,
  confirmFrames: 2,
  /** ขั้น 30: a gesture ends after 2 frames of another pose. With 1, one misread frame dropped a carried plug every time
   *  (docs/qa/evidence/m30-plug-stability: 45-60 false drops a minute with one flicker every 40 frames). */
  releaseFrames: 2,
  cooldownMs: 120,
  /** MediaPipe's pretrained gesture classifier decides fist / open palm / neither when it is at least this sure
   *  (its Closed_Fist, Open_Palm, other poses). Pinch stays with the rules: the classifier has no pinch. */
  modelMinScore: 0.6,
  /** The camera may miss a hand this long without a running gesture ending (nothing can start meanwhile). It is drawn on
   *  its last points meanwhile (getSeenFrame). */
  bridgeMs: 200,
});

/**
 * Tracking config for the commands. A hand's "confidence" is how sure MediaPipe is about left or right. That is
 * low for many fists and hands seen from the side, and it used to block every gesture of a clearly seen hand.
 * The score of the chosen side is 0.5-1, so 0.5 = do not block on it; crossing hands are still blocked.
 */
export const COMMAND_TRACKING = Object.freeze({ lowConfidenceEnter: 0.5, lowConfidenceExit: 0.5 });

const THUMB_IN = Object.freeze({ ...DEFAULT_GESTURE_CONFIG, fistScoreMax: COMMAND_GESTURES.fistThumbScoreMax });
const TILTED = Object.freeze({ ...DEFAULT_GESTURE_CONFIG, fistScoreMax: COMMAND_GESTURES.fistTiltScoreMax });

/** Core features + how far the index and middle tips are from their own knuckles, in palm widths. */
function commandFeatures(landmarks, opts) {
  const f = computeHandFeatures(landmarks, opts);
  const d = (i, j) => Math.hypot((landmarks[i].x - landmarks[j].x) * opts.aspect, landmarks[i].y - landmarks[j].y) / f.palmWidth;
  return { ...f, indexCurl: d(8, 5), middleCurl: d(12, 9) };
}

/** @param {ReturnType<typeof commandFeatures>} f  a hand with all four fingers curled */
function isFist(f) {
  const C = COMMAND_GESTURES;
  const coreSaysFist = (/** @type {typeof THUMB_IN} */ cfg) => classifyPose(f, null, cfg) === 'fist';
  if (f.indexCurl < C.fistTiltIndexMax && coreSaysFist(TILTED)) return true;
  if (f.indexCurl >= C.fistIndexMax || f.middleCurl >= C.fistMiddleMax) return false;
  return f.pinchRatio > C.fistThumbMin || coreSaysFist(THUMB_IN);
}

/** Index finger out, the other three curled, not pinching: on the image, or in 3D (world landmarks).
 *  @param {ReturnType<typeof commandFeatures>} f @param {boolean} was @param {any[] | null | undefined} world */
function isPointing(f, was, world) {
  const C = COMMAND_GESTURES;
  if (world?.length === 21) {
    const straight = (/** @type {number} */ m) => d3(world, m, m + 3) / (d3(world, m, m + 1) + d3(world, m + 1, m + 2) + d3(world, m + 2, m + 3));
    if (straight(5) >= (was ? C.point3dIndexKeep : C.point3dIndexMin) && [9, 13, 17].every((m) => straight(m) <= C.point3dCurledMax) && pinch3d(world) > C.pinch3dKeep) return true;
  }
  return !f.extended.slice(2).some(Boolean) && f.pinchRatio > C.pinchExit && f.indexCurl > (was ? C.pokeIndexKeep : C.pokeIndexMin) && f.indexCurl - f.middleCurl > C.pokeOverMiddle;
}

const d3 = (/** @type {any[]} */ w, /** @type {number} */ i, /** @type {number} */ j) => Math.hypot(w[i].x - w[j].x, w[i].y - w[j].y, w[i].z - w[j].z);
/** Thumb-index tip gap in 3D, in palm widths (index-pinky knuckles), which do not shrink when the hand tilts. */
const pinch3d = (/** @type {any[]} */ w) => d3(w, 4, 8) / Math.max(1e-6, d3(w, 5, 17));

/** The same for a hand that is pinching now. @param {ReturnType<typeof commandFeatures>} f */
function pinchBecameFist(f) {
  const C = COMMAND_GESTURES;
  return f.indexCurl < C.pinchToFistIndexMax && f.middleCurl < C.fistMiddleMax && f.pinchRatio > C.pinchToFistThumbMin;
}

/**
 * Pinch limits for this user: an open hand must never read as a pinch.
 * @param {{openPinchRatio: number} | null | undefined} calibration
 */
export function pinchLimits(calibration) {
  const C = COMMAND_GESTURES;
  const open = calibration?.openPinchRatio;
  if (!(typeof open === 'number' && open > 0)) return { enter: C.pinchEnter, exit: C.pinchExit };
  const exit = Math.min(C.pinchExit, Math.max(open * 0.5, C.pinchEnterMin + 0.08));
  return { enter: Math.max(C.pinchEnterMin, Math.min(C.pinchEnter, exit * (C.pinchEnter / C.pinchExit))), exit };
}

/** A hand missed for a moment goes to the engine as "unsure": a running gesture waits, none can start. */
function bridge(/** @type {HandOutput} */ h, /** @type {number} */ ts) {
  const missed = h.state === 'TEMPORARILY_LOST' && !h.isObserved && h.trackId !== null && h.lastSeenTimestamp !== null;
  if (!missed || ts - /** @type {number} */ (h.lastSeenTimestamp) > COMMAND_GESTURES.bridgeMs) return h;
  return /** @type {HandOutput} */ ({ ...h, isObserved: true, state: 'LOW_CONFIDENCE' });
}

/** Gesture engine for the commands: same events and getters as createGestureEngine. */
export function createCommandGestures() {
  const C = COMMAND_GESTURES;
  let pinch = pinchLimits(null);

  /** The rules, then the pretrained classifier's say on fist and open palm.
   *  @param {ReturnType<typeof commandFeatures> & {model?: {name: string, score: number} | null}} f @param {string | null | undefined} prev */
  function pose(f, prev) {
    const rule = rulePose(f, prev);
    const g = f.model && f.model.score >= C.modelMinScore ? f.model.name : 'None';
    // A pinch (and a held one, which carries things) is the rules': the classifier has no pinch and calls many a
    // pinch with curled fingers a fist. 'None' = the classifier does not know: the rules decide.
    if (rule === 'pinch' || g === 'None' || !Number.isFinite(f.pinchRatio)) return rule;
    if (g === 'Closed_Fist') return 'fist';
    if (g === 'Open_Palm') return 'open_palm';
    return 'none'; // Pointing_Up, Thumb_Up, Thumb_Down, Victory, ILoveYou: not a command pose
  }

  /** @param {ReturnType<typeof commandFeatures>} f @param {string | null | undefined} prev */
  function rulePose(f, prev) {
    if (!Number.isFinite(f.pinchRatio)) return 'none';
    const straight = f.extended.slice(1).filter(Boolean).length;
    if (prev === 'fist' ? straight <= 1 && f.indexCurl < C.fistExitIndexMax : straight === 0 && (prev === 'pinch' && f.pinchRatio < pinch.exit ? pinchBecameFist(f) : isFist(f))) return 'fist';
    const held = prev === 'pinch';
    if (f.pinchRatio < (held ? pinch.exit : pinch.enter) && !(f.pinch3d > (held ? C.pinch3dKeep : C.pinch3dMax))) return 'pinch';
    return straight >= (prev === 'open_palm' ? 3 : 4) ? 'open_palm' : 'none';
  }

  /** Unfiltered points of the hands of this frame, by their filtered ones (the engine hands over only those).
   *  @type {Map<unknown, any>} */
  const rawOf = new Map();
  /** The pretrained classifier's pose of the hands of this frame, by their filtered points. @type {Map<unknown, any>} */
  const modelOf = new Map();
  /** MediaPipe's 3D world landmarks of the hands of this frame, by their filtered points. @type {Map<unknown, any>} */
  const worldOf = new Map();
  /** The filter settles so slowly on the last bit of a closing pinch that a quick one (0.25 s at 15 fps) was over
   *  before it read as closed. So the pinch counts the smaller distance: closed as soon as the camera saw it,
   *  open only when both agree, so one shaky frame does not drop what a held pinch carries.
   *  ขั้น 31: when the tracker held a jump of the shape back (SHAPE_SPIKE), the camera's points are the pose: the
   *  gestures do not wait for that frame (releaseFrames already keeps one misread frame from ending a gesture). */
  function features(/** @type {any} */ landmarks, /** @type {any} */ opts) {
    const world = worldOf.get(landmarks);
    return { ...ruleFeatures(landmarks, opts), model: modelOf.get(landmarks) ?? null, pinch3d: world?.length === 21 ? pinch3d(world) : NaN };
  }

  function ruleFeatures(/** @type {any} */ landmarks, /** @type {any} */ opts) {
    const raw = rawOf.get(landmarks);
    if (raw?.length === 21 && landmarks.length === 21 && shapeJump(landmarks, raw) > SHAPE_SPIKE) return commandFeatures(raw, opts);
    const f = commandFeatures(landmarks, opts);
    return raw?.length === 21 ? { ...f, pinchRatio: Math.min(f.pinchRatio, computeHandFeatures(raw, opts).pinchRatio) } : f;
  }

  /** @type {{Left: boolean, Right: boolean}} */
  let pointing = { Left: false, Right: false };
  /** @type {TrackingFrame | null} */
  let seen = null;
  const engine = createGestureEngine(
    Object.freeze({ ...DEFAULT_GESTURE_CONFIG, pinchEnter: C.pinchEnter, pinchExit: C.pinchExit, confirmFrames: C.confirmFrames, releaseFrames: C.releaseFrames, cooldownMs: C.cooldownMs }),
    { computeHandFeatures: features, classifyPose: pose },
  );
  return {
    /** @param {TrackingFrame} frame */
    update(frame) {
      rawOf.clear();
      modelOf.clear();
      worldOf.clear();
      for (const h of [frame.left, frame.right]) {
        rawOf.set(h.landmarks, h.rawLandmarks);
        modelOf.set(h.landmarks, h.isObserved ? h.gesture : null);
        worldOf.set(h.landmarks, h.isObserved ? h.worldLandmarks : null);
      }
      const was = pointing;
      pointing = { Left: false, Right: false };
      seen = { ...frame, left: bridge(frame.left, frame.timestampMs), right: bridge(frame.right, frame.timestampMs) };
      const events = engine.update(seen);
      const opts = { aspect: frame.frameWidth / frame.frameHeight };
      // a hand missed for a moment keeps pointing as it did (its last points are drawn meanwhile, see getSeenFrame)
      const now = (/** @type {HandOutput} */ h, /** @type {boolean} */ w) => (h.isObserved ? h.landmarks?.length === 21 && isPointing(commandFeatures(h.landmarks, opts), w, h.worldLandmarks) : w);
      pointing = { Left: seen.left.isObserved && now(frame.left, was.Left), Right: seen.right.isObserved && now(frame.right, was.Right) };
      return events;
    },
    /** Which hands show a pointing index finger in the last frame. */
    getPointing: () => pointing,
    /** ขั้น 31: the last frame as the gestures saw it: a hand the camera missed for up to bridgeMs is still there, on its
     *  last points. Draw and aim with this one, so a missed frame does not blink the hand, its ray and what it points at. */
    getSeenFrame: () => seen,
    getActive: engine.getActive,
    getMetrics: engine.getMetrics,
    /** Takes effect at once and keeps running gestures. @param {{openPinchRatio: number} | null} c */
    setCalibration(c) {
      pinch = pinchLimits(c);
    },
  };
}

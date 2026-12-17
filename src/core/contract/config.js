// Default configuration. Keys are contract; values are starting points that the
// owning module may tune after measuring. Changing a KEY requires a CONTRACT.md update.
// Units: ms = milliseconds, "fh" = frame heights (aspect-corrected normalized distance), Hz.

/**
 * @typedef {typeof DEFAULT_CONFIG} AppConfig
 */

export const DEFAULT_CONFIG = deepFreeze({
  camera: {
    // Owner: Frontend. Values go straight into getUserMedia video constraints.
    facingMode: 'environment',
    width: 1280, // ideal; FRONTEND-PLAN #4 compares 640x480 vs 1280x720
    height: 720,
    frameRate: 30,
    requireVerifiedRear: true, // production: reject unless track.getSettings().facingMode === 'environment'
  },
  inference: {
    // Owner: Frontend. Option names match @mediapipe/tasks-vision 1.3.0 HandLandmarkerOptions.
    // Platform layout: public/wasm/* and public/models/hand_landmarker.task, served locally, no CDN.
    // Absolute paths assume Vite base '/'. A non-root deploy must override both with BASE_URL + path.
    wasmBasePath: '/wasm', // passed to FilesetResolver.forVisionTasks()
    modelAssetPath: '/models/gesture_recognizer.task', // Google's pretrained GestureRecognizer: hand points + pose name
    delegate: 'GPU', // 'GPU' | 'CPU'
    allowCpuFallback: true,
    numHands: 2,
    minHandDetectionConfidence: 0.5, // MediaPipe default
    // Lower than MediaPipe's 0.5: a blurred or tilted hand is kept instead of dropped and searched for again. A new
    // hand still needs the detection score above; the owner gate and the tracker's checks still drop wrong points.
    minHandPresenceConfidence: 0.3,
    minTrackingConfidence: 0.3,
  },
  scheduler: {
    // Owner: Frontend. At most one inference in flight is a fixed rule, not config.
    idleAfterMs: 1000, // no hand detected for this long -> throttle
    idleIntervalMs: 66, // ~15 inferences/s while idle
  },
  handedness: {
    // Owner: Backend (association) + Frontend (normalization applies invertReported).
    // false = use tasks-vision 1.3.0 d.ts semantics as-is (labels = subject's hands for an unmirrored frame).
    // UNVERIFIED on a real rear camera: PHONE-TEST-MATRIX row T11. Adjustable via config and at runtime
    // (InferenceEngine.setNormalizeConfig). See CONTRACT.md §5.
    invertReported: false,
    minVoteScore: 0.6, // handedness score below this does not vote for a slot
    relabelAfterFrames: 10, // consecutive disagreeing votes before a live track may change slot
  },
  validation: {
    // Owner: Data.
    coordMargin: 0.5, // accept x,y in [-margin, 1+margin]; landmarks may lie outside the image
    maxPalmSpeedFh: 6, // fh per second; faster palm movement = IMPLAUSIBLE_JUMP
    minJumpAllowanceFh: 0.15, // fh; always allowed regardless of dt
  },
  association: {
    // Owner: Backend.
    maxMatchDistanceFh: 0.35, // gate: costlier pairs are never matched
    palmWeight: 1.0,
    wristWeight: 0.5,
    handednessWeight: 0.15, // penalty * score when detection label disagrees with track slot
    maxPredictMs: 100, // cap on velocity extrapolation used ONLY for matching, never output
    ambiguityMarginFh: 0.05, // two assignments within this cost margin -> ambiguous
  },
  filter: {
    // Owner: Data. One Euro, independent per x/y/z of every landmark, normalized units.
    minCutoff: 1.0, // Hz
    beta: 10, // speed coefficient for normalized units; reasoned start value, NOT measured
    dCutoff: 1.0, // Hz
    maxGapMs: 300, // ms; sample gap > this -> filter restarts from the new sample instead of smoothing across it. Must be > 0.
  },
  tracking: {
    // Owner: Backend.
    lowConfidenceEnter: 0.6, // TRACKED -> LOW_CONFIDENCE when confidence < this
    lowConfidenceExit: 0.7, // LOW_CONFIDENCE -> TRACKED when confidence >= this (hysteresis)
    recoveryTimeoutMs: 300, // TEMPORARILY_LOST -> LOST after this gap since lastSeenTimestamp
    resetOnFrameResize: true,
  },
  metrics: {
    // Owner: Data (collector).
    windowMs: 2000, // rolling window for p50/p95/fps/rates
    stillSpeedFh: 0.05, // raw palm speed (fh/s) below which jitter is sampled
  },
});

/**
 * Merge user overrides (dashboard controls, URL params) onto DEFAULT_CONFIG.
 * Boundary function: rejects unknown keys and type mismatches instead of passing them on.
 * @param {unknown} [overrides]
 * @param {AppConfig} [base]
 * @returns {AppConfig}
 */
export function resolveConfig(overrides = {}, base = DEFAULT_CONFIG) {
  const merged = /** @type {AppConfig} */ (deepFreeze(mergeChecked(base, overrides, 'config')));
  // Rejected here, at the boundary, so the filter never has to fail later with a delayed RangeError.
  if (!(merged.filter.maxGapMs > 0)) {
    throw new RangeError('config.filter.maxGapMs: must be > 0');
  }
  return merged;
}

/**
 * @param {any} base
 * @param {any} over
 * @param {string} path
 * @returns {any}
 */
function mergeChecked(base, over, path) {
  if (over === undefined) return base;
  if (!isPlainObject(over)) throw new TypeError(`${path}: expected object`);
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const key of Object.keys(base)) out[key] = base[key];
  for (const key of Object.keys(over)) {
    if (!(key in base)) throw new TypeError(`${path}.${key}: unknown config key`);
    const b = base[key];
    const v = over[key];
    if (isPlainObject(b)) {
      out[key] = mergeChecked(b, v, `${path}.${key}`);
    } else if (typeof b === 'number') {
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new TypeError(`${path}.${key}: expected finite number`);
      out[key] = v;
    } else if (typeof v !== typeof b) {
      throw new TypeError(`${path}.${key}: expected ${typeof b}`);
    } else {
      out[key] = v;
    }
  }
  return out;
}

/** @param {unknown} v @returns {v is Record<string, any>} */
function isPlainObject(v) {
  return typeof v === 'object' && v !== null && Object.getPrototypeOf(v) === Object.prototype;
}

/** @template T @param {T} obj @returns {T} */
function deepFreeze(obj) {
  if (obj && typeof obj === 'object' && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const v of Object.values(obj)) deepFreeze(v);
  }
  return obj;
}

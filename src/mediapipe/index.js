// Inference Engine (CONTRACT.md §7). The ONLY module that imports @mediapipe/tasks-vision.
// Web API: GestureRecognizer, runningMode 'VIDEO' + recognizeForVideo(source, timestampMs) (synchronous in 1.3.0).
// Google's pretrained gesture_recognizer.task = the same hand landmark model as HandLandmarker plus a gesture
// classifier, in one pass: 21 points per hand as before, and the name of the pose (Closed_Fist, Open_Palm, ...).
// wasm + model are served from public/ by this app: no CDN at runtime, frames never leave the page.

import { FilesetResolver, GestureRecognizer } from '@mediapipe/tasks-vision';
import { normalizeResult } from './normalize.js';

/** @typedef {import('../core/contract/types.js').AppConfig} AppConfig */
/** @typedef {import('../core/contract/types.js').InferenceOutput} InferenceOutput */
/** @typedef {import('../core/contract/types.js').Delegate} Delegate */

/** @type {Promise<any> | null} */
let filesetPromise = null;

/**
 * @param {AppConfig['inference']} inf
 * @param {any} fileset
 * @param {Delegate} delegate
 * @param {HTMLCanvasElement | null} glCanvas  Our canvas, so its webglcontextlost is observable (B3).
 */
function create(inf, fileset, delegate, glCanvas) {
  return GestureRecognizer.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: inf.modelAssetPath, delegate },
    runningMode: 'VIDEO',
    numHands: inf.numHands,
    minHandDetectionConfidence: inf.minHandDetectionConfidence,
    minHandPresenceConfidence: inf.minHandPresenceConfidence,
    minTrackingConfidence: inf.minTrackingConfidence,
    // Documented in vision.d.ts (VisionTaskOptions.canvas). Without it MediaPipe creates its own
    // OffscreenCanvas, whose lost context cannot be observed from page code. CPU does not use it.
    ...(delegate === 'GPU' && glCanvas ? { canvas: glCanvas } : {}),
  });
}

/**
 * B3: MediaPipe's GPU delegate never throws when its WebGL context is lost, so detection silently
 * returns empty results forever. Give the task our own canvas and report the browser event.
 * @param {HTMLCanvasElement} canvas
 * @param {{closed: () => boolean, onLost: () => void}} state
 * @returns {() => void} unsubscribe
 */
function watchContextLoss(canvas, state) {
  /** @type {any} */ let notified = false;
  function lost(e) {
    // preventDefault keeps the browser's restore path available; recovery may still rebuild.
    if (typeof e?.preventDefault === 'function') e.preventDefault();
    if (notified || state.closed()) return;
    notified = true;
    state.onLost();
  }
  canvas.addEventListener('webglcontextlost', lost);
  return () => canvas.removeEventListener('webglcontextlost', lost);
}

/**
 * Release the GL context explicitly: iOS allows only a handful of live WebGL contexts, and every
 * recovery creates a new one.
 * @param {HTMLCanvasElement | null} canvas
 */
function releaseCanvas(canvas) {
  if (!canvas) return;
  try {
    const gl = /** @type {any} */ (canvas).getContext('webgl2') ?? /** @type {any} */ (canvas).getContext('webgl');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    /* context already gone */
  }
  canvas.width = 0;
  canvas.height = 0;
}

/**
 * Warm-up: the first recognizeForVideo compiles shaders / allocates, and is much slower than the rest.
 * Run it on a blank canvas before the camera starts so the user never sees that stall.
 * Uses timestamps 1 and 2: every real frame timestamp (performance.now domain, after page load) is larger.
 * @param {any} landmarker
 * @returns {{firstMs: number, secondMs: number}}
 */
function warmUp(landmarker) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const g = c.getContext('2d');
  if (g) {
    g.fillStyle = '#808080';
    g.fillRect(0, 0, 256, 256);
  }
  let t0 = performance.now();
  landmarker.recognizeForVideo(c, 1);
  const firstMs = performance.now() - t0;
  t0 = performance.now();
  landmarker.recognizeForVideo(c, 2);
  const secondMs = performance.now() - t0;
  return { firstMs, secondMs };
}

/**
 * @param {AppConfig['inference'] & {handedness: AppConfig['handedness'], validation: AppConfig['validation']}} cfg
 * @param {{forceDelegate?: Delegate, onContextLost?: () => void}} [opts]
 */
export async function createInferenceEngine(cfg, opts = {}) {
  filesetPromise ??= FilesetResolver.forVisionTasks(cfg.wasmBasePath);
  const fileset = await filesetPromise;

  /** @type {Delegate} */
  let delegate = opts.forceDelegate ?? /** @type {Delegate} */ (cfg.delegate);
  /** @type {string | null} */
  let fallbackReason = null;
  let landmarker;
  /** @type {HTMLCanvasElement | null} */
  let glCanvas = null;
  /** @type {{firstMs: number, secondMs: number} | null} */
  let warm = null;
  let closed = false;
  /** @type {(() => void) | null} */
  let unwatchContext = null;

  /** @param {Delegate} d */
  async function build(d) {
    if (d === 'GPU') glCanvas = /** @type {any} */ (document.createElement('canvas'));
    try {
      const l = await create(cfg, fileset, d, glCanvas);
      const w = warmUp(l);
      if (d === 'GPU' && glCanvas) {
        unwatchContext = watchContextLoss(glCanvas, {
          closed: () => closed,
          onLost: () => opts.onContextLost?.(),
        });
      }
      return { l, w };
    } catch (e) {
      releaseCanvas(d === 'GPU' ? glCanvas : null);
      glCanvas = null;
      throw e;
    }
  }

  try {
    const built = await build(delegate);
    landmarker = built.l;
    warm = built.w;
  } catch (e) {
    if (delegate !== 'GPU' || !cfg.allowCpuFallback) throw e;
    fallbackReason = String(/** @type {any} */ (e)?.message ?? e);
    console.warn('[inference] GPU delegate failed, falling back to CPU:', e);
    delegate = 'CPU';
    const built = await build(delegate);
    landmarker = built.l;
    warm = built.w;
  }

  let handednessCfg = cfg.handedness;
  let validationCfg = cfg.validation;

  return {
    delegate,
    /** Not in the contract interface: shown on the dashboard. */
    fallbackReason,
    warmUp: warm,
    /**
     * @param {HTMLVideoElement | ImageBitmap | VideoFrame} source
     * @param {number} timestampMs
     * @returns {Promise<InferenceOutput>}
     */
    async detect(source, timestampMs) {
      if (closed) throw new Error('inference engine closed');
      const t0 = performance.now();
      const result = landmarker.recognizeForVideo(/** @type {any} */ (source), timestampMs);
      const inferenceMs = performance.now() - t0;
      const { detections, rejected } = normalizeResult(result, handednessCfg, validationCfg);
      return { timestampMs, inferenceMs, detections, rejected };
    },
    /** @param {any} options */
    async setOptions(options) {
      await landmarker.setOptions(options);
    },
    /** Not in the contract interface: normalization config follows the dashboard. */
    setNormalizeConfig(h, v) {
      handednessCfg = h;
      validationCfg = v;
    },
    close() {
      if (closed) return;
      closed = true; // before losing the context: its loss event is not a failure anymore
      unwatchContext?.();
      unwatchContext = null;
      try {
        landmarker.close();
      } finally {
        releaseCanvas(glCanvas);
        glCanvas = null;
      }
    },
  };
}

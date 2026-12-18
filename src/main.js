// Orchestrator (ANALYSIS.md pipeline, CONTRACT.md §7):
// camera → scheduler → mediapipe(normalize + validateLandmarks) → tracker(association + plausibility
// + filter + state) → metrics → output → adapters/ui.
// Runtime assets are local only: contract defaults inference.wasmBasePath '/wasm' and
// modelAssetPath '/models/gesture_recognizer.task' (public/ of this app). No CDN.
// Camera frames stay in this page: nothing is uploaded or stored.

import './ui/styles.css';
import { resolveConfig, hasLandmarks } from './core/contract/index.js';
import { VIO_CONFIG, clampPosition } from './core/vio/index.js';
import { createVioSource } from './adapters/vio-source.js';
import { createLandmarkFilter } from './core/filter/index.js';
import { checkPlausibility } from './core/validation/index.js';
import { createHandTracker } from './core/tracking/index.js';
import { createOwnerGate } from './core/owner/owner-gate.js';
import { createMetricsCollector } from './core/metrics/index.js';
import { createFrameScheduler } from './core/scheduler/index.js';
import { createCameraEngine, isMobileDevice, listCameras } from './camera/index.js';
import { createFullscreenToggle, createLandscapeToggle } from './ui/landscape.js';
import { createInferenceEngine } from './mediapipe/index.js';
import { createOutputApi } from './core/output/index.js';
import { createStage } from './adapters/stage.js';
import { createSkeleton2D } from './ui/skeleton2d.js';
import { createDashboard, isDebugMode } from './ui/dashboard.js';
import { createCalibrationFlow } from './ui/calibration-flow.js';
import { createCalibrator } from './core/gesture/index.js';
import { createCommandGestures, COMMAND_TRACKING } from './ui/gesture-profile.js';
import { createVrScene, BASE_PITCH } from './adapters/vr-scene.js';
import { loadHandModel } from './adapters/pose-hand.js';
import { createLookControl, SNAP_TURN } from './ui/look-control.js';
import { createVrController } from './ui/vr-controller.js';
import { createAnatomyLevel } from './ui/anatomy-level.js';
import { MODEL_CREDIT } from './ui/anatomy-game.js';
import { createNetworkLevel } from './ui/network-level.js';
import { createFeedbackSound } from './ui/feedback.js';
import { cameraErrorMessage, createCameraSession } from './ui/session.js';
import { createGraphicsRecovery } from './ui/recovery.js';

/** @typedef {import('./core/contract/types.js').TrackingFrame} TrackingFrame */
/** @typedef {import('./core/contract/types.js').AppConfig} AppConfig */

const DEV = import.meta.env.DEV;
// User mode has no tuning UI at all (PLAN-VR M3). ?debug=1 builds the full QA panel.
const DEBUG = isDebugMode(location.search);
// Calibration after the camera starts: 3 s of a still open palm; no result in 10 s -> defaults, never blocks.
const CALIBRATION_MS = 3000;
const CALIBRATION_TIMEOUT_MS = 10000;
// The VR world places hands as if the frame covered the screen (the image itself is never shown).
const WORLD_FIT = 'cover';
// The ?debug=1 corner view shows the whole frame: must match .pip video { object-fit }.
const PIP_FIT = 'contain';

// ---------- config ----------
let uiOverrides = { filter: {}, tracking: {} };
let cameraOverride = {};
/** @type {AppConfig} */
let cfg = buildConfig();

function buildConfig() {
  return resolveConfig({
    camera: cameraOverride,
    filter: uiOverrides.filter,
    tracking: { ...COMMAND_TRACKING, ...uiOverrides.tracking },
  });
}

// ---------- DOM ----------
const video = /** @type {HTMLVideoElement} */ (document.getElementById('video'));
let threeCanvas = /** @type {HTMLCanvasElement} */ (document.getElementById('three'));
const debugCanvas = /** @type {HTMLCanvasElement} */ (document.getElementById('debug2d'));
const stageEl = /** @type {HTMLElement} */ (document.getElementById('stage'));
const emptyEl = /** @type {HTMLElement} */ (document.getElementById('empty'));
const pipEl = /** @type {HTMLElement} */ (document.getElementById('pip'));
pipEl.classList.toggle('show', DEBUG);

// ---------- modules ----------
const output = createOutputApi();
const tracker = createHandTracker(cfg, { createLandmarkFilter, checkPlausibility });
const ownerGate = createOwnerGate();
const collector = createMetricsCollector(cfg.metrics);
const skeleton = createSkeleton2D(debugCanvas);
let debugOn = false;
let allowNonRear = false;
// Camera the user picked (USB webcam on a PC). null = auto. Kept in this browser only.
// Every camera follows the rear-camera rule (ขั้น 9): never mirrored, same Left/Right labels, same mapping.
const CAMERA_KEY = 'ht.cameraId';
/** @type {string | null} */
let selectedCameraId = readSavedCamera();
const IS_PHONE = isMobileDevice(navigator);
// PC in auto mode got a camera that is not a verified rear camera: use it at once, one retry per press.
const AUTO_USE_PC_CAMERA = !IS_PHONE;
let autoRetried = false;
// VR world (ขั้น 9): lives across stage rebuilds; each new stage draws it.
const vrScene = createVrScene({ requestRender: () => stage?.requestRender() });
// The Blender hand (tools/hand-model): until it is loaded, or if it fails, the outline hand is drawn.
loadHandModel(`${import.meta.env.BASE_URL}models/hand.glb`)
  .then((asset) => vrScene.setHandModel(asset))
  .catch((e) => console.warn('[main] hand model not used, outline hand stays', e));
/** Which virtual hands are drawn, on the stage element: lets a production check see them without __ht. */
let vhandsShown = '';
/** @type {ReturnType<typeof createStage>} */
let stage = mountStage(threeCanvas);

// Look around (ขั้น 10): the world is world-locked, only the view turns. Phone: the orientation sensor;
// PC: drag on the world, arrow keys, or the buttons. Turning only, no walking.
const look = createLookControl({
  surface: stageEl,
  basePitch: BASE_PITCH,
  useSensor: isMobileDevice(navigator),
  onChange: (yaw, pitch) => vrScene.setLook(yaw, pitch),
});
// Move with the phone (visual-inertial): moving the phone closer/farther or sideways moves the eye. The motion
// sensor plus the background flow in the SAME camera frames the hand tracker reads (hands masked out). No buttons.
// A desktop webcam has no motion sensor and stands still: there the eye stays home.
const home = vrScene.getHome();
const vio = createVioSource({
  video,
  getView: () => vrScene.getLook(),
  getLens: () => lastCamera?.getLens() ?? null,
  getHands() {
    const f = output.getLatest();
    return f ? [f.left, f.right].filter((h) => hasLandmarks(h) && h.landmarks).map((h) => h.landmarks) : [];
  },
  clamp(o) {
    const p = clampPosition([home[0] + o[0], home[1] + o[1], home[2] + o[2]], vrScene.getObstacles(), VIO_CONFIG.bounds);
    return [p[0] - home[0], p[1] - home[1], p[2] - home[2]];
  },
  onOffset: (o) => vrScene.setPosition(home[0] + o[0], home[1] + o[1], home[2] + o[2]),
});
// ?debug=1 only: flow vectors, masked hands, acceleration, X/Y/Z and drift state (loaded only in debug)
if (DEBUG) void import('./ui/vio-debug.js').then((m) => m.createVioDebug(stageEl, vio));
/** Face the front again, from where the user started. */
function recenterAll() {
  look.recenter();
  vrScene.setZoom(1); // two-hand zoom back to normal
  vio.reset();
}
for (const [id, fn] of /** @type {const} */ ([
  ['look-left', () => look.turn(SNAP_TURN)],
  ['look-right', () => look.turn(-SNAP_TURN)],
  ['look-center', recenterAll],
])) document.getElementById(id)?.addEventListener('click', fn);
const fullscreen = createFullscreenToggle({ button: /** @type {HTMLButtonElement} */ (document.getElementById('fullscreen')), isPhone: IS_PHONE });
const landscape = createLandscapeToggle({
  button: /** @type {HTMLButtonElement} */ (document.getElementById('landscape')),
  isPhone: IS_PHONE,
});

/** A stage owns a WebGL context; a lost one cannot be revived on the same canvas. */
function mountStage(canvas) {
  const s = createStage(canvas, {
    maxPixelRatio: 2,
    onContextLost: () => void graphicsRecovery.handleLost(),
  });
  s.setLayer(vrScene);
  return s;
}

// ---------- gestures -> commands (PLAN-VR M4) ----------
const sound = createFeedbackSound();
// ด่านกายวิภาค (ขั้น 22): the stage code, three's GLTFLoader and the model load only on the first enter.
const creditEl = /** @type {HTMLElement} */ (document.getElementById('model-credit'));
const anatomy = createAnatomyLevel({
  scene: vrScene,
  load: () => import('./adapters/anatomy-stage.js').then((m) => m.loadAnatomyStage(`${import.meta.env.BASE_URL}models/anatomy/skeleton.glb`)),
  onActive(on) {
    creditEl.textContent = MODEL_CREDIT;
    creditEl.hidden = !on;
  },
});
// ด่านเครือข่าย (ขั้น 29): all made in code; the stage code loads only on the first enter.
const network = createNetworkLevel({
  scene: vrScene,
  load: () => import('./adapters/network-stage.js').then((m) => m.createNetworkStage()),
  // the plug goes into a port by itself (no pinch event): its sound and message come from here
  onCue(c) {
    sound.play(c.kind);
    ui.notify(c.text, c.kind);
  },
});
const vr = createVrController({
  scene: vrScene,
  sound,
  onRecenter: recenterAll,
  levels: [
    { id: 'anatomy', label: 'ด่านกายวิภาค', level: anatomy, loadingText: 'กำลังเปิดด่านกายวิภาค…', openText: 'ด่านกายวิภาค: ชี้ค้าง = ดูรายละเอียด หยิก = จับเลื่อน' },
    { id: 'network', label: 'ด่านเครือข่าย: เสียบสาย LAN', level: network, loadingText: 'กำลังเปิดห้องเซิร์ฟเวอร์…', openText: 'ด่านเครือข่าย: หยิกไว้ สายจะลอยมาที่นิ้ว แล้วพาไปเสียบพอร์ตที่มีวงแหวน' },
  ],
  startOpen: true, // the menu bar is there from the start and stays open
  onCue(c) {
    sound.play(c.kind);
    ui.notify(c.text, c.kind);
  },
});
/** Gesture engine of the commands (ขั้น 24). It runs during calibration too, on the default limits. */
let gesture = createCommandGestures();
/** ?record=1: evaluation panel (hand seen %, pose read right %), loaded only then. @type {{push: (frame: any, active: any) => void} | null} */
let evaluation = null;
if (new URLSearchParams(location.search).get('record') === '1') {
  void import('./ui/pose-recorder-panel.js').then((m) => (evaluation = m.mountPoseRecorder({ document, now: () => performance.now() })));
}
let gestureErrors = 0;
let lastStatsUi = -Infinity;

/** Start over with a new engine on the default limits. */
function installGestureEngine() {
  vr.releaseAll(); // the old engine's gestures die with it; not a hand loss
  gesture = createCommandGestures();
}

/** @param {TrackingFrame} frame */
function runGestures(frame) {
  /** @type {ReadonlyArray<any>} */ let events = [];
  try {
    events = gesture.update(frame);
  } catch (e) {
    // Same rule as publish: one bad frame must not stop the pipeline. Counted, shown in ?debug=1.
    gestureErrors += 1;
    console.error('[main] gesture engine failed on a frame', e);
  }
  vrScene.updateHands(gesture.getSeenFrame() ?? frame, gesture.getActive(), gesture.getPointing());
  showVisibleHands();
  vr.handle(frame, events, { confirmDelayMs: gesture.getMetrics().lastConfirmDelayMs ?? 0 });
  evaluation?.push(frame, gesture.getActive());
  vr.watchAim(frame.timestampMs);
  if (DEBUG) {
    const now = performance.now();
    if (events.length || now - lastStatsUi > 250) {
      lastStatsUi = now;
      ui.setGestureStats({ ...vr.getStats(), active: gesture.getActive(), gestureErrors });
    }
  }
}

function showVisibleHands() {
  const v = vrScene.visibleHands().join(' ');
  if (v !== vhandsShown) {
    vhandsShown = v;
    stageEl.dataset.vhands = v;
  }
}

/** @type {any} */ let inference = null;
/** @type {Promise<any> | null} */ let inferenceLoading = null;
/** Engine of the current/last start. DEV handle only; lifecycle is owned by the session. */
/** @type {ReturnType<typeof createCameraEngine> | null} */ let lastCamera = null;
/** Last timestamp handed to the tracker: reset() must not go back in time. */
let lastTrackerTs = 0;
let recreatingCpu = false;
/** One engine rebuild at a time: a detect error and a context-loss recovery must not race. */
/** @type {Promise<any> | null} */
let engineWork = null;
let publishErrors = 0;
const isRunning = () => session.isRunning();

/** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
function withEngineLock(fn) {
  if (!engineWork) {
    engineWork = Promise.resolve()
      .then(fn)
      .finally(() => {
        engineWork = null;
      });
  }
  return engineWork;
}

const ui = createDashboard(/** @type {HTMLElement} */ (document.getElementById('ui')), {
  debug: DEBUG,
  dev: DEV,
  config: cfg,
  ...(IS_PHONE ? { autoCameraLabel: 'กล้อง: อัตโนมัติ (กล้องหลัง เลนส์ไวด์ก่อน)' } : {}),
  onStart() {
    sound.unlock(); // the click is the user gesture the autoplay policy needs
    void look.enableSensor(); // iOS asks for motion permission inside this same click
    void vio.enableMotion(); // ...and for the accelerometer, in the same click (no extra button)
    autoRetried = false;
    void session.start();
  },
  onStop: () => session.stop('USER'),
  // Reset = clear tracker + calibration, then calibrate again. The camera stays on.
  onReset() {
    resetTracking('USER');
    vio.reset();
    if (isRunning()) startCalibration();
  },
  onConfig(overrides) {
    uiOverrides = { filter: { ...overrides.filter }, tracking: { ...overrides.tracking } };
    cfg = buildConfig();
    tracker.setConfig(cfg);
  },
  onDebug(v) {
    debugOn = v;
    debugCanvas.hidden = !v;
    if (!v) skeleton.clear();
    else skeleton.draw(output.getLatest());
  },
  onCameraView(v) {
    // Camera image only in ?debug=1, as a small corner view. Hidden, the video still feeds inference.
    pipEl.classList.toggle('show', DEBUG && v);
    updateViewport();
  },
  onDevFront(v) {
    allowNonRear = DEV && v;
  },
  onResolution(w, h) {
    cameraOverride = { width: w, height: h };
    cfg = buildConfig();
  },
  onCameraSelect(id) {
    selectCamera(id);
    ui.setError(null);
  },
});

const calibration = createCalibrationFlow({
  calibrator: createCalibrator({ durationMs: CALIBRATION_MS }),
  timeoutMs: CALIBRATION_TIMEOUT_MS,
  onChange(s) {
    ui.setCalibration(s);
    if (s.phase === 'done') gesture.setCalibration(s.result); // keeps what a hand is doing right now
  },
});

/**
 * Calibrate (again): default limits meanwhile, and commands work. Not done from onChange: a pinch or fist
 * interrupts the open hand and sends the flow back to "waiting", and that must not cut the gesture off.
 */
function startCalibration() {
  installGestureEngine();
  calibration.restart();
}

function readSavedCamera() {
  try {
    return localStorage.getItem(CAMERA_KEY) || null;
  } catch {
    return null; // storage blocked: auto mode
  }
}

/** @param {string | null} id */
function selectCamera(id) {
  selectedCameraId = id;
  try {
    if (id) localStorage.setItem(CAMERA_KEY, id);
    else localStorage.removeItem(CAMERA_KEY);
  } catch {
    /* storage blocked: the choice lasts for this page only */
  }
}

/** Ids and labels appear only after camera permission, so this runs again after every open attempt. */
async function refreshCameras() {
  const cams = await listCameras();
  // A saved camera that is unplugged now must not block start: fall back to auto.
  if (cams.length && selectedCameraId && !cams.some((c) => c.deviceId === selectedCameraId)) selectCamera(null);
  ui.setCameras(cams, selectedCameraId);
}
navigator.mediaDevices?.addEventListener?.('devicechange', () => void refreshCameras());

// ---------- rendering ----------
output.subscribe((frame) => {
  stage.update(frame);
  runGestures(frame);
  if (debugOn) skeleton.draw(frame);
  ui.update(frame, stage.getRenderMetrics());
  calibration.push(frame);
});

/**
 * Frame → view mapping. Every camera (rear or picked USB webcam) uses the same rule: never
 * mirrored, so frame x=0.3 is on the left of the screen.
 * @param {DOMRect} rect @param {'cover'|'contain'} fit
 */
function mappingFor(rect, fit) {
  return {
    frameWidth: video.videoWidth || rect.width,
    frameHeight: video.videoHeight || rect.height,
    viewWidth: rect.width,
    viewHeight: rect.height,
    fit,
    previewMirrored: false,
  };
}

function updateViewport() {
  const world = mappingFor(stageEl.getBoundingClientRect(), WORLD_FIT);
  stage.setViewport(world);
  vrScene.setViewport(world);
  if (video.videoWidth && video.videoHeight) pipEl.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
  skeleton.setViewport(mappingFor(pipEl.getBoundingClientRect(), PIP_FIT));
  if (debugOn) skeleton.draw(output.getLatest());
}
new ResizeObserver(updateViewport).observe(stageEl);
new ResizeObserver(updateViewport).observe(pipEl);
updateViewport();
// Virtual hands fade out between frames too (camera stopped, hand lost): keep data-vhands current.
setInterval(showVisibleHands, 250);

// ---------- inference ----------
/** @param {'GPU'|'CPU'} [forceDelegate] @param {string} [statusText] */
async function loadInference(forceDelegate, statusText = 'กำลังโหลดโมเดล…') {
  ui.setStatus(statusText, 'busy');
  ui.setRunning(false, isRunning());
  const engine = await createInferenceEngine(
    { ...cfg.inference, handedness: cfg.handedness, validation: cfg.validation },
    {
      ...(forceDelegate ? { forceDelegate } : {}),
      // B3: MediaPipe's GPU delegate silently returns empty results once its GL context is lost.
      onContextLost: () => void graphicsRecovery.handleLost(),
    },
  );
  const w = engine.warmUp;
  const warm = w ? ` · warm-up ${w.firstMs.toFixed(0)}→${w.secondMs.toFixed(0)} ms` : '';
  ui.setDelegate(`${engine.delegate}${engine.fallbackReason ? ' (GPU ใช้ไม่ได้)' : ''}${warm}`);
  return engine;
}

function preload() {
  inferenceLoading = loadInference()
    .then((engine) => {
      inference = engine;
      ui.setStatus(isRunning() ? 'กำลังติดตาม' : 'พร้อม', 'ok');
      ui.setRunning(true, isRunning());
      return engine;
    })
    .catch((e) => {
      console.error('[main] inference load failed', e);
      ui.setStatus('โหลดโมเดลไม่ได้', 'warn');
      ui.setError(`โหลดโมเดล MediaPipe ไม่ได้: ${e?.message ?? e}`);
      inferenceLoading = null;
      return null;
    });
  return inferenceLoading;
}

/** Runtime GPU failure (e.g. detect threw after the context went away): rebuild once on CPU. */
async function fallbackToCpu(err) {
  if (recreatingCpu || engineWork || graphicsRecovery.isRecovering()) return; // one recovery owns the engine
  if (!inference || inference.delegate !== 'GPU' || !cfg.inference.allowCpuFallback) return;
  recreatingCpu = true;
  console.warn('[main] GPU inference failed at runtime, switching to CPU', err);
  ui.setStatus('GPU ขัดข้อง กำลังสลับไป CPU…', 'warn');
  const old = inference;
  inference = null;
  try {
    old.close();
  } catch {
    /* already broken */
  }
  try {
    inference = await withEngineLock(() => loadInference('CPU', 'กำลังสลับไป CPU…'));
    ui.setStatus(isRunning() ? 'กำลังติดตาม (CPU)' : 'พร้อม (CPU)', 'ok');
    ui.setRunning(true, isRunning());
  } catch (e) {
    ui.setStatus('สลับไป CPU ไม่สำเร็จ', 'warn');
    ui.setError(`สลับไป CPU ไม่สำเร็จ: ${/** @type {any} */ (e)?.message ?? e}`);
  } finally {
    recreatingCpu = false;
  }
}

// ---------- per-frame pipeline ----------
/** @param {import('./core/contract/types.js').FrameTick} tick */
async function onFrame(tick) {
  if (!isRunning()) return;
  /** @type {any} */ let out = null;
  if (inference) {
    try {
      out = await inference.detect(video, tick.timestampMs);
    } catch (e) {
      out = null;
      void fallbackToCpu(e);
    }
  }
  if (!isRunning()) return; // camera stopped while detecting
  processDetections(out, tick);
}

/**
 * Detections -> owner gate -> tracker -> publish. Split from onFrame so DEV can push detections
 * through the same path (__ht.feedDetections).
 * @param {any} out  inference result or null
 * @param {import('./core/contract/types.js').FrameTick} tick
 */
function processDetections(out, tick) {
  // ขั้น 21: other people's hands (small / coming in from the top) never reach the tracker
  const dets = ownerGate.filter(out ? out.detections : [], tick);
  const tr = tracker.update(dets, tick);
  lastTrackerTs = tick.timestampMs;
  scheduler.setIdle(tr.left.state === 'LOST' && tr.right.state === 'LOST');
  const metrics = collector.record({
    tick,
    inference: out,
    tracker: tr,
    schedulerStats: scheduler.getStats(),
    delegate: inference?.delegate ?? null,
    publishTimeMs: performance.now(),
  });
  try {
    output.publish({
      frameId: tick.frameId,
      timestampMs: tick.timestampMs,
      frameWidth: tick.frameWidth,
      frameHeight: tick.frameHeight,
      left: tr.left,
      right: tr.right,
      metrics,
    });
  } catch (e) {
    // CONTRACT §7: a throwing listener is rethrown after every listener ran. One bad consumer must
    // not kill the processing loop, so the frame is counted as a publish error and reported.
    publishErrors += 1;
    console.error('[main] output.publish failed (frame dropped for consumers)', e);
  }
}

const scheduler = createFrameScheduler(video, onFrame, cfg.scheduler);

/** @param {import('./core/contract/types.js').ResetReason} reason */
function resetTracking(reason) {
  // What a hand holds is let go on purpose here, not lost. The engine is NOT reset (CONTRACT §11):
  // it sees the LOST frame below and ends its gestures itself.
  vr.releaseAll();
  ownerGate.reset();
  const ts = Math.max(performance.now(), lastTrackerTs);
  const tr = tracker.reset(reason, ts);
  const latest = output.getLatest();
  if (!latest) return;
  try {
    output.publish({ ...latest, left: tr.left, right: tr.right });
  } catch (e) {
    // Same rule as the frame loop: a listener error must not break the caller (recovery, button).
    publishErrors += 1;
    console.error('[main] output.publish failed during reset', e);
  }
  if (reason === 'USER') collector.reset();
}

// ---------- camera lifecycle ----------
const session = createCameraSession({
  // New engine per start: picks up resolution, the picked camera and the DEV non-rear toggle.
  createCamera: () =>
    (lastCamera = createCameraEngine(video, cfg.camera, {
      allowNonRear: DEV && allowNonRear,
      deviceId: selectedCameraId,
      preferWide: IS_PHONE, // phone, auto mode: the ultra-wide rear lens first (keeps the hands in view)
    })),
  scheduler,
  isHidden: () => document.hidden,
  async ensureReady() {
    ui.setError(null);
    const engine = inference ?? (await (inferenceLoading ?? preload()));
    if (!engine) return false;
    ui.setStatus('กำลังเปิดกล้อง…', 'busy');
    ui.setRunning(true, true); // Stop is available while the permission prompt is open
    return true;
  },
  onStarted(info) {
    emptyEl.hidden = true;
    const lens = lastCamera?.getLens();
    const lensText = lens === 'ultrawide' ? ' · เลนส์ไวด์' : lens === 'zoom-out' ? ' · ซูมออกสุด' : '';
    ui.setCameraInfo(info, (info.verifiedRear || selectedCameraId ? '' : ' · DEV') + lensText);
    void refreshCameras();
    ui.setStatus(`กำลังติดตาม (${inference.delegate})`, 'ok');
    ui.setRunning(true, true);
    updateViewport();
    startCalibration();
    vio.start();
  },
  onStopped() {
    calibration.stop();
    vio.stop();
    resetTracking('CAMERA_STOPPED'); // publishes LOST/LOST: the dashboard never throttles a state change away
    stage.clear();
    vr.releaseAll();
    vrScene.clearHands();
    skeleton.clear();
    emptyEl.hidden = false;
    ui.setCameraInfo(null);
    ui.setStatus(inference ? 'พร้อม' : 'กำลังโหลดโมเดล…', inference ? 'idle' : 'busy');
    ui.setRunning(!!inference, false);
  },
  onError(e) {
    console.warn('[main] camera', e);
    ui.setStatus(inference ? 'พร้อม' : 'กำลังโหลดโมเดล…', inference ? 'idle' : 'busy');
    ui.setRunning(!!inference, false);
    if (e?.code === 'NOT_REAR' && e.deviceId) {
      // Auto mode opened a camera that is not a verified rear camera. Remember it either way.
      selectCamera(e.deviceId);
      if (AUTO_USE_PC_CAMERA && e.facingMode === 'unknown' && !autoRetried) {
        // PC (USB webcam / built-in): use that camera at once, no second press. It follows the
        // rear-camera rule like any picked camera. Phones keep asking for the rear camera.
        // CONTRACT §7 v1.4: only a camera that reports no facing ('unknown'); a 'user' camera
        // (front camera) is preselected and waits for the user's own press. Once per Start.
        autoRetried = true;
        ui.setError(null);
        void refreshCameras();
        // session.start() is still in progress while onError runs: start again after it returns.
        setTimeout(() => void session.start(), 0);
        return;
      }
    }
    ui.setError(cameraErrorMessage(e));
    // Picked camera is gone (unplugged USB): go back to auto instead of failing on every start.
    if (e?.code === 'NOT_FOUND' && selectedCameraId) {
      selectCamera(null);
      ui.setError('ไม่พบกล้องที่เลือกไว้ (อาจถอดสายอยู่) เปลี่ยนเป็นโหมดอัตโนมัติแล้ว เสียบกล้องแล้วเลือกใหม่ หรือกด "เริ่มกล้อง" อีกครั้ง');
    }
    void refreshCameras();
  },
  onCameraEvent(info, reason) {
    if (reason === 'resized') {
      resetTracking('FRAME_RESIZED');
      updateViewport();
      ui.setCameraInfo(info);
    }
  },
});

// Background tab / app switch / page leave: release the camera whenever one exists, also while the
// permission prompt is still open (S2). Never auto-restart.
document.addEventListener('visibilitychange', () => session.handleHidden());
window.addEventListener('pagehide', () => session.handlePageHide());

// ---------- graphics recovery (B3) ----------
// A lost WebGL context also kills MediaPipe's GPU delegate, usually without an error, so recovery
// rebuilds both the renderer (on a fresh canvas) and the landmarker (on CPU once).
async function rebuildStageAfterLoss() {
  const old = stage;
  const fresh = /** @type {HTMLCanvasElement} */ (threeCanvas.cloneNode(false));
  threeCanvas.replaceWith(fresh);
  threeCanvas = fresh;
  stage = mountStage(fresh);
  updateViewport();
  const latest = output.getLatest();
  if (latest) stage.update(latest);
  old.dispose();
}

async function rebuildInferenceAfterLoss() {
  // A detect-error fallback may already be rebuilding; join it instead of starting a second engine.
  if (engineWork) {
    try {
      await engineWork;
    } catch {
      /* the failure is reported by its owner; check the state below */
    }
  }
  if (inferenceLoading) {
    try {
      await inferenceLoading;
    } catch {
      /* preload already reported it */
    }
  }
  if (inference && inference.delegate === 'CPU') return; // CPU does not own the lost GPU context
  await withEngineLock(async () => {
    if (!inference) {
      // No engine at all (preload failed): load again, GPU first with the built-in CPU fallback.
      const loaded = await preload();
      if (!loaded) throw new Error('MediaPipe ยังโหลดไม่ได้หลังกราฟิกถูกรีเซ็ต');
      return;
    }
    const old = inference;
    inference = null;
    try {
      old.close();
    } catch {
      /* already broken */
    }
    // New engine, new canvas/context: GPU is retried, and the engine itself falls back to CPU
    // when this device's GPU is really gone (iOS after a long background, GPU driver reset).
    inference = await loadInference(undefined, 'กำลังกู้คืนกราฟิก…');
  });
}

const graphicsRecovery = createGraphicsRecovery({
  onLost() {
    console.warn('[main] graphics context lost: rebuilding renderer and inference');
    resetTracking('GRAPHICS_LOST'); // never keep showing "tracking" for a pipeline that stopped
    ui.setStatus('กราฟิกของเบราว์เซอร์ถูกรีเซ็ต กำลังกู้คืน…', 'warn');
    ui.setRunning(!!inference, isRunning());
  },
  rebuildStage: rebuildStageAfterLoss,
  rebuildInference: rebuildInferenceAfterLoss,
  onRecovered() {
    ui.setStatus(isRunning() ? `กำลังติดตาม (${inference?.delegate ?? 'CPU'})` : 'พร้อม', isRunning() ? 'ok' : 'idle');
    ui.setRunning(!!inference, isRunning());
  },
  onFailed(errors) {
    console.error('[main] graphics recovery failed', errors);
    ui.setStatus('กู้คืนกราฟิกไม่สำเร็จ', 'warn');
    ui.setError('การ์ดจอของเบราว์เซอร์ถูกรีเซ็ตและกู้คืนไม่สำเร็จ: กดหยุดกล้องแล้วเริ่มใหม่ ถ้ายังไม่ได้ให้โหลดหน้าใหม่');
    if (isRunning()) session.stop('CAMERA_STOPPED');
  },
});

// DEV-only handle for verification (track readyState after stop, live state). Not in production builds.
if (DEV) {
  const devPublish = output.publish;
  /** @type {any} */ (window).__ht = {
    getStream: () => lastCamera?.getStream() ?? /** @type {any} */ (video.srcObject),
    getLens: () => lastCamera?.getLens() ?? null,
    landscape,
    fullscreen,
    getLatest: () => output.getLatest(),
    getRenderMetrics: () => stage.getRenderMetrics(),
    getConfig: () => cfg,
    start: () => session.start(),
    stop: () => session.stop('USER'),
    hasCamera: () => session.hasCamera(),
    isGraphicsRecovering: () => graphicsRecovery.isRecovering(),
    isContextLost: () => stage.isContextLost(),
    getPublishErrors: () => publishErrors,
    allowNonRear: (v = true) => {
      allowNonRear = v;
    },
    isAllowNonRear: () => allowNonRear,
    selectCamera,
    getSelectedCamera: () => selectedCameraId,
    getCalibration: () => calibration.getState(),
    getCalibrationResult: () => calibration.getResult(),
    // M4 evidence: a still fake camera cannot make gestures, so synthetic TrackingFrames
    // (tests/fixtures/synthetic-hand.js) go through the same publish -> engine -> scene path.
    feed(frame) {
      if (isRunning()) throw new Error('__ht.feed: stop the camera first (two frame sources would interleave)');
      // Unlike the frame loop, a listener error here goes to the caller on purpose: the evidence
      // script must see it. (DEV only; the two guarded publishes stay the only ones in production.)
      devPublish(frame);
      return output.getLatest();
    },
    // ขั้น 21 evidence: raw detections (as MediaPipe gives them) through owner gate -> tracker -> publish
    feedDetections(detections, tick) {
      if (isRunning()) throw new Error('__ht.feedDetections: stop the camera first');
      processDetections({ detections, inferenceMs: 0, rejected: [] }, tick);
      return output.getLatest();
    },
    getOwnerGate: () => ownerGate.getState(),
    resetOwnerGate: () => ownerGate.reset(),
    newEngine: () => installGestureEngine(),
    getActiveGestures: () => gesture.getActive(),
    getGestureMetrics: () => gesture.getMetrics(),
    getGestureErrors: () => gestureErrors,
    unlockSound: () => sound.unlock(),
    getSound: () => sound.getState(),
    vr: {
      getState: () => vr.getState(),
      getStats: () => vr.getStats(),
      getLatencies: () => vr.getLatencies(),
      getTargets: () => vrScene.getTargets(),
      getMenu: () => vrScene.getMenu(),
      getCursors: () => vrScene.getCursors(),
      screenToFrame: (x, y) => vrScene.screenToFrame(x, y),
      worldToScreen: (p) => vrScene.worldToScreen(p),
      visibleHands: () => vrScene.visibleHands(),
      getLook: () => ({ ...vrScene.getLook(), mode: look.getMode() }),
      /** @param {number} rad positive = turn left */
      turn: (rad) => look.turn(rad),
      recenter: () => look.recenter(),
      getPosition: () => vrScene.getPosition(),
      getVio: () => vio.get(),
      /**
       * Frame point where a hand's anchor must be so its ray hits a target or menu item (3D world).
       * @param {'target'|'menu'} kind @param {string} id @param {'Left'|'Right'} slot
       */
      aimFrame(kind, id, slot) {
        /** @type {number[] | null | undefined} */
        let world;
        if (kind === 'bone' || kind === 'stand') world = vrScene.levelWorld(kind, id);
        else if (kind === 'plug' || kind === 'port') world = vrScene.levelWorld('bone', kind === 'plug' ? 'plug' : id);
        else {
          const m = vrScene.getMenu();
          const list = kind === 'menu' ? [...m.items, m.handle, m.bar] : vrScene.getTargets();
          world = list.find((t) => t.id === id)?.world;
        }
        if (!world) return null;
        const [px, py] = vrScene.aimScreen(/** @type {[number, number, number]} */ (world), slot);
        return vrScene.screenToFrame(px, py);
      },
      // ขั้น 22 evidence: level state, bones (from the model), panel text, name tag, turn angle
      anatomy: {
        getState: () => anatomy.getState(),
        world: (kind, id) => vrScene.levelWorld(kind, id),
        bones: () => anatomy.getStage()?.bones ?? [],
        panel: () => anatomy.getStage()?.getPanelText() ?? [],
        tag: () => /** @type {any} */ (anatomy.getStage())?.getTag() ?? null,
        yaw: () => /** @type {any} */ (anatomy.getStage())?.getYaw() ?? null,
        question: () => anatomy.getState().quiz?.asked ?? null,
        handling: () => /** @type {any} */ (anatomy.getStage())?.getHandling() ?? null,
      },
      // ขั้น 29 evidence: the network level (plug, ports, score)
      network: {
        getState: () => network.getState(),
        enter: () => network.enter(),
        handling: () => /** @type {any} */ (network.getStage())?.getHandling() ?? null,
        stage: () => network.getStage(),
      },
    },
    get delegate() {
      return inference?.delegate ?? null;
    },
  };
}

ui.setRunning(false, false);
void refreshCameras();
preload();

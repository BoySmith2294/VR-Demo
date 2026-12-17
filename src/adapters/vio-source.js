// Browser side of visual-inertial movement (src/core/vio/): a tiny grayscale copy of the SAME video element the
// hand tracker reads (no second camera), the phone's motion sensor, and a timer of its own at VIO_CONFIG.sampleHz,
// so the frame scheduler and the hand tracker are never waited on. Everything stays on the device.

import { VIO_CONFIG, toGray, handMask, estimateFlow, deviceToCamera, createLinearAccel, rotationRateOf, createVioFusion } from '../core/vio/index.js';

/** @typedef {[number, number, number]} Vec3 */

/**
 * @param {{
 *   video: HTMLVideoElement,
 *   getHands: () => ArrayLike<{x: number, y: number}>[],
 *   getView: () => {yaw: number, pitch: number},
 *   getLens?: () => string | null,
 *   clamp?: (offset: Vec3) => Vec3,
 *   onOffset: (offset: Vec3) => void,
 *   win?: any, doc?: any,
 *   cfg?: typeof VIO_CONFIG,
 * }} opts
 */
export function createVioSource(opts) {
  const win = opts.win ?? window;
  const doc = opts.doc ?? document;
  const cfg = opts.cfg ?? VIO_CONFIG;
  const fusion = createVioFusion(cfg, { clamp: opts.clamp });
  const accel = createLinearAccel(cfg.imu.gravityHz);
  /** @type {HTMLCanvasElement | null} */ let canvas = null;
  /** @type {CanvasRenderingContext2D | null} */ let ctx = null;
  let w = cfg.sampleWidth;
  let h = 0;
  /** @type {Uint8Array | null} */ let prev = null;
  /** @type {any} */ let timer = null;
  let listening = false;
  let running = false; // motion is only used while the camera is on (between start and stop)
  let lastMotionT = /** @type {number | null} */ (null);
  /** @type {Vec3} */ let sent = [0, 0, 0];
  /** Last flow, for the ?debug=1 view. @type {{gray: Uint8Array, mask: Uint8Array, w: number, h: number, flow: any} | null} */
  let last = null;

  const screenAngle = () => Number(win.screen?.orientation?.angle ?? win.orientation ?? 0) || 0;
  const focalPx = () => {
    const deg = opts.getLens?.() === 'ultrawide' ? cfg.hfovDeg.ultrawide : cfg.hfovDeg.main;
    return w / 2 / Math.tan((deg * Math.PI) / 360);
  };
  function push() {
    const o = fusion.getOffset();
    if (Math.hypot(o[0] - sent[0], o[1] - sent[1], o[2] - sent[2]) < 5e-4) return; // under half a millimetre
    sent = o;
    opts.onOffset(o);
  }

  /** @param {any} e DeviceMotionEvent */
  function onMotion(e) {
    if (!running) return;
    const t = Number.isFinite(e.timeStamp) && e.timeStamp > 0 ? e.timeStamp : performance.now();
    const dt = lastMotionT === null ? 0 : (t - lastMotionT) / 1000;
    lastMotionT = t;
    const a = accel.update(e, dt);
    if (!a) return;
    const r = rotationRateOf(e.rotationRate);
    const ang = screenAngle();
    const view = opts.getView();
    fusion.imu({ t, acc: deviceToCamera(a, ang), rate: r ? deviceToCamera(r, ang) : null, yaw: view.yaw, pitch: view.pitch });
    push();
  }
  function listen() {
    if (listening || !('DeviceMotionEvent' in win)) return;
    listening = true;
    win.addEventListener('devicemotion', onMotion);
  }
  // No permission API (Android, older iOS): listen at once. iOS 13+: enableMotion() from the start button's click.
  const DME = win.DeviceMotionEvent;
  if (DME && typeof DME.requestPermission !== 'function') listen();
  else if (DME) win.addEventListener('pointerup', () => void api.enableMotion(), { once: true, capture: true });

  function sample() {
    const v = opts.video;
    if (doc.hidden || !v || v.readyState < 2 || !v.videoWidth) return;
    const nh = Math.max(16, Math.round((w * v.videoHeight) / v.videoWidth));
    if (!canvas || nh !== h) {
      h = nh;
      canvas = canvas ?? doc.createElement('canvas');
      const c = /** @type {HTMLCanvasElement} */ (canvas);
      c.width = w;
      c.height = h;
      ctx = c.getContext('2d', { willReadFrequently: true });
      prev = null;
    }
    if (!ctx) return;
    ctx.drawImage(v, 0, 0, w, h);
    const gray = toGray(ctx.getImageData(0, 0, w, h).data, w, h);
    const mask = handMask(opts.getHands(), w, h, cfg.flow.handPad);
    if (prev) {
      const flow = estimateFlow(prev, gray, w, h, cfg.flow, mask);
      const view = opts.getView();
      fusion.visual({ t: performance.now(), flow, focalPx: focalPx(), yaw: view.yaw, pitch: view.pitch });
      last = { gray, mask, w, h, flow };
    }
    prev = gray;
  }

  const api = {
    /** iOS asks for motion permission only inside a user gesture (the start button press). @returns {Promise<boolean>} */
    async enableMotion() {
      const D = win.DeviceMotionEvent;
      if (!D) return false;
      if (typeof D.requestPermission === 'function') {
        try {
          if ((await D.requestPermission()) !== 'granted') return false;
        } catch {
          return false;
        }
      }
      listen();
      return true;
    },
    /** Camera on: start sampling frames, from home. */
    start() {
      api.reset();
      running = true;
      if (timer === null) timer = setInterval(sample, 1000 / cfg.sampleHz);
    },
    /** Camera off: stop sampling, back home. */
    stop() {
      if (timer !== null) clearInterval(timer);
      timer = null;
      running = false;
      api.reset();
    },
    /** Back home (session start/reset, recenter). */
    reset() {
      prev = null;
      lastMotionT = null;
      accel.reset();
      fusion.reset();
      sent = [0, 0, 0];
      opts.onOffset([0, 0, 0]);
    },
    get: () => fusion.get(),
    getLastFlow: () => last,
  };
  return api;
}

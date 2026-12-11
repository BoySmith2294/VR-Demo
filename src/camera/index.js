// Camera Engine (CONTRACT.md §7).
// Default ("auto"): rear camera only, verified through track settings.
// `deviceId`: the user picked one camera from the list (e.g. a USB webcam on a PC). That explicit
// choice is opened with an exact deviceId and is not required to be a rear camera.
// Dev-only escape hatch: `allowNonRear` lets any camera through in auto mode; main.js passes it
// only when import.meta.env.DEV is true, so a production build can never take this path.
// `preferWide` (phones, auto mode only): after the rear camera is verified, switch to a rear camera
// whose label says ultra-wide (iOS "Back Ultra Wide Camera"; browsers report no field of view), one
// camera open at a time, and fall back to the main lens if it is not a verified rear camera or fails.
// No such label (most Android): zoom the rear camera out to its minimum when it allows below 1x.

import { CAMERA_ERROR_CODES } from '../core/contract/index.js';

/** @typedef {import('../core/contract/types.js').CameraInfo} CameraInfo */
/** @typedef {import('../core/contract/types.js').CameraEngine} CameraEngine */
/** @typedef {import('../core/contract/types.js').AppConfig} AppConfig */

/**
 * @param {string} code
 * @param {string} message
 * @param {unknown} [cause]
 */
export function cameraError(code, message, cause) {
  const err = /** @type {Error & {code: string}} */ (new Error(message, cause ? { cause } : undefined));
  err.name = 'CameraError';
  err.code = code;
  return err;
}

/** Map a getUserMedia DOMException to a CameraError code. */
export function mapGetUserMediaError(e) {
  const name = /** @type {any} */ (e)?.name;
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return CAMERA_ERROR_CODES.PERMISSION_DENIED;
    case 'NotFoundError':
    case 'OverconstrainedError':
      return CAMERA_ERROR_CODES.NOT_FOUND;
    case 'NotReadableError':
    case 'AbortError':
      return CAMERA_ERROR_CODES.IN_USE;
    default:
      return CAMERA_ERROR_CODES.UNKNOWN;
  }
}

/**
 * @param {MediaStreamTrack} track
 * @returns {CameraInfo}
 */
export function readCameraInfo(track) {
  const s = track.getSettings ? track.getSettings() : {};
  const fm = s.facingMode === 'environment' || s.facingMode === 'user' ? s.facingMode : 'unknown';
  return {
    deviceId: s.deviceId ?? null,
    label: track.label ?? '',
    facingMode: fm,
    verifiedRear: fm === 'environment',
    width: s.width ?? 0,
    height: s.height ?? 0,
    frameRate: typeof s.frameRate === 'number' ? s.frameRate : null,
  };
}

/**
 * Phone or tablet: auto mode must keep asking for the rear camera there. A PC (no rear camera at all)
 * may use the camera auto mode got (ขั้น 9). iPadOS reports a Mac user agent, so touch points decide it.
 * @param {{userAgent?: string, maxTouchPoints?: number, userAgentData?: {mobile?: boolean}} | undefined} nav
 */
export function isMobileDevice(nav) {
  if (!nav) return false;
  if (nav.userAgentData?.mobile) return true;
  const ua = nav.userAgent ?? '';
  if (/Android|iPhone|iPad|iPod|Mobile|Silk|Kindle/i.test(ua)) return true;
  return /Macintosh/.test(ua) && (nav.maxTouchPoints ?? 0) > 1;
}

/**
 * Ultra-wide rear lens, known by its label only (no browser reports the field of view). iOS Safari names
 * it "Back Ultra Wide Camera" (localized); Android Chrome labels ("camera2 2, facing back") say nothing,
 * so there only the zoom-out fallback below can widen the view.
 */
const ULTRA_WIDE_LABEL = /ultra[\s-]*wide|อัลตร้าไวด์|อัลตราไวด์|超广角|超廣角|超広角|초광각|ultra[\s-]*grand[\s-]*angle|ultra[\s-]*gran[\s-]*angular|ultraweitwinkel|ultra[\s-]*grandangolo/i;
/** @param {string} label */
export const isUltraWideLabel = (label) => ULTRA_WIDE_LABEL.test(label ?? '');

/**
 * Video inputs the page may open. Before camera permission browsers hide ids and labels
 * (one entry with deviceId ''); those cannot be opened by id, so they are left out.
 * @param {{navigator: Navigator}} [env]
 * @returns {Promise<{deviceId: string, label: string}[]>}
 */
export async function listCameras(env = { navigator: globalThis.navigator }) {
  const md = env.navigator?.mediaDevices;
  if (!md || typeof md.enumerateDevices !== 'function') return [];
  try {
    const all = await md.enumerateDevices();
    return all
      .filter((d) => d.kind === 'videoinput' && d.deviceId)
      .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `กล้อง ${i + 1}` }));
  } catch {
    return [];
  }
}

/**
 * @param {HTMLVideoElement} video
 * @param {AppConfig['camera']} cfg
 * @param {{allowNonRear?: boolean, deviceId?: string | null, preferWide?: boolean, env?: {navigator: Navigator, isSecureContext: boolean}}} [options]
 *   preferWide: auto mode on a phone takes the ultra-wide rear lens when there is one (see widen)
 * @returns {CameraEngine & {getStream(): MediaStream | null, getLens(): 'main' | 'ultrawide' | 'zoom-out' | null}}
 */
export function createCameraEngine(video, cfg, options = {}) {
  const env = options.env ?? { navigator: globalThis.navigator, isSecureContext: globalThis.isSecureContext };
  /** @type {MediaStream | null} */
  let stream = null;
  /** @type {CameraInfo | null} */
  let info = null;
  /** @type {Promise<CameraInfo> | null} */
  let starting = null;
  /** @type {Set<(info: CameraInfo | null, reason: 'started'|'stopped'|'ended'|'resized') => void>} */
  const listeners = new Set();
  let lastW = 0;
  let lastH = 0;
  let generation = 0;
  /** Lens in use: 'main', 'ultrawide' (own camera), 'zoom-out' (same camera below 1x), null = off. */
  /** @type {'main' | 'ultrawide' | 'zoom-out' | null} */
  let lens = null;
  /** @param {MediaStream} st */
  const stopAll = (st) => {
    for (const t of st.getTracks()) t.stop();
  };

  const emit = (reason) => {
    for (const cb of listeners) cb(info, reason);
  };

  const onTrackEnded = () => {
    // Device unplugged, OS took the camera, permission revoked: release everything.
    releaseStream();
    emit('ended');
  };

  const onResize = () => {
    if (!stream) return;
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!w || !h || (w === lastW && h === lastH)) return;
    const first = lastW === 0;
    lastW = w;
    lastH = h;
    const track = stream.getVideoTracks()[0];
    if (track) info = { ...readCameraInfo(track), width: w, height: h };
    if (!first) emit('resized'); // orientation change / device switch: frame shape changed
  };

  function releaseStream() {
    if (stream) {
      for (const t of stream.getTracks()) {
        t.removeEventListener('ended', onTrackEnded);
        t.stop();
      }
    }
    stream = null;
    info = null;
    lens = null;
    lastW = 0;
    lastH = 0;
    if (video.srcObject) video.srcObject = null;
    video.removeEventListener('resize', onResize);
  }

  /**
   * Auto mode on a phone (user: "use the wide lens first"): a wider view keeps the hands in the frame.
   * 1. a rear camera labelled ultra-wide (iOS) -> open it instead; it must report facingMode 'environment'
   *    too, else the main lens comes back;
   * 2. no such camera: zoom the opened lens out below 1x when the track allows it (multi-lens phones that
   *    expose one logical camera);
   * 3. neither: keep the main lens.
   * @param {MediaStream} s @param {CameraInfo} got @param {MediaDevices} md
   * @param {(which: MediaTrackConstraints) => Promise<MediaStream>} open
   * @returns {Promise<{s: MediaStream, got: CameraInfo}>}
   */
  async function widen(s, got, md, open) {
    /** @type {MediaDeviceInfo[]} */ let devices = [];
    try {
      devices = await md.enumerateDevices();
    } catch {
      /* no list: try the zoom below */
    }
    const wide = devices.find((d) => d.kind === 'videoinput' && d.deviceId && d.deviceId !== got.deviceId && isUltraWideLabel(d.label));
    if (wide) {
      stopAll(s); // many phones open one camera at a time
      try {
        const w = await open({ deviceId: { exact: wide.deviceId } });
        const wi = readCameraInfo(w.getVideoTracks()[0]);
        if (wi.verifiedRear) {
          lens = 'ultrawide';
          return { s: w, got: wi };
        }
        stopAll(w);
      } catch (e) {
        if (/** @type {any} */ (e)?.message === 'ยกเลิกการเปิดกล้อง') throw e;
        console.warn('[camera] ultra-wide lens did not open, back to the main lens', e);
      }
      // main lens again (the one auto mode verified a moment ago)
      s = await open(got.deviceId ? { deviceId: { exact: got.deviceId } } : { facingMode: { ideal: cfg.facingMode } });
      got = readCameraInfo(s.getVideoTracks()[0]);
      return { s, got };
    }
    const track = s.getVideoTracks()[0];
    const zoom = /** @type {any} */ (track.getCapabilities?.() ?? {}).zoom;
    if (zoom && typeof zoom.min === 'number' && zoom.min < 1) {
      try {
        await track.applyConstraints(/** @type {any} */ ({ advanced: [{ zoom: zoom.min }] }));
        lens = 'zoom-out';
      } catch {
        /* keep 1x */
      }
    }
    return { s, got };
  }

  async function doStart() {
    const gen = generation;
    if (!env.isSecureContext) {
      throw cameraError(CAMERA_ERROR_CODES.INSECURE_CONTEXT, 'ต้องเปิดผ่าน HTTPS หรือ localhost');
    }
    const md = env.navigator?.mediaDevices;
    if (!md || typeof md.getUserMedia !== 'function') {
      throw cameraError(CAMERA_ERROR_CODES.NOT_SUPPORTED, 'เบราว์เซอร์นี้ไม่รองรับกล้อง (getUserMedia)');
    }
    /** @param {MediaTrackConstraints} which */
    const open = async (which) => {
      /** @type {MediaStream} */
      let st;
      try {
        st = await md.getUserMedia({
          audio: false,
          video: { ...which, width: { ideal: cfg.width }, height: { ideal: cfg.height }, frameRate: { ideal: cfg.frameRate } },
        });
      } catch (e) {
        throw cameraError(mapGetUserMediaError(e), `เปิดกล้องไม่ได้: ${/** @type {any} */ (e)?.name ?? e}`, e);
      }
      if (gen !== generation) {
        // stop() was called while the permission prompt / device open was pending.
        stopAll(st);
        throw cameraError(CAMERA_ERROR_CODES.UNKNOWN, 'ยกเลิกการเปิดกล้อง');
      }
      if (!st.getVideoTracks()[0]) {
        stopAll(st);
        throw cameraError(CAMERA_ERROR_CODES.NOT_FOUND, 'ไม่มี video track');
      }
      return st;
    };
    let s = await open(
      options.deviceId
        ? { deviceId: { exact: options.deviceId } } // the camera the user picked, nothing else
        : // ideal (not exact): exact fails outright on some phones; we verify the result below instead.
          { facingMode: { ideal: cfg.facingMode } },
    );
    let got = readCameraInfo(s.getVideoTracks()[0]);
    if (cfg.requireVerifiedRear && !got.verifiedRear && !options.allowNonRear && !options.deviceId) {
      stopAll(s);
      const err = cameraError(CAMERA_ERROR_CODES.NOT_REAR, `ไม่ใช่กล้องหลัง (facingMode = ${got.facingMode})`);
      /** @type {any} */ (err).deviceId = got.deviceId; // lets the UI preselect this camera for an explicit retry
      /** @type {any} */ (err).facingMode = got.facingMode; // CONTRACT §7 v1.4: main may auto-open only on 'unknown'
      throw err;
    }
    lens = 'main';
    if (options.preferWide && !options.deviceId && got.verifiedRear) ({ s, got } = await widen(s, got, md, open));
    stream = s;
    info = got;
    for (const t of s.getTracks()) t.addEventListener('ended', onTrackEnded);
    video.addEventListener('resize', onResize);
    video.muted = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.srcObject = s;
    try {
      await video.play();
    } catch (e) {
      releaseStream();
      if (gen !== generation) throw cameraError(CAMERA_ERROR_CODES.UNKNOWN, 'ยกเลิกการเปิดกล้อง');
      throw cameraError(CAMERA_ERROR_CODES.UNKNOWN, `เล่นวิดีโอไม่ได้: ${/** @type {any} */ (e)?.name ?? e}`, e);
    }
    onResize();
    emit('started');
    return /** @type {CameraInfo} */ (info);
  }

  return {
    start() {
      if (info && stream) return Promise.resolve(info);
      if (!starting) {
        starting = doStart().finally(() => {
          starting = null;
        });
      }
      return starting;
    },
    stop() {
      generation += 1;
      const had = stream !== null;
      releaseStream();
      if (had) emit('stopped');
    },
    getInfo: () => info,
    getLens: () => (stream ? lens : null),
    getStream: () => stream,
    onChange(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}

// Look around a world-locked scene (ขั้น 10). The world stays put; only the view turns.
// Turning only (yaw + pitch, no roll): a single webcam cannot tell where it is. Walking is move-control.js.
//   phone: the device orientation sensor (gyro). Yaw is relative to where the phone pointed at start or at
//          "recenter"; pitch is absolute (phone upright = horizon).
//   PC (and a phone without the sensor): drag on the world, arrow keys, or the turn buttons.
// Hands stay relative to the view (the camera that sees them turns with the phone), so they are not
// affected here. This file only produces a view direction; vr-scene.js applies it.

import * as THREE from 'three';

export const PITCH_LIMIT = 1.25; // rad, a little short of straight up/down
const DRAG_RAD_PER_PX = 0.005;
const KEY_YAW = THREE.MathUtils.degToRad(15);
const KEY_PITCH = THREE.MathUtils.degToRad(8);
export const SNAP_TURN = THREE.MathUtils.degToRad(30);

const clampPitch = (p) => Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, p));
/** Wrap to (-PI, PI]. */
export const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

const ZEE = new THREE.Vector3(0, 0, 1);
const Q_BACK = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5)); // -90deg about X: look out of the back
const euler = new THREE.Euler();
const q = new THREE.Quaternion();
const q0 = new THREE.Quaternion();
const fwd = new THREE.Vector3();

/**
 * Device orientation (degrees, W3C) + screen angle -> view yaw/pitch (rad) of a camera looking out of the
 * back of the device. Same math as three.js DeviceOrientationControls; roll is dropped.
 * yaw: rotation about world up, positive = turned left. pitch: positive = looking up.
 * @param {number} alpha @param {number} beta @param {number} gamma @param {number} screenDeg
 */
export function orientationToLook(alpha, beta, gamma, screenDeg = 0) {
  const d = THREE.MathUtils.degToRad;
  euler.set(d(beta), d(alpha), -d(gamma), 'YXZ');
  q.setFromEuler(euler).multiply(Q_BACK).multiply(q0.setFromAxisAngle(ZEE, -d(screenDeg)));
  fwd.set(0, 0, -1).applyQuaternion(q);
  return { yaw: Math.atan2(-fwd.x, -fwd.z), pitch: Math.asin(Math.max(-1, Math.min(1, fwd.y))) };
}

/**
 * @param {{
 *   surface: HTMLElement,
 *   basePitch: number,
 *   onChange: (yaw: number, pitch: number) => void,
 *   useSensor: boolean,
 *   win?: Window & typeof globalThis,
 * }} opts
 */
export function createLookControl(opts) {
  const win = opts.win ?? window;
  let manualYaw = 0; // drag/keys/buttons, added on top of the sensor yaw
  let manualPitch = opts.basePitch; // used while the sensor is not driving pitch
  /** @type {{yaw: number, pitch: number} | null} */
  let sensor = null; // latest sensor reading
  let sensorYaw0 = /** @type {number | null} */ (null);
  let sensorListening = false;
  /** @type {'manual' | 'sensor'} */
  let mode = 'manual';

  const current = () => {
    if (mode === 'sensor' && sensor && sensorYaw0 !== null) {
      return { yaw: wrapAngle(sensor.yaw - sensorYaw0 + manualYaw), pitch: clampPitch(sensor.pitch) };
    }
    return { yaw: wrapAngle(manualYaw), pitch: clampPitch(manualPitch) };
  };
  const emit = () => {
    const c = current();
    opts.onChange(c.yaw, c.pitch);
  };

  /** @param {DeviceOrientationEvent} e */
  function onOrientation(e) {
    if (e.alpha == null || e.beta == null || e.gamma == null) return; // desktop browsers send nulls
    const angle = win.screen?.orientation?.angle ?? /** @type {any} */ (win).orientation ?? 0;
    sensor = orientationToLook(e.alpha, e.beta, e.gamma, Number(angle) || 0);
    if (sensorYaw0 === null) sensorYaw0 = sensor.yaw; // start facing the world's front
    mode = 'sensor';
    emit();
  }
  function listenSensor() {
    if (sensorListening || !opts.useSensor || !('DeviceOrientationEvent' in win)) return;
    sensorListening = true;
    win.addEventListener('deviceorientation', onOrientation);
  }
  // Older browsers: no permission API, start at once. iOS Safari and recent Chrome have
  // DeviceOrientationEvent.requestPermission, which needs a user gesture: the start button calls
  // enableSensor(), and so does the first tap anywhere (look around before the camera is on).
  const DOE = /** @type {any} */ (win).DeviceOrientationEvent;
  if (opts.useSensor && DOE && typeof DOE.requestPermission !== 'function') listenSensor();
  else if (opts.useSensor && DOE) {
    win.addEventListener('pointerup', () => void api.enableSensor(), { once: true, capture: true });
  }

  // ── drag (grab the world, like a 360 photo viewer) ──
  /** @type {{id: number, x: number, y: number} | null} */
  let drag = null;
  opts.surface.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target !== opts.surface) return; // not on buttons/panels
    if (drag && e.pointerId !== drag.id) {
      drag = null; // a second finger: that is a pinch (move-control.js dollies), not a turn
      return;
    }
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
    opts.surface.setPointerCapture?.(e.pointerId);
  });
  opts.surface.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    manualYaw += (e.clientX - drag.x) * DRAG_RAD_PER_PX;
    if (mode === 'manual') manualPitch = clampPitch(manualPitch + (e.clientY - drag.y) * DRAG_RAD_PER_PX);
    drag.x = e.clientX;
    drag.y = e.clientY;
    emit();
  });
  const endDrag = (/** @type {PointerEvent} */ e) => {
    if (drag && e.pointerId === drag.id) drag = null;
  };
  opts.surface.addEventListener('pointerup', endDrag);
  opts.surface.addEventListener('pointercancel', endDrag);

  // ── keys ──
  win.addEventListener('keydown', (e) => {
    const t = /** @type {HTMLElement | null} */ (e.target);
    if (t && /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName)) return;
    if (e.key === 'ArrowLeft') api.turn(KEY_YAW);
    else if (e.key === 'ArrowRight') api.turn(-KEY_YAW);
    else if (e.key === 'ArrowUp' && mode === 'manual') api.tilt(KEY_PITCH);
    else if (e.key === 'ArrowDown' && mode === 'manual') api.tilt(-KEY_PITCH);
    else if (e.key === 'Home') api.recenter();
    else return;
    e.preventDefault();
  });

  const api = {
    /**
     * iOS asks for motion permission and only inside a user gesture (the start button press).
     * @returns {Promise<'sensor' | 'manual'>}
     */
    async enableSensor() {
      if (!opts.useSensor) return 'manual';
      const D = /** @type {any} */ (win).DeviceOrientationEvent;
      if (D && typeof D.requestPermission === 'function') {
        try {
          if ((await D.requestPermission()) !== 'granted') return 'manual';
        } catch {
          return 'manual';
        }
      }
      listenSensor();
      return 'sensor';
    },
    /** @param {number} rad positive = turn left */
    turn(rad) {
      manualYaw += rad;
      emit();
    },
    /** @param {number} rad positive = look up */
    tilt(rad) {
      manualPitch = clampPitch(manualPitch + rad);
      emit();
    },
    /** Face the world's front again (sensor: where the phone points now). */
    recenter() {
      manualYaw = 0;
      manualPitch = opts.basePitch;
      if (sensor) sensorYaw0 = sensor.yaw;
      emit();
    },
    getMode: () => mode,
    get: current,
  };
  emit();
  return api;
}

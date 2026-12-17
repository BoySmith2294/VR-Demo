// Phone motion sensor -> the camera's own axes, then -> the VR world. Pure (the DOM listener is in
// src/adapters/vio-source.js).
// Axes: device (W3C DeviceMotionEvent): x right, y up, z out of the screen, in portrait. The rear camera looks
// along -z, so in portrait the camera frame (three.js: x right, y up, -z forward) is the device frame. When the
// screen is turned (screen.orientation.angle), the picture turns with it: rotate by the same angle about z.

/** @typedef {[number, number, number]} Vec3 */

const D2R = Math.PI / 180;

/**
 * Device axes -> camera axes for a screen turned `angleDeg` (0, 90, 180, 270 / -90).
 * @param {Vec3} v @param {number} angleDeg @returns {Vec3}
 */
export function deviceToCamera(v, angleDeg) {
  const a = (angleDeg || 0) * D2R;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [v[0] * c - v[1] * s, v[0] * s + v[1] * c, v[2]];
}

/**
 * Camera axes -> world for a view turned `yaw` (about up, positive = left) and tilted `pitch` (positive = up),
 * the same order three.js uses for the camera (Euler 'YXZ', roll 0). This is the existing 3DoF look.
 * @param {Vec3} v @param {number} yaw @param {number} pitch @returns {Vec3}
 */
export function cameraToWorld(v, yaw, pitch) {
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const y = v[1] * cp - v[2] * sp;
  const z = v[1] * sp + v[2] * cp;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  return [v[0] * cy + z * sy, y, -v[0] * sy + z * cy];
}

/**
 * Linear acceleration (gravity removed), device axes, m/s^2. Uses `acceleration` when the browser gives it,
 * else takes gravity out of `accelerationIncludingGravity` with a low-pass (gravity = the slow part).
 */
export function createLinearAccel(/** @type {number} */ gravityHz) {
  /** @type {Vec3 | null} */
  let g = null;
  return {
    /**
     * @param {{acceleration?: any, accelerationIncludingGravity?: any}} e  DeviceMotionEvent-like
     * @param {number} dtS
     * @returns {Vec3 | null}  null = this event has no usable acceleration (desktop browsers send nulls)
     */
    update(e, dtS) {
      const a = e.acceleration;
      if (a && Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z)) return [a.x, a.y, a.z];
      const ag = e.accelerationIncludingGravity;
      if (!ag || !Number.isFinite(ag.x) || !Number.isFinite(ag.y) || !Number.isFinite(ag.z)) return null;
      /** @type {Vec3} */
      const v = [ag.x, ag.y, ag.z];
      if (!g) {
        g = v; // first sample: assume still, all of it is gravity
        return [0, 0, 0];
      }
      const k = 1 - Math.exp(-2 * Math.PI * gravityHz * Math.max(0, dtS));
      g = [g[0] + (v[0] - g[0]) * k, g[1] + (v[1] - g[1]) * k, g[2] + (v[2] - g[2]) * k];
      return [v[0] - g[0], v[1] - g[1], v[2] - g[2]];
    },
    reset() {
      g = null;
    },
  };
}

/**
 * Rotation rate, device axes, rad/s (W3C: alpha about z, beta about x, gamma about y, deg/s).
 * @param {any} rate @returns {Vec3 | null}
 */
export function rotationRateOf(rate) {
  if (!rate || !Number.isFinite(rate.alpha) || !Number.isFinite(rate.beta) || !Number.isFinite(rate.gamma)) return null;
  return [rate.beta * D2R, rate.gamma * D2R, rate.alpha * D2R];
}

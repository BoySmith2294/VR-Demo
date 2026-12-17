// Fuse the phone's motion sensor with the background optical flow into a camera offset from home (metres, world).
//
// Camera first, sensor as a gate (v2, after the first phone test drifted away):
//   - Position moves ONLY by what the camera sees (background flow -> velocity). Accelerometer readings are never
//     integrated into position: a sensor bias of a few cm/s^2 integrated twice runs away within seconds.
//   - The accelerometer only says WHETHER the phone is moving. A still phone (no acceleration for holdMs) stops the
//     eye at once, whatever the flow says (people walking behind, a hand that was not masked, flicker).
//   - Flow can keep a move going (a slow steady carry hardly accelerates) but can never start one.
//   - Turning: the gyro takes out the flow a turn explains; while turning fast, sideways flow is not used at all
//     (only the grow/shrink, which a turn does not cause), so looking around never walks the eye.
//   - No fresh confident flow while moving: the velocity dies quickly instead of gliding on.
// No IMU at all (desktop webcam: it stands still) = the eye stays home.
// Pure: no DOM, time comes in with each call.

import { OneEuroFilter } from '../filter/index.js';
import { cameraToWorld } from './imu.js';

/** @typedef {[number, number, number]} Vec3 */
/** @typedef {'off'|'no-imu'|'still'|'moving'|'drift'} VioState  drift = moving, but the camera lost the background */
/** @typedef {import('./flow.js').FlowResult} FlowResult */

/**
 * @param {typeof import('./config.js').VIO_CONFIG} cfg
 * @param {{clamp?: (offset: Vec3) => Vec3}} [opts]  clamp: offset from home -> allowed offset (floor, objects)
 */
export function createVioFusion(cfg, opts = {}) {
  const F = cfg.fusion;
  const clamp = opts.clamp ?? ((/** @type {Vec3} */ o) => o);
  /** @type {Vec3} */ let pos = [0, 0, 0];
  /** @type {Vec3} */ let vel = [0, 0, 0];
  /** linear acceleration, world (shown in ?debug=1 only; not integrated) @type {Vec3} */
  let accWorld = [0, 0, 0];
  /** gyro rotation since the last flow sample, camera axes, rad @type {Vec3} */
  let turned = [0, 0, 0];
  let lastImuT = /** @type {number | null} */ (null);
  let imuSeen = false;
  let activeUntil = -Infinity; // the phone counts as moving until then
  let lastLockT = -Infinity; // last confident flow while moving
  let lastFlowT = /** @type {number | null} */ (null);
  /** @type {VioState} */ let state = 'off';
  /** @type {{t: number, vCam: Vec3, confidence: number, rotPx: [number, number], ok: boolean, used: boolean, turning: boolean} | null} */
  let lastVisual = null;
  const smooth = [0, 1, 2].map(() => new OneEuroFilter(F.smoothing));
  /** @type {Vec3} */ let out = [0, 0, 0];

  /** Outward speed fades to 0 over the last softZone of the radius (gentle edge). */
  function softEdge() {
    const b = cfg.bounds;
    const r = Math.hypot(pos[0], pos[2]);
    const inner = b.radius * (1 - b.softZone);
    if (r <= inner || r < 1e-6) return;
    const nx = pos[0] / r;
    const nz = pos[2] / r;
    const outward = vel[0] * nx + vel[2] * nz;
    if (outward <= 0) return;
    const keep = Math.max(0, (b.radius - r) / (b.radius - inner));
    vel[0] -= outward * (1 - keep) * nx;
    vel[2] -= outward * (1 - keep) * nz;
  }

  function step(/** @type {number} */ dt, /** @type {number} */ t) {
    const moving = t <= activeUntil;
    const locked = t - lastLockT <= F.lockMs;
    const damp = !moving ? F.stopDamping : !locked ? F.lostDamping : F.damping;
    const k = Math.exp(-damp * dt);
    for (let i = 0; i < 3; i++) vel[i] *= k;
    if (Math.hypot(vel[0], vel[1], vel[2]) < F.minSpeed) vel = [0, 0, 0];
    softEdge();
    /** @type {Vec3} */
    const want = [pos[0] + vel[0] * dt, pos[1] + vel[1] * dt, pos[2] + vel[2] * dt];
    const got = clamp(want);
    for (let i = 0; i < 3; i++) if (Math.abs(got[i] - want[i]) > 1e-9) vel[i] = 0; // stopped by the floor/an object
    pos = got;
    state = !moving ? 'still' : locked ? 'moving' : 'drift';
    out = /** @type {Vec3} */ (pos.map((p, i) => smooth[i].filter(p, t)));
  }

  return {
    /**
     * One motion event.
     * @param {{t: number, acc: Vec3 | null, rate: Vec3 | null, yaw: number, pitch: number}} s
     *   t ms; acc linear acceleration, camera axes, m/s^2; rate rotation rate, camera axes, rad/s; yaw/pitch = the look
     */
    imu(s) {
      if (!s.acc) return;
      imuSeen = true;
      const dt = lastImuT === null ? 0 : Math.min(cfg.imu.maxDtS, Math.max(0, (s.t - lastImuT) / 1000));
      lastImuT = s.t;
      if (s.rate) for (let i = 0; i < 3; i++) turned[i] += s.rate[i] * dt;
      if (Math.hypot(s.acc[0], s.acc[1], s.acc[2]) > F.accelDeadZone) activeUntil = Math.max(activeUntil, s.t + F.holdMs);
      accWorld = cameraToWorld(s.acc, s.yaw, s.pitch);
      if (dt > 0) step(dt, s.t);
    },
    /**
     * One flow sample (between the previous and this camera frame).
     * @param {{t: number, flow: FlowResult, focalPx: number, yaw: number, pitch: number}} s
     */
    visual(s) {
      const dt = lastFlowT === null ? 0 : (s.t - lastFlowT) / 1000;
      lastFlowT = s.t;
      const rot = turned;
      turned = [0, 0, 0];
      if (!imuSeen) {
        state = 'no-imu'; // a camera that is not known to move (desktop webcam): the world does not follow it
        return;
      }
      if (!(dt > 0) || dt > 0.5) return;
      const f = s.focalPx;
      const Z = cfg.sceneDepthM;
      // what turning alone does to the picture: turn left (+y) -> background slides right; tilt up (+x) -> down
      const rotPx = /** @type {[number, number]} */ ([f * rot[1], f * rot[0]]);
      const turning = Math.hypot(rot[0], rot[1], rot[2]) / dt > F.turnGate; // any turn, roll included
      const ok = s.flow.ok && s.flow.confidence >= F.minConfidence;
      const moving = s.t <= activeUntil;
      /** @type {Vec3} */ let vCam = [0, 0, 0];
      let used = false;
      if (ok) {
        const tx = s.flow.tx - rotPx[0];
        const ty = s.flow.ty - rotPx[1];
        const lat = turning || Math.hypot(tx, ty) <= F.flowDeadZonePx ? 0 : 1;
        const d = Math.abs(s.flow.d) <= F.divDeadZone ? 0 : s.flow.d;
        // camera right -> background left (u < 0); camera up -> background down (v > 0); closer -> it grows (d > 0)
        vCam = [(lat * -tx * Z) / f / dt, (lat * ty * Z) / f / dt, (-d * Z) / dt];
        const sp = Math.hypot(vCam[0], vCam[1], vCam[2]);
        if (sp > F.maxSpeed) vCam = /** @type {Vec3} */ (vCam.map((v) => (v * F.maxSpeed) / sp));
        if (moving) {
          used = true;
          lastLockT = s.t;
          // the camera sees the move go on: keep the gate open (a steady carry hardly accelerates). Never opens it.
          if (sp > 0 && s.flow.confidence >= F.sustainConfidence) activeUntil = Math.max(activeUntil, s.t + F.holdMs);
          const vW = cameraToWorld(vCam, s.yaw, s.pitch);
          const k = 1 - Math.exp(-F.visualGain * s.flow.confidence * dt);
          for (let i = 0; i < 3; i++) vel[i] += (vW[i] - vel[i]) * k;
        }
      }
      lastVisual = { t: s.t, vCam, confidence: s.flow.confidence, rotPx, ok, used, turning };
    },
    /** Back home, everything forgotten (session start/reset, recenter). */
    reset() {
      pos = [0, 0, 0];
      vel = [0, 0, 0];
      accWorld = [0, 0, 0];
      turned = [0, 0, 0];
      out = [0, 0, 0];
      lastImuT = null;
      lastFlowT = null;
      activeUntil = -Infinity;
      lastLockT = -Infinity;
      lastVisual = null;
      for (const s of smooth) s.reset();
      state = imuSeen ? 'still' : 'off';
    },
    /** Smoothed offset from home, metres, world. @returns {Vec3} */
    getOffset: () => /** @type {Vec3} */ ([...out]),
    get() {
      return { offset: /** @type {Vec3} */ ([...out]), raw: /** @type {Vec3} */ ([...pos]), velocity: /** @type {Vec3} */ ([...vel]), accel: /** @type {Vec3} */ ([...accWorld]), state, imu: imuSeen, visual: lastVisual };
    },
  };
}

// Visual-inertial movement (VIO-lite): defaults. Pure data, no DOM. Owner: Frontend.
// All of it runs on this device: a tiny grayscale copy of the camera frame the hand tracker already uses,
// plus the phone's own motion sensor. Nothing is downloaded and nothing leaves the page.

export const VIO_CONFIG = Object.freeze({
  /** Flow image: the camera frame drawn this small (width; height follows the frame's aspect). */
  sampleWidth: 128,
  /** Flow samples per second: modest, so the hand tracker keeps its frame rate. */
  sampleHz: 15,
  flow: Object.freeze({
    block: 8, // px, square patch matched between two samples
    stride: 12, // px between patch centres
    search: 4, // px, +- search range per axis (fast moves beyond this are rejected as unmatched)
    minTexture: 60, // patch variance (gray levels^2) below this is too flat to match
    ambiguity: 0.85, // best SAD / mean SAD above this = repeated texture, not trusted
    minVectors: 8, // fewer inliers than this: no estimate
    outlierK: 2.5, // residual > k x median residual is an outlier
    minResidualPx: 0.35, // ... but never reject below this residual
    handPad: 0.05, // normalized frame units around a hand (and its forearm)
  }),
  /** Horizontal field of view of the camera, degrees (no browser reports it; ultra-wide lenses are wider). */
  hfovDeg: Object.freeze({ main: 68, ultrawide: 105 }),
  /** Assumed distance to the background, metres: one camera cannot measure it, flow is scaled by it. */
  sceneDepthM: 1.5,
  imu: Object.freeze({
    gravityHz: 0.4, // low-pass that separates gravity out of accelerationIncludingGravity
    maxDtS: 0.1, // a longer gap between motion events is not integrated across
  }),
  fusion: Object.freeze({
    accelDeadZone: 0.18, // m/s^2: below this the phone is not accelerating (sensor noise)
    flowDeadZonePx: 0.25, // px per sample: below this the background did not move
    divDeadZone: 0.004, // scale change per sample below this = no forward/back motion
    minConfidence: 0.3, // flow confidence needed to correct the velocity
    visualGain: 8, // 1/s: how fast a confident flow pulls the velocity to what it saw
    damping: 0.6, // 1/s: velocity always leaks a little (no infinite drift from a bias)
    stillDamping: 14, // 1/s: zero-velocity update while the phone is still
    stillMs: 180, // ms of no acceleration (and no flow, when there is flow) to count as still
    driftMs: 1200, // ms without a confident flow while moving: IMU only, so slow down harder
    driftDamping: 5, // 1/s
    minSpeed: 0.01, // m/s: slower than this is snapped to 0
    smoothing: Object.freeze({ minCutoff: 2.0, beta: 0.6, dCutoff: 1.0, maxGapMs: 300 }), // One Euro on the output
  }),
  /** Where the eye may go, world metres. home = where it starts and where reset() brings it back. */
  bounds: Object.freeze({
    home: Object.freeze([0, 1.6, 0]),
    radius: 2.0, // on the floor, from home
    minEye: 0.45,
    maxEye: 2.6,
    pad: 0.15, // the eye stays this far outside an object
    softZone: 0.25, // last 25 % of the radius: outward speed fades to 0 (gentle, no wall bump)
  }),
});

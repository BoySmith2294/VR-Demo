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
    accelDeadZone: 0.15, // m/s^2: more than this = the phone is being moved (it only opens the gate, never moves the eye)
    holdMs: 350, // the gate stays open this long after the last push (or a confident moving flow)
    flowDeadZonePx: 0.25, // px per sample: below this the background did not move
    divDeadZone: 0.004, // scale change per sample below this = no forward/back motion
    minConfidence: 0.3, // flow confidence needed to steer the velocity
    sustainConfidence: 0.6, // flow confidence needed to keep the gate open on its own
    turnGate: 0.5, // rad/s: turning faster than this, sideways flow is not used (only grow/shrink)
    visualGain: 12, // 1/s: how fast a confident flow sets the velocity
    maxSpeed: 1.2, // m/s: a hand-held phone does not go faster; a wild flow reading is capped here
    damping: 1.0, // 1/s while moving with a fresh flow
    lostDamping: 15, // 1/s while moving but the camera lost the background: stop soon instead of gliding on
    lockMs: 150, // a flow older than this (2 missed samples) is not fresh
    stopDamping: 30, // 1/s: the phone is still -> the eye stops at once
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

// Synthetic 21-point hands for gesture tests (owner Data). NOT real MediaPipe output.
//
// A small 3D kinematic model: palm in the local plane z = 0, fingers bend toward the camera (-z),
// then the hand is tilted out of plane, rolled in plane, scaled and projected to the image by
// dropping z. Distances are built in frame heights (fh) and x is divided by aspect at the end,
// exactly like a real normalized landmark. Bone lengths are rough adult proportions in units of
// L = |WRIST - MIDDLE_MCP|; they are assumptions, not measured from any dataset.

export const POSES = Object.freeze([
  'open', // all fingers straight, thumb out
  'fist', // all fingers curled, thumb across the middle phalanges
  'fist_thumb_side', // hard case: thumb tip lies next to the curled index tip
  'pinch', // thumb tip touches index tip, other fingers straight (OK sign)
  'pinch_curled', // thumb tip touches index tip, other fingers curled
  'point', // index straight, others curled, thumb on the middle finger
]);

/** Expected classifyPose output for each synthetic pose. */
export const EXPECTED_POSE = Object.freeze({
  open: 'open_palm',
  fist: 'fist',
  fist_thumb_side: 'fist',
  pinch: 'pinch',
  pinch_curled: 'pinch',
  point: 'none',
});

// Local hand frame: u = toward the fingers, v = toward the pinky for a right hand.
const MCP = [
  null,
  { v: -0.33, u: 0.9, splay: -8 }, // index
  { v: -0.08, u: 0.997, splay: 0 }, // middle (|wrist - MCP| = 1 = L)
  { v: 0.16, u: 0.94, splay: 6 }, // ring
  { v: 0.37, u: 0.83, splay: 14 }, // pinky
];
const BONES = [null, [0.45, 0.26, 0.2], [0.5, 0.3, 0.21], [0.46, 0.29, 0.2], [0.36, 0.21, 0.18]];
const THUMB_CMC = { v: -0.24, u: 0.22 };
const THUMB_BONES = [0.42, 0.32, 0.26];

const STRAIGHT = [5, 5, 3];
const CURLED = [85, 100, 60];
const PINCH_INDEX = [32, 48, 22];

/** Deterministic PRNG (mulberry32). */
export function createRng(seed = 1) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const gauss = () => {
    let u = 0;
    while (u === 0) u = next();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * next());
  };
  return { next, gauss, range: (lo, hi) => lo + (hi - lo) * next() };
}

const rad = (d) => (d * Math.PI) / 180;
const add = (a, b) => ({ v: a.v + b.v, u: a.u + b.u, z: a.z + b.z });
const scale3 = (a, k) => ({ v: a.v * k, u: a.u * k, z: a.z * k });

/** Finger chain from its MCP: cumulative flexion turns each bone from the palm plane toward -z. */
function fingerChain(mcp, splayDeg, bones, flexDeg) {
  const dv = Math.sin(rad(splayDeg));
  const du = Math.cos(rad(splayDeg));
  const pts = [];
  let p = { v: mcp.v, u: mcp.u, z: 0 };
  let theta = 0;
  for (let k = 0; k < 3; k++) {
    theta += flexDeg[k];
    const c = Math.cos(rad(theta));
    p = add(p, { v: dv * c * bones[k], u: du * c * bones[k], z: -Math.sin(rad(theta)) * bones[k] });
    pts.push(p);
  }
  return pts; // PIP, DIP, TIP
}

/**
 * Thumb with its tip on `target`: CMC fixed, MCP along `mcpDeg` (angle from u toward -v),
 * IP on the bent line between MCP and tip.
 */
function thumbToTarget(mcpDeg, target, bulge) {
  const cmc = { v: THUMB_CMC.v, u: THUMB_CMC.u, z: 0 };
  const a = rad(mcpDeg);
  const mcp = add(cmc, { v: -Math.sin(a) * THUMB_BONES[0], u: Math.cos(a) * THUMB_BONES[0], z: -0.05 });
  const mid = scale3(add(mcp, target), 0.5);
  const dv = target.v - mcp.v;
  const du = target.u - mcp.u;
  const n = Math.hypot(dv, du) || 1;
  // bend outward (away from the palm center, i.e. toward -v side of the chord)
  const ip = { v: mid.v + (-du / n) * bulge * -1, u: mid.u + (dv / n) * bulge * -1, z: mid.z - 0.04 };
  return [cmc, mcp, ip, target];
}

function thumbOpen(spreadDeg, flexDeg) {
  const cmc = { v: THUMB_CMC.v, u: THUMB_CMC.u, z: 0 };
  const a = rad(spreadDeg);
  const dir = { v: -Math.sin(a), u: Math.cos(a) };
  const pts = [cmc];
  let p = cmc;
  let theta = 0;
  for (let k = 0; k < 3; k++) {
    theta += flexDeg[k];
    const c = Math.cos(rad(theta));
    p = add(p, { v: dir.v * c * THUMB_BONES[k], u: dir.u * c * THUMB_BONES[k], z: -Math.sin(rad(theta)) * THUMB_BONES[k] });
    pts.push(p);
  }
  return pts; // CMC, MCP, IP, TIP
}

/**
 * Local 3D model of one pose (units of L). `vary` adds per-hand anatomy and joint variation.
 * @param {string} pose
 * @param {{rng?: ReturnType<typeof createRng>, vary?: number, pinchGap?: number}} [o]
 *   vary: 0 = canonical, 1 = full variation (+-15 deg joints, +-8% bones).
 *   pinchGap: thumb-index tip gap in L for pinch poses (default random 0..0.08 with vary, else 0.04).
 */
export function localHand(pose, { rng = createRng(1), vary = 0, pinchGap } = {}) {
  const j = (deg) => deg + vary * rng.range(-15, 15);
  const jf = (arr) => arr.map((d) => Math.max(0, j(d)));
  const bone = (arr) => arr.map((b) => b * (1 + vary * rng.range(-0.08, 0.08)));
  const flexFor = (f) => {
    switch (pose) {
      case 'open':
        return jf(STRAIGHT);
      case 'fist':
      case 'fist_thumb_side':
        return jf(CURLED);
      case 'pinch':
        return f === 1 ? jf(PINCH_INDEX) : jf([12, 15, 8]);
      case 'pinch_curled':
        return f === 1 ? jf(PINCH_INDEX) : jf(CURLED);
      case 'point':
        return f === 1 ? jf(STRAIGHT) : jf(CURLED);
      default:
        throw new RangeError(`unknown pose ${pose}`);
    }
  };
  const closed = pose !== 'open' && pose !== 'pinch';
  const pts = new Array(21);
  pts[0] = { v: 0, u: 0, z: 0 };
  for (let f = 1; f <= 4; f++) {
    const m = MCP[f];
    const mcp = { v: m.v, u: m.u, z: 0 };
    const splay = closed ? m.splay * 0.2 : j(m.splay * 0.6) * 1;
    const chain = fingerChain(mcp, splay, bone(BONES[f]), flexFor(f));
    const base = 1 + 4 * f;
    pts[base] = mcp;
    pts[base + 1] = chain[0];
    pts[base + 2] = chain[1];
    pts[base + 3] = chain[2];
  }
  let thumb;
  if (pose === 'open') {
    thumb = thumbOpen(j(48), jf([5, 8, 5]));
  } else if (pose === 'pinch' || pose === 'pinch_curled') {
    const tip = pts[8];
    const gap = pinchGap ?? (vary ? rng.range(0, 0.08) : 0.04);
    const ang = rng.range(0, 2 * Math.PI);
    const target = { v: tip.v - 0.05 + Math.cos(ang) * gap, u: tip.u - 0.02 + Math.sin(ang) * gap * 0.5, z: tip.z - 0.02 };
    thumb = thumbToTarget(j(35), target, 0.06);
  } else if (pose === 'fist_thumb_side') {
    const tip = pts[8];
    const target = { v: tip.v - 0.1 + vary * rng.range(-0.03, 0.03), u: tip.u + 0.05, z: tip.z - 0.08 };
    thumb = thumbToTarget(j(25), target, 0.05);
  } else {
    // fist / point: thumb tip over the middle phalanx of the middle finger
    const target = scale3(add(pts[10], pts[11]), 0.5);
    target.z -= 0.12;
    target.v += vary * rng.range(-0.05, 0.05);
    thumb = thumbToTarget(j(20), target, 0.05);
  }
  pts[1] = thumb[0];
  pts[2] = thumb[1];
  pts[3] = thumb[2];
  pts[4] = thumb[3];
  return pts;
}

/**
 * Project a local hand into normalized image landmarks.
 * @param {Array<{v:number,u:number,z:number}>} local
 * @param {Object} [o]
 * @param {'Left'|'Right'} [o.hand]  Left mirrors the shape.
 * @param {number} [o.cx]  palm position, normalized 0..1 of the frame
 * @param {number} [o.cy]
 * @param {number} [o.size]  L in frame heights (fh). 0.12 ~ hand at arm's length on a 720p phone.
 * @param {number} [o.rollDeg]  in-plane rotation
 * @param {number} [o.yawDeg]  turn about the finger axis (palm width shrinks)
 * @param {number} [o.pitchDeg]  tilt toward/away from the camera (palm length shrinks)
 * @param {number} [o.aspect]  frameWidth / frameHeight
 * @param {number} [o.noise]  Gaussian sigma per x/y as a fraction of L (0.01 normal, 0.04 low light: ASSUMED)
 * @param {ReturnType<typeof createRng>} [o.rng]
 */
export function projectHand(
  local,
  { hand = 'Right', cx = 0.5, cy = 0.55, size = 0.12, rollDeg = 0, yawDeg = 0, pitchDeg = 0, aspect = 16 / 9, noise = 0, rng = createRng(7) } = {},
) {
  const mirror = hand === 'Left' ? -1 : 1;
  const cy0 = Math.cos(rad(yawDeg));
  const sy0 = Math.sin(rad(yawDeg));
  const cp = Math.cos(rad(pitchDeg));
  const sp = Math.sin(rad(pitchDeg));
  const cr = Math.cos(rad(rollDeg));
  const sr = Math.sin(rad(rollDeg));
  return local.map((p) => {
    let v = p.v * mirror;
    let u = p.u;
    let z = p.z;
    // yaw: rotate about u (v,z plane)
    [v, z] = [v * cy0 - z * sy0, v * sy0 + z * cy0];
    // pitch: rotate about v (u,z plane)
    [u, z] = [u * cp - z * sp, u * sp + z * cp];
    // roll in image plane
    const rv = v * cr - u * sr;
    const ru = v * sr + u * cr;
    const xFh = cx * aspect + size * (rv + noise * rng.gauss());
    const yFh = cy + size * (-(ru - 0.5) + noise * rng.gauss());
    return { x: xFh / aspect, y: yFh, z: size * z };
  });
}

/** One synthetic image hand in one call. */
export function makeHand(pose, opts = {}) {
  const rng = opts.rng ?? createRng(opts.seed ?? 1);
  return projectHand(localHand(pose, { rng, vary: opts.vary ?? 0, pinchGap: opts.pinchGap }), { ...opts, rng });
}

/**
 * Linear blend of two poses (same anatomy), t = 0 -> a, 1 -> b. For hysteresis sweeps.
 */
export function blendHands(a, b, t) {
  return a.map((p, i) => ({ x: p.x + (b[i].x - p.x) * t, y: p.y + (b[i].y - p.y) * t, z: p.z + (b[i].z - p.z) * t }));
}

const ZERO = Object.freeze({ x: 0, y: 0, z: 0 });

function palmCenterOf(lm) {
  const idx = [0, 5, 9, 13, 17];
  const c = { x: 0, y: 0, z: 0 };
  for (const i of idx) {
    c.x += lm[i].x / 5;
    c.y += lm[i].y / 5;
    c.z += lm[i].z / 5;
  }
  return c;
}

/**
 * A HandOutput in the contract shape.
 * @param {'Left'|'Right'} handedness
 * @param {'TRACKED'|'LOW_CONFIDENCE'|'TEMPORARILY_LOST'|'LOST'} state
 * @param {Array<{x:number,y:number,z:number}>|null} landmarks
 */
export function makeHandOutput(handedness, state, landmarks, { trackId = 1, timestampMs = 0 } = {}) {
  if (state === 'LOST' || !landmarks) {
    return {
      handedness,
      state: 'LOST',
      isObserved: false,
      trackId: state === 'LOST' && landmarks === null ? null : trackId,
      lastSeenTimestamp: null,
      ageMs: null,
      confidence: 0,
      landmarks: [],
      rawLandmarks: [],
      worldLandmarks: null,
      wrist: null,
      palmCenter: null,
      velocity: null,
    };
  }
  const observed = state === 'TRACKED' || state === 'LOW_CONFIDENCE';
  return {
    handedness,
    state,
    isObserved: observed,
    trackId,
    lastSeenTimestamp: timestampMs,
    ageMs: 0,
    confidence: observed ? 0.95 : 0,
    landmarks,
    rawLandmarks: landmarks,
    worldLandmarks: null,
    wrist: landmarks[0],
    palmCenter: palmCenterOf(landmarks),
    velocity: ZERO,
  };
}

/**
 * A TrackingFrame with the given hands (missing slot = LOST, never had a track).
 * @param {number} timestampMs
 * @param {{left?: any, right?: any, frameWidth?: number, frameHeight?: number, frameId?: number}} o
 */
export function makeFrame(timestampMs, { left, right, frameWidth = 1280, frameHeight = 720, frameId = 0 } = {}) {
  return {
    frameId,
    timestampMs,
    frameWidth,
    frameHeight,
    left: left ?? makeHandOutput('Left', 'LOST', null),
    right: right ?? makeHandOutput('Right', 'LOST', null),
    metrics: {},
  };
}

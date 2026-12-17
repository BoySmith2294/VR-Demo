// Visual-inertial movement (src/core/vio/): optical flow with hand masking, IMU axes, fusion with dead zones,
// drift damping and clamping, the no-IMU fallback, and the scene side (the eye moves, hands stay on it).
// Pure synthetic data: images are drawn from a formula, motion events are plain objects.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  VIO_CONFIG, clampPosition, toGray, handMask, estimateFlow, deviceToCamera, cameraToWorld, createLinearAccel, rotationRateOf, createVioFusion,
} from '../src/core/vio/index.js';
import { BASE_PITCH, LEVEL_DIST, createVrScene, rayAnchorOf } from '../src/adapters/vr-scene.js';
import { makeFrame, makeHand, makeHandOutput } from './fixtures/synthetic-hand.js';

const W = 128;
const H = 96;
const CFG = VIO_CONFIG;
const B = CFG.bounds;
const close = (a, b, eps) => expect(Math.abs(a - b), `${a} vs ${b}`).toBeLessThan(eps);

/** A smooth, busy texture (background): a sum of sines, defined at any real (x, y). */
function texture(seed = 1) {
  const waves = Array.from({ length: 9 }, (_, i) => {
    const a = Math.sin(seed * 12.9898 + i * 78.233) * 43758.5453;
    const r = a - Math.floor(a);
    return { fx: 0.12 + 0.35 * r, fy: 0.1 + 0.33 * ((r * 7.13) % 1), ph: r * 6.28, amp: 18 + 10 * ((r * 3.7) % 1) };
  });
  return (/** @type {number} */ x, /** @type {number} */ y) => 128 + waves.reduce((s, w) => s + w.amp * Math.sin(w.fx * x + w.fy * y + w.ph) * Math.cos(w.fy * x * 0.7 - w.fx * y * 0.5), 0);
}
/** Render `f` seen through a camera that moved: sample point = transform(pixel). */
function render(f, map = (x, y) => [x, y]) {
  const g = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const [u, v] = map(x, y);
    g[y * W + x] = Math.max(0, Math.min(255, Math.round(f(u, v))));
  }
  return g;
}
const cx = (W - 1) / 2;
const cy = (H - 1) / 2;

/** 21 landmarks filling a normalized box, wrist at the bottom middle, middle knuckle above it. */
function handIn(x0, y0, x1, y1) {
  const lm = [];
  for (let i = 0; i < 21; i++) lm.push({ x: x0 + ((i % 5) / 4) * (x1 - x0), y: y0 + (Math.floor(i / 5) / 4) * (y1 - y0), z: 0 });
  lm[0] = { x: (x0 + x1) / 2, y: y1, z: 0 };
  lm[9] = { x: (x0 + x1) / 2, y: (y0 + y1) / 2, z: 0 };
  return lm;
}

describe('toGray / handMask', () => {
  it('luma of white, black, pure green', () => {
    const g = toGray([255, 255, 255, 255, 0, 0, 0, 255, 0, 255, 0, 255], 3, 1);
    expect([...g]).toEqual([255, 0, 149]);
  });
  it('masks the hand box plus padding and the forearm below the wrist; leaves the rest', () => {
    const m = handMask([handIn(0.4, 0.2, 0.6, 0.5)], W, H, 0.05);
    const at = (x, y) => m[Math.round(y * H) * W + Math.round(x * W)];
    expect(at(0.5, 0.35)).toBe(1); // palm
    expect(at(0.37, 0.18)).toBe(1); // padding
    expect(at(0.5, 0.8)).toBe(1); // forearm, toward where the arm comes from
    expect(at(0.1, 0.1)).toBe(0);
    expect(at(0.9, 0.9)).toBe(0);
    expect(handMask([], W, H, 0.05).some((v) => v)).toBe(false);
  });
});

describe('estimateFlow (background motion)', () => {
  const f = texture(3);
  const still = render(f);
  it('no motion: zero, confident', () => {
    const r = estimateFlow(still, still, W, H, CFG.flow);
    expect(r.ok).toBe(true);
    close(r.tx, 0, 0.05);
    close(r.ty, 0, 0.05);
    close(r.d, 0, 0.002);
    expect(r.confidence).toBeGreaterThan(0.8);
  });
  it('lateral: the background slid 2 px right and 1 px up', () => {
    const r = estimateFlow(still, render(f, (x, y) => [x - 2, y + 1]), W, H, CFG.flow);
    expect(r.ok).toBe(true);
    close(r.tx, 2, 0.25);
    close(r.ty, -1, 0.25);
    close(r.d, 0, 0.005);
  });
  it('sub-pixel lateral shift', () => {
    const r = estimateFlow(still, render(f, (x, y) => [x - 0.6, y]), W, H, CFG.flow);
    close(r.tx, 0.6, 0.2);
  });
  it('forward: the background grew 3 % about the centre (camera came closer); backward: it shrank', () => {
    const k = 1.03;
    const r = estimateFlow(still, render(f, (x, y) => [cx + (x - cx) / k, cy + (y - cy) / k]), W, H, CFG.flow);
    expect(r.ok).toBe(true);
    close(r.d, 0.03, 0.008);
    close(r.tx, 0, 0.3);
    const b = estimateFlow(still, render(f, (x, y) => [cx + (x - cx) * k, cy + (y - cy) * k]), W, H, CFG.flow);
    expect(b.d).toBeLessThan(-0.02);
  });
  it('a flat picture (blank wall) gives no estimate instead of a wrong one', () => {
    const flat = new Uint8Array(W * H).fill(120);
    const r = estimateFlow(flat, flat, W, H, CFG.flow);
    expect(r.ok).toBe(false);
    expect(r.confidence).toBe(0);
  });
  it('outliers: a small moving thing in a still scene is rejected, the scene stays still', () => {
    const g = texture(9);
    const blob = (x, y) => x > 20 && x < 44 && y > 20 && y < 44;
    const a = render((x, y) => (blob(x, y) ? g(x, y) : f(x, y)));
    const b = render((x, y) => (blob(x - 3, y) ? g(x - 3, y) : f(x, y)));
    const r = estimateFlow(a, b, W, H, CFG.flow);
    expect(r.ok).toBe(true);
    close(r.tx, 0, 0.2);
    expect(r.vectors.some((v) => !v.inlier)).toBe(true);
  });
  it('hand masking: a big hand moving in front of a still background does NOT move the estimate', () => {
    const g = texture(21);
    // the hand covers the middle 60 % of the picture and moves 3 px right; the background stays
    const box = { x0: 0.2, y0: 0.1, x1: 0.8, y1: 0.7 };
    const inHand = (x, y, dx) => x - dx > box.x0 * W && x - dx < box.x1 * W && y > box.y0 * H && y < box.y1 * H;
    const a = render((x, y) => (inHand(x, y, 0) ? g(x, y) : f(x, y)));
    const b = render((x, y) => (inHand(x, y, 3) ? g(x - 3, y) : f(x, y)));
    const unmasked = estimateFlow(a, b, W, H, CFG.flow);
    expect(unmasked.tx).toBeGreaterThan(1); // without the mask the hand wins and the world would follow it
    const lm = handIn(box.x0, box.y0, box.x1, box.y1);
    lm[0] = { x: 0.5, y: 0.7, z: 0 }; // wrist; forearm runs down to the bottom edge
    const mask = handMask([lm], W, H, CFG.flow.handPad);
    const masked = estimateFlow(a, b, W, H, { ...CFG.flow, minVectors: 4 }, mask);
    expect(masked.masked).toBeGreaterThan(0);
    expect(masked.ok).toBe(true);
    close(masked.tx, 0, 0.25);
    close(masked.ty, 0, 0.25);
  });
});

describe('IMU axes', () => {
  it('portrait: device axes are camera axes; landscape (90): device +x is camera up', () => {
    expect(deviceToCamera([1, 2, 3], 0)).toEqual([1, 2, 3]);
    const v = deviceToCamera([1, 0, 0], 90);
    close(v[0], 0, 1e-9);
    close(v[1], 1, 1e-9);
  });
  it('camera forward (-z) in the world follows the 3DoF look (same convention as three.js)', () => {
    const cam = new THREE.PerspectiveCamera();
    cam.rotation.order = 'YXZ';
    for (const [yaw, pitch] of [[0, 0], [Math.PI / 2, 0], [0.7, -0.4], [-2, 0.9]]) {
      cam.rotation.set(pitch, yaw, 0);
      cam.updateMatrixWorld();
      const want = new THREE.Vector3(0.3, -0.5, -1).applyQuaternion(cam.quaternion);
      const got = cameraToWorld([0.3, -0.5, -1], yaw, pitch);
      for (let k = 0; k < 3; k++) close(got[k], want.getComponent(k), 1e-9);
    }
  });
  it('uses acceleration when given; else takes gravity out of accelerationIncludingGravity', () => {
    const la = createLinearAccel(CFG.imu.gravityHz);
    expect(la.update({ acceleration: { x: 1, y: 0, z: 0 } }, 0.016)).toEqual([1, 0, 0]);
    const g = createLinearAccel(CFG.imu.gravityHz);
    let a = null;
    for (let i = 0; i < 300; i++) a = g.update({ acceleration: null, accelerationIncludingGravity: { x: 0, y: 9.81, z: 0 } }, 0.016);
    close(Math.hypot(...a), 0, 1e-3); // held still: nothing left
    a = g.update({ accelerationIncludingGravity: { x: 1.5, y: 9.81, z: 0 } }, 0.016);
    close(a[0], 1.5, 0.1); // a quick push still shows
    expect(g.update({ acceleration: { x: null, y: null, z: null }, accelerationIncludingGravity: null }, 0.016)).toBe(null); // desktop
  });
  it('rotation rate: deg/s (alpha z, beta x, gamma y) -> rad/s [x, y, z]', () => {
    const r = rotationRateOf({ alpha: 180, beta: 90, gamma: -90 });
    close(r[0], Math.PI / 2, 1e-9);
    close(r[1], -Math.PI / 2, 1e-9);
    close(r[2], Math.PI, 1e-9);
    expect(rotationRateOf(null)).toBe(null);
  });
});

/** Drive a fusion with a 60 Hz IMU (camera-axes acceleration a(t)) and an optional 15 Hz flow. */
function drive(fusion, { seconds, acc = () => [0, 0, 0], rate = () => [0, 0, 0], flow = null, yaw = 0, pitch = 0, t0 = 0 }) {
  let t = t0;
  const end = t0 + seconds * 1000;
  let nextFlow = t0;
  while (t < end) {
    t += 1000 / 60;
    fusion.imu({ t, acc: acc(t), rate: rate(t), yaw, pitch });
    if (flow && t >= nextFlow) {
      nextFlow += 1000 / 15;
      fusion.visual({ t, flow: flow(t), focalPx: 100, yaw, pitch });
    }
  }
  return t;
}
const FLOW = (tx = 0, ty = 0, d = 0, confidence = 0.9) => ({ ok: true, tx, ty, d, r: 0, confidence, inliers: 30, candidates: 60, masked: 0, vectors: [] });

describe('fusion: camera moves the eye, the sensor only gates it (no drift)', () => {
  const PUSH = (t) => [0, 0, Math.sin(t / 60) * 0.6]; // a hand-held phone being carried: jiggly acceleration
  it('no IMU (desktop webcam): flow alone never moves the eye', () => {
    const fu = createVioFusion(CFG);
    let t = 0;
    for (let i = 0; i < 60; i++) fu.visual({ t: (t += 66), flow: FLOW(-3, 2, 0.02), focalPx: 100, yaw: 0, pitch: 0 });
    expect(fu.getOffset()).toEqual([0, 0, 0]);
    expect(fu.get().state).toBe('no-imu');
  });
  it('THE FIELD BUG: an accelerometer bias with nothing seen does not move the eye at all (was 0.48 m in 10 s)', () => {
    const fu = createVioFusion(CFG);
    drive(fu, { seconds: 10, acc: () => [0.4, 0.1, -0.3] });
    expect(fu.getOffset()).toEqual([0, 0, 0]);
    const g = createVioFusion(CFG); // same bias, camera sees a still background
    drive(g, { seconds: 10, acc: () => [0.4, 0.1, -0.3], flow: () => FLOW() });
    expect(Math.hypot(...g.getOffset())).toBeLessThan(0.001);
  });
  it('phone held still, but the background moves (people walking by): the eye stays', () => {
    const fu = createVioFusion(CFG);
    let k = 0;
    drive(fu, { seconds: 5, acc: () => [Math.sin(k++) * 0.08, 0.05, 0], flow: () => FLOW(-3, 1, 0.01, 0.9) });
    expect(fu.getOffset()).toEqual([0, 0, 0]);
    expect(fu.get().state).toBe('still');
  });
  it('carried sideways: background slides left -> eye moves right; stops when the phone stops', () => {
    const fu = createVioFusion(CFG);
    const t = drive(fu, { seconds: 1, acc: PUSH, flow: () => FLOW(-2, 0, 0) });
    const x = fu.get().offset[0];
    const xr = fu.get().raw[0];
    // 2 px per 1/15 s at f=100 px and 1.5 m depth = 0.45 m/s for 1 s
    expect(x).toBeGreaterThan(0.3);
    expect(x).toBeLessThan(0.5);
    expect(fu.get().state).toBe('moving');
    drive(fu, { seconds: 2, t0: t, flow: () => FLOW() }); // put down: no push, background still
    expect(fu.get().state).toBe('still');
    close(fu.get().raw[0], fu.get().offset[0], 0.002);
    expect(fu.get().raw[0] - xr).toBeLessThan(0.05); // hardly any glide after stopping
    const after = fu.get().raw[0];
    drive(fu, { seconds: 5, t0: t + 2000, flow: () => FLOW(-3, 0, 0) }); // still phone, moving scene: nothing
    expect(fu.get().raw[0]).toBe(after);
  });
  it('a slow steady carry (hardly any acceleration) keeps going while the camera sees it', () => {
    const fu = createVioFusion(CFG);
    let t = drive(fu, { seconds: 0.2, acc: () => [0.5, 0, 0], flow: () => FLOW(-1, 0, 0) }); // the start of the carry
    t = drive(fu, { seconds: 2, t0: t, flow: () => FLOW(-1, 0, 0) }); // then no acceleration, flow goes on
    expect(fu.get().raw[0]).toBeGreaterThan(0.35);
  });
  it('forward/backward: background grows = eye comes closer (-z); shrinks = goes back', () => {
    const a = createVioFusion(CFG);
    drive(a, { seconds: 1, acc: PUSH, flow: () => FLOW(0, 0, 0.01) });
    expect(a.get().offset[2]).toBeLessThan(-0.1);
    const b = createVioFusion(CFG);
    drive(b, { seconds: 1, acc: PUSH, flow: () => FLOW(0, 0, -0.01) });
    expect(b.get().offset[2]).toBeGreaterThan(0.1);
  });
  it('the move goes the way the look faces (turned left 90deg: forward = -x)', () => {
    const fu = createVioFusion(CFG);
    drive(fu, { seconds: 1, acc: PUSH, flow: () => FLOW(0, 0, 0.01), yaw: Math.PI / 2 });
    expect(fu.get().offset[0]).toBeLessThan(-0.1);
    close(fu.get().offset[2], 0, 0.005);
  });
  it('turning in place is not walking: compensated slow turns, and fast turns ignore sideways flow', () => {
    const slow = createVioFusion(CFG);
    const w = 0.3;
    drive(slow, { seconds: 1.5, acc: PUSH, rate: () => [0, w, 0], flow: () => FLOW((100 * w) / 15, 0, 0) });
    expect(Math.hypot(...slow.getOffset())).toBeLessThan(0.02);
    // fast turn, and even with a gyro that disagrees with the picture (wrong axis), the eye does not slide
    const fast = createVioFusion(CFG);
    drive(fast, { seconds: 1.5, acc: PUSH, rate: () => [0, 0, 1.5], flow: () => FLOW(10, 0, 0) });
    drive(fast, { seconds: 1.5, t0: 1500, acc: PUSH, rate: () => [0, 1.5, 0], flow: () => FLOW(-10, 3, 0) });
    expect(Math.hypot(...fast.getOffset())).toBeLessThan(0.01);
  });
  it('camera loses the background while moving: the eye stops soon instead of gliding on', () => {
    const fu = createVioFusion(CFG);
    const t = drive(fu, { seconds: 1, acc: PUSH, flow: () => FLOW(-2, 0, 0) });
    const x = fu.get().raw[0];
    drive(fu, { seconds: 2, t0: t, acc: PUSH, flow: () => FLOW(0, 0, 0, 0) }); // still shaking, nothing seen
    expect(fu.get().state).toBe('drift');
    expect(fu.get().raw[0] - x).toBeLessThan(0.1);
    expect(Math.hypot(...fu.get().velocity)).toBeLessThan(0.02);
  });
  it('a wild flow reading is capped at maxSpeed', () => {
    const fu = createVioFusion(CFG);
    drive(fu, { seconds: 1, acc: PUSH, flow: () => FLOW(-60, 0, 0) });
    expect(fu.get().raw[0]).toBeLessThan(CFG.fusion.maxSpeed * 1.0 + 0.01);
  });
  it('bounds: carried far away it slows down near the edge and never passes the radius', () => {
    const fu = createVioFusion(CFG, {
      clamp: (o) => {
        const p = clampPosition([B.home[0] + o[0], B.home[1] + o[1], B.home[2] + o[2]], [], B);
        return [p[0] - B.home[0], p[1] - B.home[1], p[2] - B.home[2]];
      },
    });
    drive(fu, { seconds: 20, acc: PUSH, flow: () => FLOW(-4, 0, 0) });
    const r = Math.hypot(fu.get().raw[0], fu.get().raw[2]);
    expect(r).toBeLessThanOrEqual(B.radius + 1e-6);
    expect(r).toBeGreaterThan(B.radius * (1 - B.softZone));
  });
  it('the floor clamp stops a downward move', () => {
    const fu = createVioFusion(CFG, { clamp: (o) => [o[0], Math.max(o[1], B.minEye - B.home[1]), o[2]] });
    drive(fu, { seconds: 5, acc: PUSH, flow: () => FLOW(0, -4, 0) }); // background slides up = camera goes down
    close(fu.get().raw[1], B.minEye - B.home[1], 1e-9);
    close(fu.getOffset()[1], B.minEye - B.home[1], 1e-3);
  });
  it('reset brings the eye home and forgets the motion', () => {
    const fu = createVioFusion(CFG);
    drive(fu, { seconds: 1, acc: PUSH, flow: () => FLOW(-2, 0, 0.01) });
    expect(Math.hypot(...fu.getOffset())).toBeGreaterThan(0.05);
    fu.reset();
    expect(fu.getOffset()).toEqual([0, 0, 0]);
    expect(fu.get().velocity).toEqual([0, 0, 0]);
  });
});

describe('clampPosition', () => {
  const box = { kind: /** @type {const} */ ('box'), min: /** @type {[number, number, number]} */ ([-0.2, 1.4, -2.2]), max: /** @type {[number, number, number]} */ ([0.2, 1.8, -1.8]) };
  it('floor, ceiling, play area', () => {
    expect(clampPosition([0, -3, 0], [], B)[1]).toBe(B.minEye);
    expect(clampPosition([0, 9, 0], [], B)[1]).toBe(B.maxEye);
    const p = clampPosition([100, 1.6, 0], [], B);
    close(Math.hypot(p[0], p[2]), B.radius, 1e-9);
  });
  it('a box pushes the eye out by the shortest way (pad included); outside it is untouched', () => {
    close(clampPosition([0, 1.6, -1.85], [box], B)[2], -1.8 + B.pad, 1e-9);
    expect(clampPosition([0, 1.6, -1.5], [box], B)).toEqual([0, 1.6, -1.5]);
  });
  it('a column pushes out sideways below its top; above it is free', () => {
    const col = { kind: /** @type {const} */ ('column'), c: /** @type {[number, number]} */ ([0, -2]), r: 0.4, y0: 0, y1: 2.05 };
    const p = clampPosition([0.1, 1.6, -2.3], [col], B);
    close(Math.hypot(p[0], p[2] + 2), 0.4 + B.pad, 1e-9);
    expect(clampPosition([0, 2.5, -2], [col], B)).toEqual([0, 2.5, -2]);
  });
});

describe('scene: the eye moves, the world stays, the hands come along', () => {
  const VIEW = { frameWidth: 1280, frameHeight: 720, viewWidth: 1280, viewHeight: 720, fit: /** @type {const} */ ('cover'), previewMirrored: /** @type {const} */ (false) };
  const NONE = { Left: null, Right: null };
  function world() {
    const s = createVrScene({ now: () => 1000, setTimer: () => {} });
    s.setViewport(VIEW);
    return s;
  }
  function handAt(to) {
    const lm = makeHand('open', { hand: 'Right', size: 0.16, cx: 0.5, cy: 0.55 });
    const a = rayAnchorOf(lm);
    return lm.map((p) => ({ x: p.x + to.x - a.x, y: p.y + to.y - a.y, z: p.z }));
  }

  it('home is the VIO home; setPosition moves the camera', () => {
    const s = world();
    expect(s.getHome()).toEqual([...B.home]);
    s.setPosition(0.5, 1.2, -1);
    expect(s.camera.position.toArray()).toEqual([0.5, 1.2, -1]);
  });
  it('boxes are world-locked while the eye moves, also across a resize', () => {
    const s = world();
    const before = s.getTargets();
    s.setPosition(0, 1.6, -1);
    s.setViewport({ ...VIEW, viewWidth: 1000 });
    s.setViewport(VIEW);
    const after = s.getTargets();
    for (let i = 0; i < before.length; i++) for (let k = 0; k < 3; k++) close(after[i].world[k], before[i].world[k], 1e-9);
  });
  it('the hand and its ray move with the eye: same screen spot and direction, origin shifted by the move', () => {
    const s = world();
    s.updateHands(makeFrame(1000, { right: makeHandOutput('Right', 'TRACKED', handAt({ x: 0.5, y: 0.5 })) }), NONE);
    const c0 = s.getCursors().Right;
    s.setPosition(0.4, 1.3, -0.7);
    const c1 = s.getCursors().Right;
    expect(c1.screen).toEqual(c0.screen);
    const d = [0.4 - B.home[0], 1.3 - B.home[1], -0.7 - B.home[2]];
    for (let k = 0; k < 3; k++) {
      close(c1.ray.direction[k], c0.ray.direction[k], 1e-9);
      close(c1.ray.origin[k] - c0.ray.origin[k], d[k], 1e-9);
    }
  });
  it('moved and turned: the ray turns with the look and starts next to the moved eye', () => {
    const s = world();
    s.updateHands(makeFrame(1000, { right: makeHandOutput('Right', 'TRACKED', handAt({ x: 0.5, y: 0.5 })) }), NONE);
    s.setPosition(1, 1.6, 1);
    s.setLook(Math.PI / 2, BASE_PITCH);
    const c = s.getCursors().Right;
    expect(new THREE.Vector3(...c.ray.origin).distanceTo(new THREE.Vector3(1, 1.6, 1))).toBeLessThan(1.2);
    expect(c.ray.direction[0]).toBeLessThan(-0.5);
  });
  it('obstacles: one box per free target; the eye is kept outside them', () => {
    const s = world();
    const obs = s.getObstacles();
    expect(obs.length).toBe(s.getTargets().length);
    const t = s.getTargets()[0].world;
    const p = clampPosition([t[0], t[1], t[2]], obs, { ...B, radius: 10 });
    const o = /** @type {any} */ (obs[0]);
    expect([0, 1, 2].every((k) => p[k] > o.min[k] - B.pad + 1e-9 && p[k] < o.max[k] + B.pad - 1e-9)).toBe(false);
  });
  it('after moving, new spots and a level open in front of where the eye is now', () => {
    const s = world();
    s.setPosition(1.5, 1.6, -1);
    s.relayout();
    for (const t of s.getTargets()) {
      expect(t.inFront).toBe(true);
      expect(t.world[2]).toBeLessThan(-1);
    }
    const root = new THREE.Group();
    s.setLevel(/** @type {any} */ ({ root, pick: () => null, update: () => {}, setPortrait: () => {}, tick: () => false, boneWorld: () => null, standWorld: () => [0, 0, 0] }));
    close(root.position.x, 1.5, 1e-9);
    close(root.position.z, -1 - LEVEL_DIST, 1e-9);
  });
});

describe('vio-source (browser glue, fake window)', async () => {
  const { createVioSource } = await import('../src/adapters/vio-source.js');
  function fakeWin({ permission } = {}) {
    const win = /** @type {any} */ (new EventTarget());
    win.screen = { orientation: { angle: 0 } };
    win.DeviceMotionEvent = function DeviceMotionEvent() {};
    if (permission) win.DeviceMotionEvent.requestPermission = async () => permission;
    return win;
  }
  const motion = (win, { timeStamp, ...props }) => {
    const e = Object.assign(new Event('devicemotion'), props);
    Object.defineProperty(e, 'timeStamp', { value: timeStamp });
    return win.dispatchEvent(e);
  };
  const make = (win, seen = []) =>
    createVioSource({ video: /** @type {any} */ ({ readyState: 0 }), getHands: () => [], getView: () => ({ yaw: 0, pitch: 0 }), onOffset: (o) => seen.push(o), win, doc: { hidden: false } });

  it('iOS: nothing is read until enableMotion() (called from the start button) is granted', async () => {
    const win = fakeWin({ permission: 'granted' });
    const vio = make(win);
    vio.start();
    motion(win, { timeStamp: 10, acceleration: { x: 0, y: 0, z: 0 } });
    expect(vio.get().imu).toBe(false);
    expect(await vio.enableMotion()).toBe(true);
    motion(win, { timeStamp: 30, acceleration: { x: 0, y: 0, z: 0 } });
    expect(vio.get().imu).toBe(true);
    vio.stop();
  });
  it('denied permission or a desktop that sends null motion: no IMU, the eye stays home', async () => {
    const denied = fakeWin({ permission: 'denied' });
    expect(await make(denied).enableMotion()).toBe(false);
    const win = fakeWin();
    const seen = [];
    const vio = make(win, seen);
    vio.start();
    for (let i = 1; i < 30; i++) motion(win, { timeStamp: i * 16, acceleration: { x: null, y: null, z: null }, accelerationIncludingGravity: null });
    expect(vio.get().imu).toBe(false);
    expect(seen.every((o) => o.every((v) => v === 0))).toBe(true);
    vio.stop();
  });
  it('motion is ignored while the camera is off', () => {
    const win = fakeWin();
    const vio = make(win);
    motion(win, { timeStamp: 16, acceleration: { x: 3, y: 0, z: 0 } });
    expect(vio.get().imu).toBe(false);
  });
});

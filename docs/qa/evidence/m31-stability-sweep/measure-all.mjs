// ขั้น 31: one stability sweep over every hand-driven surface, through the real pipeline:
//   synthetic hand + noise -> owner gate -> tracker (One Euro) -> command gestures -> VR scene -> vr-controller -> levels.
// Nothing is mocked but the camera. Run:  node docs/qa/evidence/m31-stability-sweep/measure-all.mjs [seeds]
// Prints one JSON line per seed and a summary (mean, min..max over seeds).
//
// Noise model (an assumption, not measured on a camera), the same for every surface:
//   every landmark: a shared hand shift (SIGMA_HAND) + its own (SIGMA_POINT), in frame units (0.003 = 0.3 % of the frame);
//   every DROP_EVERY-th frame: no detection (camera missed it);
//   every FLICKER_EVERY-th frame: the hand shape is misread for one frame (pinch <-> open, point -> open);
//   every LABEL_FLIP_EVERY-th frame: MediaPipe calls the right hand "Left".
// Latency is measured with the noise off (the intrinsic delay of the pipeline).

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { resolveConfig, computePalmCenter } from '../../../../src/core/contract/index.js';
import { createLandmarkFilter } from '../../../../src/core/filter/index.js';
import { checkPlausibility } from '../../../../src/core/validation/index.js';
import { createHandTracker } from '../../../../src/core/tracking/index.js';
import { createOwnerGate } from '../../../../src/core/owner/owner-gate.js';
import { createCommandGestures, COMMAND_TRACKING } from '../../../../src/ui/gesture-profile.js';
import { createVrScene, rayAnchorOf } from '../../../../src/adapters/vr-scene.js';
import { createVrController } from '../../../../src/ui/vr-controller.js';
import { createAnatomyStage } from '../../../../src/adapters/anatomy-stage.js';
import { createAnatomyLevel } from '../../../../src/ui/anatomy-level.js';
import { run as runPlug } from '../m30-plug-stability/measure-plug.mjs';
import { makeHand, blendHands, createRng } from '../../../../tests/fixtures/synthetic-hand.js';

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const MODEL_DIR = join(APP, 'public/models/anatomy');
const META = JSON.parse(readFileSync(join(MODEL_DIR, 'skeleton.json'), 'utf8'));
const GLB = (() => {
  const b = readFileSync(join(MODEL_DIR, 'skeleton.glb'));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
})();

const W = 1280;
const H = 720;
const FRAME_MS = 1000 / 30;
const NOISE = {
  hand: Number(process.env.SIGMA_HAND ?? 0.003),
  point: Number(process.env.SIGMA_POINT ?? 0.002),
  drop: Number(process.env.DROP_EVERY ?? 12),
  flicker: Number(process.env.FLICKER_EVERY ?? 40),
  label: Number(process.env.LABEL_FLIP_EVERY ?? 50),
};
const QUIET = { hand: 0, point: 0, drop: 0, flicker: 0, label: 0 };
const VIEW = { frameWidth: W, frameHeight: H, viewWidth: W, viewHeight: H, fit: /** @type {const} */ ('cover'), previewMirrored: false };
const FLICK = /** @type {Record<string, string>} */ ({ pinch: 'open', open: 'pinch', point: 'open', fist: 'open' });

const mean = (/** @type {number[]} */ a) => a.reduce((s, v) => s + v, 0) / Math.max(1, a.length);
const std = (/** @type {number[]} */ a) => {
  const m = mean(a);
  return Math.sqrt(mean(a.map((v) => (v - m) ** 2)));
};
/** 2D spread (px) of screen points. @param {number[][]} pts */
const spread = (pts) => (pts.length < 2 ? 0 : +Math.hypot(std(pts.map((p) => p[0])), std(pts.map((p) => p[1]))).toFixed(2));
const perMin = (/** @type {number} */ n, /** @type {number} */ frames) => +((n / (frames * FRAME_MS)) * 60000).toFixed(1);

async function parseModel() {
  const gltf = await new Promise((res, rej) => new GLTFLoader().parse(GLB.slice(0), '', res, rej));
  return /** @type {any} */ (gltf).scene;
}

/**
 * The whole pipeline with one or two synthetic hands.
 * @param {{seed: number, noise?: typeof NOISE, startOpen?: boolean, anatomy?: boolean}} o
 */
async function rig({ seed, noise = NOISE, startOpen = false, anatomy = false }) {
  let t = 1000;
  const now = () => t;
  const rng = createRng(seed);
  // FILTER_MIN_CUTOFF / FILTER_BETA: compare other One Euro settings without editing the app
  const filter = {
    ...(process.env.FILTER_MIN_CUTOFF ? { minCutoff: Number(process.env.FILTER_MIN_CUTOFF) } : {}),
    ...(process.env.FILTER_BETA ? { beta: Number(process.env.FILTER_BETA) } : {}),
  };
  const cfg = resolveConfig({ filter, tracking: { ...COMMAND_TRACKING } });
  const tracker = createHandTracker(cfg, { createLandmarkFilter, checkPlausibility });
  const gate = createOwnerGate();
  const gesture = createCommandGestures();
  const scene = createVrScene({ now, setTimer: () => 0 });
  scene.setViewport(VIEW);
  /** @type {any} */
  let level = null;
  if (anatomy) {
    const stage = createAnatomyStage(await parseModel(), { document: null, meta: META, now });
    level = createAnatomyLevel({ scene, load: async () => /** @type {any} */ (stage), seed: 1 });
  }
  const sound = { on: true, isOn: () => sound.on, setOn: (/** @type {boolean} */ v) => (sound.on = v) };
  const vr = createVrController({ scene: /** @type {any} */ (scene), sound, startOpen, ...(level ? { levels: [{ id: 'anatomy', label: 'a', level }] } : {}), now });
  if (level) await level.enter();

  let frameId = 0;
  /** @type {string[]} */
  const cues = [];
  /** @type {string[]} */
  const events = [];
  const stats = { frames: 0, swaps: 0, ownerDrops: 0, trackChanges: 0 };
  let lastTrack = /** @type {number | null} */ (null);

  /** Landmarks of a hand of `pose` whose ray anchor is at screen point `at`. */
  function hand(/** @type {string} */ pose, /** @type {number[]} */ at, /** @type {'Left'|'Right'} */ side) {
    const mk = (/** @type {string} */ p) => makeHand(p, { hand: side, size: 0.16, cx: 0.5, cy: 0.55 });
    // 'a>b@t': part way (t) from pose a to pose b, for a hand that opens over a few frames
    const m = /^(\w+)>(\w+)@([\d.]+)$/.exec(pose);
    const lm = m ? blendHands(mk(m[1]), mk(m[2]), Number(m[3])) : mk(pose);
    const a = rayAnchorOf(lm);
    const f = /** @type {{x: number, y: number}} */ (scene.screenToFrame(at[0], at[1]));
    const sx = rng.gauss() * noise.hand;
    const sy = rng.gauss() * noise.hand;
    return lm.map((p) => ({ x: p.x + f.x - a.x + sx + rng.gauss() * noise.point, y: p.y + f.y - a.y + sy + rng.gauss() * noise.point, z: p.z }));
  }

  /**
   * One camera frame.
   * @param {string} pose  right hand @param {number[]} at  right hand ray anchor, screen px
   * @param {{lost?: boolean, left?: {pose: string, at: number[]} | null}} [o]
   */
  function step(pose, at, { lost = false, left = null } = {}) {
    t += FRAME_MS;
    frameId += 1;
    stats.frames += 1;
    const tick = { frameId, timestampMs: t, frameWidth: W, frameHeight: H };
    const flick = noise.flicker > 0 && frameId % noise.flicker === 0;
    const dropped = lost || (noise.drop > 0 && frameId % noise.drop === 0);
    const flip = noise.label > 0 && frameId % noise.label === 0;
    const dets = [];
    const det = (/** @type {any[]} */ lm, /** @type {string} */ label, /** @type {number} */ i) => ({ sourceIndex: i, landmarks: lm, worldLandmarks: null, handedness: label, handednessScore: 0.95, wrist: lm[0], palmCenter: computePalmCenter(lm) });
    if (!dropped) {
      dets.push(det(hand(flick ? (FLICK[pose] ?? pose) : pose, at, 'Right'), flip ? 'Left' : 'Right', 0));
      if (left) dets.push(det(hand(left.pose, left.at, 'Left'), 'Left', 1));
    }
    const kept = gate.filter(dets, tick);
    if (kept.length < dets.length) stats.ownerDrops += dets.length - kept.length;
    const tr = tracker.update(kept, tick);
    if (!left && tr.left.isObserved && tr.left.landmarks) stats.swaps += 1; // the one right hand shows up as Left
    if (tr.right.trackId !== null && lastTrack !== null && tr.right.trackId !== lastTrack) stats.trackChanges += 1;
    if (tr.right.trackId !== null) lastTrack = tr.right.trackId;
    const frame = { ...tick, left: tr.left, right: tr.right, metrics: null };
    const ev = gesture.update(frame);
    for (const e of ev) events.push(`${e.hand}:${e.name}:${e.phase}`);
    // as src/main.js runGestures does (getSeenFrame exists from ขั้น 31 on; the older code drew the raw frame)
    scene.updateHands(/** @type {any} */ (gesture.getSeenFrame?.() ?? frame), gesture.getActive(), gesture.getPointing());
    for (const c of vr.handle(frame, ev, { confirmDelayMs: gesture.getMetrics().lastConfirmDelayMs ?? 0 })) cues.push(c.kind);
    vr.watchAim(t);
    scene.getLevel?.()?.tick?.(null);
    return { tr, cur: scene.getCursors().Right };
  }
  return { scene, vr, level, step, cues, events, stats, now };
}

const CENTER = [W * 0.5, H * 0.5];

/** The hand outline and the ray anchor of an open hand held still. */
async function sIdle(seed) {
  const r = await rig({ seed });
  for (let i = 0; i < 15; i++) r.step('open', CENTER);
  const tip = [];
  const palm = [];
  const c0 = r.cues.length;
  for (let i = 0; i < 150; i++) {
    const { cur } = r.step('open', CENTER);
    if (cur.tipAt) tip.push(cur.tipAt);
    if (cur.screen) palm.push(cur.screen);
  }
  const falseActs = r.cues.slice(c0).filter((k) => k === 'shoot' || k === 'miss' || k === 'grab').length;
  return { outlineTipPx: spread(tip), outlineAnchorPx: spread(palm), falseActionsPerMin: perMin(falseActs, 150), swapFrames: r.stats.swaps, trackChanges: r.stats.trackChanges, ownerDrops: r.stats.ownerDrops };
}

/** Aim an open hand at a box: hover flicker and the hit point (target dot). */
async function sAim(seed) {
  const r = await rig({ seed });
  for (let i = 0; i < 10; i++) r.step('open', CENTER);
  const tg = r.scene.getTargets().find((x) => x.inFront);
  const at = r.scene.aimScreen(/** @type {any} */ (tg.world), 'Right');
  for (let i = 0; i < 20; i++) r.step('open', at);
  let changes = 0;
  let on = 0;
  let last = /** @type {string | null} */ (null);
  const hit = [];
  for (let i = 0; i < 150; i++) {
    const { cur } = r.step('open', at);
    const id = cur.hover ? `${cur.hover.kind}:${cur.hover.id}` : null;
    if (id !== last && i > 0) changes += 1;
    last = id;
    if (id === `target:${tg.id}`) on += 1;
    if (cur.hitPoint) hit.push(r.scene.worldToScreen(cur.hitPoint));
  }
  return { hoverChangesPerSec: +((changes / (150 * FRAME_MS)) * 1000).toFixed(2), hoverOnTargetPct: Math.round((on / 150) * 100), dotPx: spread(hit) };
}

/** Pinch-hold a box and keep the hand still: drops and how much the carried box shakes. */
async function sCarry(seed, { gapEvery = 0, gapLen = 0 } = {}) {
  const r = await rig({ seed });
  for (let i = 0; i < 10; i++) r.step('open', CENTER);
  const tg = r.scene.getTargets().find((x) => x.inFront);
  const at = r.scene.aimScreen(/** @type {any} */ (tg.world), 'Right');
  for (let i = 0; i < 15; i++) r.step('open', at);
  for (let i = 0; i < 20; i++) r.step('pinch', at);
  const grabbed = r.vr.getState().held.Right !== null;
  const c0 = r.cues.length;
  const box = [];
  const n = 150;
  for (let i = 0; i < n; i++) {
    const lost = gapEvery > 0 && i % gapEvery >= gapEvery - gapLen;
    r.step('pinch', at, { lost });
    const b = r.scene.getTargets().find((x) => x.heldBy === 'Right');
    if (b && !lost) box.push(b.screen);
  }
  const drops = r.cues.slice(c0).filter((k) => k === 'release' || k === 'drop').length;
  return { grabbed, dropsPerMin: perMin(drops, n), boxPx: spread(box) };
}

/** Ten clicks at boxes (ขั้น 33: point at one and hold 1.2 s): shots that land, and clicks that do nothing. */
async function sTap(seed) {
  const r = await rig({ seed });
  for (let i = 0; i < 10; i++) r.step('open', CENTER);
  let shots = 0;
  for (let k = 0; k < 10; k++) {
    const tg = r.scene.getTargets().find((x) => x.inFront && !x.hitActive);
    const at = r.scene.aimScreen(/** @type {any} */ (tg.world), 'Right');
    for (let i = 0; i < 15; i++) r.step('open', at);
    const c0 = r.cues.length;
    for (let i = 0; i < 36; i++) r.step('point', at);
    for (let i = 0; i < 10; i++) r.step('open', at);
    if (r.cues.slice(c0).includes('shoot')) shots += 1;
  }
  return { tapsLanded: shots, tapsMissed: 10 - shots };
}

/** Five visits of the index finger to a menu button: each should press once. */
async function sPoke(seed) {
  const r = await rig({ seed, startOpen: true });
  for (let i = 0; i < 10; i++) r.step('point', CENTER);
  // where the fingertip is relative to the ray anchor (no noise needed: averaged)
  const off = [];
  for (let i = 0; i < 10; i++) {
    const { cur } = r.step('point', CENTER);
    if (cur.tipAt && cur.screen) off.push([cur.tipAt[0] - cur.screen[0], cur.tipAt[1] - cur.screen[1]]);
  }
  const dx = mean(off.map((o) => o[0]));
  const dy = mean(off.map((o) => o[1]));
  const btn = r.scene.getMenu().items.find((m) => m.id === 'sound');
  const on = [btn.screen[0] - dx, btn.screen[1] - dy];
  const away = [on[0], on[1] - H * 0.3];
  const p0 = r.vr.getStats().pokes;
  for (let v = 0; v < 5; v++) {
    for (let i = 0; i < 20; i++) r.step('point', away);
    for (let i = 0; i < 30; i++) r.step('point', on);
  }
  for (let i = 0; i < 20; i++) r.step('point', away);
  const presses = r.vr.getStats().pokes - p0;
  return { pokePresses: presses, pokeFalse: Math.max(0, presses - 5), pokeMissed: Math.max(0, 5 - presses) };
}

/** Carry the menu bar by its handle: drops and how much the bar shakes. */
async function sMenuCarry(seed) {
  const r = await rig({ seed, startOpen: true });
  for (let i = 0; i < 10; i++) r.step('open', CENTER);
  const hd = r.scene.getMenu().handle;
  const at = r.scene.aimScreen(/** @type {any} */ (hd.world), 'Right');
  for (let i = 0; i < 15; i++) r.step('open', at);
  for (let i = 0; i < 20; i++) r.step('pinch', at);
  const grabbed = r.vr.getState().menuMovedBy === 'Right';
  const c0 = r.cues.length;
  const bar = [];
  let lostIt = 0;
  for (let i = 0; i < 150; i++) {
    r.step('pinch', at);
    const st = r.vr.getState();
    if (st.menuMovedBy === 'Right') bar.push(r.scene.getMenu().bar.screen);
    else lostIt += 1;
  }
  const drops = r.cues.slice(c0).filter((k) => k === 'release' || k === 'drop').length;
  return { grabbed, menuDropsPerMin: perMin(drops, 150), menuFramesNotHeld: lostIt, barPx: spread(bar) };
}

/** Anatomy: hold the skeleton with one hand, then zoom with two; drops and how much a bone shakes on screen. */
async function sAnatomy(seed) {
  const r = await rig({ seed, anatomy: true });
  const bone = 'skull' in {} ? 'skull' : META.bones.find((/** @type {any} */ b) => b.group === 'spine')?.id ?? META.bones[0].id;
  const boneAt = () => r.scene.worldToScreen(/** @type {any} */ (r.scene.levelWorld('bone', bone)));
  for (let i = 0; i < 10; i++) r.step('open', CENTER);
  const at = r.scene.aimScreen(/** @type {any} */ (r.scene.levelWorld('bone', bone)), 'Right');
  for (let i = 0; i < 15; i++) r.step('open', at);
  for (let i = 0; i < 20; i++) r.step('pinch', at);
  const kind = r.level.getState().holding.Right;
  const one = [];
  let dropsOne = 0;
  for (let i = 0; i < 120; i++) {
    r.step('pinch', at);
    if (r.level.getState().holding.Right === null) dropsOne += 1;
    else one.push(boneAt());
  }
  // two hands: the left hand joins on the other side
  const leftAt = [at[0] - W * 0.2, at[1]];
  const left = { pose: 'open', at: leftAt };
  for (let i = 0; i < 10; i++) r.step('pinch', at, { left });
  for (let i = 0; i < 20; i++) r.step('pinch', at, { left: { pose: 'pinch', at: leftAt } });
  const kind2 = r.level.getState().holding;
  const two = [];
  let dropsTwo = 0;
  for (let i = 0; i < 120; i++) {
    r.step('pinch', at, { left: { pose: 'pinch', at: leftAt } });
    const h = r.level.getState().holding;
    if (h.Right === null || h.Left === null) dropsTwo += 1;
    else two.push(boneAt());
  }
  return { anatomyHold: kind, anatomyOneHandPx: spread(one), anatomyOneHandFramesDropped: dropsOne, anatomyTwoHand: `${kind2.Left}/${kind2.Right}`, anatomyTwoHandPx: spread(two), anatomyTwoHandFramesDropped: dropsTwo };
}

/** Intrinsic delay with the noise off: a jump of the hand, a pinch closing, a pinch opening. */
async function sLatency() {
  const r = await rig({ seed: 1, noise: QUIET });
  const A = [W * 0.4, H * 0.5];
  const B = [W * 0.5, H * 0.5];
  for (let i = 0; i < 30; i++) r.step('open', A);
  const a = r.step('open', A).cur.tipAt;
  let moveMs = null;
  for (let i = 1; i <= 30; i++) {
    const { cur } = r.step('open', B);
    if (moveMs === null && cur.tipAt && cur.tipAt[0] - a[0] >= 0.9 * (W * 0.1)) moveMs = Math.round(i * FRAME_MS);
  }
  for (let i = 0; i < 20; i++) r.step('open', B);
  let e0 = r.events.length;
  let pinchMs = null;
  for (let i = 1; i <= 20 && pinchMs === null; i++) {
    r.step('pinch', B);
    if (r.events.slice(e0).includes('Right:pinch:start')) pinchMs = Math.round(i * FRAME_MS);
  }
  for (let i = 0; i < 20; i++) r.step('pinch', B);
  e0 = r.events.length;
  let releaseMs = null;
  for (let i = 1; i <= 20 && releaseMs === null; i++) {
    r.step('open', B);
    if (r.events.slice(e0).includes('Right:pinch:end')) releaseMs = Math.round(i * FRAME_MS);
  }
  // a real opening takes a few frames: pinch -> open over 3 frames (0.1 s)
  for (let i = 0; i < 20; i++) r.step('pinch', B);
  e0 = r.events.length;
  let gradualMs = null;
  for (let i = 1; i <= 20 && gradualMs === null; i++) {
    r.step(i <= 3 ? `pinch>open@${(i / 3).toFixed(3)}` : 'open', B);
    if (r.events.slice(e0).includes('Right:pinch:end')) gradualMs = Math.round(i * FRAME_MS);
  }
  return { moveLagMs90: moveMs, pinchStartMs: pinchMs, pinchEndMs: releaseMs, pinchEndOver3FramesMs: gradualMs };
}

export async function measureAll(seed) {
  const plug = await runPlug(seed);
  return {
    seed,
    ...(await sIdle(seed)),
    ...(await sAim(seed)),
    ...(await sCarry(seed)),
    ...Object.fromEntries(Object.entries(await sCarry(seed, { gapEvery: 60, gapLen: 4 })).map(([k, v]) => [`gap133ms_${k}`, v])),
    ...(await sTap(seed)),
    ...(await sPoke(seed)),
    ...(await sMenuCarry(seed)),
    ...(await sAnatomy(seed)),
    plugPx: plug.plugJitterPx,
    plugDropsPerMin: plug.falseDropsPerMin,
    plugWrongTries: plug.wrongTries,
    plugTimeMs: plug.timeToPlugMs,
  };
}
// for tests/frontend-stability-sweep.test.js
export { sLatency, sIdle, sAim, sCarry, sTap, sPoke, sMenuCarry, sAnatomy };

const main = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop() ?? '');
if (main) {
  const seeds = Number(process.argv[2] ?? 5);
  const rows = [];
  for (let s = 1; s <= seeds; s++) {
    const r = await measureAll(s);
    rows.push(r);
    console.log(JSON.stringify(r));
  }
  const summary = {};
  for (const k of Object.keys(rows[0])) {
    if (k === 'seed') continue;
    const v = rows.map((r) => r[k]).filter((x) => typeof x === 'number');
    summary[k] = v.length ? `${+mean(v).toFixed(2)} (${Math.min(...v)}..${Math.max(...v)})` : rows.map((r) => r[k]).join(',');
  }
  console.log(JSON.stringify({ noise: NOISE, seeds, latency: await sLatency(), summary }, null, 1));
}

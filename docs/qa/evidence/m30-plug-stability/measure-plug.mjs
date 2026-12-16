// ขั้น 30: how steady is the LAN plug in a real hand? A repeatable measurement over the real pipeline:
//   synthetic hand + noise + missed frames -> owner gate -> tracker (One Euro filter) -> command gesture engine
//   -> VR scene (hands, pinch point) -> vr-controller -> network level -> network stage (the plug).
// Nothing is mocked but the camera. Run:  node docs/qa/evidence/m30-plug-stability/measure-plug.mjs [runs]
// Prints one JSON line per seed and a summary (mean and min..max over seeds).
//
// Scenario per seed (30 fps):
//   1. open hand 0.5 s, then pinch and hold, hand still above the switch for 4 s     -> plug jitter, false drops
//   2. move to the asked port (Port 1) in 0.8 s and stay                                -> time to plug in, wrong tries
// Noise model (assumption, not measured on a camera): every landmark gets a shared hand shift of SIGMA_HAND plus its own
// SIGMA_POINT, in frame units (0.003 = 0.3 % of the frame). Every DROP_EVERY-th frame has no detection. Every
// FLICKER_EVERY-th frame the hand reads as open for one frame (a pinch misread).

import * as THREE from 'three';
import { resolveConfig, computePalmCenter } from '../../../../src/core/contract/index.js';
import { createLandmarkFilter } from '../../../../src/core/filter/index.js';
import { checkPlausibility } from '../../../../src/core/validation/index.js';
import { createHandTracker } from '../../../../src/core/tracking/index.js';
import { createOwnerGate } from '../../../../src/core/owner/owner-gate.js';
import { createCommandGestures, COMMAND_TRACKING } from '../../../../src/ui/gesture-profile.js';
import { createVrScene, rayAnchorOf } from '../../../../src/adapters/vr-scene.js';
import { createVrController } from '../../../../src/ui/vr-controller.js';
import { createNetworkLevel } from '../../../../src/ui/network-level.js';
import { createNetworkStage, portXY, NET } from '../../../../src/adapters/network-stage.js';
import { TASKS } from '../../../../src/ui/network-game.js';
import { makeHand, createRng } from '../../../../tests/fixtures/synthetic-hand.js';

const W = 1280;
const H = 720;
const FRAME_MS = 1000 / 30;
const SIGMA_HAND = Number(process.env.SIGMA_HAND ?? 0.003);
const SIGMA_POINT = Number(process.env.SIGMA_POINT ?? 0.002);
const DROP_EVERY = Number(process.env.DROP_EVERY ?? 12);
const FLICKER_EVERY = Number(process.env.FLICKER_EVERY ?? 40);
const VIEW = { frameWidth: W, frameHeight: H, viewWidth: W, viewHeight: H, fit: /** @type {const} */ ('cover'), previewMirrored: false };

const tipMid = (/** @type {{x: number, y: number}[]} */ lm) => ({ x: (lm[4].x + lm[8].x) / 2, y: (lm[4].y + lm[8].y) / 2 });
const std = (/** @type {number[]} */ a) => {
  const m = a.reduce((s, v) => s + v, 0) / a.length;
  return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length);
};
const std2 = (/** @type {number[][]} */ pts) => Math.hypot(std(pts.map((p) => p[0])), std(pts.map((p) => p[1])));

/** One run of the scenario. Exported for tests/frontend-plug-stability.test.js. @param {number} seed */
export async function run(seed) {
  let t = 1000;
  const now = () => t;
  const rng = createRng(seed);
  // FILTER_MIN_CUTOFF / FILTER_BETA: try other One Euro settings without editing the app (prototype comparison)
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
  const stage = createNetworkStage({ document: null, now });
  const level = createNetworkLevel({ scene, load: async () => /** @type {any} */ (stage), now });
  const vr = createVrController({ scene: /** @type {any} */ (scene), levels: [{ id: 'network', label: 'net', level }], now });
  await level.enter();

  // where the fingertips must be on screen (frame units) for the plug to sit at a root-local point on the switch face
  const root = stage.root;
  const screenOf = (/** @type {number} */ x, /** @type {number} */ y) => {
    root.updateMatrixWorld(true);
    const w = root.localToWorld(new THREE.Vector3(x, y, NET.sw.front + 0.035)).toArray();
    const [px, py] = scene.worldToScreen(w);
    return { x: px / W, y: py / H };
  };
  const ref = makeHand('pinch', { hand: 'Right', size: 0.16, cx: 0.5, cy: 0.55 });
  const tipFromAnchor = { x: tipMid(ref).x - rayAnchorOf(ref).x, y: tipMid(ref).y - rayAnchorOf(ref).y };
  /** Hand of `pose` whose pinch fingertips are at frame point `at`, with noise. */
  function hand(pose, at) {
    const lm = makeHand(pose, { hand: 'Right', size: 0.16, cx: 0.5, cy: 0.55 });
    const a = rayAnchorOf(lm);
    const sx = rng.gauss() * SIGMA_HAND;
    const sy = rng.gauss() * SIGMA_HAND;
    return lm.map((p) => ({
      x: p.x + at.x - tipFromAnchor.x - a.x + sx + rng.gauss() * SIGMA_POINT,
      y: p.y + at.y - tipFromAnchor.y - a.y + sy + rng.gauss() * SIGMA_POINT,
      z: p.z,
    }));
  }

  let frameId = 0;
  const log = { grabs: 0, drops: 0, plugged: /** @type {number | null} */ (null), wrong: 0 };
  /** per frame while held: raw tip-mid (px), filtered tip-mid (px), plug (root-local metres) */
  const samples = { raw: /** @type {number[][]} */ ([]), filtered: /** @type {number[][]} */ ([]), plug: /** @type {number[][]} */ ([]) };
  let holding = false;

  /** One camera frame. @param {string} pose @param {{x: number, y: number}} at @param {boolean} record */
  function step(pose, at, record) {
    t += FRAME_MS;
    frameId += 1;
    const tick = { frameId, timestampMs: t, frameWidth: W, frameHeight: H };
    const flick = pose === 'pinch' && FLICKER_EVERY > 0 && frameId % FLICKER_EVERY === 0;
    const lm = hand(flick ? 'open' : pose, at);
    const dropped = DROP_EVERY > 0 && frameId % DROP_EVERY === 0;
    const dets = dropped ? [] : [{ sourceIndex: 0, landmarks: lm, worldLandmarks: null, handedness: 'Right', handednessScore: 0.95, wrist: lm[0], palmCenter: computePalmCenter(lm) }];
    const tr = tracker.update(gate.filter(dets, tick), tick);
    const frame = { ...tick, left: tr.left, right: tr.right, metrics: null };
    const events = gesture.update(frame);
    scene.updateHands(/** @type {any} */ (gesture.getSeenFrame?.() ?? frame), gesture.getActive(), gesture.getPointing()); // as src/main.js
    const cues = vr.handle(frame, events, { confirmDelayMs: gesture.getMetrics().lastConfirmDelayMs ?? 0 });
    vr.watchAim(t);
    stage.tick(/** @type {any} */ (null));
    for (const c of cues) {
      if (c.kind === 'grab') log.grabs += 1;
      if (c.kind === 'release' || c.kind === 'drop') log.drops += 1; // the fingers never open on purpose in this run
    }
    const st = level.getState();
    if (log.plugged === null && st.connected.includes(TASKS[0].port)) log.plugged = t;
    log.wrong = st.mistakes;
    holding = st.holder !== null;
    if (record && holding && !dropped && tr.right.landmarks) {
      const r = tipMid(lm);
      const f = tipMid(tr.right.landmarks);
      samples.raw.push([r.x * W, r.y * H]);
      samples.filtered.push([f.x * W, f.y * H]);
      samples.plug.push(/** @type {number[]} */ (stage.getHandling().plug));
    }
  }

  const above = screenOf(portXY(4).x, NET.sw.y + 0.25); // over the switch, away from every port
  for (let i = 0; i < 15; i++) step('open', above, false);
  for (let i = 0; i < 30; i++) step('pinch', above, false); // close, become a hold, plug flies to the fingers
  const holdStart = t;
  for (let i = 0; i < 120; i++) step('pinch', above, i >= 15); // 4 s still
  const holdMs = t - holdStart;
  const dropsWhileStill = log.drops;
  // approach the asked port and stay
  const port = portXY(TASKS[0].port);
  const goal = screenOf(port.x, port.y);
  const moveStart = t;
  for (let i = 1; i <= 24; i++) step('pinch', { x: above.x + ((goal.x - above.x) * i) / 24, y: above.y + ((goal.y - above.y) * i) / 24 }, false);
  for (let i = 0; i < 90 && log.plugged === null; i++) step('pinch', goal, false);

  const mm = samples.plug.map((p) => [p[0] * 1000, p[1] * 1000]);
  return {
    seed,
    inputJitterPx: +std2(samples.raw).toFixed(2), // what the camera gives (the noise floor of this run)
    filteredJitterPx: +std2(samples.filtered).toFixed(2), // after the tracker's One Euro filter
    plugJitterMm: +std2(mm).toFixed(2), // the plug on the switch face (what the player sees)
    plugJitterPx: +(std2(mm) / 1000 / (2 * 1.0 * Math.tan(Math.PI / 6)) * H).toFixed(2), // same, on screen at ~1 m
    grabs: log.grabs,
    falseDropsPerMin: +((dropsWhileStill / holdMs) * 60000).toFixed(1),
    timeToPlugMs: log.plugged === null ? null : Math.round(log.plugged - moveStart),
    wrongTries: log.wrong,
  };
}

const main = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop() ?? '');
const runs = main ? Number(process.argv[2] ?? 8) : 0;
const rows = [];
for (let s = 1; s <= runs; s++) {
  const r = await run(s);
  rows.push(r);
  console.log(JSON.stringify(r));
}
const keys = ['inputJitterPx', 'filteredJitterPx', 'plugJitterMm', 'plugJitterPx', 'falseDropsPerMin', 'timeToPlugMs', 'wrongTries'];
const summary = Object.fromEntries(
  keys.map((k) => {
    const v = rows.map((r) => r[k]).filter((x) => x !== null);
    return [k, { mean: +(v.reduce((a, b) => a + b, 0) / Math.max(1, v.length)).toFixed(2), min: Math.min(...v), max: Math.max(...v), n: v.length }];
  }),
);
if (main) console.log(JSON.stringify({ noise: { SIGMA_HAND, SIGMA_POINT, DROP_EVERY, FLICKER_EVERY }, runs, summary }, null, 1));

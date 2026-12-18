// Phone test 2026-12-18: a relaxed hand read as a pinch, pointing forward not read, the model flipping as the hand turns.
// Cause in each: a 2D (image) measure that shrinks when the hand tilts. MediaPipe's world landmarks (3D, metres)
// do not; these tests give the synthetic hands their true 3D points as world landmarks.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createCommandGestures } from '../src/ui/gesture-profile.js';
import { handFrame } from '../src/adapters/pose-hand.js';
import { createVrScene } from '../src/adapters/vr-scene.js';
import { blendHands, makeFrame, makeHand, makeHandOutput } from './fixtures/synthetic-hand.js';

const o = { size: 0.16 };
/** True 3D points of a synthetic hand, in metres around its middle, as MediaPipe gives worldLandmarks. */
const worldOf = (/** @type {any[]} */ lm) => lm.map((p) => ({ x: ((p.x - lm[9].x) * 16) / 9 * 0.6, y: (p.y - lm[9].y) * 0.6, z: (p.z - lm[9].z) * 0.6 }));
const handOf = (/** @type {any[]} */ lm, t = 0, world = true) => ({ ...makeHandOutput('Right', 'TRACKED', lm, { trackId: 1, timestampMs: t }), worldLandmarks: world ? worldOf(lm) : null });
/** Pose and pointing after 8 frames of one hand shape. */
function read(/** @type {any[]} */ lm, world = true) {
  const g = createCommandGestures();
  for (let i = 0; i < 8; i++) {
    const t = 1000 + i * 33;
    g.update(makeFrame(t, { right: handOf(lm, t, world) }));
  }
  return { pose: g.getActive().Right?.name ?? null, pointing: g.getPointing().Right };
}
const relaxed = (/** @type {number} */ k, /** @type {number} */ yaw) => blendHands(makeHand('open', { ...o, yawDeg: yaw, pitchDeg: 40 }), makeHand('fist', { ...o, yawDeg: yaw, pitchDeg: 40 }), k);

describe('phone test 2026-12-18', () => {
  // On the image the thumb and index tips of these hands are 0.12-0.29 palm widths apart (pinchEnter 0.32); in 3D 0.58-0.75.
  it('a relaxed hand tilted toward the camera is not a pinch', () => {
    for (const [k, yaw] of [[0.4, 30], [0.4, 60], [0.5, 0], [0.5, 30]]) expect(read(relaxed(k, yaw)).pose, `curl ${k} yaw ${yaw}`).not.toBe('pinch');
    expect(read(relaxed(0.4, 30), false).pose, 'without world landmarks: the image alone, as before').toBe('pinch');
  });

  it('a real pinch is still a pinch, tilted or not', () => {
    for (const pose of ['pinch', 'pinch_curled']) for (const pitch of [0, 40, 60]) expect(read(makeHand(pose, { ...o, pitchDeg: pitch, yawDeg: 30 })).pose, `${pose} ${pitch}`).toBe('pinch');
  });

  // Pointing forward at a target = the index points away from the phone's camera: on the image the finger is short.
  it('an index finger pointing away from the camera points; a relaxed, open or pinching hand does not', () => {
    for (const pitch of [0, 55, 70]) for (const yaw of [0, 40]) expect(read(makeHand('point', { ...o, pitchDeg: pitch, yawDeg: yaw })).pointing, `pitch ${pitch} yaw ${yaw}`).toBe(true);
    for (const lm of [relaxed(0.3, 30), makeHand('open', { ...o, pitchDeg: 60 }), makeHand('pinch_curled', { ...o, pitchDeg: 60 }), makeHand('fist', { ...o, pitchDeg: 60 })]) expect(read(lm).pointing).toBe(false);
  });

  // The model turns with the index-pinky knuckles and the depth of the points. MediaPipe's image depth is weak: with
  // none, a palm seen edge-on has no width and the model turned half round for a 5 deg turn of the hand.
  it('handFrame: with no depth at all, an edge-on palm flips the model (why the scene must use world depth)', () => {
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const prev = new THREE.Quaternion();
    const p = new THREE.Vector3();
    const s = new THREE.Vector3();
    let worst = 0;
    for (let yaw = 0; yaw <= 180; yaw += 5) {
      const v = makeHand('open', { ...o, yawDeg: yaw }).map((a) => new THREE.Vector3((a.x * 16) / 9, -a.y, 0));
      handFrame(v[0], v[5], v[9], v[17], 'Right', m);
      m.decompose(p, q, s);
      if (yaw > 0) worst = Math.max(worst, THREE.MathUtils.radToDeg(prev.angleTo(q)));
      prev.copy(q);
    }
    expect(worst).toBeGreaterThan(90);
  });

  it('scene: the drawn hand takes its depth from the world landmarks, so turning it edge-on turns the model smoothly', () => {
    const s = createVrScene({ now: () => 0, setTimer: () => 0 });
    s.setViewport({ frameWidth: 1280, frameHeight: 720, viewWidth: 1280, viewHeight: 720, fit: 'cover', previewMirrored: false });
    const prev = new THREE.Vector3();
    const x = new THREE.Vector3();
    let worst = 0;
    for (let yaw = 0; yaw <= 180; yaw += 5) {
      // image depth flattened, as MediaPipe's often is; the world landmarks keep the true depth
      const lm = makeHand('open', { ...o, yawDeg: yaw });
      const flat = lm.map((p) => ({ ...p, z: 0 }));
      s.updateHands(makeFrame(yaw * 33, { right: { ...handOf(flat, yaw * 33), worldLandmarks: worldOf(lm) } }), { Left: null, Right: null });
      const pts = /** @type {any} */ (s).handPoints('Right');
      x.subVectors(pts[5], pts[17]).normalize();
      if (yaw > 0) worst = Math.max(worst, THREE.MathUtils.radToDeg(prev.angleTo(x)));
      prev.copy(x);
    }
    expect(worst).toBeLessThan(20);
  });
});

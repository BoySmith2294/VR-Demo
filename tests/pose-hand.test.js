// The Blender hand (public/models/hand.glb, tools/hand-model/build_hand.py) as the app draws it: five poses, it sits on
// the real hand's wrist and knuckles for either side, and the fingers only blend between the known poses.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { checkHandModel, createPoseHand, HAND_POSES, poseFor } from '../src/adapters/pose-hand.js';

async function asset() {
  const buf = readFileSync(new URL('../public/models/hand.glb', import.meta.url));
  const gltf = await new GLTFLoader().parseAsync(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
  return checkHandModel(gltf);
}

/** Wrist and knuckles of a real-looking hand: the model's own, turned, moved and sized, mirrored for the left. */
function liveHand(/** @type {any} */ a, /** @type {'Left'|'Right'} */ side, /** @type {THREE.Matrix4} */ m) {
  a.scene.updateMatrixWorld(true);
  const pts = Array.from({ length: 21 }, () => new THREE.Vector3());
  for (const [i, n] of /** @type {[number, string][]} */ ([[0, 'wrist'], [5, 'index_1'], [9, 'middle_1'], [17, 'pinky_1']])) {
    const p = a.scene.getObjectByName(n).getWorldPosition(new THREE.Vector3());
    if (side === 'Left') p.x = -p.x;
    pts[i].copy(p.applyMatrix4(m));
  }
  return pts;
}

describe('hand model', () => {
  it('has the five poses and is small', async () => {
    const a = await asset();
    for (const p of HAND_POSES) expect(a.animations.map((c) => c.name)).toContain(p);
    expect(readFileSync(new URL('../public/models/hand.glb', import.meta.url)).length).toBeLessThan(300_000);
  });

  it('sits on the real wrist and knuckles, right and left, turned and sized', async () => {
    const a = await asset();
    const m = new THREE.Matrix4().compose(new THREE.Vector3(0.1, -0.05, -0.6), new THREE.Quaternion().setFromEuler(new THREE.Euler(0.4, -0.8, 0.3)), new THREE.Vector3(0.9, 0.9, 0.9));
    for (const side of /** @type {const} */ (['Right', 'Left'])) {
      const pts = liveHand(a, side, m);
      const h = createPoseHand(a, side);
      h.setPose(pts);
      for (const [i, n] of [[0, 'wrist'], [5, 'index_1'], [9, 'middle_1'], [17, 'pinky_1']]) expect(h.boneWorld(/** @type {string} */ (n)).distanceTo(pts[/** @type {number} */ (i)])).toBeLessThan(0.004);
    }
  });

  it('fingers go only to the pose asked for, in about 0.1 s; a fist curls the fingertips into the palm', async () => {
    const a = await asset();
    const h = createPoseHand(a, 'Right');
    h.setPose(liveHand(a, 'Right', new THREE.Matrix4()));
    const tipLen = () => h.boneWorld('middle_3').distanceTo(h.boneWorld('wrist'));
    let t = 1000;
    h.tick(t);
    const rest = tipLen();
    h.setGesture('fist');
    for (let i = 0; i < 7; i++) h.tick((t += 16)); // ~0.11 s
    expect(tipLen()).toBeLessThan(rest * 0.75);
    for (let i = 0; i < 5; i++) h.tick((t += 100));
    expect(h.tick((t += 100))).toBe(false); // settled: nothing left to animate
    h.setGesture(/** @type {any} */ ('wave'));
    expect(h.getGesture()).toBe('fist');
  });

  it('pose per hand: the hand\'s own gesture, else pointing, else rest', () => {
    expect(poseFor({ name: 'pinch' }, true)).toBe('pinch');
    expect(poseFor({ name: 'fist_hold' }, false)).toBe('fist');
    expect(poseFor({ name: 'fist', fistHold: true }, false)).toBe('fist');
    expect(poseFor({ name: 'open_palm' }, false)).toBe('open');
    expect(poseFor(null, true)).toBe('point');
    expect(poseFor(null, false)).toBe('rest');
  });
});

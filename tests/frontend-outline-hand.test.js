// ขั้น 11: the "outline hand" (user's reference picture: white contour, almost clear fill).
import { afterAll, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createVirtualHand, disposeSharedHandGeometry, LINE_WIDTH, HALO_WIDTH, HAND_STENCIL } from '../src/adapters/virtual-hand.js';
import { makeHand } from './fixtures/synthetic-hand.js';

afterAll(() => disposeSharedHandGeometry());

const hand = () => createVirtualHand({ base: 0x1c2333, tip: 0x2b3448, rim: 0xc9d6f0, line: 0xffffff, halo: 0x0b1020 });
const pts = () => makeHand('open', { hand: 'Right', size: 0.16, cx: 0.5, cy: 0.5 }).map((p) => new THREE.Vector3(p.x - 0.5, 0.5 - p.y, -0.5 + p.z));

describe('outline hand', () => {
  it('draws a white contour with a dark halo outside it, after the hand itself', () => {
    const h = hand();
    const meshes = /** @type {THREE.Mesh[]} */ (h.group.children);
    const contour = meshes.filter((m) => m.material.side === THREE.BackSide);
    expect(contour.length).toBe(4); // joints + segments, for the halo and for the line
    const pushes = contour.map((m) => m.material.uniforms.uPush.value);
    expect(new Set(pushes)).toEqual(new Set([LINE_WIDTH, HALO_WIDTH]));
    expect(HALO_WIDTH).toBeGreaterThan(LINE_WIDTH);
    const line = contour.find((m) => m.material.uniforms.uPush.value === LINE_WIDTH);
    expect(line.material.uniforms.uLine.value.getHex()).toBe(0xffffff);
    const fillOrder = Math.max(...meshes.filter((m) => m.material.side === THREE.DoubleSide).map((m) => m.renderOrder));
    for (const m of contour) expect(m.renderOrder).toBeGreaterThan(fillOrder);
    for (const m of contour) expect(m.material.depthWrite).toBe(false); // the hand's depth hides its inside
    h.dispose();
  });

  it('silhouette only: the hand masks its own pixels first, the contour draws only outside that mask', () => {
    const h = hand();
    const meshes = /** @type {THREE.Mesh[]} */ (h.group.children);
    const masks = meshes.filter((m) => m.material.colorWrite === false);
    expect(masks.length).toBe(3); // joints, segments, palm
    for (const m of masks) {
      expect(m.material.stencilWrite).toBe(true);
      expect(m.material.stencilFunc).toBe(THREE.AlwaysStencilFunc);
      expect(m.material.stencilZPass).toBe(THREE.ReplaceStencilOp);
      expect(m.material.stencilRef).toBe(HAND_STENCIL);
    }
    const contour = meshes.filter((m) => m.material.side === THREE.BackSide);
    for (const m of contour) {
      expect(m.material.stencilWrite).toBe(true);
      expect(m.material.stencilFunc).toBe(THREE.NotEqualStencilFunc); // never inside the hand
      expect(m.material.stencilRef).toBe(HAND_STENCIL);
      expect(m.material.stencilZPass).toBe(THREE.ReplaceStencilOp); // each pixel once
      expect(m.renderOrder).toBeGreaterThan(Math.max(...masks.map((k) => k.renderOrder)));
    }
    // the white line claims its ring before the wider dark halo
    const order = (w) => Math.max(...contour.filter((m) => m.material.uniforms.uPush.value === w).map((m) => m.renderOrder));
    expect(order(LINE_WIDTH)).toBeLessThan(Math.min(...contour.filter((m) => m.material.uniforms.uPush.value === HALO_WIDTH).map((m) => m.renderOrder)));
    h.dispose();
  });

  it('the fill is flat and almost clear: no bone or joint shapes inside, the contour is what you see', () => {
    const h = hand();
    const fill = /** @type {THREE.Mesh[]} */ (h.group.children).find((m) => m.material.side === THREE.DoubleSide && m.material.colorWrite);
    const src = fill.material.fragmentShader.replace(/\/\/.*$/gm, '').split('void main')[1]; // body only
    expect(src).toMatch(/0\.2 \+ 0\.5 \* vGlowGrad\.x/);
    expect(src).not.toMatch(/fres|vNormal|vGlowGrad\.y/); // nothing that varies across segments/joints
    h.dispose();
  });

  it('inner palm segments get no contour (no stray lines across the palm); all passes share one buffer', () => {
    const h = hand();
    h.setPose(pts(), 0);
    const inst = /** @type {THREE.InstancedMesh[]} */ (h.group.children.filter((m) => /** @type {any} */ (m).isInstancedMesh));
    const segs = inst.filter((m) => m.geometry.type === 'CylinderGeometry');
    const full = Math.max(...segs.map((m) => m.count));
    const outlined = segs.filter((m) => m.material.side === THREE.BackSide);
    for (const m of outlined) expect(m.count).toBe(full - 4);
    const buf = segs[0].instanceMatrix;
    for (const m of segs) expect(m.instanceMatrix).toBe(buf);
    h.dispose();
  });

  it('fingers taper joint to joint: each segment starts at its joint radius and ends at the next one (no knuckle bumps)', () => {
    const h = hand();
    h.setPose(pts(), 0);
    const inst = /** @type {THREE.InstancedMesh[]} */ (h.group.children.filter((m) => /** @type {any} */ (m).isInstancedMesh));
    const joints = inst.find((m) => m.geometry.type === 'SphereGeometry');
    const segs = inst.find((m) => m.geometry.type === 'CylinderGeometry');
    const m4 = new THREE.Matrix4();
    const radius = (/** @type {THREE.InstancedMesh} */ m, i) => (m.getMatrixAt(i, m4), new THREE.Vector3().setFromMatrixColumn(m4, 0).length());
    const at = (/** @type {THREE.InstancedMesh} */ m, i) => (m.getMatrixAt(i, m4), new THREE.Vector3().setFromMatrixPosition(m4));
    let fingers = 0;
    for (let k = 0; k < segs.count; k++) {
      const a = [...Array(21).keys()].find((i) => at(joints, i).distanceTo(at(segs, k)) < 1e-9);
      const taper = segs.instanceColor.getZ(k);
      const end = radius(segs, k) * taper;
      // finger segments (not palm edges) meet both joint spheres exactly
      if (Math.abs(radius(segs, k) - radius(joints, a)) < 1e-9) {
        fingers++;
        const b = [...Array(21).keys()].find((i) => Math.abs(radius(joints, i) - end) < 1e-9 && i !== a);
        expect(b, `segment ${k}`).toBeDefined();
      }
    }
    expect(fingers).toBeGreaterThanOrEqual(15);
    for (let i = 0; i < 21; i++) expect(joints.instanceColor.getZ(i)).toBe(1);
    h.dispose();
  });

  it('fades and tints contour and fill together', () => {
    const h = hand();
    h.setPresent(true);
    h.setTint(0x22c55e);
    for (let t = 16; t < 1000; t += 16) h.tick(t);
    const mats = /** @type {THREE.Mesh[]} */ (h.group.children).map((m) => m.material);
    for (const m of mats) expect(m.uniforms.uOpacity.value).toBe(1);
    expect(new Set(mats.map((m) => m.uniforms.uTintAmt))).toHaveProperty('size', 1);
    h.dispose();
  });
});

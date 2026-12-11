// Virtual hand for the VR world: an "outline hand", built from the 21 landmarks.
// Look (ขั้น 11, user's reference picture): a bright white contour around the hand and around each finger
// that crosses another, with an almost clear, dark fill. Own design, made in code only (no model,
// texture or logo from anywhere).
// Shape: round joints (instanced spheres) + finger segments (instanced open cones, from one joint's
// radius to the next, so each finger is one smooth tapered chain) + a palm surface and a thumb web.
// Passes (nothing is created per frame; all passes share the same instance buffers):
//   30 depth + mask : the hand's nearest surface (the fill below draws one layer only) and a stencil mask
//                     of every pixel the hand covers
//   31 fill         : dark, nearly transparent, flat, fingertip glow near a pinch
//   32 line (white) : back faces pushed out along the normal by a few pixels, drawn only OUTSIDE the mask,
//   33 halo (dark)    so only the silhouette shows (no lines inside the hand): a thin white line with a
//                     dark halo outside it, readable on the light floor and on the sky.
// The push is in view space and grows with distance, so the line keeps about the same width in pixels.

import * as THREE from 'three';
import { HAND_CONNECTIONS } from '../core/contract/index.js';

const N = 21;
// Joint radii in metres (the hand is drawn at real size at its estimated distance). A little fuller than
// a skeleton so the contour reads as a hand, not as sticks.
const JOINT_R = [0.022, 0.016, 0.0135, 0.0118, 0.0105, 0.0142, 0.0118, 0.0106, 0.0098, 0.0142, 0.0118, 0.0106, 0.0098, 0.0134, 0.0112, 0.0101, 0.0094, 0.0124, 0.0103, 0.0095, 0.0089];
const PALM_EDGES = new Set(['0-5', '5-9', '9-13', '13-17', '0-17', '2-5']);
// Palm segments that lie inside the hand's outline: they still give the palm its body, but get no contour
// (their contour showed as stray lines across the palm). Kept LAST so the contour passes simply draw
// fewer instances.
const INNER = new Set(['0-5', '5-9', '9-13', '13-17']);
// finger segments + the web between thumb and index (closes the outline there), inner palm ones last
const BONES = [...HAND_CONNECTIONS, [2, 5]].sort((x, y) => Number(INNER.has(x.join('-'))) - Number(INNER.has(y.join('-'))));
const OUTLINED_BONES = BONES.filter((b) => !INNER.has(b.join('-'))).length;
// 0 at the wrist -> 1 at the fingertips: drives the fill gradient.
const GRAD = [0, 0.25, 0.5, 0.75, 1, 0.3, 0.6, 0.8, 1, 0.3, 0.6, 0.8, 1, 0.3, 0.6, 0.8, 1, 0.3, 0.6, 0.8, 1];
const PALM_RING = [0, 1, 2, 5, 9, 13, 17];
const FADE_MS = 280;
/** Stencil value of "hand here" (the renderer is created with a stencil buffer, see stage.js). */
export const HAND_STENCIL = 1;
/** Contour widths as a fraction of the view distance (~2.4 px and ~5 px at 800 px tall, fov 60). */
export const LINE_WIDTH = 0.0035;
export const HALO_WIDTH = 0.0075;

const VERT = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vView;
  varying vec2 vGlowGrad;
  uniform vec2 uGlowGrad;
  uniform float uPush;
  void main() {
    vec4 p = vec4(position, 1.0);
    vec3 n = normal;
    #ifdef USE_INSTANCING_COLOR
      // finger segments taper from the radius of one joint to the next (b = end/start radius, 1 for joints),
      // so a finger is one smooth cone chain: no bumps at the knuckles in the contour
      float k = instanceColor.b;
      p.xz *= mix(1.0, k, clamp(position.y, 0.0, 1.0));
      n.y += (1.0 - k) * length(n.xz);
    #endif
    #ifdef USE_INSTANCING
      // normal through the inverse scale (segments are scaled r, length, r), not the scale itself
      vec3 sc = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
      p = instanceMatrix * p;
      n = mat3(instanceMatrix) * (n / (sc * sc));
    #endif
    #ifdef USE_INSTANCING_COLOR
      vGlowGrad = instanceColor.rg;
    #else
      vGlowGrad = uGlowGrad;
    #endif
    vec4 mv = modelViewMatrix * p;
    vNormal = normalize(normalMatrix * n);
    mv.xyz += vNormal * uPush * max(0.05, -mv.z); // contour passes only; 0 for the hand itself
    vView = -mv.xyz;
    gl_Position = projectionMatrix * mv;
  }
`;
const FILL_FRAG = /* glsl */ `
  uniform vec3 uBase;
  uniform vec3 uTip;
  uniform vec3 uRim;
  uniform vec3 uGlow;
  uniform vec3 uTint;
  uniform float uTintAmt;
  uniform float uOpacity;
  varying vec3 vNormal;
  varying vec3 vView;
  varying vec2 vGlowGrad;
  void main() {
    // FLAT on purpose (user: "only the outline, no bones inside"): no rim, no gradient, so the
    // finger segments and joints never show as shapes inside the hand. Only a pinch lights the tips.
    vec3 col = mix(uBase, uTint, uTintAmt * 0.6);
    col += uGlow * vGlowGrad.x * 1.2;
    float a = (0.2 + 0.5 * vGlowGrad.x) * uOpacity;
    gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
  }
`;
const LINE_FRAG = /* glsl */ `
  uniform vec3 uLine;
  uniform vec3 uGlow;
  uniform vec3 uTint;
  uniform float uTintAmt;
  uniform float uLineAlpha;
  uniform float uOpacity;
  varying vec2 vGlowGrad;
  void main() {
    // the line stays clean white (as in the reference); a gesture only hints its colour
    vec3 col = mix(uLine, uTint, uTintAmt * 0.18);
    col = mix(col, uGlow, clamp(vGlowGrad.x, 0.0, 1.0));
    gl_FragColor = vec4(col, uLineAlpha * uOpacity);
  }
`;

/** Shared, read-only geometry for every hand. */
function sharedGeometry() {
  const sphere = new THREE.SphereGeometry(1, 16, 12);
  // unit cylinder from y=0 to y=1, no caps (the joint spheres close it)
  const tube = new THREE.CylinderGeometry(1, 1, 1, 14, 1, true).translate(0, 0.5, 0);
  return { sphere, tube };
}
/** @type {ReturnType<typeof sharedGeometry> | null} */
let geo = null;

/**
 * @param {{base: number, tip: number, rim: number, line?: number, halo?: number}} palette
 */
export function createVirtualHand(palette) {
  geo ??= sharedGeometry();
  const shared = {
    uGlow: { value: new THREE.Color(0xfff1a8) },
    uTint: { value: new THREE.Color(0xffffff) },
    uTintAmt: { value: 0 },
    uOpacity: { value: 0 },
    uGlowGrad: { value: new THREE.Vector2(0, 0.15) },
  };
  const fillUniforms = {
    ...shared,
    uPush: { value: 0 },
    uBase: { value: new THREE.Color(palette.base) },
    uTip: { value: new THREE.Color(palette.tip) },
    uRim: { value: new THREE.Color(palette.rim) },
  };
  const fillMat = new THREE.ShaderMaterial({
    uniforms: fillUniforms,
    vertexShader: VERT,
    fragmentShader: FILL_FRAG,
    transparent: true,
    depthWrite: false,
    depthFunc: THREE.LessEqualDepth,
    side: THREE.DoubleSide,
  });
  const depthMat = new THREE.ShaderMaterial({
    uniforms: fillUniforms,
    vertexShader: VERT,
    fragmentShader: 'void main() { gl_FragColor = vec4(0.0); }',
    transparent: true,
    colorWrite: false,
    depthWrite: true,
    side: THREE.DoubleSide,
    // marks every pixel the hand covers (stencil 1): the contour passes never draw there
    stencilWrite: true,
    stencilRef: HAND_STENCIL,
    stencilFunc: THREE.AlwaysStencilFunc,
    stencilZPass: THREE.ReplaceStencilOp,
  });
  /** @param {number} push @param {number} color @param {number} alpha */
  const contourMat = (push, color, alpha) =>
    new THREE.ShaderMaterial({
      uniforms: { ...shared, uPush: { value: push }, uLine: { value: new THREE.Color(color) }, uLineAlpha: { value: alpha } },
      vertexShader: VERT,
      fragmentShader: LINE_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.BackSide,
      // pushed a little deeper so the contour never leaks through the hand's own surface (stray dots)
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 8,
      // silhouette only (user: "only the hand's edge, like Meta"): never inside the hand's mask, so no
      // finger, knuckle or bone seam shows inside; each pixel is drawn once (it joins the mask), so the
      // line goes first and the halo only fills the ring outside it
      stencilWrite: true,
      stencilRef: HAND_STENCIL,
      stencilFunc: THREE.NotEqualStencilFunc,
      stencilZPass: THREE.ReplaceStencilOp,
    });
  const haloMat = contourMat(HALO_WIDTH, palette.halo ?? 0x0b1020, 0.38);
  const lineMat = contourMat(LINE_WIDTH, palette.line ?? 0xffffff, 0.96);

  const group = new THREE.Group();
  group.visible = false;
  const joints = new THREE.InstancedMesh(geo.sphere, fillMat, N);
  const bones = new THREE.InstancedMesh(geo.tube, fillMat, BONES.length);
  for (const m of [joints, bones]) {
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(m.count * 3), 3).setUsage(THREE.DynamicDrawUsage);
    m.frustumCulled = false; // the bounding sphere of the unit geometry says nothing about the hand
  }
  /** Another pass over the same instances (one buffer, several passes); 'count' draws only the first ones. */
  const pass = (/** @type {THREE.InstancedMesh} */ src, /** @type {THREE.Material} */ mat, order, count = src.count) => {
    const m = new THREE.InstancedMesh(src.geometry, mat, src.count);
    m.count = count;
    m.instanceMatrix = src.instanceMatrix;
    m.instanceColor = src.instanceColor;
    m.frustumCulled = false;
    m.renderOrder = order;
    return m;
  };

  // palm + thumb web: a fan around its centre, updated in place
  const palmPos = new Float32Array((PALM_RING.length + 1) * 3);
  const palmGeo = new THREE.BufferGeometry();
  palmGeo.setAttribute('position', new THREE.BufferAttribute(palmPos, 3).setUsage(THREE.DynamicDrawUsage));
  palmGeo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(palmPos.length), 3).setUsage(THREE.DynamicDrawUsage));
  const idx = [];
  for (let i = 0; i < PALM_RING.length; i++) idx.push(PALM_RING.length, i, (i + 1) % PALM_RING.length);
  palmGeo.setIndex(idx);
  const palm = new THREE.Mesh(palmGeo, fillMat);
  const palmDepth = new THREE.Mesh(palmGeo, depthMat);
  palm.frustumCulled = palmDepth.frustumCulled = false;
  palmDepth.renderOrder = 30;
  joints.renderOrder = bones.renderOrder = palm.renderOrder = 31;
  // the flat palm has no contour of its own: the thick palm-edge segments draw it
  group.add(
    pass(joints, depthMat, 30), pass(bones, depthMat, 30), palmDepth,
    joints, bones, palm,
    pass(joints, lineMat, 32), pass(bones, lineMat, 32, OUTLINED_BONES),
    pass(joints, haloMat, 33), pass(bones, haloMat, 33, OUTLINED_BONES),
  );

  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const UP = new THREE.Vector3(0, 1, 0);
  const center = new THREE.Vector3();
  let opacity = 0;
  let target = 0;
  let tintAmt = 0;
  let tintTarget = 0;
  let last = 0;

  return {
    group,
    /**
     * @param {THREE.Vector3[]} pts  21 world points (metres)
     * @param {number} glow  0..1 pinch closeness (thumb tip + index tip light up)
     * @param {number} [size]  joint/finger thickness factor, for a hand drawn smaller than its real size
     */
    setPose(pts, glow, size = 1) {
      for (let i = 0; i < N; i++) {
        s.setScalar(JOINT_R[i] * size);
        m4.compose(pts[i], q.identity(), s);
        joints.setMatrixAt(i, m4);
        const g = i === 4 || i === 8 ? glow : i === 3 || i === 7 ? glow * 0.35 : 0;
        joints.instanceColor.setXYZ(i, g, GRAD[i], 1);
      }
      BONES.forEach(([a, b], k) => {
        dir.subVectors(pts[b], pts[a]);
        const len = dir.length();
        if (len > 1e-6) q.setFromUnitVectors(UP, dir.multiplyScalar(1 / len));
        else q.identity();
        const r = JOINT_R[a] * size * (PALM_EDGES.has(`${a}-${b}`) ? 0.8 : 1);
        s.set(r, Math.max(len, 1e-6), r);
        m4.compose(pts[a], q, s);
        bones.setMatrixAt(k, m4);
        const g = b === 4 || b === 8 ? glow * 0.5 : 0;
        bones.instanceColor.setXYZ(k, g, (GRAD[a] + GRAD[b]) / 2, JOINT_R[b] / JOINT_R[a]);
      });
      joints.instanceMatrix.needsUpdate = bones.instanceMatrix.needsUpdate = true;
      joints.instanceColor.needsUpdate = bones.instanceColor.needsUpdate = true;
      center.set(0, 0, 0);
      PALM_RING.forEach((li, i) => {
        palmPos.set([pts[li].x, pts[li].y, pts[li].z], i * 3);
        center.add(pts[li]);
      });
      center.multiplyScalar(1 / PALM_RING.length);
      palmPos.set([center.x, center.y, center.z], PALM_RING.length * 3);
      palmGeo.attributes.position.needsUpdate = true;
      palmGeo.computeVertexNormals();
    },
    /** @param {boolean} on  observed now; off = fade out, never frozen in mid-air */
    setPresent(on) {
      target = on ? 1 : 0;
    },
    /** @param {number | null} color  active gesture colour, null = none */
    setTint(color) {
      if (color !== null) shared.uTint.value.setHex(color);
      tintTarget = color === null ? 0 : 0.42;
    },
    /** Snap to hidden (camera stopped). */
    hide() {
      target = opacity = 0;
      shared.uOpacity.value = 0;
      group.visible = false;
    },
    /** Eases opacity and tint. @returns {boolean} true while still animating */
    tick(now) {
      const dt = last ? Math.min(100, now - last) : 16;
      last = now;
      const step = dt / FADE_MS;
      opacity = target > opacity ? Math.min(target, opacity + step * 1.6) : Math.max(target, opacity - step);
      tintAmt += (tintTarget - tintAmt) * Math.min(1, dt / 90);
      shared.uOpacity.value = opacity;
      shared.uTintAmt.value = tintAmt;
      group.visible = opacity > 0.001;
      return opacity !== target || Math.abs(tintTarget - tintAmt) > 0.01;
    },
    getOpacity: () => opacity,
    getTint: () => ({ amount: tintAmt, color: shared.uTint.value.getHex() }),
    dispose() {
      for (const m of [fillMat, depthMat, haloMat, lineMat]) m.dispose();
      palmGeo.dispose();
      for (const o of group.children) if (/** @type {any} */ (o).isInstancedMesh) /** @type {THREE.InstancedMesh} */ (o).dispose();
    },
  };
}

/** Shared geometry lives for the page; call only when the module is unloaded for good (tests). */
export function disposeSharedHandGeometry() {
  geo?.sphere.dispose();
  geo?.tube.dispose();
  geo = null;
}

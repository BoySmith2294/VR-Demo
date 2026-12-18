// The hand as the user sees it: the Blender model (tools/hand-model/build_hand.py -> public/models/hand.glb) in a
// see-through hologram look. It follows where the real hand is and how the wrist turns, but the fingers only take
// the poses the commands know (rest, open, pinch, fist, point), with a short blend between them: a misread finger
// never shows. Gestures and aiming still use the camera's own points (vr-scene); this is drawing only.
// Same interface as virtual-hand.js (group, setPose, setPresent, setTint, hide, tick, getOpacity) plus setGesture.

import * as THREE from 'three';

export const HAND_POSES = Object.freeze(['rest', 'open', 'pinch', 'fist', 'point']);
/** Pose blend time constant: about 0.1 s to settle. */
export const POSE_BLEND_MS = 35;
const FADE_MS = 280;
const KNUCKLES = Object.freeze({ wrist: 'wrist', index: 'index_1', middle: 'middle_1', pinky: 'pinky_1' });

/**
 * The pose to show for one hand: the running command gesture, else a pointing finger, else at rest.
 * @param {{name: string, fistHold?: boolean} | null | undefined} active
 * @param {boolean} pointing
 * @returns {(typeof HAND_POSES)[number]}
 */
export function poseFor(active, pointing) {
  const n = active?.name;
  if (n === 'pinch') return 'pinch';
  if (n === 'fist' || n === 'fist_hold' || active?.fistHold) return 'fist';
  if (n === 'open_palm') return 'open';
  return pointing ? 'point' : 'rest';
}

/**
 * A hand's own frame: origin at the wrist, +Y to the middle knuckle, +Z out of the palm, +X to the thumb side
 * (index knuckle) for a right hand. A left hand is a mirror image, so its index side is -X.
 * @param {THREE.Vector3} wrist @param {THREE.Vector3} index @param {THREE.Vector3} middle @param {THREE.Vector3} pinky
 * @param {'Left'|'Right'} side @param {THREE.Matrix4} out  rotation + translation, no scale
 * @returns {number} hand length (wrist -> middle knuckle)
 */
export function handFrame(wrist, index, middle, pinky, side, out) {
  const y = new THREE.Vector3().subVectors(middle, wrist);
  const len = y.length();
  y.multiplyScalar(1 / (len || 1));
  const x = new THREE.Vector3().subVectors(index, pinky);
  if (side === 'Left') x.negate();
  x.addScaledVector(y, -x.dot(y)).normalize();
  const z = new THREE.Vector3().crossVectors(x, y);
  out.makeBasis(x, y, z).setPosition(wrist);
  return len;
}

/** @param {string} url  e.g. `${BASE_URL}models/hand.glb` @returns {Promise<{scene: THREE.Object3D, animations: THREE.AnimationClip[]}>} */
export async function loadHandModel(url) {
  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
  const gltf = await new GLTFLoader().loadAsync(url);
  return checkHandModel(gltf);
}

/** Parsed glTF -> the model, if it has what the app needs. @param {{scene: THREE.Object3D, animations: THREE.AnimationClip[]}} gltf */
export function checkHandModel(gltf) {
  const missing = HAND_POSES.filter((p) => !gltf.animations.some((a) => a.name === p));
  const bones = Object.values(KNUCKLES).filter((b) => !gltf.scene.getObjectByName(b));
  if (missing.length || bones.length) throw new Error(`hand model: missing poses [${missing}] bones [${bones}]`);
  return { scene: gltf.scene, animations: gltf.animations };
}

const VERT = /* glsl */ `
  #include <common>
  #include <skinning_pars_vertex>
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    #include <skinbase_vertex>
    #include <beginnormal_vertex>
    #include <skinnormal_vertex>
    #include <begin_vertex>
    #include <skinning_vertex>
    vec4 mv = modelViewMatrix * vec4(transformed, 1.0);
    vN = normalize(normalMatrix * objectNormal);
    vV = -mv.xyz;
    gl_Position = projectionMatrix * mv;
  }`;
// see-through body, bright edges (fresnel): a hologram that never hides what is behind it
const FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform vec3 uTint;
  uniform float uTintAmt;
  uniform float uOpacity;
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.2);
    vec3 c = mix(uColor, uTint, uTintAmt);
    gl_FragColor = vec4(c * (0.55 + 1.1 * f), (0.14 + 0.7 * f) * uOpacity);
  }`;

/**
 * @param {{scene: THREE.Object3D, animations: THREE.AnimationClip[]}} asset  from loadHandModel
 * @param {'Left'|'Right'} side
 * @param {number} [color]  hologram colour
 */
export function createPoseHand(asset, side, color = 0x7dd3fc) {
  const group = new THREE.Group();
  group.matrixAutoUpdate = false;
  group.visible = false;
  const body = cloneSkinned(asset.scene);
  if (side === 'Left') body.scale.x = -1; // the model is a right hand
  group.add(body);
  const uniforms = { uColor: { value: new THREE.Color(color) }, uTint: { value: new THREE.Color(0xffffff) }, uTintAmt: { value: 0 }, uOpacity: { value: 0 } };
  const material = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms, transparent: true, depthWrite: false });
  body.traverse((o) => {
    if (/** @type {any} */ (o).isMesh) {
      /** @type {THREE.Mesh} */ (o).material = material;
      o.frustumCulled = false;
      o.renderOrder = 30;
    }
  });

  const mixer = new THREE.AnimationMixer(body);
  /** @type {Record<string, THREE.AnimationAction>} */
  const actions = {};
  for (const name of HAND_POSES) {
    const a = mixer.clipAction(/** @type {THREE.AnimationClip} */ (asset.animations.find((c) => c.name === name)));
    a.play();
    a.setEffectiveWeight(name === 'rest' ? 1 : 0);
    actions[name] = a;
  }
  /** @type {Record<string, number>} */
  const weight = Object.fromEntries(HAND_POSES.map((p) => [p, p === 'rest' ? 1 : 0]));
  let pose = 'rest';
  mixer.update(0);

  // the model's own frame, in the open pose (the knuckles do not move between poses)
  body.updateMatrixWorld(true);
  const pos = (/** @type {string} */ n) => /** @type {THREE.Object3D} */ (body.getObjectByName(n)).getWorldPosition(new THREE.Vector3());
  const modelFrame = new THREE.Matrix4();
  const modelLen = handFrame(pos(KNUCKLES.wrist), pos(KNUCKLES.index), pos(KNUCKLES.middle), pos(KNUCKLES.pinky), side, modelFrame);
  const modelInv = modelFrame.clone().invert();
  const live = new THREE.Matrix4();
  const scale = new THREE.Matrix4();

  let opacity = 0;
  let target = 0;
  let tintAmt = 0;
  let tintTarget = 0;
  let last = 0;

  return {
    group,
    /**
     * @param {THREE.Vector3[]} pts  21 world points of the real hand (metres): only wrist and knuckles are used
     * @param {number} [_glow]  not drawn by this hand
     * @param {number} [_size]  not needed: the hand is sized from the points
     */
    setPose(pts, _glow = 0, _size = 1) {
      const len = handFrame(pts[0], pts[5], pts[9], pts[17], side, live);
      scale.makeScale(len / modelLen, len / modelLen, len / modelLen);
      group.matrix.copy(live).multiply(scale).multiply(modelInv);
      group.matrixWorldNeedsUpdate = true;
    },
    /** @param {(typeof HAND_POSES)[number]} name */
    setGesture(name) {
      if (HAND_POSES.includes(name)) pose = name;
    },
    getGesture: () => pose,
    /** @param {boolean} on */
    setPresent(on) {
      target = on ? 1 : 0;
    },
    /** @param {number | null} c  active gesture colour, null = none */
    setTint(c) {
      if (c !== null) uniforms.uTint.value.setHex(c);
      tintTarget = c === null ? 0 : 0.55;
    },
    hide() {
      target = opacity = 0;
      uniforms.uOpacity.value = 0;
      group.visible = false;
    },
    /** @param {number} now @returns {boolean} true while still animating */
    tick(now) {
      const dt = last ? Math.min(100, now - last) : 16;
      last = now;
      const step = dt / FADE_MS;
      opacity = target > opacity ? Math.min(target, opacity + step * 1.6) : Math.max(target, opacity - step);
      tintAmt += (tintTarget - tintAmt) * Math.min(1, dt / 90);
      const k = 1 - Math.exp(-dt / POSE_BLEND_MS);
      let moving = false;
      for (const p of HAND_POSES) {
        const w = weight[p] + ((p === pose ? 1 : 0) - weight[p]) * k;
        weight[p] = Math.abs(w - (p === pose ? 1 : 0)) < 0.002 ? (p === pose ? 1 : 0) : w;
        if (weight[p] !== (p === pose ? 1 : 0)) moving = true;
        actions[p].setEffectiveWeight(weight[p]);
      }
      mixer.update(0);
      uniforms.uOpacity.value = opacity;
      uniforms.uTintAmt.value = tintAmt;
      group.visible = opacity > 0.001;
      return moving || opacity !== target || Math.abs(tintTarget - tintAmt) > 0.01;
    },
    getOpacity: () => opacity,
    getTint: () => ({ amount: tintAmt, color: uniforms.uTint.value.getHex() }),
    /** Bone world position (tests, debugging). @param {string} name */
    boneWorld(name) {
      group.updateMatrixWorld(true);
      return /** @type {THREE.Object3D} */ (body.getObjectByName(name)).getWorldPosition(new THREE.Vector3());
    },
    dispose() {
      material.dispose();
      mixer.stopAllAction();
    },
  };
}

/** Clone with skeletons bound to the clone's own bones (Object3D.clone keeps the original's). @param {THREE.Object3D} src */
function cloneSkinned(src) {
  const clone = src.clone(true);
  /** @type {Map<string, THREE.Bone>} */
  const bones = new Map();
  clone.traverse((o) => {
    if (/** @type {any} */ (o).isBone) bones.set(o.name, /** @type {THREE.Bone} */ (o));
  });
  clone.traverse((o) => {
    const m = /** @type {THREE.SkinnedMesh} */ (o);
    if (!m.isSkinnedMesh) return;
    const sk = m.skeleton;
    m.bind(new THREE.Skeleton(sk.bones.map((b) => /** @type {THREE.Bone} */ (bones.get(b.name))), sk.boneInverses), m.bindMatrix);
  });
  return clone;
}

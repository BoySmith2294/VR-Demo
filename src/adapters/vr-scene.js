// VR world (ขั้น 9): a calm open space drawn full screen instead of the camera image. Everything is made
// in code (no texture, model or font from the network): gradient sky, floor with a soft grid, floating
// targets with soft floor shadows, a 3D menu in front of the user, and one virtual hand per tracked hand
// (src/adapters/virtual-hand.js) with a pointer ray (laser) that picks what it hits.
// The camera image is never shown here; landmarks only place the hands.
// Mapping: a landmark goes to the screen with the same cover transform the image would have had (never
// mirrored; every camera follows the rear-camera rule), then out along the view ray to its depth.
// No rules here: what a gesture does lives in src/ui/vr-controller.js. This file only draws and picks.

import * as THREE from 'three';
import { computeTransform, toScreen, fromScreen } from './mapping.js';
import { createVirtualHand } from './virtual-hand.js';

/** @typedef {import('../core/contract/types.js').TrackingFrame} TrackingFrame */
/** @typedef {'Left'|'Right'} Slot */
/** @typedef {{kind: 'target'|'menu', id: string} | null} Hover */

const SLOTS = /** @type {const} */ (['Left', 'Right']);
const FOV = 60;
const EYE = 1.6; // metres
/** Default view tilt: a little down, so the floor and the grid are in view. */
export const BASE_PITCH = Math.atan2(-0.32, 3);
const PITCH_MAX = 1.3;
const BOX = 0.34;
const MENU_DIST = 1.5;
const HIT_MS = 380;
const RAY_LEN = 6;
/**
 * Where the pointer ray leaves the hand, as landmark weights: the thumb web, next to the index knuckle,
 * like a headset's hand ray. Palm points only (index knuckle + wrist): they do not move when the fingers
 * pinch or curl, so pinching to shoot or closing a fist to grab does not move the aim. (The old anchor
 * used the thumb base, which slides toward the index on every pinch: the ray jumped as you shot.)
 */
/** Virtual shoulder, metres from the eye (see shoulderFor). */
export const SHOULDER = Object.freeze({ side: 0.05, down: 0.12, back: 0.05 });
export const RAY_ANCHOR =Object.freeze([[5, 0.7], [0, 0.3]]);
/** @param {ReadonlyArray<{x: number, y: number}>} lm @returns {{x: number, y: number}} */
export function rayAnchorOf(lm) {
  let x = 0;
  let y = 0;
  for (const [i, w] of RAY_ANCHOR) {
    x += lm[i].x * w;
    y += lm[i].y * w;
  }
  return { x, y };
}
export const CURSOR_COLORS = Object.freeze({ none: 0xffffff, pinch: 0xfacc15, fist: 0xfb923c, fist_hold: 0xa855f7, open_palm: 0x34d399 });
const TARGET_COLORS = [0x38bdf8, 0xf472b6, 0x34d399, 0xfacc15, 0xa78bfa, 0xfb7185];
const HAND_PALETTE = {
  // outline hand: dark, almost clear fill + white contour (see virtual-hand.js)
  Left: { base: 0x1c2333, tip: 0x2b3448, rim: 0xc9d6f0, line: 0xffffff, halo: 0x0b1020 },
  Right: { base: 0x1c2333, tip: 0x2b3448, rim: 0xc9d6f0, line: 0xffffff, halo: 0x0b1020 },
};

// ── hand distance: DISPLAY-ONLY ESTIMATE ──
// How far a hand is from the virtual eye is guessed from its size on screen (palm width and palm length
// against typical adult sizes). It only places and sizes the drawn hand. It is never used to decide a
// gesture (the gesture engine does not see it), and MediaPipe z is used here for drawing only.
const PALM_WIDTH_M = 0.075; // index knuckle (5) to little-finger knuckle (17)
const PALM_LENGTH_M = 0.095; // wrist (0) to middle knuckle (9)
export const HAND_DIST_RANGE = Object.freeze([0.3, 1.1]);
const DIST_SMOOTH_MS = 160;
const MAX_HAND_VIEW = 0.16; // drawn palm length (wrist -> middle knuckle) at most this share of the view height

/**
 * Screen px per metre of this hand, from palm width or palm length (whichever is less foreshortened).
 * @param {{x: number, y: number}[]} lm  normalized landmarks
 * @param {ReturnType<typeof computeTransform>} t
 */
export function handPxPerMetre(lm, t) {
  const d = (a, b) => Math.hypot((lm[a].x - lm[b].x) * t.wPx, (lm[a].y - lm[b].y) * t.hPx);
  return Math.max(d(5, 17) / PALM_WIDTH_M, d(0, 9) / PALM_LENGTH_M);
}

/**
 * Display-only distance estimate (metres) of a hand of `pxPerMetre` for a camera of focal length fPx.
 * @param {number} pxPerMetre @param {number} fPx
 */
export function estimateHandDistance(pxPerMetre, fPx) {
  if (!(pxPerMetre > 0)) return HAND_DIST_RANGE[1];
  return Math.min(HAND_DIST_RANGE[1], Math.max(HAND_DIST_RANGE[0], fPx / pxPerMetre));
}

/** 0..1, how close thumb tip and index tip are, relative to the palm width (display only). */
export function pinchGlow(/** @type {THREE.Vector3[]} */ p) {
  const r = p[4].distanceTo(p[8]) / Math.max(1e-6, p[5].distanceTo(p[17]));
  return Math.min(1, Math.max(0, (0.75 - r) / 0.5));
}

/** Deterministic layout so the evidence script can find the targets again. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── world ──
function makeSky() {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uTop: { value: new THREE.Color(0x3d63b8) },
      uMid: { value: new THREE.Color(0xa9c3ea) },
      uHorizon: { value: new THREE.Color(0xf1e6dc) },
      uGround: { value: new THREE.Color(0xc9d2e2) },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uTop; uniform vec3 uMid; uniform vec3 uHorizon; uniform vec3 uGround;
      varying vec3 vDir;
      void main() {
        float h = vDir.y;
        vec3 c = h > 0.0
          ? mix(mix(uHorizon, uMid, smoothstep(0.0, 0.18, h)), uTop, smoothstep(0.18, 0.85, h))
          : mix(uHorizon, uGround, smoothstep(0.0, -0.08, h));
        // soft glow low in the sky, ahead and to the right
        float sun = pow(max(dot(normalize(vDir), normalize(vec3(0.45, 0.12, -1.0))), 0.0), 24.0);
        gl_FragColor = vec4(c + vec3(1.0, 0.93, 0.82) * sun * 0.35, 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(60, 32, 16), mat);
  mesh.renderOrder = -10;
  mesh.frustumCulled = false;
  return mesh;
}

function makeFloor() {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uBase: { value: new THREE.Color(0xdfe5ef) },
      uLine: { value: new THREE.Color(0x7d93c4) },
      uFog: { value: new THREE.Color(0xf1e6dc) },
      uSpot: { value: new THREE.Color(0xffffff) },
    },
    vertexShader: /* glsl */ `
      varying vec3 vW;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vW = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uBase; uniform vec3 uLine; uniform vec3 uFog; uniform vec3 uSpot;
      varying vec3 vW;
      float grid(vec2 p, float step, float width) {
        vec2 g = abs(fract(p / step - 0.5) - 0.5) / fwidth(p / step);
        return 1.0 - min(min(g.x, g.y) / width, 1.0);
      }
      void main() {
        float d = length(vW.xz);
        float lines = max(grid(vW.xz, 1.0, 1.2) * 0.55, grid(vW.xz, 0.25, 0.8) * 0.18);
        vec3 c = mix(uBase, uLine, lines * (1.0 - smoothstep(4.0, 22.0, d)));
        c = mix(c, uSpot, (1.0 - smoothstep(0.0, 2.6, d)) * 0.45); // soft light where the user stands
        float ring = 1.0 - smoothstep(0.0, 0.03, abs(d - 1.2));
        c = mix(c, vec3(0.55, 0.72, 1.0), ring * 0.35);
        c = mix(c, uFog, smoothstep(8.0, 40.0, d));
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(120, 120).rotateX(-Math.PI / 2), mat);
  mesh.renderOrder = -9;
  return mesh;
}

/**
 * A ring of soft pillars around the user (one draw call). They never move, so turning the view reads as
 * turning in a place, and every direction has something to look at.
 */
function makeLandmarks() {
  const N = 16;
  const R = 11;
  const mesh = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.22, 0.3, 1, 12).translate(0, 0.5, 0),
    new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.0 }),
    N,
  );
  const m = new THREE.Matrix4();
  const c = new THREE.Color();
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2;
    const h = 1.4 + ((i * 7) % 5) * 0.55;
    m.makeScale(1, h, 1).setPosition(Math.sin(a) * R, 0, -Math.cos(a) * R);
    mesh.setMatrixAt(i, m);
    mesh.setColorAt(i, c.setHSL(0.6 + (i % 4) * 0.06, 0.35, 0.8));
  }
  mesh.frustumCulled = false;
  return mesh;
}

function makeShadowMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { uAlpha: { value: 0.28 } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform float uAlpha; varying vec2 vUv;
      void main() {
        float r = length(vUv - 0.5) * 2.0;
        gl_FragColor = vec4(0.16, 0.2, 0.32, uAlpha * (1.0 - smoothstep(0.1, 1.0, r)));
      }`,
  });
}

/** Laser: a thin beam that fades along its length. Unit length along +y, scaled per frame. */
function makeBeamMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uColor: { value: new THREE.Color(0xffffff) }, uOpacity: { value: 0 }, uFadeEnd: { value: 1 } },
    vertexShader: /* glsl */ `
      varying float vT; varying float vEdge;
      void main() {
        vT = position.y;
        vEdge = abs(uv.x - 0.5) * 2.0;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uOpacity; uniform float uFadeEnd;
      varying float vT; varying float vEdge;
      void main() {
        float a = smoothstep(0.0, 0.06, vT) * (1.0 - smoothstep(uFadeEnd * 0.55, uFadeEnd, vT));
        gl_FragColor = vec4(uColor, a * uOpacity * 0.85);
      }`,
  });
}

/** Round glow sprite (hit point on an object, pinch spark). */
function makeGlowMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uColor: { value: new THREE.Color(0xffffff) }, uOpacity: { value: 0 } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uOpacity; varying vec2 vUv;
      void main() {
        float r = length(vUv - 0.5) * 2.0;
        float core = 1.0 - smoothstep(0.0, 0.32, r);
        float halo = 1.0 - smoothstep(0.2, 1.0, r);
        gl_FragColor = vec4(mix(uColor, vec3(1.0), core * 0.7), (core + halo * 0.55) * uOpacity);
      }`,
  });
}

/**
 * @param {{requestRender?: () => void, count?: number, seed?: number, setTimer?: (fn: () => void, ms: number) => any, now?: () => number}} [opts]
 */
export function createVrScene(opts = {}) {
  const requestRender = opts.requestRender ?? (() => {});
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const now = opts.now ?? (() => performance.now());
  const count = Math.min(6, Math.max(4, opts.count ?? 5));
  let seed = opts.seed ?? 1;

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xf1e6dc, 14, 55);
  scene.add(new THREE.HemisphereLight(0xeaf2ff, 0x9aa6bd, 2.0));
  const sun = new THREE.DirectionalLight(0xfff3e2, 1.6);
  sun.position.set(3, 6, 2);
  scene.add(sun);
  const sky = makeSky();
  const floor = makeFloor();
  scene.add(sky, floor);

  const landmarks = makeLandmarks();
  scene.add(landmarks);

  // World-locked (ขั้น 10): objects keep their world place; setLook() only turns the view (yaw + pitch).
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.05, 120);
  camera.position.set(0, EYE, 0);
  camera.rotation.order = 'YXZ';
  let lookYaw = 0;
  /** Placement frame: the eye facing `yaw` at the default downward tilt (objects are placed in it). */
  const frame = new THREE.Object3D();
  frame.position.copy(camera.position);
  frame.rotation.order = 'YXZ';
  function setFrame(/** @type {number} */ yaw) {
    frame.rotation.set(BASE_PITCH, yaw, 0);
    frame.updateMatrixWorld();
    return frame;
  }
  camera.rotation.set(BASE_PITCH, 0, 0);
  camera.updateMatrixWorld();
  sky.position.copy(camera.position);
  const raycaster = new THREE.Raycaster();
  const halfTan = Math.tan(THREE.MathUtils.degToRad(FOV / 2));

  let vw = 1;
  let vh = 1;
  /** @type {ReturnType<typeof computeTransform> | null} */
  let transform = null;
  const fPx = () => vh / 2 / halfTan; // focal length of the virtual eye, in screen px

  // ── targets ──
  const boxGeo = new THREE.BoxGeometry(BOX, BOX, BOX);
  const edgeGeo = new THREE.EdgesGeometry(boxGeo);
  const shadowGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  /**
   * @typedef {{id: string, mesh: THREE.Mesh, mat: THREE.MeshStandardMaterial, edgeMat: THREE.LineBasicMaterial,
   *   shadow: THREE.Mesh, shadowMat: THREE.ShaderMaterial,
   *   frac: [number, number], dist: number, yaw: number, heldBy: Slot | null, hitUntil: number, hits: number}} Target
   * frac/dist are relative to the placement frame facing `yaw` (not to the current view): the object is
   * world-locked and only moves when it is placed, dragged or respawned.
   */
  /** @type {Target[]} */
  const targets = [];
  for (let i = 0; i < count; i++) {
    const mat = new THREE.MeshStandardMaterial({ color: TARGET_COLORS[i % TARGET_COLORS.length], roughness: 0.38, metalness: 0.05 });
    const mesh = new THREE.Mesh(boxGeo, mat);
    const edgeMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6 });
    mesh.add(new THREE.LineSegments(edgeGeo, edgeMat));
    mesh.userData.id = `t${i}`;
    const shadowMat = makeShadowMaterial();
    const shadow = new THREE.Mesh(shadowGeo, shadowMat);
    shadow.renderOrder = 1;
    scene.add(mesh, shadow);
    targets.push({ id: `t${i}`, mesh, mat, edgeMat, shadow, shadowMat, frac: [0, 0], dist: 2.5, yaw: 0, heldBy: null, hitUntil: 0, hits: 0 });
  }
  const byId = (/** @type {string} */ id) => targets.find((t) => t.id === id) ?? null;
  const tmp = new THREE.Vector3();

  /** Frame-relative spot (fractions of the visible half-size at distance `dist`) -> world. Fits portrait too. */
  function place(/** @type {Target} */ tg) {
    const halfH = tg.dist * halfTan;
    tmp.set(tg.frac[0] * halfH * camera.aspect, tg.frac[1] * halfH, -tg.dist);
    tg.mesh.position.copy(setFrame(tg.yaw).localToWorld(tmp));
    syncShadow(tg);
  }
  /** Back from world to frame fractions after a drag, so a resize keeps the object where it was dropped. */
  function unplace(/** @type {Target} */ tg) {
    tg.yaw = lookYaw;
    setFrame(tg.yaw).worldToLocal(tmp.copy(tg.mesh.position));
    tg.dist = Math.max(0.6, -tmp.z);
    const halfH = tg.dist * halfTan;
    tg.frac = [tmp.x / (halfH * camera.aspect), tmp.y / halfH];
  }
  function syncShadow(/** @type {Target} */ tg) {
    const p = tg.mesh.position;
    const h = Math.max(0, p.y);
    tg.shadow.position.set(p.x, 0.004, p.z);
    tg.shadow.scale.setScalar(BOX * (1.5 + h * 0.35));
    tg.shadowMat.uniforms.uAlpha.value = 0.34 / (1 + h * 0.6);
  }
  /** @param {Target} tg @param {() => number} rand @param {Target[]} others */
  function pickSpot(tg, rand, others) {
    let best = null;
    let bestD = -1;
    // the others as seen from the frame the new spot goes in (they may have been placed facing elsewhere)
    setFrame(lookYaw);
    const seen = others.map((o) => {
      frame.worldToLocal(tmp.copy(o.mesh.position));
      if (tmp.z > -0.3) return { frac: [9, 9] }; // beside or behind: never in the way
      const halfH = -tmp.z * halfTan;
      return { frac: [tmp.x / (halfH * camera.aspect), tmp.y / halfH] };
    });
    others = /** @type {any} */ (seen);
    for (let k = 0; k < 60; k++) {
      // clear of the top bar and the bottom card
      const f = /** @type {[number, number]} */ ([-0.64 + rand() * 1.28, -0.42 + rand() * 0.82]);
      const d = Math.min(Infinity, ...others.map((o) => Math.hypot(o.frac[0] - f[0], o.frac[1] - f[1])));
      if (d > bestD) {
        best = f;
        bestD = d;
      }
      if (d > 0.42) break;
    }
    tg.frac = /** @type {[number, number]} */ (best);
    tg.dist = 2.1 + rand() * 1.1;
    tg.yaw = lookYaw; // new spots appear where the user looks now
    place(tg);
  }
  function layout() {
    const rand = rng(seed);
    const done = [];
    for (const tg of targets) {
      if (tg.heldBy) continue;
      pickSpot(tg, rand, done);
      done.push(tg);
    }
  }
  layout();

  // ── hands, rays, hit points ──
  const beamGeo = new THREE.CylinderGeometry(0.0035, 0.0035, 1, 8, 1, true).translate(0, 0.5, 0);
  const glowGeo = new THREE.PlaneGeometry(1, 1);
  /**
   * @typedef {{hand: ReturnType<typeof createVirtualHand>, pts: THREE.Vector3[], dist: number | null, lastTs: number,
   *   beam: THREE.Mesh, beamMat: THREE.ShaderMaterial, dot: THREE.Mesh, dotMat: THREE.ShaderMaterial,
   *   spark: THREE.Mesh, sparkMat: THREE.ShaderMaterial,
   *   ray: THREE.Ray | null, rayObj: THREE.Ray, anchor: THREE.Vector3, hover: Hover, hitPoint: THREE.Vector3 | null,
   *   screen: [number, number] | null, color: number, glow: number, observed: boolean}} HandSlot
   */
  /** @type {Record<Slot, HandSlot>} */
  const hands = /** @type {any} */ ({});
  for (const slot of SLOTS) {
    const hand = createVirtualHand(HAND_PALETTE[slot]);
    const beamMat = makeBeamMaterial();
    const beam = new THREE.Mesh(beamGeo, beamMat);
    beam.renderOrder = 20;
    beam.visible = false;
    beam.frustumCulled = false;
    const dotMat = makeGlowMaterial();
    const dot = new THREE.Mesh(glowGeo, dotMat);
    dot.renderOrder = 40;
    dot.visible = false;
    const sparkMat = makeGlowMaterial();
    const spark = new THREE.Mesh(glowGeo, sparkMat);
    spark.renderOrder = 41;
    spark.visible = false;
    scene.add(hand.group, beam, dot, spark);
    hands[slot] = {
      hand, pts: Array.from({ length: 21 }, () => new THREE.Vector3()), dist: null, lastTs: 0,
      beam, beamMat, dot, dotMat, spark, sparkMat,
      ray: null, rayObj: new THREE.Ray(), anchor: new THREE.Vector3(), hover: null, hitPoint: null, screen: null, color: CURSOR_COLORS.none, glow: 0, observed: false,
    };
  }
  /** Held object: distance along the ray and offset from the hit point, kept from the grab (no jump). */
  /** @type {Record<Slot, {dist: number, offset: THREE.Vector3} | null>} */
  const grip = { Left: null, Right: null };

  // ── menu ──
  const menuGroup = new THREE.Group();
  menuGroup.visible = false;
  scene.add(menuGroup);
  /** The menu opens in front of where the user looks, then stays there (world-locked like the rest). */
  function placeMenu() {
    camera.updateMatrixWorld();
    tmp.set(0, -0.08, -MENU_DIST);
    menuGroup.position.copy(camera.localToWorld(tmp));
    menuGroup.quaternion.copy(camera.quaternion);
  }
  placeMenu();
  const panelGeo = new THREE.PlaneGeometry(0.86, 0.19);
  /** @type {{id: string, mesh: THREE.Mesh, mat: THREE.MeshBasicMaterial, tex: THREE.CanvasTexture | null, canvas: HTMLCanvasElement | null, label: string}[]} */
  const menuItems = [];
  /** @param {{id: string, label: string}[]} items */
  function buildMenu(items) {
    for (const it of menuItems) {
      menuGroup.remove(it.mesh);
      it.mat.dispose();
      it.tex?.dispose();
    }
    menuItems.length = 0;
    items.forEach((item, i) => {
      const canvas = typeof document !== 'undefined' ? document.createElement('canvas') : null;
      const tex = canvas ? new THREE.CanvasTexture(canvas) : null;
      if (tex) tex.colorSpace = THREE.SRGBColorSpace;
      const mat = new THREE.MeshBasicMaterial({ map: tex, color: 0xffffff, transparent: true, fog: false });
      const mesh = new THREE.Mesh(panelGeo, mat);
      mesh.renderOrder = 15;
      mesh.position.y = (items.length - 1) * 0.12 - i * 0.24;
      mesh.userData.id = item.id;
      menuGroup.add(mesh);
      const entry = { id: item.id, mesh, mat, tex, canvas, label: '' };
      menuItems.push(entry);
      drawLabel(entry, item.label, false);
    });
  }
  function drawLabel(entry, label, hover) {
    entry.label = label;
    const c = entry.canvas;
    if (!c) return;
    c.width = 512;
    c.height = 112;
    const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
    g.clearRect(0, 0, 512, 112);
    g.fillStyle = hover ? 'rgba(250, 204, 21, 0.96)' : 'rgba(22, 32, 58, 0.86)';
    g.beginPath();
    g.roundRect(4, 4, 504, 104, 30);
    g.fill();
    g.lineWidth = 4;
    g.strokeStyle = hover ? '#fef3c7' : 'rgba(191, 219, 254, 0.75)';
    g.stroke();
    g.fillStyle = hover ? '#111827' : '#f1f5f9';
    g.font = "600 44px system-ui, 'Segoe UI', 'Noto Sans Thai', sans-serif";
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(label, 256, 58);
    if (entry.tex) entry.tex.needsUpdate = true;
  }
  let menuHoverKey = '';

  // ── geometry helpers ──
  const ndc = new THREE.Vector2();
  const camFwd = new THREE.Vector3();
  camera.getWorldDirection(camFwd);
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const qBeam = new THREE.Quaternion();
  const UP = new THREE.Vector3(0, 1, 0);

  /** Screen px + distance along the view axis -> world point on that pixel's view ray. */
  function screenToWorld(px, py, depth, out) {
    ndc.set((px / vw) * 2 - 1, -((py / vh) * 2 - 1));
    raycaster.setFromCamera(ndc, camera);
    const dir = raycaster.ray.direction;
    return out.copy(camera.position).addScaledVector(dir, depth / Math.max(1e-6, dir.dot(camFwd)));
  }
  /**
   * Pointer origin: a virtual shoulder below the eye that slides with the hand's screen side, so a ray
   * never jumps when a hand crosses the middle. Ray = shoulder -> anchor (RAY_ANCHOR, the thumb web),
   * the way a headset's hand ray runs from the body through the hand. 12 cm below the eye: the beam rises
   * visibly out of the hand into the scene (at 8 cm it ran almost straight into the screen and could not be
   * seen). Not lower: with a real shoulder offset (0.2 / -0.34 m) low boxes and the last menu row could only
   * be aimed with the hand below the screen edge. With this one every box and menu row is reachable with the
   * hand on screen, 16:9 and phone portrait (checked by aimScreen in tests/frontend-vr-world.test.js).
   */
  function shoulderFor(px, out) {
    const side = Math.max(-1, Math.min(1, (px / vw - 0.5) * 2));
    tmp.set(side * SHOULDER.side, -SHOULDER.down, SHOULDER.back);
    return out.copy(camera.localToWorld(tmp));
  }

  /** @param {Slot} slot @returns {Hover} */
  function pick(slot) {
    const h = hands[slot];
    h.hitPoint = null;
    if (!h.ray) return null;
    raycaster.ray.copy(h.ray);
    raycaster.far = 30;
    if (menuGroup.visible) {
      const hit = raycaster.intersectObjects(menuItems.map((m) => m.mesh), false)[0];
      if (hit) h.hitPoint = hit.point.clone();
      return hit ? { kind: 'menu', id: hit.object.userData.id } : null;
    }
    const free = targets.filter((t) => !t.heldBy || t.heldBy === slot);
    const hit = raycaster.intersectObjects(free.map((t) => t.mesh), false)[0];
    if (hit) h.hitPoint = hit.point.clone();
    return hit ? { kind: 'target', id: hit.object.userData.id } : null;
  }

  function refreshLooks(t) {
    for (const tg of targets) {
      const hovered = SLOTS.some((s) => hands[s].hover?.kind === 'target' && hands[s].hover?.id === tg.id);
      const hit = t < tg.hitUntil;
      const held = tg.heldBy;
      tg.mat.emissive.setHex(hit ? 0xffffff : held ? CURSOR_COLORS.fist : hovered ? 0x666666 : 0x000000);
      tg.mat.emissiveIntensity = hit ? 0.9 : held ? 0.5 : hovered ? 0.55 : 0;
      tg.edgeMat.color.setHex(hovered || held ? 0xfacc15 : 0xffffff);
      tg.edgeMat.opacity = hovered || held ? 1 : 0.6;
      tg.mesh.scale.setScalar(hit ? 1.35 : held ? 1.1 : hovered ? 1.08 : 1);
    }
    const key = menuItems.map((m) => (SLOTS.some((s) => hands[s].hover?.kind === 'menu' && hands[s].hover?.id === m.id) ? '1' : '0')).join('');
    if (key !== menuHoverKey) {
      menuHoverKey = key;
      menuItems.forEach((m, i) => drawLabel(m, m.label, key[i] === '1'));
    }
  }

  /** Beam from the anchor to the hit point (or a fading length), hit glow on the object. */
  function drawRay(/** @type {HandSlot} */ h, opacity) {
    if (!h.ray || opacity <= 0.01) {
      h.beam.visible = h.dot.visible = false;
      return;
    }
    const len = h.hitPoint ? h.hitPoint.distanceTo(h.ray.origin) : RAY_LEN;
    qBeam.setFromUnitVectors(UP, h.ray.direction);
    h.beam.position.copy(h.ray.origin);
    h.beam.quaternion.copy(qBeam);
    h.beam.scale.set(1, len, 1);
    h.beamMat.uniforms.uColor.value.setHex(h.color);
    h.beamMat.uniforms.uOpacity.value = opacity * (h.hitPoint ? 1 : 0.6);
    h.beamMat.uniforms.uFadeEnd.value = h.hitPoint ? 1.6 : 1; // reaches the object, fades out in empty space
    h.beam.visible = true;
    if (h.hitPoint) {
      h.dot.position.copy(h.hitPoint).addScaledVector(h.ray.direction, -0.01);
      h.dot.quaternion.copy(camera.quaternion);
      h.dot.scale.setScalar(0.05 + 0.006 * h.hitPoint.distanceTo(camera.position));
      h.dotMat.uniforms.uColor.value.setHex(h.color === CURSOR_COLORS.none ? 0x93c5fd : h.color);
      h.dotMat.uniforms.uOpacity.value = opacity;
      h.dot.visible = true;
    } else h.dot.visible = false;
  }

  /** Last tracking frame: a view turn between camera frames (gyro is faster than the camera) re-poses the hands. */
  /** @type {{frame: TrackingFrame, active: any} | null} */
  let lastHands = null;

  const api = {
    scene,
    camera,
    /**
     * Turn the view (world-locked: objects do not move). Hands, rays and anything held follow the view,
     * because the camera that sees the hands turns with the user.
     * @param {number} yaw rad, positive = turned left @param {number} pitch rad, positive = looking up
     */
    setLook(yaw, pitch) {
      lookYaw = yaw;
      camera.rotation.set(Math.max(-PITCH_MAX, Math.min(PITCH_MAX, pitch)), yaw, 0);
      camera.updateMatrixWorld();
      camera.getWorldDirection(camFwd);
      if (lastHands) api.updateHands(lastHands.frame, lastHands.active);
      else requestRender();
    },
    getLook: () => ({ yaw: lookYaw, pitch: camera.rotation.x }),
    /** @param {import('../core/contract/types.js').ViewportMapping} mapping */
    setViewport(mapping) {
      transform = computeTransform(mapping);
      vw = Math.max(1, mapping.viewWidth);
      vh = Math.max(1, mapping.viewHeight);
      camera.aspect = vw / vh;
      camera.updateProjectionMatrix();
      menuGroup.scale.setScalar(Math.min(1, camera.aspect * 1.45)); // a portrait phone still sees whole panels
      for (const tg of targets) if (!tg.heldBy) place(tg);
      requestRender();
    },
    /**
     * Hands, rays, hover and held objects for this frame. Call before handling the frame's events.
     * @param {TrackingFrame} frame
     * @param {{Left: {name: string, fistHold: boolean} | null, Right: {name: string, fistHold: boolean} | null}} active
     */
    updateHands(frame, active) {
      lastHands = { frame, active };
      // Ray picking reads world matrices; boxes may have moved (respawn, layout) since the last draw.
      scene.updateMatrixWorld();
      for (const slot of SLOTS) {
        const out = slot === 'Left' ? frame.left : frame.right;
        const h = hands[slot];
        const lm = out.landmarks;
        h.observed = !!(transform && out.state !== 'LOST' && out.isObserved && lm && lm.length === 21);
        if (!h.observed) {
          // not seen this frame: fade the drawn hand away, no ray, nothing hovered
          h.hand.setPresent(false);
          h.ray = null;
          h.hover = null;
          h.hitPoint = null;
          h.screen = null;
          h.spark.visible = false;
          if (out.state === 'LOST') h.dist = null; // a new hand starts its own estimate
          continue;
        }
        const t = /** @type {NonNullable<typeof transform>} */ (transform);
        // DISPLAY-ONLY ESTIMATE of the hand's distance (see the note at the top), smoothed over time.
        const raw = estimateHandDistance(handPxPerMetre(lm, t), fPx());
        const dt = h.lastTs ? Math.max(0, frame.timestampMs - h.lastTs) : 0;
        h.lastTs = frame.timestampMs;
        h.dist = h.dist === null ? raw : h.dist + (raw - h.dist) * (1 - Math.exp(-dt / DIST_SMOOTH_MS));
        const metresPerPx = h.dist / fPx();
        // A hand right in front of the lens would fill the screen and hide the world: draw it at most
        // MAX_HAND_VIEW of the view height (wrist -> middle knuckle), scaled about the ray anchor so
        // aiming does not move. Display only.
        const an = rayAnchorOf(lm);
        const [sx, sy] = toScreen(t, an.x, an.y);
        const palmPx = Math.hypot((lm[0].x - lm[9].x) * t.wPx, (lm[0].y - lm[9].y) * t.hPx);
        const k = Math.min(1, (MAX_HAND_VIEW * vh) / Math.max(1e-6, palmPx));
        for (let i = 0; i < 21; i++) {
          let [px, py] = toScreen(t, lm[i].x, lm[i].y);
          px = sx + (px - sx) * k;
          py = sy + (py - sy) * k;
          // MediaPipe z (relative to the wrist, x-units): drawing only, never a gesture input
          const depth = h.dist + (lm[i].z - lm[0].z) * t.wPx * metresPerPx;
          screenToWorld(px, py, depth, h.pts[i]);
        }
        h.glow = pinchGlow(h.pts);
        const a = active[slot];
        h.color = CURSOR_COLORS[a ? (a.fistHold ? 'fist_hold' : a.name) : 'none'] ?? CURSOR_COLORS.none;
        h.hand.setPose(h.pts, h.glow, k);
        h.hand.setTint(a ? h.color : null);
        h.hand.setPresent(true);
        // ray: virtual shoulder -> anchor at the thumb web (RAY_ANCHOR)
        h.screen = [sx, sy];
        h.anchor.set(0, 0, 0);
        for (const [i, wt] of RAY_ANCHOR) h.anchor.addScaledVector(h.pts[i], wt);
        shoulderFor(sx, v1);
        h.rayObj.origin.copy(h.anchor);
        h.rayObj.direction.subVectors(h.anchor, v1).normalize();
        h.ray = h.rayObj;
        const g = grip[slot];
        const held = targets.find((x) => x.heldBy === slot);
        if (held && g) {
          // offset is kept in view space: a carried box turns with the view, no sideways slide
          held.mesh.position.copy(h.ray.origin).addScaledVector(h.ray.direction, g.dist).add(v2.copy(g.offset).applyQuaternion(camera.quaternion));
          syncShadow(held);
        }
        h.hover = pick(slot);
        // pinch spark between thumb tip and index tip
        if (h.glow > 0.15) {
          h.spark.position.copy(h.pts[4]).add(h.pts[8]).multiplyScalar(0.5);
          h.spark.quaternion.copy(camera.quaternion);
          h.spark.scale.setScalar(0.035 + 0.03 * h.glow);
          h.sparkMat.uniforms.uColor.value.setHex(0xfde68a);
          h.sparkMat.uniforms.uOpacity.value = h.glow * 0.9;
          h.spark.visible = true;
        } else h.spark.visible = false;
      }
      refreshLooks(now());
      requestRender();
    },
    /** @param {Slot} slot */
    hoverOf: (slot) => hands[slot].hover,
    /** @param {string} id */
    shoot(id) {
      const tg = byId(id);
      if (!tg || tg.heldBy) return false;
      tg.hits += 1;
      tg.hitUntil = now() + HIT_MS;
      refreshLooks(now());
      requestRender();
      setTimer(() => {
        // respawn somewhere else, away from the others
        pickSpot(tg, rng(seed * 31 + tg.hits * 7 + Number(id.slice(1))), targets.filter((t) => t !== tg));
        tg.hitUntil = 0;
        refreshLooks(now());
        requestRender();
      }, HIT_MS);
      return true;
    },
    /** @param {string} id @param {Slot} slot */
    grab(id, slot) {
      const tg = byId(id);
      const h = hands[slot];
      if (!tg || tg.heldBy || !h.ray) return false;
      const hit = h.hitPoint ?? h.ray.closestPointToPoint(tg.mesh.position, new THREE.Vector3());
      const dist = hit.distanceTo(h.ray.origin);
      tg.heldBy = slot;
      const offset = tg.mesh.position.clone().sub(h.ray.at(dist, new THREE.Vector3()));
      grip[slot] = { dist, offset: offset.applyQuaternion(camera.quaternion.clone().invert()) }; // view space
      refreshLooks(now());
      requestRender();
      return true;
    },
    /** @param {string} id */
    release(id) {
      const tg = byId(id);
      if (!tg || !tg.heldBy) return false;
      grip[tg.heldBy] = null;
      tg.heldBy = null;
      unplace(tg);
      refreshLooks(now());
      requestRender();
      return true;
    },
    relayout() {
      seed += 1;
      layout();
      requestRender();
    },
    /** @param {boolean} open @param {{id: string, label: string}[]} [items] */
    setMenu(open, items) {
      if (items) buildMenu(items);
      if (open && !menuGroup.visible) placeMenu();
      menuGroup.visible = open;
      for (const s of SLOTS) {
        hands[s].hover = null;
        hands[s].hitPoint = null;
      }
      menuHoverKey = '';
      refreshLooks(now());
      requestRender();
    },
    /** Camera stopped: hands and rays go away at once (targets stay). */
    clearHands() {
      lastHands = null;
      for (const s of SLOTS) {
        const h = hands[s];
        h.hand.hide();
        h.ray = null;
        h.hover = null;
        h.hitPoint = null;
        h.screen = null;
        h.dist = null;
        h.observed = false;
        h.beam.visible = h.dot.visible = h.spark.visible = false;
      }
      refreshLooks(now());
      requestRender();
    },
    /** @param {THREE.WebGLRenderer} renderer */
    render(renderer) {
      const t = now();
      let animating = false;
      for (const s of SLOTS) {
        const h = hands[s];
        if (h.hand.tick(t)) animating = true;
        drawRay(h, h.observed ? h.hand.getOpacity() : 0);
      }
      for (const [i, tg] of targets.entries()) {
        tg.mesh.rotation.x = 0.35 + Math.sin(t / 1400 + i) * 0.15;
        tg.mesh.rotation.y = t / 2200 + i * 0.9;
      }
      renderer.render(scene, camera);
      if (animating) requestRender(); // keep drawing until a fade has finished, even with no new frame
    },
    // ── inspection (debug panel, DEV evidence) ──
    getTargets() {
      return targets.map((tg) => {
        const v = tg.mesh.position.clone().project(camera);
        return {
          id: tg.id,
          screen: [((v.x + 1) / 2) * vw, ((1 - v.y) / 2) * vh],
          world: tg.mesh.position.toArray(),
          inFront: v.z < 1, // NDC z > 1 = behind the camera (screen is then mirrored, not meaningful)
          heldBy: tg.heldBy,
          hits: tg.hits,
          hitActive: now() < tg.hitUntil,
        };
      });
    },
    getMenu() {
      return {
        open: menuGroup.visible,
        items: menuItems.map((m) => {
          const w = m.mesh.getWorldPosition(new THREE.Vector3());
          const v = w.clone().project(camera);
          return { id: m.id, label: m.label, world: w.toArray(), screen: [((v.x + 1) / 2) * vw, ((1 - v.y) / 2) * vh] };
        }),
      };
    },
    /** Per hand: drawn or not, anchor on screen, what the ray hits, colour, display-only distance. */
    getCursors() {
      return Object.fromEntries(
        SLOTS.map((s) => {
          const h = hands[s];
          return [s, {
            visible: h.hand.group.visible,
            observed: h.observed,
            opacity: +h.hand.getOpacity().toFixed(3),
            screen: h.screen,
            hover: h.hover,
            color: h.color,
            glow: +h.glow.toFixed(3),
            tint: h.hand.getTint(),
            distM: h.dist === null ? null : +h.dist.toFixed(3),
            ray: h.ray ? { origin: h.ray.origin.toArray(), direction: h.ray.direction.toArray() } : null,
            hitPoint: h.hitPoint ? h.hitPoint.toArray() : null,
          }];
        }),
      );
    },
    /** Slots whose virtual hand is drawn now. */
    visibleHands() {
      return SLOTS.filter((s) => hands[s].hand.group.visible);
    },
    /** Screen px -> normalized frame point (inverse of the cover mapping). */
    screenToFrame(px, py) {
      return transform ? fromScreen(transform, px, py) : null;
    },
    /**
     * DEV evidence helper: the screen point where a hand's anchor must be so its ray goes through `world`,
     * at the slot's current (display-only) distance. Fixed-point solve; the shoulder moves with the hand.
     * @param {[number, number, number]} world @param {Slot} slot
     */
    aimScreen(world, slot) {
      const h = hands[slot];
      const depth = h.dist ?? 0.6;
      const goal = new THREE.Vector3(...world);
      let p = goal.clone().project(camera);
      let px = ((p.x + 1) / 2) * vw;
      let py = ((1 - p.y) / 2) * vh;
      const sh = new THREE.Vector3();
      for (let k = 0; k < 30; k++) {
        shoulderFor(px, sh);
        // point on the line shoulder -> goal at this depth along the view axis
        const d = v1.subVectors(goal, sh);
        const along = (depth - v2.subVectors(sh, camera.position).dot(camFwd)) / Math.max(1e-6, d.dot(camFwd));
        p = v2.copy(sh).addScaledVector(d, along).project(camera);
        px = ((p.x + 1) / 2) * vw;
        py = ((1 - p.y) / 2) * vh;
      }
      return [px, py];
    },
    dispose() {
      for (const g of [boxGeo, edgeGeo, shadowGeo, panelGeo, beamGeo, glowGeo, sky.geometry, floor.geometry]) g.dispose();
      /** @type {any} */ (sky.material).dispose();
      /** @type {any} */ (floor.material).dispose();
      for (const tg of targets) {
        tg.mat.dispose();
        tg.edgeMat.dispose();
        tg.shadowMat.dispose();
      }
      for (const s of SLOTS) {
        hands[s].hand.dispose();
        hands[s].beamMat.dispose();
        hands[s].dotMat.dispose();
        hands[s].sparkMat.dispose();
      }
      for (const m of menuItems) {
        m.mat.dispose();
        m.tex?.dispose();
      }
      landmarks.geometry.dispose();
      /** @type {any} */ (landmarks.material).dispose();
    },
  };
  return api;
}

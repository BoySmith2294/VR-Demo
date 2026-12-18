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
import { createPoseHand, poseFor } from './pose-hand.js';

/** @typedef {import('../core/contract/types.js').TrackingFrame} TrackingFrame */
/** @typedef {'Left'|'Right'} Slot */
/** @typedef {{kind: 'target'|'menu'|'bone'|'stand'|'model'|'plug'|'port', id: string} | null} Hover */
/**
 * A level shown instead of the targets (ขั้น 22, src/adapters/anatomy-stage.js; ขั้น 29 src/adapters/network-stage.js
 * picks 'plug' and 'port' too).
 * @typedef {{root: THREE.Object3D,
 *   pick: (r: THREE.Raycaster) => {kind: 'bone'|'stand'|'model', id: string, point: THREE.Vector3, distance: number} | null,
 *   update: (hands: Record<Slot, {hover: Hover, screen: [number, number] | null, ray: THREE.Ray | null}>, viewWidth: number, viewHeight: number, camera: THREE.PerspectiveCamera) => void,
 *   setPortrait: (v: boolean, halfAngle: number) => void, tick: (camera: THREE.Camera) => boolean,
 *   boneWorld: (id: string) => number[] | null, standWorld: () => number[],
 *   obstacles?: () => import('../core/vio/bounds.js').Obstacle[]}} SceneLevel
 * obstacles: what the eye may not walk into (src/core/vio/bounds.js); left out = the box around the level's root.
 */
/** The level stands this far in front of where the user looks (metres, on the floor). */
export const LEVEL_DIST = 2.3;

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
 * pinch or curl, so pinching to shoot or grab does not move the aim. (The old anchor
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

/**
 * Where the fingertips meet in a pinch (ขั้น 27), as a point on the drawn hand. Closed: between the two tips. Open: the
 * thumb is far out, so it is 0.55 of the way from the ray anchor to the index tip, which is where they will
 * meet: the point stays put while the fingers close.
 * @param {THREE.Vector3[]} p  21 points @param {THREE.Vector3} anchor @param {THREE.Vector3} out
 */
export function pinchPoint(p, anchor, out) {
  const r = p[4].distanceTo(p[8]) / Math.max(1e-6, p[5].distanceTo(p[17]));
  const closed = Math.min(1, Math.max(0, (1.2 - r) / 0.75));
  return out.copy(anchor).lerp(p[8], 0.55).lerp(tipMid.copy(p[4]).add(p[8]).multiplyScalar(0.5), closed);
}
const tipMid = new THREE.Vector3();
/** While the fingers close, the pinch point keeps the place on the hand it had this long ago (or less), ms. */
const CLOSING_MS = 500;
/** Fingers beside a thin bone still mean that bone: how far off, in parts of the view height. */
const BONE_REACH = [0.012, 0.024];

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

/** Ring around the fingertip that fills while the finger rests on a button (ขั้น 27). */
function makeRingMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: false,
    uniforms: { uProgress: { value: 0 } },
    vertexShader: /* glsl */ `
      varying vec2 vP;
      void main() { vP = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform float uProgress; varying vec2 vP;
      void main() {
        float r = length(vP);
        float band = smoothstep(0.62, 0.68, r) * (1.0 - smoothstep(0.92, 0.98, r));
        float turn = atan(vP.x, vP.y) / 6.2831853;
        float on = step(turn < 0.0 ? turn + 1.0 : turn, uProgress);
        gl_FragColor = vec4(mix(vec3(0.06, 0.08, 0.13), vec3(0.98, 0.8, 0.08), on), band * mix(0.55, 1.0, on));
      }`,
  });
}

// ── menu bar (canvas px; the plane is widthM metres wide) ──
export const MENU_BAR = Object.freeze({
  W: 1024, H: 300, widthM: 1.4,
  tipY: 6, tipH: 62, // label of the hovered button, above the bar
  barY: 82, barH: 124, // the dark pill
  statusW: 196, btn: 88, gap: 14, pad: 20, divider: 30,
  handleY: 240, handleW: 170, handleHit: 330, // grab handle under the bar
});
/** Our own icon colours (no app logos): one per action. */
const MENU_ICON_COLORS = {
  recenter: '#3b82f6', relayout: '#f97316', sound: '#8b5cf6', close: '#475569',
  anatomy: '#0d9488', anat_near: '#2563eb', anat_far: '#2563eb', anat_group: '#0ea5e9', anat_split: '#7c3aed', anat_reset: '#f59e0b', anat_quiz: '#16a34a', anat_exit: '#e11d48',
  network: '#0284c7', net_reset: '#f59e0b', net_exit: '#e11d48',
};
/** More buttons than this leave no room for the clock and hand dots: buttons that are big enough to hit come first. */
const MENU_STATUS_MAX = 7;
/** Width of the 4-button bar: wider bars (the level has more buttons) get smaller so a portrait phone sees them all. */
const MENU_FIT_W = layoutMenuBar(['recenter', 'relayout', 'sound', 'close']).w;

/** Where the pill and each button go for these ids (canvas px). 'close' gets a divider before it. statusX null = no status pill. */
export function layoutMenuBar(/** @type {string[]} */ ids) {
  const B = MENU_BAR;
  const n = ids.length;
  const closeAt = ids.indexOf('close');
  const status = n <= MENU_STATUS_MAX ? B.statusW + B.divider : 0;
  const w = B.pad * 2 + status + n * B.btn + Math.max(0, n - 1) * B.gap + (closeAt > 0 ? B.divider - B.gap : 0);
  const x = (B.W - w) / 2;
  const statusX = status ? x + B.pad : null;
  let cur = x + B.pad + status;
  const dividers = status ? [cur - B.divider / 2] : [];
  const cx = ids.map((id, i) => {
    if (i === closeAt && i > 0) {
      dividers.push(cur - B.gap + B.divider / 2);
      cur += B.divider - B.gap;
    }
    const c = cur + B.btn / 2;
    cur += B.btn + B.gap;
    return c;
  });
  return { x, w, statusX, cx, dividers };
}

/** One glyph, white, centred at (0,0), about 44 px across. */
function drawMenuGlyph(/** @type {CanvasRenderingContext2D} */ g, /** @type {string} */ id, /** @type {boolean} */ off, /** @type {string} */ label) {
  g.strokeStyle = g.fillStyle = '#ffffff';
  g.lineWidth = 5;
  g.lineCap = g.lineJoin = 'round';
  // the network level's buttons mean the same as the anatomy level's: same glyph
  if (id === 'net_reset') id = 'anat_reset';
  if (id === 'net_exit') id = 'anat_exit';
  g.beginPath();
  if (id === 'network') {
    // an RJ45 plug: a square head with a latch, the cable going down
    g.strokeRect(-14, -20, 28, 24);
    g.moveTo(-6, -20);
    g.lineTo(-6, -12);
    g.moveTo(0, -20);
    g.lineTo(0, -12);
    g.moveTo(6, -20);
    g.lineTo(6, -12);
    g.moveTo(-8, 4);
    g.lineTo(-8, 12);
    g.lineTo(8, 12);
    g.lineTo(8, 4);
    g.moveTo(0, 12);
    g.lineTo(0, 22);
    g.stroke();
  } else if (id === 'recenter') {
    g.arc(0, 0, 15, 0, Math.PI * 2);
    for (const [a, b, c, d] of [[0, -24, 0, -9], [0, 24, 0, 9], [-24, 0, -9, 0], [24, 0, 9, 0]]) {
      g.moveTo(a, b);
      g.lineTo(c, d);
    }
    g.stroke();
    g.beginPath();
    g.arc(0, 0, 4.5, 0, Math.PI * 2);
    g.fill();
  } else if (id === 'relayout') {
    // two arrows going round: "shuffle the scene"
    for (const s of [0, Math.PI]) {
      g.beginPath();
      g.arc(0, 0, 17, s + 0.35, s + Math.PI - 0.35);
      g.stroke();
      const a = s + Math.PI - 0.35;
      const px = Math.cos(a) * 17;
      const py = Math.sin(a) * 17;
      g.beginPath();
      g.moveTo(px - 9 * Math.cos(a - 0.9), py - 9 * Math.sin(a - 0.9));
      g.lineTo(px, py);
      g.lineTo(px - 9 * Math.cos(a + 0.9 + Math.PI / 2), py - 9 * Math.sin(a + 0.9 + Math.PI / 2));
      g.stroke();
    }
  } else if (id === 'sound') {
    g.moveTo(-20, -8);
    g.lineTo(-11, -8);
    g.lineTo(0, -18);
    g.lineTo(0, 18);
    g.lineTo(-11, 8);
    g.lineTo(-20, 8);
    g.closePath();
    g.fill();
    g.beginPath();
    if (off) {
      g.moveTo(7, -9);
      g.lineTo(21, 9);
      g.moveTo(21, -9);
      g.lineTo(7, 9);
    } else {
      g.arc(2, 0, 10, -0.9, 0.9);
      g.moveTo(2 + Math.cos(-0.9) * 18, Math.sin(-0.9) * 18);
      g.arc(2, 0, 18, -0.9, 0.9);
    }
    g.stroke();
  } else if (id === 'close') {
    g.moveTo(-13, -13);
    g.lineTo(13, 13);
    g.moveTo(13, -13);
    g.lineTo(-13, 13);
    g.stroke();
  } else if (id === 'anatomy') {
    // a bone: a shaft with two round knobs at each end
    g.lineWidth = 9;
    g.moveTo(-11, 11);
    g.lineTo(11, -11);
    g.stroke();
    for (const [x, y] of [[-12, 20], [-20, 12], [12, -20], [20, -12]]) {
      g.beginPath();
      g.arc(x, y, 7, 0, Math.PI * 2);
      g.fill();
    }
  } else if (id === 'anat_near' || id === 'anat_far') {
    // plus / minus: closer / away
    g.lineWidth = 8;
    g.moveTo(-19, 0);
    g.lineTo(19, 0);
    if (id === 'anat_near') {
      g.moveTo(0, -19);
      g.lineTo(0, 19);
    }
    g.stroke();
  } else if (id === 'anat_group') {
    // three stacked layers: "show one group"
    for (const dy of [10, 0, -10]) {
      g.beginPath();
      g.moveTo(-20, dy);
      g.lineTo(0, dy - 9);
      g.lineTo(20, dy);
      g.lineTo(0, dy + 9);
      g.closePath();
      if (dy === -10) g.fill();
      else g.stroke();
    }
  } else if (id === 'anat_split') {
    // four pieces: apart, or back together while the exploded view is on
    const d = off ? 8 : 14;
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      g.beginPath();
      g.roundRect(sx * d - 6.5, sy * d - 6.5, 13, 13, 3);
      g.fill();
    }
  } else if (id === 'anat_reset') {
    // one arrow going round: "back to the first angle"
    g.arc(0, 0, 17, -Math.PI * 0.85, Math.PI * 0.6);
    g.stroke();
    const a = -Math.PI * 0.85;
    const px = Math.cos(a) * 17;
    const py = Math.sin(a) * 17;
    g.beginPath();
    g.moveTo(px + 1, py - 11);
    g.lineTo(px, py);
    g.lineTo(px + 11, py + 2);
    g.stroke();
  } else if (id === 'anat_quiz') {
    if (off) {
      // playing: a stop square
      g.roundRect(-13, -13, 26, 26, 5);
      g.fill();
    } else {
      // magnifier: "find it"
      g.arc(-4, -4, 13, 0, Math.PI * 2);
      g.moveTo(5, 5);
      g.lineTo(18, 18);
      g.stroke();
    }
  } else if (id === 'anat_exit') {
    // door with an arrow going out
    g.moveTo(2, -20);
    g.lineTo(-16, -20);
    g.lineTo(-16, 20);
    g.lineTo(2, 20);
    g.moveTo(-4, 0);
    g.lineTo(21, 0);
    g.moveTo(13, -8);
    g.lineTo(21, 0);
    g.lineTo(13, 8);
    g.stroke();
  } else {
    g.font = "700 40px system-ui, 'Segoe UI', 'Noto Sans Thai', sans-serif";
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText((label || id).slice(0, 1), 0, 2);
  }
}

/**
 * Draw the bar: tooltip, pill, status (clock + seen hands), buttons, handle.
 * @param {HTMLCanvasElement} c
 * @param {{items: {id: string, label: string, off: boolean, cx: number}[], box: {x: number, w: number, statusX: number | null, dividers: number[]},
 *   hover: Set<string>, moving: boolean, clock: string, seen: boolean[]}} s
 */
function drawMenuBar(c, s) {
  const B = MENU_BAR;
  c.width = B.W;
  c.height = B.H;
  const g = /** @type {CanvasRenderingContext2D} */ (c.getContext('2d'));
  g.clearRect(0, 0, B.W, B.H);
  const font = (/** @type {number} */ px, w = 600) => `${w} ${px}px system-ui, 'Segoe UI', 'Noto Sans Thai', sans-serif`;
  const cy = B.barY + B.barH / 2;
  const barHover = s.moving || s.hover.has('bar') || s.hover.has('move');
  // pill
  g.save();
  g.shadowColor = 'rgba(0, 0, 0, 0.35)';
  g.shadowBlur = 18;
  g.shadowOffsetY = 6;
  const grad = g.createLinearGradient(0, B.barY, 0, B.barY + B.barH);
  grad.addColorStop(0, 'rgba(40, 46, 62, 0.96)');
  grad.addColorStop(1, 'rgba(20, 24, 34, 0.96)');
  g.fillStyle = grad;
  g.beginPath();
  g.roundRect(s.box.x, B.barY, s.box.w, B.barH, B.barH / 2);
  g.fill();
  g.restore();
  g.lineWidth = 3;
  g.strokeStyle = barHover ? 'rgba(255, 255, 255, 0.55)' : 'rgba(255, 255, 255, 0.14)';
  g.beginPath();
  g.roundRect(s.box.x + 1.5, B.barY + 1.5, s.box.w - 3, B.barH - 3, B.barH / 2);
  g.stroke();
  // status pill: clock + one dot per hand (lit when the camera sees it)
  const { statusX } = s.box;
  g.textBaseline = 'middle';
  if (statusX !== null) {
    g.fillStyle = 'rgba(255, 255, 255, 0.08)';
    g.beginPath();
    g.roundRect(statusX, cy - 34, B.statusW, 68, 34);
    g.fill();
    g.fillStyle = '#f8fafc';
    g.font = font(34, 650);
    g.textAlign = 'left';
    g.fillText(s.clock, statusX + 22, cy + 1);
    s.seen.forEach((on, i) => {
      g.fillStyle = on ? '#34d399' : 'rgba(255, 255, 255, 0.25)';
      g.beginPath();
      g.arc(statusX + B.statusW - 44 + i * 22, cy, 7, 0, Math.PI * 2);
      g.fill();
    });
  }
  // dividers
  g.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  g.lineWidth = 3;
  for (const x of s.box.dividers) {
    g.beginPath();
    g.moveTo(x, cy - 30);
    g.lineTo(x, cy + 30);
    g.stroke();
  }
  // buttons
  for (const it of s.items) {
    const hov = s.hover.has(it.id);
    const size = hov ? B.btn + 8 : B.btn;
    const y = cy - (hov ? 4 : 0);
    g.save();
    g.translate(it.cx, y);
    const col = MENU_ICON_COLORS[/** @type {keyof typeof MENU_ICON_COLORS} */ (it.id)] ?? '#6366f1';
    const bg = g.createLinearGradient(0, -size / 2, 0, size / 2);
    bg.addColorStop(0, col);
    bg.addColorStop(1, shade(col, -0.25));
    g.fillStyle = it.id === 'sound' && it.off ? '#4b5563' : (it.id === 'anat_quiz' || it.id === 'anat_split') && it.off ? '#dc2626' : bg;
    g.beginPath();
    g.roundRect(-size / 2, -size / 2, size, size, 24);
    g.fill();
    if (hov) {
      g.lineWidth = 5;
      g.strokeStyle = '#ffffff';
      g.stroke();
    }
    drawMenuGlyph(g, it.id, it.off, it.label);
    g.restore();
    if (hov) {
      // label above the bar
      g.font = font(32);
      const tw = g.measureText(it.label).width + 44;
      const tx = Math.max(4, Math.min(B.W - tw - 4, it.cx - tw / 2));
      g.fillStyle = 'rgba(15, 18, 26, 0.92)';
      g.beginPath();
      g.roundRect(tx, B.tipY, tw, B.tipH, B.tipH / 2);
      g.fill();
      g.fillStyle = '#f8fafc';
      g.textAlign = 'center';
      g.fillText(it.label, tx + tw / 2, B.tipY + B.tipH / 2 + 1);
    }
  }
  // handle: a short pill under the bar; brighter and wider while aimed at or carried
  const hw = s.moving || s.hover.has('move') ? B.handleW + 40 : B.handleW;
  g.fillStyle = s.moving ? '#facc15' : s.hover.has('move') ? 'rgba(255, 255, 255, 0.95)' : 'rgba(30, 36, 50, 0.75)';
  g.beginPath();
  g.roundRect(B.W / 2 - hw / 2, B.handleY - 9, hw, 18, 9);
  g.fill();
  if (s.moving || s.hover.has('move')) {
    g.font = font(30);
    g.textAlign = 'center';
    g.fillStyle = 'rgba(15, 18, 26, 0.85)';
    g.beginPath();
    g.roundRect(B.W / 2 - 130, B.handleY + 14, 260, 44, 22);
    g.fill();
    g.fillStyle = '#f8fafc';
    g.fillText(s.moving ? 'กำลังย้าย…' : 'หยิกเพื่อย้าย', B.W / 2, B.handleY + 37);
  }
}
/** #rrggbb lighter (+) or darker (-). */
function shade(/** @type {string} */ hex, /** @type {number} */ k) {
  const n = parseInt(hex.slice(1), 16);
  const f = (/** @type {number} */ v) => Math.round(Math.max(0, Math.min(255, k < 0 ? v * (1 + k) : v + (255 - v) * k)));
  return `rgb(${f(n >> 16)}, ${f((n >> 8) & 255)}, ${f(n & 255)})`;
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
  /** Home: where the eye starts and where a VIO reset brings it back (VIO_CONFIG.bounds.home). */
  const HOME = new THREE.Vector3(0, EYE, 0);
  /**
   * Placement frame: an eye at `origin` facing `yaw` at the default downward tilt (objects are placed in it).
   * The origin is where the eye was when the object was placed, so walking away does not drag objects along.
   */
  const frame = new THREE.Object3D();
  frame.position.copy(camera.position);
  frame.rotation.order = 'YXZ';
  function setFrame(/** @type {number} */ yaw, /** @type {THREE.Vector3} */ origin = camera.position) {
    frame.position.copy(origin);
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
  /** Two-hand view zoom (vr-controller): a narrower eye, so hands are drawn at the same size on screen. */
  let viewZoom = 1;
  const fPx = () => (vh / 2 / halfTan) * viewZoom; // focal length of the virtual eye, in screen px

  // ── targets ──
  const boxGeo = new THREE.BoxGeometry(BOX, BOX, BOX);
  const edgeGeo = new THREE.EdgesGeometry(boxGeo);
  const shadowGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  /**
   * @typedef {{id: string, mesh: THREE.Mesh, mat: THREE.MeshStandardMaterial, edgeMat: THREE.LineBasicMaterial,
   *   shadow: THREE.Mesh, shadowMat: THREE.ShaderMaterial,
   *   frac: [number, number], dist: number, yaw: number, origin: THREE.Vector3, heldBy: Slot | null, hitUntil: number, hits: number}} Target
   * frac/dist are relative to the placement frame at `origin` facing `yaw` (not to the current view): the object is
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
    targets.push({ id: `t${i}`, mesh, mat, edgeMat, shadow, shadowMat, frac: [0, 0], dist: 2.5, yaw: 0, origin: camera.position.clone(), heldBy: null, hitUntil: 0, hits: 0 });
  }
  const byId = (/** @type {string} */ id) => targets.find((t) => t.id === id) ?? null;
  const tmp = new THREE.Vector3();

  /** Frame-relative spot (fractions of the visible half-size at distance `dist`) -> world. Fits portrait too. */
  function place(/** @type {Target} */ tg) {
    const halfH = tg.dist * halfTan;
    tmp.set(tg.frac[0] * halfH * camera.aspect, tg.frac[1] * halfH, -tg.dist);
    tg.mesh.position.copy(setFrame(tg.yaw, tg.origin).localToWorld(tmp));
    syncShadow(tg);
  }
  /** Back from world to frame fractions after a drag, so a resize keeps the object where it was dropped. */
  function unplace(/** @type {Target} */ tg) {
    tg.yaw = lookYaw;
    tg.origin.copy(camera.position);
    setFrame(tg.yaw).worldToLocal(tmp.copy(tg.mesh.position));
    tg.dist = Math.max(0.6, -tmp.z);
    const halfH = tg.dist * halfTan;
    tg.frac = [tmp.x / (halfH * camera.aspect), tmp.y / halfH];
  }
  function syncShadow(/** @type {Target} */ tg) {
    const p = tg.mesh.position;
    const h = Math.max(0, p.y);
    tg.shadow.position.set(p.x, 0.004, p.z);
    tg.shadow.scale.setScalar(BOX * (1.5 + h * 0.35) * tg.mesh.scale.x);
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
    tg.yaw = lookYaw; // new spots appear where the user looks now, in front of where the user stands now
    tg.origin.copy(camera.position);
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
   * @typedef {{hand: ReturnType<typeof createVirtualHand> & {setGesture?: (name: string) => void}, pts: THREE.Vector3[], dist: number | null, lastTs: number,
   *   beam: THREE.Mesh, beamMat: THREE.ShaderMaterial, dot: THREE.Mesh, dotMat: THREE.ShaderMaterial,
   *   spark: THREE.Mesh, sparkMat: THREE.ShaderMaterial,
   *   ring: THREE.Mesh, ringMat: THREE.ShaderMaterial, direct: boolean, pointing: boolean, poke: string | null, tip: string | null,
   *   pinch: THREE.Vector3, open: {at: THREE.Vector3, gap: number, ts: number} | null,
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
    const ringMat = makeRingMaterial();
    const ring = new THREE.Mesh(glowGeo, ringMat);
    ring.renderOrder = 42;
    ring.visible = false;
    scene.add(hand.group, beam, dot, spark, ring);
    hands[slot] = {
      hand, pts: Array.from({ length: 21 }, () => new THREE.Vector3()), dist: null, lastTs: 0,
      beam, beamMat, dot, dotMat, spark, sparkMat, ring, ringMat, direct: false, pointing: false, poke: null, tip: null, pinch: new THREE.Vector3(), open: null,
      ray: null, rayObj: new THREE.Ray(), anchor: new THREE.Vector3(), hover: null, hitPoint: null, screen: null, color: CURSOR_COLORS.none, glow: 0, observed: false,
    };
  }
  /**
   * Held thing: distance along the carrying ray, offset of the thing and of the grabbed point from there, kept from the
   * grab (no jump). fingers: taken with the fingertips on it, so it moves on screen exactly as the hand does.
   * @typedef {{dist: number, offset: THREE.Vector3, at: THREE.Vector3, fingers: boolean}} Grip
   */
  /** @type {Record<Slot, Grip | null>} */
  const grip = { Left: null, Right: null };

  /** @type {SceneLevel | null} level shown instead of the targets */
  let level = null;

  const halfView = () => Math.atan(Math.tan((FOV * Math.PI) / 360) * camera.aspect);
  // pinch: where that hand's fingertips meet (ขั้น 29: the network level puts the held plug there)
  const levelHand = (/** @type {Slot} */ s) => ({ hover: hands[s].hover, screen: hands[s].screen, ray: hands[s].ray, pinch: hands[s].ray ? hands[s].pinch : null });

  // ── menu ──
  const menuGroup = new THREE.Group();
  menuGroup.visible = false;
  scene.add(menuGroup);
  /** The menu opens in front of where the user looks, then stays there (world-locked like the rest). */
  function placeMenu() {
    camera.updateMatrixWorld();
    // in a level the bar goes low and a little closer, in front of the skeleton's knees. Not lower: a finger that
    // presses it comes from below, and its hand must still be in the camera's view
    if (level) tmp.set(0, -0.40, -1.3);
    else tmp.set(0, -0.08, -MENU_DIST);
    menuGroup.position.copy(camera.localToWorld(tmp));
    menuGroup.quaternion.copy(camera.quaternion);
  }
  placeMenu();
  // Menu bar (ขั้น 19): one dark pill floating in 3D, drawn on one canvas (our own icons, drawn in code):
  // a status pill (clock + which hands are seen), a row of round-cornered icon buttons, and a grab handle
  // under it. The ray picks a part by where it hits the canvas (uv). Pinch the handle to carry the bar; it stays world-locked where it is let go.
  const MB = MENU_BAR;
  const menuGeo = new THREE.PlaneGeometry(MB.widthM, (MB.widthM * MB.H) / MB.W);
  const menuCanvas = typeof document !== 'undefined' ? document.createElement('canvas') : null;
  const menuTex = menuCanvas ? new THREE.CanvasTexture(menuCanvas) : null;
  if (menuTex) {
    menuTex.colorSpace = THREE.SRGBColorSpace;
    menuTex.anisotropy = 4;
  }
  const menuMat = new THREE.MeshBasicMaterial({ map: menuTex, color: 0xffffff, transparent: true, fog: false, depthWrite: false });
  const menuMesh = new THREE.Mesh(menuGeo, menuMat);
  menuMesh.renderOrder = 15;
  menuGroup.add(menuMesh);
  /** @type {{id: string, label: string, off: boolean, cx: number}[]} buttons, cx = centre x in canvas px */
  let menuItems = [];
  let menuBox = { x: 0, w: 0, statusX: /** @type {number | null} */ (0), dividers: /** @type {number[]} */ ([]) };
  /** @param {{id: string, label: string, off?: boolean}[]} items */
  function buildMenu(items) {
    const lay = layoutMenuBar(items.map((i) => i.id));
    menuItems = items.map((it, i) => ({ id: it.id, label: it.label, off: !!it.off, cx: lay.cx[i] }));
    menuBox = { x: lay.x, w: lay.w, statusX: lay.statusX, dividers: lay.dividers };
    menuDrawKey = '';
    fitMenu();
  }
  /** A portrait phone still sees the whole bar (a wider bar gets smaller). */
  function fitMenu() {
    menuGroup.scale.setScalar(Math.min(1, camera.aspect * 1.5 * (MENU_FIT_W / Math.max(MENU_FIT_W, menuBox.w))));
  }
  /** Canvas px -> menu-local metres. */
  const menuLocal = (/** @type {number} */ x, /** @type {number} */ y, out = new THREE.Vector3()) => {
    const k = MB.widthM / MB.W;
    return out.set((x - MB.W / 2) * k, (MB.H / 2 - y) * k, 0.002);
  };
  /** What a ray hit at uv is: a button id, 'bar' (the pill around the buttons), 'move' (handle) or null. */
  function menuPartAt(/** @type {THREE.Vector2} */ uv) {
    const x = uv.x * MB.W;
    const y = (1 - uv.y) * MB.H;
    if (y >= MB.barY && y <= MB.barY + MB.barH && x >= menuBox.x && x <= menuBox.x + menuBox.w) {
      const cy = MB.barY + MB.barH / 2;
      for (const it of menuItems) if (Math.abs(x - it.cx) <= (MB.btn + MB.gap) / 2 && Math.abs(y - cy) <= MB.btn / 2 + 14) return it.id;
      return 'bar';
    }
    if (y >= MB.handleY - 24 && y <= MB.H && Math.abs(x - MB.W / 2) <= MB.handleHit / 2) return 'move';
    return null;
  }
  /** @type {(Grip & {slot: Slot}) | null} who carries the bar */
  let menuGrip = null;
  let menuDrawKey = '';
  /** Redraw only when what it shows changed (hover, carry, minute, seen hands). */
  function syncMenuLook() {
    if (!menuGroup.visible) return;
    const hov = SLOTS.map((s) => (hands[s].hover?.kind === 'menu' ? hands[s].hover?.id : '')).filter(Boolean);
    const d = new Date();
    const clock = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const seen = SLOTS.map((s) => (hands[s].observed ? '1' : '0')).join('');
    const key = [hov.join(','), menuGrip ? 'm' : '', clock, seen, menuItems.map((i) => `${i.id}${i.label}${i.off}`).join('|')].join(';');
    if (key === menuDrawKey) return;
    menuDrawKey = key;
    if (!menuCanvas) return;
    drawMenuBar(menuCanvas, { items: menuItems, box: menuBox, hover: new Set(hov), moving: !!menuGrip, clock, seen: SLOTS.map((s) => hands[s].observed) });
    if (menuTex) menuTex.needsUpdate = true;
    requestRender();
  }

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

  /** The ray from the eye through a point of the drawn hand: what that point covers on screen. */
  const eyeRay = new THREE.Ray();
  const throughHand = (/** @type {THREE.Vector3} */ p) => {
    eyeRay.origin.copy(camera.position);
    eyeRay.direction.subVectors(p, camera.position).normalize();
    return eyeRay;
  };
  /** Where a grip is now: the point at its distance on the pointer ray, or on the eye's ray through the palm. */
  const gripEnd = (/** @type {HandSlot} */ h, /** @type {{dist: number, fingers: boolean}} */ g, out = new THREE.Vector3()) =>
    (g.fingers ? throughHand(h.anchor) : /** @type {THREE.Ray} */ (h.ray)).at(g.dist, out);
  /** @param {HandSlot} h @param {THREE.Vector3} thing  its position @param {number} [min] @param {number} [max] @returns {Grip} */
  function takeGrip(h, thing, min = 0, max = Infinity) {
    const ray = /** @type {THREE.Ray} */ (h.ray);
    const hit = h.hitPoint ?? ray.closestPointToPoint(thing, new THREE.Vector3());
    const fingers = h.direct;
    const dist = Math.max(min, Math.min(max, hit.distanceTo(fingers ? camera.position : ray.origin)));
    const end = gripEnd(h, { dist, fingers });
    const toView = camera.quaternion.clone().invert(); // offsets in view space: a carried thing turns with the view
    return { dist, fingers, offset: thing.clone().sub(end).applyQuaternion(toView), at: hit.clone().sub(end).applyQuaternion(toView) };
  }
  const isVague = (/** @type {NonNullable<Hover>} */ v) => v.kind === 'model' || (v.kind === 'menu' && v.id === 'bar');

  /**
   * What a hand acts on (ขั้น 27): the thing its fingertips cover on screen, or else what its pointer ray hits. So a
   * pinch right on a thing takes that thing, and an empty spot under the fingers still leaves the ray to aim with.
   * Between two buttons or two bones under the fingers, a ray that does hit one is the better answer.
   * @param {Slot} slot @returns {Hover}
   */
  function pick(slot) {
    const h = hands[slot];
    h.hitPoint = null;
    h.direct = false;
    h.poke = h.tip = null;
    if (!h.ray) return null;
    // a hand that carries something keeps it, wherever its fingers are
    const g = menuGrip?.slot === slot ? menuGrip : grip[slot];
    if (g) {
      h.hitPoint = gripEnd(h, g).add(v2.copy(g.at).applyQuaternion(camera.quaternion));
      return g === menuGrip ? { kind: 'menu', id: 'move' } : { kind: 'target', id: /** @type {Target} */ (targets.find((t) => t.heldBy === slot)).id };
    }
    const take = (/** @type {{hover: NonNullable<Hover>, point: THREE.Vector3} | null} */ hit, /** @type {boolean} */ direct) => {
      h.hitPoint = hit?.point ?? null;
      h.direct = direct;
      return hit?.hover ?? null;
    };
    if (menuGroup.visible) {
      raycaster.ray.copy(throughHand(h.pts[8]));
      raycaster.far = 30;
      const on = raycaster.intersectObject(menuMesh, false)[0];
      const id = on?.uv ? menuPartAt(on.uv) : null;
      if (id && id !== 'move') {
        if (id !== 'bar') h.tip = id;
        if (h.pointing) {
          h.poke = h.tip;
          return take({ hover: { kind: 'menu', id }, point: on.point.clone() }, true);
        }
      }
    }
    let under = pickAlong(throughHand(h.pinch), slot);
    if (under?.hover.kind === 'model') under = boneBeside(h.pinch) ?? under;
    if (under && !isVague(under.hover)) return take(under, true);
    const far = pickAlong(h.ray, slot);
    if (!under) return take(far, false);
    const better = far && !isVague(far.hover) && (far.hover.kind === 'menu' || under.hover.kind === 'model');
    return better ? take(far, false) : take(under, true);
  }

  /**
   * Where the fingertips of this hand meet, updated once per frame. Closing moves the tips a little, and that must not
   * slide off what they were on: until CLOSING_MS after the fingers started to close, the point moves with the palm only.
   * @param {HandSlot} h @param {number} ts
   */
  function trackPinch(h, ts) {
    pinchPoint(h.pts, h.anchor, h.pinch);
    const gap = h.pts[4].distanceTo(h.pts[8]) / Math.max(1e-6, h.pts[5].distanceTo(h.pts[17]));
    const o = h.open;
    if (o && gap < 0.9 * o.gap && ts - o.ts <= CLOSING_MS) h.pinch.copy(o.at).applyQuaternion(camera.quaternion).add(h.anchor);
    else h.open = { at: h.pinch.clone().sub(h.anchor).applyQuaternion(qView.copy(camera.quaternion).invert()), gap, ts };
  }
  const qView = new THREE.Quaternion();

  /** The level's bone closest beside a point on the hand. @param {THREE.Vector3} p */
  function boneBeside(p) {
    const at = new THREE.Vector3();
    const viewH = 2 * p.distanceTo(camera.position) * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    for (const reach of BONE_REACH) {
      for (let k = 0; k < 8; k++) {
        const a = (k * Math.PI) / 4;
        at.set(Math.cos(a), Math.sin(a), 0).multiplyScalar(reach * viewH).applyQuaternion(camera.quaternion).add(p);
        raycaster.ray.copy(throughHand(at));
        raycaster.far = 30;
        const hit = level?.pick(raycaster);
        if (hit?.kind === 'bone') return { hover: { kind: hit.kind, id: hit.id }, point: hit.point.clone() };
      }
    }
    return null;
  }

  /** The first thing on a ray. @param {THREE.Ray} ray @param {Slot} slot @returns {{hover: NonNullable<Hover>, point: THREE.Vector3} | null} */
  function pickAlong(ray, slot) {
    raycaster.ray.copy(ray);
    raycaster.far = 30;
    // the menu bar stays open next to the scene: the nearer of bar and target wins
    const menuHit = menuGroup.visible ? (raycaster.intersectObject(menuMesh, false)[0] ?? null) : null;
    const menuId = menuHit?.uv ? menuPartAt(menuHit.uv) : null;
    const onMenu = () => ({ hover: { kind: /** @type {const} */ ('menu'), id: /** @type {string} */ (menuId) }, point: /** @type {any} */ (menuHit).point.clone() });
    if (level) {
      // the level replaces the targets. The bar always wins there: the model can be pulled in front of it,
      // and the bar is drawn over the model then (setLevel), so what you see is what you press
      if (menuId) return onMenu();
      const lh = level.pick(raycaster);
      return lh ? { hover: { kind: lh.kind, id: lh.id }, point: lh.point.clone() } : null;
    }
    const free = targets.filter((t) => !t.heldBy || t.heldBy === slot);
    const hit = raycaster.intersectObjects(free.map((t) => t.mesh), false)[0];
    if (menuId && (!hit || /** @type {any} */ (menuHit).distance <= hit.distance)) return onMenu();
    return hit ? { hover: { kind: 'target', id: hit.object.userData.id }, point: hit.point.clone() } : null;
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
    syncMenuLook();
  }

  /** Beam from the anchor to the hit point (or a fading length), hit glow on the object. */
  function drawRay(/** @type {HandSlot} */ h, opacity) {
    if (!h.ray || opacity <= 0.01) {
      h.beam.visible = h.dot.visible = false;
      return;
    }
    const len = h.hitPoint ? h.hitPoint.distanceTo(h.ray.origin) : RAY_LEN;
    qBeam.setFromUnitVectors(UP, h.hitPoint ? v1.subVectors(h.hitPoint, h.ray.origin).normalize() : h.ray.direction);
    h.beam.position.copy(h.ray.origin);
    h.beam.quaternion.copy(qBeam);
    h.beam.scale.set(1, len, 1);
    h.beamMat.uniforms.uColor.value.setHex(h.color);
    h.beamMat.uniforms.uOpacity.value = opacity * (h.hitPoint ? 1 : 0.6);
    h.beamMat.uniforms.uFadeEnd.value = h.hitPoint ? 1.6 : 1; // reaches the object, fades out in empty space
    h.beam.visible = !h.direct; // the fingers are on it: the dot is enough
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
  /** @type {{frame: TrackingFrame, active: any, pointing: any} | null} */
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
      if (lastHands) api.updateHands(lastHands.frame, lastHands.active, lastHands.pointing);
      else requestRender();
    },
    getLook: () => ({ yaw: lookYaw, pitch: camera.rotation.x }),
    /**
     * Move the eye (visual-inertial movement, src/core/vio/; clamped first). Like setLook: objects stay where they
     * are in the world; hands, rays and anything held come along, because they hang off the camera.
     * @param {number} x @param {number} y @param {number} z  metres, world
     */
    setPosition(x, y, z) {
      camera.position.set(x, y, z);
      sky.position.copy(camera.position); // the sky dome is "at infinity": it travels with the eye
      camera.updateMatrixWorld();
      if (lastHands) api.updateHands(lastHands.frame, lastHands.active, lastHands.pointing);
      else requestRender();
    },
    /** @returns {[number, number, number]} */
    getPosition: () => /** @type {[number, number, number]} */ (camera.position.toArray()),
    /** @returns {[number, number, number]} */
    getHome: () => /** @type {[number, number, number]} */ (HOME.toArray()),
    /**
     * What the eye may not walk into: the boxes (not one being carried), or the open level's model.
     * @returns {import('../core/vio/bounds.js').Obstacle[]}
     */
    getObstacles() {
      if (level) {
        if (level.obstacles) return level.obstacles();
        level.root.updateMatrixWorld(true);
        const b = new THREE.Box3().setFromObject(level.root);
        return b.isEmpty() ? [] : [{ kind: 'box', min: b.min.toArray(), max: b.max.toArray() }];
      }
      return targets
        .filter((tg) => !tg.heldBy && tg.mesh.visible)
        .map((tg) => {
          const h = BOX * 0.75 * tg.mesh.scale.x; // a turning box reaches past its half side
          const p = tg.mesh.position;
          return { kind: 'box', min: [p.x - h, p.y - h, p.z - h], max: [p.x + h, p.y + h, p.z + h] };
        });
    },
    /** @param {import('../core/contract/types.js').ViewportMapping} mapping */
    setViewport(mapping) {
      transform = computeTransform(mapping);
      vw = Math.max(1, mapping.viewWidth);
      vh = Math.max(1, mapping.viewHeight);
      camera.aspect = vw / vh;
      camera.updateProjectionMatrix();
      fitMenu();
      level?.setPortrait(camera.aspect < 1, halfView());
      for (const tg of targets) if (!tg.heldBy) place(tg);
      requestRender();
    },
    /**
     * Hands, rays, hover and held objects for this frame. Call before handling the frame's events.
     * @param {TrackingFrame} frame
     * @param {{Left: {name: string, fistHold: boolean} | null, Right: {name: string, fistHold: boolean} | null}} active
     * @param {{Left: boolean, Right: boolean}} [pointing]  hands with a pointing index finger (it can press a button)
     */
    updateHands(frame, active, pointing = { Left: false, Right: false }) {
      lastHands = { frame, active, pointing };
      // Ray picking reads world matrices; boxes may have moved (respawn, layout) since the last draw.
      scene.updateMatrixWorld();
      for (const slot of SLOTS) {
        const out = slot === 'Left' ? frame.left : frame.right;
        const h = hands[slot];
        const lm = out.landmarks;
        h.pointing = pointing[slot];
        h.observed = !!(transform && out.state !== 'LOST' && out.isObserved && lm && lm.length === 21);
        if (!h.observed) {
          // not seen this frame: fade the drawn hand away, no ray, nothing hovered
          h.hand.setPresent(false);
          h.ray = null;
          h.hover = null;
          h.hitPoint = null;
          h.poke = h.tip = null;
          h.direct = false;
          h.screen = null;
          h.spark.visible = h.ring.visible = false;
          if (out.state === 'LOST') h.dist = h.open = null; // a new hand starts its own estimate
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
        // depth of each point: MediaPipe's world landmarks (metres) when there are any. Its image z is weak, and a
        // palm seen edge-on with no depth has no width: the model flipped as the hand turned (phone test 2026-12-18).
        const wl = out.worldLandmarks?.length === 21 ? out.worldLandmarks : null;
        for (let i = 0; i < 21; i++) {
          let [px, py] = toScreen(t, lm[i].x, lm[i].y);
          px = sx + (px - sx) * k;
          py = sy + (py - sy) * k;
          const depth = h.dist + (wl ? (wl[i].z - wl[0].z) * k : (lm[i].z - lm[0].z) * t.wPx * metresPerPx);
          screenToWorld(px, py, depth, h.pts[i]);
        }
        h.glow = pinchGlow(h.pts);
        const a = active[slot];
        h.color = CURSOR_COLORS[a ? (a.fistHold ? 'fist_hold' : a.name) : 'none'] ?? CURSOR_COLORS.none;
        h.hand.setPose(h.pts, h.glow, k);
        h.hand.setGesture?.(poseFor(a, pointing[slot]));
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
        trackPinch(h, frame.timestampMs);
        const g = grip[slot];
        const held = targets.find((x) => x.heldBy === slot);
        if (held && g) {
          // offset is kept in view space: a carried box turns with the view, no sideways slide
          gripEnd(h, g, held.mesh.position).add(v2.copy(g.offset).applyQuaternion(camera.quaternion));
          syncShadow(held);
        }
        if (menuGrip?.slot === slot) {
          // carried bar: same rule as a held box, and it keeps facing the eye (no roll)
          gripEnd(h, menuGrip, menuGroup.position).add(v2.copy(menuGrip.offset).applyQuaternion(camera.quaternion));
          menuGroup.lookAt(camera.position);
          menuGroup.updateMatrixWorld();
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
      level?.update({ Left: levelHand('Left'), Right: levelHand('Right') }, vw, vh, camera);
      refreshLooks(now());
      requestRender();
    },
    /** @param {Slot} slot */
    hoverOf: (slot) => hands[slot].hover,
    /** The thing is under that hand's fingertips (not only on its ray). @param {Slot} slot */
    isDirect: (slot) => hands[slot].direct,
    /** The menu button under that hand's pointing fingertip, or null. @param {Slot} slot */
    pokeOf: (slot) => hands[slot].poke,
    /** The menu button under that hand's index fingertip, whatever its shape. @param {Slot} slot */
    tipOn: (slot) => hands[slot].tip,
    /** Ring at the fingertip, 0 = none, 1 = pressed. @param {Slot} slot @param {number} v */
    setPokeProgress(slot, v) {
      const h = hands[slot];
      h.ring.visible = v > 0 && !!h.hitPoint;
      if (!h.ring.visible) return;
      h.ring.position.copy(/** @type {THREE.Vector3} */ (h.hitPoint));
      h.ring.quaternion.copy(camera.quaternion);
      h.ring.scale.setScalar(0.085 * h.ring.position.distanceTo(camera.position));
      h.ringMat.uniforms.uProgress.value = Math.min(1, v);
      requestRender();
    },
    /** The 21 drawn points of that hand (world), for checks. @param {Slot} slot */
    handPoints: (slot) => hands[slot].pts,
    /** What that hand points at with its index finger: the button under the fingertip, else what its ray hits.
     *  null when the hand does not point. @param {Slot} slot */
    pointAt(slot) {
      const h = hands[slot];
      if (!h.observed || !h.pointing) return null;
      return h.poke ? { kind: 'menu', id: h.poke } : h.hover;
    },
    /** Distance between the two hands on screen, in view heights (null unless both are seen). */
    handsGap() {
      const a = hands.Left.observed ? hands.Left.screen : null;
      const b = hands.Right.observed ? hands.Right.screen : null;
      return a && b ? Math.hypot(a[0] - b[0], a[1] - b[1]) / vh : null;
    },
    getZoom: () => viewZoom,
    /** @param {number} z  1 = normal view */
    setZoom(z) {
      viewZoom = Math.max(1, z);
      camera.zoom = viewZoom;
      camera.updateProjectionMatrix();
      if (lastHands) api.updateHands(lastHands.frame, lastHands.active, lastHands.pointing);
      requestRender();
    },
    /** @param {string} id */
    getTargetScale: (id) => targets.find((t) => t.id === id)?.mesh.scale.x ?? 1,
    /** @param {string} id @param {number} k */
    setTargetScale(id, k) {
      const tg = targets.find((t) => t.id === id);
      if (!tg) return;
      tg.mesh.scale.setScalar(k);
      syncShadow(tg);
      requestRender();
    },
    /** Where that hand's ray hits (world), or null. @param {Slot} slot */
    hitPointOf: (slot) => hands[slot].hitPoint?.clone() ?? null,
    /**
     * Show a level instead of the targets (null = back to the targets). It stands LEVEL_DIST in front of
     * where the user looks now, on the floor, facing the user, and stays there (world-locked). The menu bar
     * moves low so it does not cover it.
     * @param {SceneLevel | null} lv
     */
    setLevel(lv) {
      if (lv === level) return;
      if (level) scene.remove(level.root);
      level = lv;
      menuMat.depthTest = !lv; // in a level the bar is drawn over a model pulled close
      if (lv) {
        lv.root.position.set(camera.position.x - Math.sin(lookYaw) * LEVEL_DIST, 0, camera.position.z - Math.cos(lookYaw) * LEVEL_DIST);
        lv.root.rotation.set(0, lookYaw, 0);
        lv.setPortrait(camera.aspect < 1, halfView());
        scene.add(lv.root);
      }
      for (const tg of targets) {
        if (lv && tg.heldBy) api.release(tg.id);
        tg.mesh.visible = tg.shadow.visible = !lv;
      }
      if (!menuGrip) placeMenu();
      scene.updateMatrixWorld();
      for (const s of SLOTS) {
        const h = hands[s];
        h.hover = h.ray ? pick(s) : null;
      }
      refreshLooks(now());
      requestRender();
    },
    getLevel: () => level,
    /**
     * DEV evidence: world point of a level part ('bone' id or 'stand').
     * @param {'bone'|'stand'} kind @param {string} [id]
     */
    levelWorld(kind, id) {
      if (!level) return null;
      return kind === 'stand' ? level.standWorld() : level.boneWorld(/** @type {string} */ (id));
    },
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
      tg.heldBy = slot;
      grip[slot] = takeGrip(h, tg.mesh.position);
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
      if (!open) menuGrip = null;
      menuGroup.visible = open;
      for (const s of SLOTS) {
        hands[s].hover = null;
        hands[s].hitPoint = null;
      }
      menuDrawKey = '';
      // hover again at once (the items or the place changed), so a pick right after does not miss
      if (lastHands && open) {
        scene.updateMatrixWorld();
        for (const s of SLOTS) if (hands[s].ray) hands[s].hover = pick(s);
      }
      refreshLooks(now());
      requestRender();
    },
    /**
     * Start carrying the menu bar with this hand's ray (the ray must be on the bar). It follows the ray
     * at the grab distance, like a held box, until releaseMenu().
     * @param {Slot} slot
     */
    grabMenu(slot) {
      const h = hands[slot];
      if (!menuGroup.visible || menuGrip || !h.ray) return false;
      menuGrip = { slot, ...takeGrip(h, menuGroup.position, 0.5, 4) };
      h.hover = { kind: 'menu', id: 'move' };
      refreshLooks(now());
      requestRender();
      return true;
    },
    /** Let go of the menu bar: it stays where it is (world-locked). */
    releaseMenu() {
      if (!menuGrip) return false;
      menuGrip = null;
      refreshLooks(now());
      requestRender();
      return true;
    },
    /** Camera stopped: hands and rays go away at once (targets stay). */
    /**
     * The Blender hand arrived (pose-hand.js): it replaces the outline hand, which shows until then.
     * @param {Parameters<typeof createPoseHand>[0]} asset
     */
    setHandModel(asset) {
      for (const s of SLOTS) {
        const h = hands[s];
        scene.remove(h.hand.group);
        h.hand.dispose();
        h.hand = /** @type {any} */ (createPoseHand(asset, s));
        scene.add(h.hand.group);
      }
      if (lastHands) api.updateHands(lastHands.frame, lastHands.active, lastHands.pointing);
      requestRender();
    },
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
        h.poke = h.tip = null;
        h.direct = false;
        h.beam.visible = h.dot.visible = h.spark.visible = h.ring.visible = false;
      }
      menuGrip = null;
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
      if (level?.tick(camera)) animating = true;
      syncMenuLook(); // the clock on the bar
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
      menuGroup.updateMatrixWorld();
      const at = (/** @type {number} */ x, /** @type {number} */ y) => {
        const w = menuMesh.localToWorld(menuLocal(x, y));
        const v = w.clone().project(camera);
        return { world: w.toArray(), screen: [((v.x + 1) / 2) * vw, ((1 - v.y) / 2) * vh] };
      };
      const cy = MB.barY + MB.barH / 2;
      return {
        open: menuGroup.visible,
        moving: menuGrip?.slot ?? null,
        items: menuItems.map((m) => ({ id: m.id, label: m.label, ...at(m.cx, cy) })),
        handle: { id: 'move', label: 'ย้ายเมนู', ...at(MB.W / 2, MB.handleY) },
        bar: { id: 'bar', ...at(MB.W / 2, cy), widthM: (menuBox.w * MB.widthM * menuGroup.scale.x) / MB.W },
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
            direct: h.direct,
            poke: h.poke,
            pinchAt: h.ray ? api.worldToScreen(h.pinch.toArray()) : null,
            tipAt: h.ray ? api.worldToScreen(h.pts[8].toArray()) : null,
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
    /** World point -> screen px. @param {number[]} p */
    worldToScreen(p) {
      const v = new THREE.Vector3().fromArray(p).project(camera);
      return [((v.x + 1) / 2) * vw, ((1 - v.y) / 2) * vh];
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
      for (const g of [boxGeo, edgeGeo, shadowGeo, menuGeo, beamGeo, glowGeo, sky.geometry, floor.geometry]) g.dispose();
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
        hands[s].ringMat.dispose();
      }
      menuMat.dispose();
      menuTex?.dispose();
      landmarks.geometry.dispose();
      /** @type {any} */ (landmarks.material).dispose();
    },
  };
  return api;
}

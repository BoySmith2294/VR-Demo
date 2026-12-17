// ด่านกายวิภาค (ขั้น 22), the three.js side: a pedestal with the skeleton (public/models/anatomy/skeleton.glb,
// prepared from Z-Anatomy by Platform), hover/selected looks, a name tag that follows the hovered bone,
// one info panel (hint / bone card / quiz) with the model credit under it, and handling by hand (ขั้น 23):
//   hold with one hand   the whole model slides: hand left/right = sideways, hand down/up = closer/farther
//   hold with two hands  hands apart/together = bigger/smaller, both up/down = raise/lower
//   drag                 turns the model, or the bone in the other hand about its own middle
//   setSplit(true)       the bones move apart (exploded view); a hold on a bone then pulls that bone to the hand
// This file and three's GLTFLoader are loaded only when the user enters the level (dynamic import in
// src/ui/anatomy-level.js), so the main app does not get bigger or slower.
// All of it uses where the hands are on the screen (2D) and the scene's pointer ray. The ray starts at the
// drawn hand, but no distance to a hand is read here, and no z / worldLandmarks.
// No rules here: what a short or a held pinch means lives in src/ui/anatomy-level.js.

import * as THREE from 'three';
import { MODEL_CREDIT } from '../ui/anatomy-game.js';

/** @typedef {'Left'|'Right'} Slot */
/** @typedef {import('../ui/anatomy-game.js').Bone} Bone */

export const STAGE = Object.freeze({
  standR: 0.42, standH: 0.3,
  height: 1.45, // skeleton height on the stand, metres (model is 1.70 m)
  panel: { W: 900, H: 520, widthM: 1.0 },
  tag: { W: 1024, H: 128, heightM: 0.085 },
  eye: { h: 1.6, dist: 2.3 }, // the scene puts the stage this far in front of the eye (LEVEL_DIST, EYE)
  near: 0.75, far: 5, // how close/far (metres from the eye, on the floor) the model can be put
  minScale: 0.5, maxScale: 3,
  splitMs: 600, pullMs: 350, glideMs: 450,
  grabPad: 0.08, // a ray passing this close beside the skeleton (metres) still holds it
});
/** Hand moved down/up by the whole view height while holding: distance x exp(-/+ this). */
const PULL_PER_VIEW = 3;
/** A pinch must move this much of the longer view side before it turns anything (a hand that only shakes turns nothing). */
export const DRAG_DEADZONE = 0.03;
/** Exploded view: bones go away from the middle of their cluster (x this), clusters away from the body. */
const SPLIT_LOCAL = { skull: 1.2, spine: 0.35, ribcage: 0.45, arm: 0.4, pelvis_leg: 0.35, other: 0.8 };
const SPLIT_CLUSTER = { x: 0.55, y: 0.15, z: 0.35 };
const SPLIT_EXTRA = { skull: [0, 0.2, 0], spine: [0, 0, -0.16], other: [0, 0.03, 0.14] };
const SLOTS = /** @type {const} */ (['Left', 'Right']);
const TURN_PER_VIEW = Math.PI * 2; // hand moved across the whole view width = one full turn

const COLORS = {
  bone: 0xe9e1cf, tooth: 0xf8f5ec, cartilage: 0xa9c7d8,
  hover: 0x60a5fa, selected: 0xfacc15, ok: 0x4ade80, wrong: 0xf87171, reveal: 0x34d399,
};

/** Bone id of a mesh: the nearest node (itself or a parent) whose name is a bone id. */
function boneNodeOf(/** @type {THREE.Object3D} */ o, /** @type {THREE.Object3D} */ top) {
  for (let n = /** @type {THREE.Object3D | null} */ (o); n && n !== top; n = n.parent) if (n.userData && typeof n.userData.name === 'string' && n.userData.group) return n;
  return null;
}

/**
 * Lazy entry: fetch and parse the model, then build the stage. Only called when the level opens.
 * @param {string} url
 */
export async function loadAnatomyStage(url) {
  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
  // the json next to the model has one more detail per bone (its Z-Anatomy parent group); the level works without it
  const [gltf, meta] = await Promise.all([
    new GLTFLoader().loadAsync(url),
    fetch(url.replace(/\.glb$/, '.json')).then((r) => (r.ok ? r.json() : null)).catch(() => null),
  ]);
  return createAnatomyStage(gltf.scene, { meta });
}

/**
 * @param {THREE.Object3D} model  glb scene: group nodes (skull, spine, ...) -> bone nodes (name = id, userData from skeleton.json)
 * @param {{document?: Document | null, meta?: {bones?: {id: string, sourceParent?: string}[]} | null, now?: () => number}} [opts]
 */
export function createAnatomyStage(model, opts = {}) {
  const doc = opts.document !== undefined ? opts.document : typeof document !== 'undefined' ? document : null;
  const now = opts.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const root = new THREE.Group();
  root.name = 'anatomy-stage';
  /** Stand + skeleton as one thing the hands slide, raise and resize (the panel is not in it). */
  const mover = new THREE.Group();
  root.add(mover);

  // ── stand ──
  const standMat = new THREE.MeshStandardMaterial({ color: 0xcfd8e8, roughness: 0.5 });
  const standGeo = new THREE.CylinderGeometry(STAGE.standR, STAGE.standR * 1.08, STAGE.standH, 48).translate(0, STAGE.standH / 2, 0);
  const stand = new THREE.Mesh(standGeo, standMat);
  stand.name = 'stand';
  const ringMat = new THREE.MeshBasicMaterial({ color: 0x93c5fd, transparent: true, opacity: 0.7 });
  const ringGeo = new THREE.TorusGeometry(STAGE.standR, 0.012, 8, 64).rotateX(Math.PI / 2).translate(0, STAGE.standH, 0);
  const ring = new THREE.Mesh(ringGeo, ringMat);
  mover.add(stand, ring);

  // ── skeleton: centred on the stand, feet on its top, turned by `pivot` ──
  const pivot = new THREE.Group();
  pivot.position.y = STAGE.standH;
  mover.add(pivot);
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const modelHeight = box.max.y - box.min.y; // metres
  /** Scale and place so that these model bounds stand centred on the stand. */
  const fit = (/** @type {THREE.Box3} */ b) => {
    const k = STAGE.height / Math.max(1e-6, b.max.y - b.min.y);
    return { k, pos: new THREE.Vector3(-((b.min.x + b.max.x) / 2) * k, -b.min.y * k, -((b.min.z + b.max.z) / 2) * k) };
  };
  const whole = fit(box);
  /** Half width of the whole skeleton on the stand plus the pad, any way it is turned. */
  const grabR = (Math.max(box.max.x - box.min.x, box.max.z - box.min.z) / 2) * whole.k + STAGE.grabPad;
  const holder = new THREE.Group();
  holder.scale.setScalar(whole.k);
  holder.position.copy(whole.pos);
  holder.add(model);
  pivot.add(holder);

  /** @type {Record<string, THREE.Material>} */
  const mats = {};
  for (const [key, color] of Object.entries(COLORS)) {
    const accent = !['bone', 'tooth', 'cartilage'].includes(key);
    mats[key] = new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0, emissive: accent ? color : 0x000000, emissiveIntensity: accent ? 0.35 : 0 });
  }

  const parentOf = new Map((opts.meta?.bones ?? []).map((b) => [b.id, b.sourceParent]));
  /**
   * rest/apart = place in the whole / exploded skeleton (local), half = half size of its box,
   * pulled = taken out by hand: it stays where it was put until reset or "put together".
   * @type {Map<string, {bone: Bone, node: THREE.Object3D, meshes: THREE.Mesh[], base: THREE.Material,
   *   rest: THREE.Vector3, apart: THREE.Vector3, half: THREE.Vector3, pulled: boolean}>}
   */
  const byId = new Map();
  /** @type {Bone[]} */
  const bones = [];
  const tmpBox = new THREE.Box3();
  model.traverse((o) => {
    if (!(/** @type {any} */ (o).isMesh)) return;
    const node = boneNodeOf(o, model);
    if (!node) return;
    const mesh = /** @type {THREE.Mesh} */ (o);
    let e = byId.get(node.name);
    if (!e) {
      const u = node.userData;
      const kind = String(u.kind ?? 'bone');
      const half = new THREE.Vector3();
      tmpBox.setFromObject(node).getSize(half).multiplyScalar(0.5);
      const bone = {
        id: node.name,
        name: String(u.name),
        nameBase: String(u.name).replace(/\.[lr]$/, ''),
        latin: String(u.latin ?? ''),
        side: u.side ?? null,
        group: String(u.group),
        kind,
        size: Math.max(half.x, half.y, half.z) * 2, // model metres
        part: String(parentOf.get(node.name) ?? u.sourceGroup ?? ''), // Z-Anatomy group, as in the file
      };
      e = { bone, node, meshes: [], base: mats[kind] ?? mats.bone, rest: node.position.clone(), apart: node.position.clone(), half, pulled: false };
      byId.set(node.name, e);
      bones.push(bone);
    }
    mesh.userData.boneId = node.name;
    mesh.material = e.base;
    e.meshes.push(mesh);
  });
  const allMeshes = [...byId.values()].flatMap((e) => e.meshes);
  const apart = layoutApart([...byId.values()], box);
  const exploded = fit(apart);

  // ── canvas planes: info panel, name tag ──
  const panel = makeCanvasPlane(doc, STAGE.panel.W, STAGE.panel.H, STAGE.panel.widthM);
  root.add(panel.mesh);
  const tag = makeCanvasPlane(doc, STAGE.tag.W, STAGE.tag.H, (STAGE.tag.heightM * STAGE.tag.W) / STAGE.tag.H);
  tag.mesh.visible = false;
  tag.mesh.renderOrder = 30;
  /** @type {any} */ (tag.mesh.material).depthTest = false;
  root.add(tag.mesh);
  /** @type {any} */ (panel.mesh.material).depthTest = false; // stays readable when the model is pulled in front of it
  let portrait = false;
  let halfView = Math.PI / 4; // half the horizontal field of view
  let panelSide = 1;
  /**
   * Portrait: above the skeleton, fixed. Landscape: next to the model at a fixed distance from the eye (so the
   * text keeps its size), farther out when the model is near and wide, on the left when the model is on the right.
   */
  function placePanel() {
    if (portrait) {
      panel.mesh.position.set(0, STAGE.standH + STAGE.height + 0.3, 0.1);
      panel.mesh.rotation.set(0, 0, 0);
      panel.mesh.scale.setScalar(0.92);
      return;
    }
    const R = 2.27;
    const halfPanel = 0.265; // the panel's own half angle at R
    const f = STAGE.eye.dist - mover.position.z;
    const az = Math.atan2(mover.position.x, f);
    if (az > 0.2) panelSide = -1;
    else if (az < 0.05) panelSide = 1;
    const beside = Math.max(0.49, Math.atan((0.42 * mover.scale.x) / f) + halfPanel);
    const edge = Math.max(0.3, halfView - halfPanel);
    const a = Math.max(-edge, Math.min(edge, az + panelSide * beside));
    panel.mesh.position.set(Math.sin(a) * R, STAGE.standH + 1, STAGE.eye.dist - Math.cos(a) * R);
    panel.mesh.rotation.set(0, -a * 0.72, 0);
    panel.mesh.scale.setScalar(1.2);
  }
  placePanel();

  // ── state ──
  /** @type {Record<Slot, string | null>} */
  const hover = { Left: null, Right: null };
  /** @type {Record<Slot, [number, number] | null>} */
  const screens = { Left: null, Right: null };
  let selected = /** @type {string | null} */ (null);
  /** @type {Map<string, {color: 'ok'|'wrong'|'reveal', until: number}>} */
  const flashes = new Map();
  /**
   * What each pinching hand holds: the model ('move': where it was and where the hand was), or one bone.
   * @typedef {{kind: 'move', x0: number, y0: number, f0: number, l0: number}} MoveHold
   * @typedef {{kind: 'piece', id: string, t0: number, dist0: number, offset: THREE.Vector3}} PieceHold
   */
  /** @type {Record<Slot, MoveHold | PieceHold | null>} */
  const holds = { Left: null, Right: null };
  /** Both hands hold the model: size from how far apart they are on screen. @type {{d0: number, mx0: number, my0: number, s0: number, y0: number, l0: number, f0: number, anchorY: number} | null} */
  let zoom = null;
  /** @type {{slot: Slot, id: string | null, x0: number, y0: number, on: boolean, yaw0: number, q0: THREE.Quaternion | null} | null} */
  let drag = null;
  let split = false;
  /** Bones on their way to their place. @type {{t0: number, from: Map<string, {p: THREE.Vector3, q: THREE.Quaternion}>, k0: number, pos0: THREE.Vector3} | null} */
  let flight = null;
  /** The model on its way to a place (buttons closer/farther). @type {{t0: number, from: THREE.Vector3, to: THREE.Vector3} | null} */
  let glide = null;
  /** @type {Record<Slot, THREE.Ray | null>} */
  const rays = { Left: null, Right: null };
  /** @type {THREE.PerspectiveCamera | null} */
  let cam = null;
  let vh = 1;
  let vw = 1;
  /** @type {(id: string) => boolean} */
  let isShown = () => true;
  let tagKey = '';
  let lookKey = '';
  /** @type {string[]} */
  let panelLines = [];

  function applyLooks(t = now()) {
    const hov = new Set(/** @type {string[]} */ ([hover.Left, hover.Right].filter(Boolean)));
    const key = [...hov].join(',') + '|' + selected + '|' + [...flashes].map(([id, f]) => (t < f.until ? id + f.color : '')).join(',');
    if (key === lookKey) return false;
    lookKey = key;
    for (const [id, e] of byId) {
      const f = flashes.get(id);
      const m = f && t < f.until ? mats[f.color] : id === selected ? mats.selected : hov.has(id) ? mats.hover : e.base;
      for (const mesh of e.meshes) mesh.material = m;
    }
    return true;
  }

  const wp = new THREE.Vector3();
  const camQ = new THREE.Quaternion();
  const rootQ = new THREE.Quaternion();
  /** Name tag above the bone the hand points at (Right hand first), facing the eye. */
  function syncTag(/** @type {THREE.Camera | null} */ camera) {
    const id = hover.Right ?? hover.Left;
    const e = id ? byId.get(id) : null;
    if (!e) {
      tag.mesh.visible = false;
      tagKey = '';
      return;
    }
    if (tagKey !== id) {
      tagKey = id;
      tag.draw((g, W, H) => {
        const text = e.bone.name;
        g.font = font(58, 650);
        const tw = Math.min(W - 8, g.measureText(text).width + 64);
        g.fillStyle = 'rgba(15, 23, 42, 0.9)';
        g.beginPath();
        g.roundRect((W - tw) / 2, 8, tw, H - 16, (H - 16) / 2);
        g.fill();
        g.fillStyle = '#f8fafc';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(text, W / 2, H / 2 + 2, W - 40);
      });
    }
    e.node.getWorldPosition(wp);
    root.worldToLocal(wp);
    wp.y += Math.max(0.06, e.half.y * holder.scale.x * mover.scale.x + 0.05);
    tag.mesh.position.copy(wp);
    if (camera) {
      // face the eye: root rotation undone, camera rotation applied
      root.getWorldQuaternion(rootQ).invert();
      tag.mesh.quaternion.copy(rootQ.multiply(camera.getWorldQuaternion(camQ)));
    }
    tag.mesh.visible = true;
  }

  // ── handling ──
  const IDENT = new THREE.Quaternion();
  const a1 = new THREE.Vector3();
  const a2 = new THREE.Vector3();
  const ease = (/** @type {number} */ t) => t * t * (3 - 2 * t);
  const clamp = (/** @type {number} */ v, /** @type {number} */ lo, /** @type {number} */ hi) => Math.max(lo, Math.min(hi, v));
  const moveSlots = () => SLOTS.filter((s) => holds[s]?.kind === 'move');
  /** Tangent of half the view, vertical. */
  const tanV = () => (cam ? Math.tan((cam.fov * Math.PI) / 360) : 0.577);
  /** Where the user looks (horizontal) and to the right of it, in the stage's own axes. */
  function viewAxes() {
    let yaw = 0;
    if (cam) {
      cam.getWorldDirection(a1);
      yaw = Math.atan2(-a1.x, -a1.z) - root.rotation.y;
    }
    return { fx: -Math.sin(yaw), fz: -Math.cos(yaw), rx: Math.cos(yaw), rz: -Math.sin(yaw) };
  }
  /** Model place as (forward, right) metres from the eye in the view direction. */
  function polar() {
    const v = viewAxes();
    const x = mover.position.x;
    const z = mover.position.z - STAGE.eye.dist;
    return { f: x * v.fx + z * v.fz, l: x * v.rx + z * v.rz };
  }
  /** The nearest the model may come: a bigger one stays a little farther off. */
  const nearest = () => Math.max(STAGE.near, 0.45 + 0.2 * mover.scale.x);
  function putAt(/** @type {number} */ f, /** @type {number} */ l) {
    const v = viewAxes();
    const ff = clamp(f, nearest(), STAGE.far);
    const ll = clamp(l, -ff, ff);
    mover.position.x = ff * v.fx + ll * v.rx;
    mover.position.z = ff * v.fz + ll * v.rz + STAGE.eye.dist;
  }
  function beginMove(/** @type {Slot} */ slot) {
    const sc = /** @type {[number, number]} */ (screens[slot]);
    glide = null;
    const p = polar();
    holds[slot] = { kind: 'move', x0: sc[0], y0: sc[1], f0: p.f, l0: p.l };
  }
  function beginZoom(/** @type {number} */ anchorY) {
    const [a, b] = [screens.Left, screens.Right];
    if (!a || !b) return;
    const p = polar();
    zoom = { d0: Math.max(20, Math.hypot(a[0] - b[0], a[1] - b[1])), mx0: (a[0] + b[0]) / 2, my0: (a[1] + b[1]) / 2, s0: mover.scale.x, y0: mover.position.y, l0: p.l, f0: p.f, anchorY };
  }
  function followHands(/** @type {number} */ t) {
    const ms = moveSlots();
    if (zoom && ms.length === 2) {
      const [a, b] = [screens.Left, screens.Right];
      if (a && b) {
        const s = clamp((zoom.s0 * Math.hypot(a[0] - b[0], a[1] - b[1])) / zoom.d0, STAGE.minScale, STAGE.maxScale);
        const perPx = (2 * tanV() * zoom.f0) / vh;
        mover.scale.setScalar(s);
        // the height between the hands stays there while the size changes; moving both hands up/down adds to it
        const y = zoom.anchorY - ((zoom.anchorY - zoom.y0) * s) / zoom.s0 - ((a[1] + b[1]) / 2 - zoom.my0) * perPx;
        mover.position.y = clamp(y, 0.9 - (STAGE.standH + STAGE.height) * s, 1);
        putAt(zoom.f0, zoom.l0 + ((a[0] + b[0]) / 2 - zoom.mx0) * perPx);
      }
    } else if (ms.length === 1) {
      const h = /** @type {MoveHold} */ (holds[ms[0]]);
      const sc = screens[ms[0]];
      if (sc) {
        const f = clamp(h.f0 * Math.exp((-(sc[1] - h.y0) / vh) * PULL_PER_VIEW), STAGE.near, STAGE.far);
        putAt(f, f * (h.l0 / h.f0 + ((sc[0] - h.x0) / vh) * 2 * tanV()));
      }
    }
    for (const s of SLOTS) {
      const h = holds[s];
      const ray = rays[s];
      if (h?.kind !== 'piece' || !ray || !cam) continue;
      const e = /** @type {NonNullable<ReturnType<typeof byId.get>>} */ (byId.get(h.id));
      // the bone comes to the hand: small ones closer, its middle on the ray
      const u = ease(clamp((t - h.t0) / STAGE.pullMs, 0, 1));
      const want = Math.min(h.dist0, clamp(e.bone.size * holder.scale.x * mover.scale.x * 2, 0.35, 1.1));
      a1.copy(ray.origin).addScaledVector(ray.direction, h.dist0 + (want - h.dist0) * u);
      a1.add(a2.copy(h.offset).multiplyScalar(1 - u).applyQuaternion(cam.quaternion));
      const parent = /** @type {THREE.Object3D} */ (e.node.parent);
      parent.updateWorldMatrix(true, false);
      e.node.position.copy(parent.worldToLocal(a1));
    }
    if (drag) {
      const sc = screens[drag.slot];
      if (sc) {
        if (!drag.on && Math.hypot(sc[0] - drag.x0, sc[1] - drag.y0) > DRAG_DEADZONE * Math.max(vw, vh)) {
          drag.on = true;
          [drag.x0, drag.y0] = sc; // turn from here: no jump by the dead zone
          if (!drag.id) ringMat.color.setHex(0xfb923c);
        }
        if (drag.on) {
          const dx = ((sc[0] - drag.x0) / vw) * TURN_PER_VIEW;
          const e = drag.id ? byId.get(drag.id) : null;
          if (e && drag.q0 && cam) {
            // one bone: left/right about the view's up, up/down about the view's right, about its own middle
            const pq = /** @type {THREE.Object3D} */ (e.node.parent).getWorldQuaternion(new THREE.Quaternion());
            const turnQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(((sc[1] - drag.y0) / vh) * Math.PI, dx, 0));
            const world = cam.quaternion.clone().multiply(turnQ).multiply(cam.quaternion.clone().invert());
            e.node.quaternion.copy(pq.clone().invert().multiply(world).multiply(pq).multiply(drag.q0));
          } else pivot.rotation.y = drag.yaw0 + dx;
        }
      }
    }
    if (ms.length) placePanel();
  }
  /** Send every bone that is not pulled out to its place (whole or exploded). */
  function sendHome(/** @type {boolean} */ animate) {
    flight = { t0: animate ? now() : -Infinity, from: new Map(), k0: holder.scale.x, pos0: holder.position.clone() };
    for (const [id, e] of byId) if (!e.pulled) flight.from.set(id, { p: e.node.position.clone(), q: e.node.quaternion.clone() });
    fly(now());
  }
  function fly(/** @type {number} */ t) {
    if (!flight) return false;
    const u = ease(clamp((t - flight.t0) / STAGE.splitMs, 0, 1));
    const to = split ? exploded : whole;
    for (const [id, f] of flight.from) {
      const e = /** @type {NonNullable<ReturnType<typeof byId.get>>} */ (byId.get(id));
      if (e.pulled) continue; // taken by a hand on the way
      e.node.position.lerpVectors(f.p, split ? e.apart : e.rest, u);
      e.node.quaternion.slerpQuaternions(f.q, IDENT, u);
    }
    holder.scale.setScalar(flight.k0 + (to.k - flight.k0) * u);
    holder.position.lerpVectors(flight.pos0, to.pos, u);
    if (u >= 1) flight = null;
    return !!flight;
  }
  function slide(/** @type {number} */ t) {
    if (!glide) return false;
    const u = clamp((t - glide.t0) / STAGE.glideMs, 0, 1);
    mover.position.lerpVectors(glide.from, glide.to, ease(u));
    if (u >= 1) glide = null;
    placePanel();
    return !!glide;
  }
  /** A ray through the gaps between the bones, or just beside them: where it passes the middle of the model. */
  function nearModel(/** @type {THREE.Ray} */ ray) {
    mover.updateWorldMatrix(true, false);
    const r = ray.clone().applyMatrix4(mover.matrixWorld.clone().invert());
    const { origin: o, direction: d } = r;
    const t = -(o.x * d.x + o.z * d.z) / Math.max(1e-6, d.x * d.x + d.z * d.z);
    if (t <= 0) return null;
    const p = r.at(t, new THREE.Vector3());
    if (Math.hypot(p.x, p.z) > grabR || p.y < 0 || p.y > STAGE.standH + STAGE.height + STAGE.grabPad) return null;
    return mover.localToWorld(p);
  }
  function letGo() {
    for (const s of SLOTS) holds[s] = null;
    zoom = null;
    drag = null;
    ringMat.color.setHex(0x93c5fd);
  }

  const api = {
    root,
    /** Height of the model as made, metres (sizes of bones are given at this height). */
    modelHeight,
    /** Bones as read from the model (id, name, latin, group, side, kind, size in model metres). */
    bones,
    /** @param {string} id */
    getBone: (id) => byId.get(id)?.bone ?? null,
    /** @param {boolean} v @param {number} [halfAngle] half the horizontal field of view, radians */
    setPortrait(v, halfAngle = halfView) {
      if (portrait === v && halfView === halfAngle) return;
      portrait = v;
      halfView = halfAngle;
      placePanel();
    },
    /**
     * Nearest visible bone or the stand along the ray, in world units; 'model' = no bone, but on the skeleton
     * (a hand can hold it there, so thin bones and gaps need no exact aim).
     * @param {THREE.Raycaster} raycaster
     * @returns {{kind: 'bone'|'stand'|'model', id: string, point: THREE.Vector3, distance: number} | null}
     */
    pick(raycaster) {
      const hit = raycaster.intersectObjects([...allMeshes.filter((m) => isShown(m.userData.boneId)), stand], false)[0];
      if (!hit) {
        const point = nearModel(raycaster.ray);
        return point && { kind: 'model', id: 'model', point, distance: point.distanceTo(raycaster.ray.origin) };
      }
      if (hit.object === stand) return { kind: 'stand', id: 'stand', point: hit.point, distance: hit.distance };
      return { kind: 'bone', id: hit.object.userData.boneId, point: hit.point, distance: hit.distance };
    },
    /**
     * Per frame from the scene: what each hand points at, where its ray anchor is on screen, and its ray.
     * @param {Record<Slot, {hover: {kind: string, id: string} | null, screen: [number, number] | null, ray?: THREE.Ray | null}>} h
     * @param {number} viewWidth @param {number} [viewHeight] @param {THREE.PerspectiveCamera} [camera]
     */
    update(h, viewWidth, viewHeight = viewWidth, camera) {
      vw = Math.max(1, viewWidth);
      vh = Math.max(1, viewHeight);
      cam = camera ?? cam;
      for (const s of SLOTS) {
        const held = holds[s];
        // a hand with a bone in it shows that bone, whatever its ray crosses
        hover[s] = held?.kind === 'piece' ? held.id : h[s].hover?.kind === 'bone' ? h[s].hover.id : null;
        screens[s] = h[s].screen;
        rays[s] = h[s].ray ?? null;
      }
      followHands(now());
      applyLooks();
    },
    /**
     * A pinching hand takes hold: bone `id` in the exploded view = that bone, else the whole model. A second
     * hand on the model makes it a two-hand hold (size, height).
     * @param {Slot} slot @param {string | null} id @param {THREE.Vector3 | null} [at]  where the ray hit (world)
     * @returns {'move'|'zoom'|'piece'|null}
     */
    beginHold(slot, id, at = null) {
      const sc = screens[slot];
      if (holds[slot] || !sc) return null;
      const e = split && id ? byId.get(id) : null;
      if (e) {
        const ray = rays[slot];
        if (!ray || !cam || SLOTS.some((s) => /** @type {any} */ (holds[s])?.id === id)) return null;
        const p = e.node.getWorldPosition(new THREE.Vector3());
        const dist0 = Math.max(0.2, p.clone().sub(ray.origin).dot(ray.direction));
        const offset = p.sub(ray.at(dist0, a1)).applyQuaternion(cam.quaternion.clone().invert());
        e.pulled = true;
        holds[slot] = { kind: 'piece', id: e.bone.id, t0: now(), dist0, offset };
        return 'piece';
      }
      const two = moveSlots().length === 1;
      beginMove(slot);
      ringMat.color.setHex(0xfb923c);
      if (two) beginZoom(at ? at.y : STAGE.eye.h - 0.3);
      return two ? 'zoom' : 'move';
    },
    /** Open the hand: what it held stays where it is. The other hand goes on alone. @param {Slot} slot */
    endHold(slot) {
      const h = holds[slot];
      if (!h) return false;
      holds[slot] = null;
      if (h.kind === 'move') {
        zoom = null;
        const left = moveSlots()[0];
        if (left && screens[left]) beginMove(left);
        else if (!left) ringMat.color.setHex(0x93c5fd);
      }
      return true;
    },
    /**
     * A pinch beside the model: past the dead zone it turns the model, or the bone in the other hand.
     * @param {Slot} slot
     */
    beginDrag(slot) {
      const sc = screens[slot];
      if (drag || holds[slot] || !sc) return false;
      const held = holds[slot === 'Left' ? 'Right' : 'Left'];
      const e = held?.kind === 'piece' ? byId.get(held.id) : null;
      drag = { slot, id: e ? e.bone.id : null, x0: sc[0], y0: sc[1], on: false, yaw0: pivot.rotation.y, q0: e ? e.node.quaternion.clone() : null };
      return true;
    },
    /** @param {Slot} slot @returns {boolean} true when it had really turned something */
    endDrag(slot) {
      if (drag?.slot !== slot) return false;
      const on = drag.on;
      drag = null;
      if (!moveSlots().length) ringMat.color.setHex(0x93c5fd);
      return on;
    },
    letGo,
    getHandling: () => ({
      holds: Object.fromEntries(SLOTS.map((s) => [s, holds[s] ? (holds[s].kind === 'piece' ? /** @type {PieceHold} */ (holds[s]).id : zoom ? 'zoom' : 'move') : null])),
      turning: drag?.on ? (drag.id ?? 'model') : null,
      split,
      pulled: [...byId].filter(([, e]) => e.pulled).map(([id]) => id),
      position: mover.position.toArray(),
      scale: mover.scale.x,
      distance: Math.hypot(mover.position.x, mover.position.z - STAGE.eye.dist),
    }),
    /** Exploded view on/off. Off also brings pulled-out bones back. @param {boolean} on */
    setSplit(on, animate = true) {
      split = on;
      for (const s of SLOTS) if (holds[s]?.kind === 'piece') holds[s] = null;
      if (drag?.id) drag = null;
      for (const e of byId.values()) e.pulled = false;
      sendHome(animate);
    },
    isSplit: () => split,
    getYaw: () => pivot.rotation.y,
    /**
     * Bring the model closer (ratio < 1) or send it away (> 1) along the line from the eye, without a hand on it.
     * Pressed again on the way, it goes on from where it was going.
     * @param {number} ratio new distance / old distance
     * @returns {boolean} false = it is already as near / far as it goes
     */
    stepDistance(ratio) {
      const from = (glide?.to ?? mover.position).clone();
      const x = from.x;
      const z = from.z - STAGE.eye.dist;
      const d = Math.max(1e-6, Math.hypot(x, z));
      const to = clamp(d * ratio, nearest(), STAGE.far);
      if (ratio < 1 ? to > d - 0.01 : to < d + 0.01) return false;
      glide = { t0: now(), from: mover.position.clone(), to: new THREE.Vector3((x * to) / d, from.y, (z * to) / d + STAGE.eye.dist) };
      return true;
    },
    /** Back to the start: place, size, angle, and pulled-out bones (the exploded view stays as it is). */
    resetModel(animate = true) {
      letGo();
      glide = null;
      pivot.rotation.y = 0;
      mover.position.set(0, 0, 0);
      mover.scale.setScalar(1);
      panelSide = 1;
      placePanel();
      api.setSplit(split, animate);
    },
    /** Show only bones for which `fn(id)` is true. @param {(id: string) => boolean} fn */
    setShown(fn) {
      isShown = fn;
      for (const [id, e] of byId) e.node.visible = fn(id);
      for (const s of SLOTS) if (hover[s] && !fn(/** @type {string} */ (hover[s]))) hover[s] = null;
      // a bone that is now hidden cannot stay in a hand
      for (const s of SLOTS) if (holds[s]?.kind === 'piece' && !fn(/** @type {PieceHold} */ (holds[s]).id)) holds[s] = null;
    },
    /** @param {string | null} id */
    setSelected(id) {
      selected = id;
      applyLooks();
    },
    /** Colour bones for a moment (quiz answer). @param {string[]} ids @param {'ok'|'wrong'|'reveal'} color @param {number} ms */
    flash(ids, color, ms = 900) {
      const until = now() + ms;
      for (const id of ids) flashes.set(id, { color, until });
      applyLooks();
    },
    /**
     * Panel text, top to bottom; the model credit is always drawn under it.
     * @param {{text: string, size?: number, color?: string, weight?: number, italic?: boolean}[]} lines
     */
    setPanel(lines) {
      panel.draw((g, W, H) => {
        g.fillStyle = 'rgba(15, 23, 42, 0.88)';
        g.beginPath();
        g.roundRect(4, 4, W - 8, H - 8, 36);
        g.fill();
        g.strokeStyle = 'rgba(147, 197, 253, 0.55)';
        g.lineWidth = 4;
        g.stroke();
        g.textAlign = 'left';
        g.textBaseline = 'top';
        /** Lay the lines out at a text scale; returns where they end. */
        const write = (/** @type {number} */ k, /** @type {boolean} */ paint) => {
          let y = 40;
          for (const l of lines) {
            const size = Math.round((l.size ?? 38) * k);
            g.font = `${l.italic ? 'italic ' : ''}${font(size, l.weight ?? 600)}`;
            g.fillStyle = l.color ?? '#e2e8f0';
            for (const row of wrap(g, l.text, W - 96)) {
              if (paint) g.fillText(row, 48, y);
              y += size * 1.3;
            }
            y += 8;
          }
          return y;
        };
        // long names wrap: make the text smaller until it ends above the credit
        let k = 1;
        while (k > 0.6 && write(k, false) > H - 108) k -= 0.05;
        write(k, true);
        // credit (license condition), small, at the bottom
        g.font = font(22, 500);
        g.fillStyle = 'rgba(226, 232, 240, 0.75)';
        const rows = wrap(g, MODEL_CREDIT, W - 96);
        let cy = H - 28 - rows.length * 28;
        g.fillStyle = 'rgba(148, 163, 184, 0.35)';
        g.fillRect(48, cy - 14, W - 96, 2);
        g.fillStyle = 'rgba(226, 232, 240, 0.8)';
        for (const row of rows) {
          g.fillText(row, 48, cy);
          cy += 28;
        }
      });
      panelLines = lines.map((l) => l.text);
    },
    getPanelText: () => panelLines.slice(),
    /** Per draw: flashes running out, the name tag. true while something still animates. @param {THREE.Camera} camera */
    tick(camera) {
      const t = now();
      let animating = false;
      for (const [id, f] of flashes) {
        if (t >= f.until) flashes.delete(id);
        else animating = true;
      }
      if (fly(t)) animating = true;
      if (slide(t)) animating = true;
      for (const s of SLOTS) {
        const h = holds[s];
        if (h?.kind === 'piece' && t - h.t0 < STAGE.pullMs + 50) {
          followHands(t);
          animating = true;
        }
      }
      applyLooks(t);
      syncTag(camera);
      return animating;
    },
    getTag: () => (tag.mesh.visible ? tagKey : null),
    /** World centre of a bone (evidence: aim a hand there). @param {string} id */
    boneWorld(id) {
      const e = byId.get(id);
      if (!e) return null;
      root.updateMatrixWorld(true);
      return e.node.getWorldPosition(new THREE.Vector3()).toArray();
    },
    /**
     * What the eye may not walk into (src/ui/move-control.js): an upright column around the stand and the skeleton,
     * at the model's place and size. The info panel and the name tag are left out: the eye may go up to them.
     * @returns {import('../ui/move-control.js').Obstacle[]}
     */
    obstacles() {
      root.updateMatrixWorld(true);
      const c = mover.getWorldPosition(new THREE.Vector3());
      const s = mover.scale.x;
      return [{ kind: 'column', c: [c.x, c.z], r: STAGE.standR * s, y0: c.y, y1: c.y + (STAGE.standH + STAGE.height) * s }];
    },
    /** A point on the front of the stand (evidence). */
    standWorld() {
      root.updateMatrixWorld(true);
      return mover.localToWorld(new THREE.Vector3(0, STAGE.standH * 0.75, STAGE.standR * 0.96)).toArray();
    },
    dispose() {
      for (const g of [standGeo, ringGeo]) g.dispose();
      for (const m of [standMat, ringMat, ...Object.values(mats)]) m.dispose();
      panel.dispose();
      tag.dispose();
      model.traverse((o) => /** @type {any} */ (o).geometry?.dispose?.());
    },
  };
  return api;
}

/**
 * Exploded layout: sets `apart` of every bone and returns the bounds of the exploded skeleton (model metres).
 * Clusters = group + side (left arm, right leg, ...). Each bone goes away from the middle of its cluster, each
 * cluster away from the middle of the body. Only distances change: no bone is turned, resized or left out.
 * @param {{bone: Bone, rest: THREE.Vector3, apart: THREE.Vector3, half: THREE.Vector3}[]} list @param {THREE.Box3} body
 */
function layoutApart(list, body) {
  const mid = body.getCenter(new THREE.Vector3());
  /** @type {Map<string, {c: THREE.Vector3, n: number}>} */
  const clusters = new Map();
  // arms and legs have a left and a right cluster; skull, spine, ribs stay one
  const keyOf = (/** @type {Bone} */ b) => (b.group === 'arm' || b.group === 'pelvis_leg' ? `${b.group}:${b.side}` : b.group);
  for (const e of list) {
    const c = clusters.get(keyOf(e.bone)) ?? { c: new THREE.Vector3(), n: 0 };
    c.c.add(e.rest);
    c.n += 1;
    clusters.set(keyOf(e.bone), c);
  }
  for (const c of clusters.values()) c.c.divideScalar(c.n);
  const out = new THREE.Box3();
  for (const e of list) {
    const c = /** @type {{c: THREE.Vector3}} */ (clusters.get(keyOf(e.bone))).c;
    const g = /** @type {keyof typeof SPLIT_LOCAL} */ (e.bone.group);
    const local = SPLIT_LOCAL[g] ?? 0.4;
    const [ex, ey, ez] = /** @type {Record<string, number[]>} */ (SPLIT_EXTRA)[g] ?? [0, 0, 0];
    e.apart.set(
      e.rest.x + (e.rest.x - c.x) * local + (c.x - mid.x) * SPLIT_CLUSTER.x + ex,
      e.rest.y + (e.rest.y - c.y) * local + (c.y - mid.y) * SPLIT_CLUSTER.y + ey,
      e.rest.z + (e.rest.z - c.z) * local + (c.z - mid.z) * SPLIT_CLUSTER.z + ez,
    );
    out.expandByPoint(e.apart.clone().add(e.half)).expandByPoint(e.apart.clone().sub(e.half));
  }
  return out;
}

const font = (/** @type {number} */ px, w = 600) => `${w} ${px}px system-ui, 'Segoe UI', 'Noto Sans Thai', sans-serif`;

/** Break text into rows that fit `max` px (by spaces; Thai without spaces falls back to characters). */
function wrap(/** @type {CanvasRenderingContext2D} */ g, /** @type {string} */ text, /** @type {number} */ max) {
  const rows = [];
  let cur = '';
  const parts = text.includes(' ') ? text.split(/(\s+)/) : [...text];
  for (const p of parts) {
    const next = cur + p;
    if (cur && g.measureText(next).width > max) {
      rows.push(cur.trimEnd());
      cur = p.trimStart();
    } else cur = next;
  }
  if (cur.trim()) rows.push(cur.trimEnd());
  return rows;
}

/**
 * A plane with a canvas texture (no canvas in node: the plane stays blank, drawing is skipped).
 * @param {Document | null} doc @param {number} W @param {number} H @param {number} widthM
 */
function makeCanvasPlane(doc, W, H, widthM) {
  const canvas = doc ? doc.createElement('canvas') : null;
  if (canvas) {
    canvas.width = W;
    canvas.height = H;
  }
  const tex = canvas ? new THREE.CanvasTexture(canvas) : null;
  if (tex) {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
  }
  const geo = new THREE.PlaneGeometry(widthM, (widthM * H) / W);
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, fog: false, depthWrite: false, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 16;
  return {
    mesh,
    /** @param {(g: CanvasRenderingContext2D, W: number, H: number) => void} fn */
    draw(fn) {
      if (!canvas || !tex) return;
      const g = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
      g.clearRect(0, 0, W, H);
      fn(g, W, H);
      tex.needsUpdate = true;
    },
    dispose() {
      geo.dispose();
      mat.dispose();
      tex?.dispose();
    },
  };
}

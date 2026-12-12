// ด่านกายวิภาค (ขั้น 22), the three.js side: a pedestal with the skeleton (public/models/anatomy/skeleton.glb,
// prepared from Z-Anatomy by Platform), hover/selected looks, a name tag that follows the hovered bone,
// one info panel (hint / bone card / quiz) with the model credit under it, and turning by hand.
// This file and three's GLTFLoader are loaded only when the user enters the level (dynamic import in
// src/ui/anatomy-level.js), so the main app does not get bigger or slower.
// Turning uses the hand's position across the screen (x only). No z / worldLandmarks anywhere here.
// No rules here: what a pinch or a fist means lives in src/ui/anatomy-level.js.

import * as THREE from 'three';
import { MODEL_CREDIT } from '../ui/anatomy-game.js';

/** @typedef {'Left'|'Right'} Slot */
/** @typedef {import('../ui/anatomy-game.js').Bone} Bone */

export const STAGE = Object.freeze({
  standR: 0.42, standH: 0.3,
  height: 1.45, // skeleton height on the stand, metres (model is 1.70 m)
  panel: { W: 900, H: 520, widthM: 1.0 },
  tag: { W: 1024, H: 128, heightM: 0.085 },
});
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
  const gltf = await new GLTFLoader().loadAsync(url);
  return createAnatomyStage(gltf.scene);
}

/**
 * @param {THREE.Object3D} model  glb scene: group nodes (skull, spine, ...) -> bone nodes (name = id, userData from skeleton.json)
 * @param {{document?: Document | null}} [opts]
 */
export function createAnatomyStage(model, opts = {}) {
  const doc = opts.document !== undefined ? opts.document : typeof document !== 'undefined' ? document : null;
  const root = new THREE.Group();
  root.name = 'anatomy-stage';

  // ── stand ──
  const standMat = new THREE.MeshStandardMaterial({ color: 0xcfd8e8, roughness: 0.5 });
  const standGeo = new THREE.CylinderGeometry(STAGE.standR, STAGE.standR * 1.08, STAGE.standH, 48).translate(0, STAGE.standH / 2, 0);
  const stand = new THREE.Mesh(standGeo, standMat);
  stand.name = 'stand';
  const ringMat = new THREE.MeshBasicMaterial({ color: 0x93c5fd, transparent: true, opacity: 0.7 });
  const ringGeo = new THREE.TorusGeometry(STAGE.standR, 0.012, 8, 64).rotateX(Math.PI / 2).translate(0, STAGE.standH, 0);
  const ring = new THREE.Mesh(ringGeo, ringMat);
  root.add(stand, ring);

  // ── skeleton: centred on the stand, feet on its top, turned by `pivot` ──
  const pivot = new THREE.Group();
  pivot.position.y = STAGE.standH;
  root.add(pivot);
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const k = STAGE.height / Math.max(1e-6, box.max.y - box.min.y);
  const holder = new THREE.Group();
  holder.scale.setScalar(k);
  holder.position.set(-((box.min.x + box.max.x) / 2) * k, -box.min.y * k, -((box.min.z + box.max.z) / 2) * k);
  holder.add(model);
  pivot.add(holder);

  /** @type {Record<string, THREE.Material>} */
  const mats = {};
  for (const [key, color] of Object.entries(COLORS)) {
    const accent = !['bone', 'tooth', 'cartilage'].includes(key);
    mats[key] = new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0, emissive: accent ? color : 0x000000, emissiveIntensity: accent ? 0.35 : 0 });
  }

  /** @type {Map<string, {bone: Bone, node: THREE.Object3D, meshes: THREE.Mesh[], base: THREE.Material}>} */
  const byId = new Map();
  /** @type {Bone[]} */
  const bones = [];
  const tmpBox = new THREE.Box3();
  const tmpSize = new THREE.Vector3();
  model.traverse((o) => {
    if (!(/** @type {any} */ (o).isMesh)) return;
    const node = boneNodeOf(o, model);
    if (!node) return;
    const mesh = /** @type {THREE.Mesh} */ (o);
    let e = byId.get(node.name);
    if (!e) {
      const u = node.userData;
      const kind = String(u.kind ?? 'bone');
      tmpBox.setFromObject(node);
      const bone = {
        id: node.name,
        name: String(u.name),
        nameBase: String(u.name).replace(/\.[lr]$/, ''),
        latin: String(u.latin ?? ''),
        side: u.side ?? null,
        group: String(u.group),
        kind,
        size: Math.max(...tmpBox.getSize(tmpSize).toArray()), // model metres
      };
      e = { bone, node, meshes: [], base: mats[kind] ?? mats.bone };
      byId.set(node.name, e);
      bones.push(bone);
    }
    mesh.userData.boneId = node.name;
    mesh.material = e.base;
    e.meshes.push(mesh);
  });
  const allMeshes = [...byId.values()].flatMap((e) => e.meshes);

  // ── canvas planes: info panel, name tag ──
  const panel = makeCanvasPlane(doc, STAGE.panel.W, STAGE.panel.H, STAGE.panel.widthM);
  root.add(panel.mesh);
  const tag = makeCanvasPlane(doc, STAGE.tag.W, STAGE.tag.H, (STAGE.tag.heightM * STAGE.tag.W) / STAGE.tag.H);
  tag.mesh.visible = false;
  tag.mesh.renderOrder = 30;
  /** @type {any} */ (tag.mesh.material).depthTest = false;
  root.add(tag.mesh);
  let portrait = false;
  function placePanel() {
    if (portrait) {
      panel.mesh.position.set(0, STAGE.standH + STAGE.height + 0.36, 0.1);
      panel.mesh.rotation.set(0, 0, 0);
      panel.mesh.scale.setScalar(0.92);
    } else {
      panel.mesh.position.set(0.98, STAGE.standH + 0.92, 0.25);
      panel.mesh.rotation.set(0, -0.32, 0);
      panel.mesh.scale.setScalar(1);
    }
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
  /** @type {{slot: Slot, x0: number, yaw0: number} | null} */
  let turn = null;
  let vw = 1;
  /** @type {(id: string) => boolean} */
  let isShown = () => true;
  let tagKey = '';
  let lookKey = '';
  /** @type {string[]} */
  let panelLines = [];
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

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
    wp.y += Math.max(0.06, e.bone.size * k * 0.5 + 0.05);
    wp.z += 0.12;
    tag.mesh.position.copy(wp);
    if (camera) {
      // face the eye: root rotation undone, camera rotation applied
      root.getWorldQuaternion(rootQ).invert();
      tag.mesh.quaternion.copy(rootQ.multiply(camera.getWorldQuaternion(camQ)));
    }
    tag.mesh.visible = true;
  }

  const api = {
    root,
    /** Bones as read from the model (id, name, latin, group, side, kind, size in model metres). */
    bones,
    /** @param {string} id */
    getBone: (id) => byId.get(id)?.bone ?? null,
    setPortrait(/** @type {boolean} */ v) {
      if (portrait === v) return;
      portrait = v;
      placePanel();
    },
    /**
     * Nearest visible bone or the stand along the ray, in world units.
     * @param {THREE.Raycaster} raycaster
     * @returns {{kind: 'bone'|'stand', id: string, point: THREE.Vector3, distance: number} | null}
     */
    pick(raycaster) {
      const hit = raycaster.intersectObjects([...allMeshes.filter((m) => isShown(m.userData.boneId)), stand], false)[0];
      if (!hit) return null;
      if (hit.object === stand) return { kind: 'stand', id: 'stand', point: hit.point, distance: hit.distance };
      return { kind: 'bone', id: hit.object.userData.boneId, point: hit.point, distance: hit.distance };
    },
    /**
     * Per frame from the scene: what each hand points at and where its ray anchor is on screen.
     * @param {Record<Slot, {hover: {kind: string, id: string} | null, screen: [number, number] | null}>} h
     * @param {number} viewWidth
     */
    update(h, viewWidth) {
      vw = Math.max(1, viewWidth);
      for (const s of /** @type {Slot[]} */ (['Left', 'Right'])) {
        hover[s] = h[s].hover?.kind === 'bone' ? h[s].hover.id : null;
        screens[s] = h[s].screen;
      }
      if (turn) {
        const sc = screens[turn.slot];
        if (sc) pivot.rotation.y = turn.yaw0 + ((sc[0] - turn.x0) / vw) * TURN_PER_VIEW;
      }
      applyLooks();
    },
    /** Start turning with this hand (its screen x now is the zero). @param {Slot} slot */
    beginTurn(slot) {
      const sc = screens[slot];
      if (turn || !sc) return false;
      turn = { slot, x0: sc[0], yaw0: pivot.rotation.y };
      ringMat.color.setHex(0xfb923c);
      return true;
    },
    /** @param {Slot} slot */
    endTurn(slot) {
      if (turn?.slot !== slot) return false;
      turn = null;
      ringMat.color.setHex(0x93c5fd);
      return true;
    },
    getTurn: () => (turn ? { slot: turn.slot } : null),
    getYaw: () => pivot.rotation.y,
    resetAngle() {
      turn = null;
      ringMat.color.setHex(0x93c5fd);
      pivot.rotation.y = 0;
    },
    /** Show only bones for which `fn(id)` is true. @param {(id: string) => boolean} fn */
    setShown(fn) {
      isShown = fn;
      for (const [id, e] of byId) e.node.visible = fn(id);
      for (const s of /** @type {Slot[]} */ (['Left', 'Right'])) if (hover[s] && !fn(/** @type {string} */ (hover[s]))) hover[s] = null;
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
        let y = 44;
        g.textAlign = 'left';
        g.textBaseline = 'top';
        for (const l of lines) {
          const size = l.size ?? 38;
          g.font = `${l.italic ? 'italic ' : ''}${font(size, l.weight ?? 600)}`;
          g.fillStyle = l.color ?? '#e2e8f0';
          for (const row of wrap(g, l.text, W - 96)) {
            g.fillText(row, 48, y);
            y += size * 1.3;
          }
          y += 8;
        }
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
    /** A point on the front of the stand (evidence). */
    standWorld() {
      root.updateMatrixWorld(true);
      return root.localToWorld(new THREE.Vector3(0, STAGE.standH * 0.75, STAGE.standR * 0.96)).toArray();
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

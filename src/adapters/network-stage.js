// ด่านเครือข่าย: เสียบสาย LAN (ขั้น 29), the three.js side. All of it is made in code (no model, texture or font file):
//   a server room (two rows of racks with blue LEDs, ceiling light strips, a tiled floor), a network switch with 8 ports
//   in front of the user, a router beside it, a blue LAN cable whose plug hangs under the switch, a holographic ring and
//   a "Port N" label on the asked port, an objective panel, a clock/XP panel and a "PORT CONNECTED +100 XP" banner.
// The held plug follows the fingers: it sits where the eye's line through the pinch point meets the front of the switch,
// so it is under the fingertips on screen and moves only over the face of the switch. When it comes within SNAP of a port
// the level decides (onReach): the asked port takes it in, another one flashes red.
// Loaded only when the user enters the level (dynamic import in src/main.js). No rules here: those live in
// src/ui/network-level.js and src/ui/network-game.js.

import * as THREE from 'three';
import { PORT_COUNT, VLANS, vlanOfPort } from '../ui/network-game.js';

/** @typedef {'Left'|'Right'} Slot */

// Root-local layout, metres. The scene puts the root 2.3 m in front of the eye (LEVEL_DIST), so the eye is at
// (0, 1.6, 2.3) looking toward -z.
export const NET = Object.freeze({
  eye: { y: 1.6, z: 2.3 },
  sw: { x: -0.06, y: 1.52, w: 0.8, h: 0.11, d: 0.3, front: 1.3 },
  port: { x0: -0.06, pitch: 0.058, w: 0.048, h: 0.04 },
  plug: { w: 0.034, h: 0.026, len: 0.06 },
  rest: { x: 0.2, y: 1.36 }, // where the free plug hangs, just under the ports
  feed: { x: 0.32, y: 0, z: 1.75 }, // where the free cable comes up from the floor
  snap: 0.03, // the plug this close (on the face of the switch) to a port's centre reaches it
  snapTarget: 0.045, // ...and this close to the asked port (ขั้น 30: shaky fingers still land on it)
  releaseIn: 0.07, // fingers open this close to the asked port: the plug goes in anyway
  returnDelayMs: 500, // fingers open elsewhere: the plug waits this long where it is (a flickering pinch takes it again)
  hold: { minX: -0.55, maxX: 0.5, minY: 1.15, maxY: 1.95 },
  insertMs: 220, returnMs: 380, bannerMs: 1700, ringMs: 700, wrongMs: 600,
});
const CABLE = 0x2f7df6;
const FONT = "system-ui, 'Segoe UI', 'Noto Sans Thai', sans-serif";

/** Centre of port n (1..8) on the face of the switch (root-local x, y). @param {number} n */
export function portXY(n) {
  return { x: NET.sw.x + NET.port.x0 + (n - 1) * NET.port.pitch, y: NET.sw.y - 0.008 };
}

/**
 * @param {{document?: Document | null, now?: () => number}} [opts]
 */
export function createNetworkStage(opts = {}) {
  const doc = opts.document !== undefined ? opts.document : typeof document !== 'undefined' ? document : null;
  const now = opts.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const root = new THREE.Group();
  root.name = 'network-stage';
  /** @type {{dispose: () => void}[]} */
  const owned = [];
  const own = (/** @type {any} */ x) => {
    owned.push(x);
    return x;
  };

  // ── room ──
  const room = new THREE.Group();
  root.add(room);
  const floor = new THREE.Mesh(
    own(new THREE.PlaneGeometry(4.2, 16)),
    own(new THREE.MeshStandardMaterial({ color: 0xc9d3e0, roughness: 0.25, metalness: 0.15, map: own(tileTexture(doc)) })),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, 0.002, -3.5);
  room.add(floor);
  const ceil = new THREE.Mesh(own(new THREE.PlaneGeometry(4.2, 16)), own(new THREE.MeshStandardMaterial({ color: 0x1b2433, roughness: 0.9 })));
  ceil.rotation.x = Math.PI / 2;
  ceil.position.set(0, 3.1, -3.5);
  room.add(ceil);
  const lightMat = own(new THREE.MeshBasicMaterial({ color: 0xf4f8ff }));
  const lightGeo = own(new THREE.BoxGeometry(0.22, 0.03, 1.4));
  for (let z = 3; z > -11; z -= 2.2) {
    for (const x of [-0.7, 0.7]) {
      const l = new THREE.Mesh(lightGeo, lightMat);
      l.position.set(x, 3.08, z);
      room.add(l);
    }
  }
  const back = new THREE.Mesh(own(new THREE.PlaneGeometry(4.2, 3.1)), own(new THREE.MeshStandardMaterial({ color: 0x223047, roughness: 0.8 })));
  back.position.set(0, 1.55, -11.5);
  room.add(back);
  // racks: a dark box each, its face (toward the aisle) a canvas of server units and LEDs
  const rackTex = own(rackTexture(doc));
  const rackFace = own(new THREE.MeshStandardMaterial({ color: 0xffffff, map: rackTex, emissive: 0xffffff, emissiveMap: rackTex, emissiveIntensity: 0.55, roughness: 0.6 }));
  const rackBody = own(new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.7, metalness: 0.3 }));
  const rackGeo = own(new THREE.BoxGeometry(0.9, 2.2, 1.15));
  for (let z = 3.6; z > -11; z -= 1.2) {
    for (const side of [-1, 1]) {
      // material order of a box: +x, -x, +y, -y, +z, -z. The face toward the aisle gets the LEDs.
      const mats = [rackBody, rackBody, rackBody, rackBody, rackBody, rackBody];
      mats[side < 0 ? 0 : 1] = rackFace;
      const r = new THREE.Mesh(rackGeo, mats);
      r.position.set(side * 1.65, 1.1, z);
      room.add(r);
    }
  }

  // ── switch ──
  const S = NET.sw;
  const bench = new THREE.Group(); // switch + router + cables + panels: moved as one for a portrait view
  root.add(bench);
  const metal = own(new THREE.MeshStandardMaterial({ color: 0x9aa4b2, roughness: 0.35, metalness: 0.75 }));
  const faceTex = own(switchFaceTexture(doc));
  const faceMat = own(new THREE.MeshStandardMaterial({ color: 0xffffff, map: faceTex, emissive: 0xffffff, emissiveMap: faceTex, emissiveIntensity: 0.35, roughness: 0.5, metalness: 0.2 }));
  const sw = new THREE.Mesh(own(new THREE.BoxGeometry(S.w, S.h, S.d)), [metal, metal, metal, metal, faceMat, metal]);
  sw.position.set(S.x, S.y, S.front - S.d / 2);
  bench.add(sw);
  /** @type {{n: number, mesh: THREE.Mesh, mat: THREE.MeshStandardMaterial, led: THREE.MeshBasicMaterial, flashUntil: number}[]} */
  const ports = [];
  const portGeo = own(new THREE.BoxGeometry(NET.port.w, NET.port.h, 0.02));
  const ledGeo = own(new THREE.PlaneGeometry(0.008, 0.006));
  for (let n = 1; n <= PORT_COUNT; n++) {
    const { x, y } = portXY(n);
    const mat = own(new THREE.MeshStandardMaterial({ color: 0x0b0f17, roughness: 0.9, emissive: 0x000000 }));
    const mesh = new THREE.Mesh(portGeo, mat);
    mesh.position.set(x, y, S.front - 0.008);
    mesh.userData.port = n;
    bench.add(mesh);
    const led = own(new THREE.MeshBasicMaterial({ color: 0x334155 }));
    const l = new THREE.Mesh(ledGeo, led);
    l.position.set(x + NET.port.w / 2 - 0.007, y + NET.port.h / 2 + 0.008, S.front + 0.001);
    bench.add(l);
    ports.push({ n, mesh, mat, led, flashUntil: 0 });
  }

  // ── router (scenery: antennas, four cables already in) ──
  const router = new THREE.Group();
  router.position.set(0.78, 1.32, 0.8);
  router.rotation.y = -0.5;
  bench.add(router);
  const rBody = new THREE.Mesh(own(new THREE.BoxGeometry(0.42, 0.075, 0.26)), own(new THREE.MeshStandardMaterial({ color: 0xb8c0cc, roughness: 0.4, metalness: 0.6 })));
  router.add(rBody);
  const antGeo = own(new THREE.CylinderGeometry(0.007, 0.009, 0.26, 10));
  const antMat = own(new THREE.MeshStandardMaterial({ color: 0x1f2937, roughness: 0.6 }));
  for (const x of [-0.17, 0, 0.17]) {
    const a = new THREE.Mesh(antGeo, antMat);
    a.position.set(x, 0.16, -0.12);
    a.rotation.z = x * 0.6;
    router.add(a);
  }
  const cableMat = own(new THREE.MeshStandardMaterial({ color: CABLE, roughness: 0.45, metalness: 0.05 }));
  for (let i = 0; i < 4; i++) {
    const x = -0.12 + i * 0.07;
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(x, -0.005, 0.13),
      new THREE.Vector3(x, -0.01, 0.22),
      new THREE.Vector3(x * 1.4, -0.35, 0.35),
      new THREE.Vector3(x * 2, -1.45, 0.45),
    ]);
    router.add(new THREE.Mesh(own(new THREE.TubeGeometry(curve, 32, 0.0065, 6, false)), cableMat));
  }

  // ── the cable in the hand ──
  const plugMat = own(new THREE.MeshStandardMaterial({ color: 0xbfdbfe, roughness: 0.15, metalness: 0.1, transparent: true, opacity: 0.85, emissive: 0x000000 }));
  const bootMat = own(new THREE.MeshStandardMaterial({ color: CABLE, roughness: 0.4 }));
  const plugGeo = own(new THREE.BoxGeometry(NET.plug.w, NET.plug.h, NET.plug.len * 0.55));
  const bootGeo = own(new THREE.BoxGeometry(NET.plug.w * 0.8, NET.plug.h * 0.8, NET.plug.len * 0.45));
  /** A plug: clear head with the nose toward -z, blue boot behind it. Its origin is the tip of the nose. */
  function makePlug() {
    const g = new THREE.Group();
    const head = new THREE.Mesh(plugGeo, plugMat);
    head.position.z = (NET.plug.len * 0.55) / 2;
    const boot = new THREE.Mesh(bootGeo, bootMat);
    boot.position.z = NET.plug.len * 0.55 + (NET.plug.len * 0.45) / 2;
    g.add(head, boot);
    return g;
  }
  const plug = makePlug();
  bench.add(plug);
  /** Easy to take: a ball around the plug the ray can hit (not drawn). */
  const plugHit = new THREE.Mesh(own(new THREE.SphereGeometry(0.05, 12, 8)), own(new THREE.MeshBasicMaterial({ visible: false })));
  plug.add(plugHit);
  plugHit.position.z = NET.plug.len / 2;
  /** @type {THREE.Mesh | null} */
  let cable = null;
  const restAt = () => new THREE.Vector3(NET.rest.x + NET.sw.x, NET.rest.y, S.front + 0.07);
  plug.position.copy(restAt());
  /** Free cable: from the floor up to the plug, sagging a little. */
  function cableCurve(/** @type {THREE.Vector3} */ p, /** @type {THREE.Vector3} */ from) {
    const tail = p.clone().add(new THREE.Vector3(0, 0, NET.plug.len + 0.06));
    const mid = new THREE.Vector3((tail.x + from.x) / 2, Math.min(tail.y, 1.05) - 0.25, (tail.z + from.z) / 2 + 0.12);
    return new THREE.CatmullRomCurve3([from.clone(), from.clone().add(new THREE.Vector3(0, 0.25, 0)), mid, tail, p.clone().add(new THREE.Vector3(0, 0, NET.plug.len))]);
  }
  const feed = new THREE.Vector3(NET.feed.x + NET.sw.x, NET.feed.y, NET.feed.z);
  /** @type {string} */
  let cableKey = '';
  function rebuildCable() {
    const key = plug.visible ? plug.position.toArray().map((v) => v.toFixed(3)).join(',') : 'off';
    if (key === cableKey) return;
    cableKey = key;
    if (cable) {
      bench.remove(cable);
      cable.geometry.dispose();
      cable = null;
    }
    if (!plug.visible) return;
    cable = new THREE.Mesh(new THREE.TubeGeometry(cableCurve(plug.position, feed), 48, 0.0065, 6, false), cableMat);
    bench.add(cable);
  }
  /** Cables left in the ports: plug + cable each. @type {{n: number, group: THREE.Group}[]} */
  let plugged = [];

  // ── ring + label on the asked port ──
  const ringMat = own(new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
  const ring = new THREE.Group();
  ring.add(new THREE.Mesh(own(new THREE.RingGeometry(0.04, 0.046, 48)), ringMat));
  ring.add(new THREE.Mesh(own(new THREE.RingGeometry(0.052, 0.055, 48, 1, 0, Math.PI * 1.4)), ringMat));
  for (let k = 0; k < 4; k++) {
    const t = new THREE.Mesh(own(new THREE.PlaneGeometry(0.004, 0.012)), ringMat);
    const a = (k * Math.PI) / 2;
    t.position.set(Math.cos(a) * 0.064, Math.sin(a) * 0.064, 0);
    t.rotation.z = a + Math.PI / 2;
    ring.add(t);
  }
  ring.visible = false;
  bench.add(ring);
  const label = makeCanvasPlane(doc, 256, 80, 0.12);
  label.mesh.visible = false;
  bench.add(label.mesh);
  /** @type {number | null} */
  let target = null;
  let targetColor = '#38bdf8';
  /** Green ring going out after a port took the cable. @type {{at: THREE.Vector3, t0: number} | null} */
  let okRing = null;
  const okRingMat = own(new THREE.MeshBasicMaterial({ color: 0x4ade80, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
  const okRingMesh = new THREE.Mesh(own(new THREE.RingGeometry(0.038, 0.05, 48)), okRingMat);
  okRingMesh.visible = false;
  bench.add(okRingMesh);

  // ── panels ──
  const objective = makeCanvasPlane(doc, 640, 470, 0.46);
  const hud = makeCanvasPlane(doc, 560, 120, 0.36);
  const banner = makeCanvasPlane(doc, 760, 190, 0.5);
  banner.mesh.visible = false;
  bench.add(objective.mesh, hud.mesh, banner.mesh);
  owned.push(label, objective, hud, banner);
  let portrait = false;
  /** Half the horizontal field of view (radians): side panels stay inside a narrow landscape view. */
  let halfView = Math.atan(Math.tan(Math.PI / 6) * (16 / 9));
  function placePanels() {
    // how far to the side a panel can stand and still be seen whole, at its distance from the eye
    const side = Math.min(0.68, Math.tan(halfView) * (NET.eye.z - 1.08) - 0.3);
    // a narrow view: the row of ports goes to the middle, so port 1 and port 8 are both in view
    bench.position.x = portrait ? -(portXY(1).x + portXY(PORT_COUNT).x) / 2 : 0;
    // turn a panel toward the eye, in root-local terms (the root itself may stand anywhere in the world)
    const face = (/** @type {THREE.Object3D} */ o) => {
      const dx = -bench.position.x - o.position.x;
      const dz = NET.eye.z - o.position.z;
      o.rotation.set(-Math.atan2(NET.eye.y - o.position.y, Math.hypot(dx, dz)), Math.atan2(dx, dz), 0, 'YXZ');
    };
    if (portrait) {
      // a narrow view: everything above the switch, smaller
      // under the page's own buttons at the top of a phone screen: the clock just above the switch, the tasks above it
      const mid = -bench.position.x;
      objective.mesh.position.set(mid, 1.83, 1.1);
      objective.mesh.scale.setScalar(0.58);
      hud.mesh.position.set(mid, 1.645, 1.15);
      hud.mesh.scale.setScalar(0.5);
      banner.mesh.position.set(mid, 1.66, 1.32);
      banner.mesh.scale.setScalar(0.62);
      router.visible = false;
    } else {
      objective.mesh.position.set(-side, 1.72, 1.08);
      objective.mesh.scale.setScalar(1);
      hud.mesh.position.set(Math.min(0.62, side + 0.05), 1.88, 1.05);
      hud.mesh.scale.setScalar(1);
      banner.mesh.position.set(0, 1.71, 1.32);
      banner.mesh.scale.setScalar(1);
      router.visible = true;
    }
    for (const p of [objective, hud, banner]) face(p.mesh);
  }
  placePanels();
  /** @type {{text: string, done?: boolean, now?: boolean, color?: string}[]} */
  let objLines = [];
  let objTitle = '';
  function drawObjective() {
    objective.draw((g, W, H) => {
      holoPanel(g, W, H);
      g.textBaseline = 'middle';
      g.fillStyle = '#e0f2fe';
      g.font = `700 40px ${FONT}`;
      g.fillText('Objective:', 34, 52);
      g.font = `600 28px ${FONT}`;
      g.fillStyle = '#7dd3fc';
      g.textAlign = 'right';
      g.fillText(objTitle, W - 34, 54);
      g.textAlign = 'left';
      objLines.forEach((l, i) => {
        const y = 128 + i * 78;
        if (l.now) {
          g.fillStyle = 'rgba(56,189,248,0.16)';
          g.beginPath();
          g.roundRect(20, y - 34, W - 40, 68, 12);
          g.fill();
        }
        // check box
        g.strokeStyle = l.done ? '#4ade80' : '#e0f2fe';
        g.lineWidth = 4;
        g.strokeRect(36, y - 17, 34, 34);
        if (l.done) {
          g.beginPath();
          g.moveTo(42, y);
          g.lineTo(51, y + 10);
          g.lineTo(66, y - 10);
          g.stroke();
        }
        g.fillStyle = l.color ?? '#94a3b8';
        g.fillRect(86, y - 17, 8, 34);
        g.fillStyle = l.done ? '#86efac' : l.now ? '#ffffff' : '#cbd5e1';
        g.font = `${l.now ? 700 : 500} 32px ${FONT}`;
        g.fillText(l.text, 108, y + 1);
      });
    });
  }
  /** @type {() => {clock: string, xp: number}} */
  let hudFn = () => ({ clock: '00:00', xp: 0 });
  let hudKey = '';
  function drawHud() {
    const v = hudFn();
    const key = `${v.clock}|${v.xp}`;
    if (key === hudKey) return;
    hudKey = key;
    hud.draw((g, W, H) => {
      holoPanel(g, W, H);
      g.textBaseline = 'middle';
      g.strokeStyle = '#e0f2fe';
      g.lineWidth = 5;
      g.beginPath();
      g.arc(58, H / 2, 24, 0, Math.PI * 2);
      g.moveTo(58, H / 2);
      g.lineTo(58, H / 2 - 15);
      g.moveTo(58, H / 2);
      g.lineTo(70, H / 2 + 6);
      g.stroke();
      g.fillStyle = '#ffffff';
      g.font = `600 52px ${FONT}`;
      g.fillText(v.clock, 98, H / 2 + 2);
      g.fillStyle = 'rgba(224,242,254,0.5)';
      g.fillRect(268, 28, 3, H - 56);
      g.textAlign = 'right';
      g.fillStyle = '#ffffff';
      g.font = `700 54px ${FONT}`;
      g.fillText(String(v.xp), W - 90, H / 2 + 2);
      g.font = `600 28px ${FONT}`;
      g.fillStyle = '#7dd3fc';
      g.fillText('XP', W - 34, H / 2 + 6);
      g.textAlign = 'left';
    });
  }
  let bannerT0 = -Infinity;
  function drawBanner(/** @type {string} */ text, /** @type {string} */ sub, /** @type {boolean} */ ok) {
    banner.draw((g, W, H) => {
      const grad = g.createLinearGradient(0, 0, W, 0);
      const c = ok ? '34,197,94' : '239,68,68';
      grad.addColorStop(0, `rgba(${c},0)`);
      grad.addColorStop(0.18, `rgba(${c},0.42)`);
      grad.addColorStop(0.82, `rgba(${c},0.42)`);
      grad.addColorStop(1, `rgba(${c},0)`);
      g.fillStyle = grad;
      g.fillRect(0, 10, W, H - 20);
      g.strokeStyle = ok ? '#4ade80' : '#f87171';
      g.lineWidth = 9;
      g.lineCap = g.lineJoin = 'round';
      g.beginPath();
      g.moveTo(112, 92);
      g.lineTo(138, 120);
      g.lineTo(186, 62);
      g.stroke();
      g.textBaseline = 'middle';
      g.textAlign = 'center';
      g.fillStyle = '#ffffff';
      g.font = `800 60px ${FONT}`;
      g.fillText(text, W / 2 + 72, 70);
      g.font = `700 42px ${FONT}`;
      g.fillText(sub, W / 2 + 72, 134);
      g.textAlign = 'left';
    });
  }
  function drawLabel(/** @type {number} */ n) {
    label.draw((g, W, H) => {
      g.textBaseline = 'middle';
      g.textAlign = 'center';
      g.font = `700 50px ${FONT}`;
      g.lineWidth = 8;
      g.strokeStyle = 'rgba(2,6,23,0.75)';
      g.strokeText(`Port ${n}`, W / 2, H / 2);
      g.fillStyle = '#ffffff';
      g.fillText(`Port ${n}`, W / 2, H / 2);
    });
  }

  // ── holding ──
  /** @type {Slot | null} */
  let holder = null;
  /** @type {Record<Slot, {hover: {kind: string, id: string} | null, pinch: THREE.Vector3 | null, ray: THREE.Ray | null}>} */
  const hands = { Left: { hover: null, pinch: null, ray: null }, Right: { hover: null, pinch: null, ray: null } };
  /** @type {THREE.Camera | null} */
  let cam = null;
  /** @type {(port: number, overMs: number) => boolean | undefined} */
  let reachFn = () => false;
  /** A port that said no: it is not asked again until the plug has left it. @type {number | null} */
  let refused = null;
  /** Plug moving by itself: into a port, or back to where it hangs. @type {{from: THREE.Vector3, to: THREE.Vector3, t0: number, ms: number, port: number | null} | null} */
  let glide = null;
  let plugReady = true;
  const tmpO = new THREE.Vector3();
  const tmpD = new THREE.Vector3();

  /** Where the held plug goes: the eye's line through the pinch point, on a plane just in front of the switch. */
  function heldPoint(/** @type {Slot} */ slot) {
    const h = hands[slot];
    bench.updateMatrixWorld(true);
    if (h.pinch && cam) {
      tmpO.copy(cam.getWorldPosition(new THREE.Vector3()));
      tmpD.copy(h.pinch);
    } else if (h.ray) {
      tmpO.copy(h.ray.origin);
      tmpD.copy(h.ray.origin).add(h.ray.direction);
    } else return null;
    bench.worldToLocal(tmpO);
    bench.worldToLocal(tmpD);
    tmpD.sub(tmpO);
    const z = S.front + 0.035;
    if (Math.abs(tmpD.z) < 1e-6) return null;
    const t = (z - tmpO.z) / tmpD.z;
    if (!(t > 0)) return null;
    const p = tmpO.addScaledVector(tmpD, t);
    p.x = Math.min(NET.hold.maxX, Math.max(NET.hold.minX, p.x));
    p.y = Math.min(NET.hold.maxY, Math.max(NET.hold.minY, p.y));
    p.z = z;
    return p.clone();
  }

  /** The port whose centre is within SNAP of the plug (on the face of the switch), or null. */
  function portNear(/** @type {THREE.Vector3} */ p, reach = NET.snap) {
    let best = null;
    let bd = reach;
    for (const pt of ports) {
      const c = portXY(pt.n);
      const d = Math.hypot(p.x - c.x, p.y - c.y);
      if (d < bd) {
        bd = d;
        best = pt.n;
      }
    }
    return best;
  }

  function follow() {
    if (!holder) return;
    const p = heldPoint(holder);
    if (!p) return;
    plug.position.lerp(p, 0.6);
    const n = target !== null && !isPlugged(target) && distTo(target) < NET.snapTarget ? target : portNear(plug.position);
    if (refused !== null && portNear(plug.position, NET.snap * 1.6) !== refused) refused = null;
    if (n === null || n === refused || isPlugged(n)) {
      over = null;
      return;
    }
    const t = now();
    if (over?.n !== n) over = { n, since: t };
    const r = reachFn(n, t - over.since);
    if (r === false) refused = n; // true: the level calls connect(n). undefined: ask again next frame
  }
  /** The port the plug is over now, since when (a plug passing over a port on its way is not a try). @type {{n: number, since: number} | null} */
  let over = null;
  const isPlugged = (/** @type {number} */ n) => plugged.some((c) => c.n === n);
  /** How far the plug is from port n's centre, on the face of the switch. @param {number} n */
  const distTo = (n) => {
    const c = portXY(n);
    return Math.hypot(plug.position.x - c.x, plug.position.y - c.y);
  };
  /** The plug waits a moment where it is, then glides back to where it hangs. */
  const sendBack = () => {
    glide = { from: plug.position.clone(), to: restAt(), t0: now() + NET.returnDelayMs, ms: NET.returnMs, port: null };
  };

  function clearPlugged() {
    for (const c of plugged) {
      bench.remove(c.group);
      c.group.traverse((o) => {
        if (o instanceof THREE.Mesh && o.geometry !== plugGeo && o.geometry !== bootGeo) o.geometry.dispose();
      });
    }
    plugged = [];
  }

  function applyLooks(/** @type {number} */ t) {
    const hovered = (/** @type {string} */ kind, /** @type {string} */ id) =>
      (['Left', 'Right']).some((s) => hands[/** @type {Slot} */ (s)].hover?.kind === kind && hands[/** @type {Slot} */ (s)].hover?.id === id);
    const near = holder ? portNear(plug.position, NET.snap * 1.6) : null;
    for (const p of ports) {
      const wrong = t < p.flashUntil;
      const on = isPlugged(p.n);
      p.mat.emissive.setHex(wrong ? 0xef4444 : near === p.n ? 0x38bdf8 : hovered('port', `p${p.n}`) ? 0x334155 : 0x000000);
      p.mat.emissiveIntensity = wrong ? 0.9 : near === p.n ? 0.6 : 0.5;
      const blink = p.n === target && Math.floor(t / 400) % 2 === 0;
      p.led.color.setHex(on ? 0x22c55e : blink ? 0xf59e0b : 0x334155);
    }
    const hot = !holder && hovered('plug', 'plug');
    plugMat.emissive.setHex(holder ? 0x1d4ed8 : hot ? 0x60a5fa : 0x000000);
    plugMat.emissiveIntensity = holder ? 0.4 : hot ? 0.7 : 0;
  }

  function placeRing() {
    if (target === null) {
      ring.visible = label.mesh.visible = false;
      return;
    }
    const c = portXY(target);
    ring.position.set(c.x, c.y, S.front + 0.012);
    ring.visible = true;
    ringMat.color.set(targetColor);
    label.mesh.position.set(c.x, c.y + 0.075, S.front + 0.02);
    label.mesh.visible = true;
    drawLabel(target);
  }

  const api = {
    root,
    /** @param {boolean} v @param {number} [halfAngle] half the horizontal field of view, radians */
    setPortrait(v, halfAngle = halfView) {
      if (portrait === v && halfView === halfAngle) return;
      portrait = v;
      halfView = halfAngle;
      placePanels();
    },
    /**
     * Plug, ports, switch or router along the ray.
     * @param {THREE.Raycaster} raycaster
     * @returns {{kind: 'plug'|'port'|'model', id: string, point: THREE.Vector3, distance: number} | null}
     */
    pick(raycaster) {
      const list = /** @type {THREE.Object3D[]} */ ([...ports.map((p) => p.mesh), sw, rBody]);
      if (plug.visible && plugReady && !holder && !glide) list.unshift(plugHit);
      const hit = raycaster.intersectObjects(list, false)[0];
      if (!hit) return null;
      if (hit.object === plugHit) return { kind: 'plug', id: 'plug', point: hit.point, distance: hit.distance };
      const n = hit.object.userData.port;
      if (n) return { kind: 'port', id: `p${n}`, point: hit.point, distance: hit.distance };
      return { kind: 'model', id: hit.object === sw ? 'switch' : 'router', point: hit.point, distance: hit.distance };
    },
    /**
     * Per frame from the scene: what each hand points at, its ray and where its fingertips meet.
     * @param {Record<Slot, {hover: {kind: string, id: string} | null, ray?: THREE.Ray | null, pinch?: THREE.Vector3 | null}>} h
     * @param {number} _vw @param {number} _vh @param {THREE.Camera} [camera]
     */
    update(h, _vw, _vh, camera) {
      cam = camera ?? cam;
      for (const s of /** @type {Slot[]} */ (['Left', 'Right'])) {
        hands[s].hover = h[s].hover;
        hands[s].ray = h[s].ray ?? null;
        hands[s].pinch = h[s].pinch ?? null;
      }
      follow();
      rebuildCable();
      applyLooks(now());
    },
    /** @param {Slot} slot */
    beginHold(slot) {
      // a plug on its way back (or waiting) can be taken again; one going into a port cannot
      if (holder || !plugReady || !plug.visible || glide?.port != null) return false;
      holder = slot;
      glide = null;
      refused = null;
      over = null;
      return true;
    },
    /** The fingers opened: near the asked port the plug goes in, else it goes back to where it hangs. @param {Slot} slot */
    endHold(slot) {
      if (holder !== slot) return false;
      holder = null;
      if (target !== null && !isPlugged(target) && distTo(target) < NET.releaseIn && reachFn(target, Infinity) === true) return true;
      sendBack();
      return true;
    },
    letGo() {
      if (!holder) return;
      holder = null;
      sendBack();
    },
    /**
     * The held plug is over a port (overMs: for how long). true = it goes in (call connect), false = no (not asked again
     * until the plug leaves that port), undefined = not yet (asked again next frame).
     * @param {(port: number, overMs: number) => boolean | undefined} fn
     */
    onReach(fn) {
      reachFn = fn;
    },
    /** @param {() => {clock: string, xp: number}} fn */
    setHud(fn) {
      hudFn = fn;
      hudKey = '';
      drawHud();
    },
    setObjective(lines, title) {
      objLines = lines.slice();
      objTitle = title;
      drawObjective();
    },
    /** @param {number | null} port @param {string} [color] */
    setTarget(port, color = '#38bdf8') {
      target = port;
      targetColor = color;
      placeRing();
    },
    /** @param {boolean} on */
    setPlugReady(on) {
      plugReady = on;
      if (!on && !holder && !glide) plug.visible = false;
    },
    /** The held plug goes into port n and stays there; a new plug comes up for the next task. @param {number} n */
    connect(n) {
      holder = null;
      refused = null;
      const c = portXY(n);
      glide = { from: plug.position.clone(), to: new THREE.Vector3(c.x, c.y, S.front - 0.018), t0: now(), ms: NET.insertMs, port: n };
      okRing = { at: new THREE.Vector3(c.x, c.y, S.front + 0.014), t0: now() };
    },
    /** @param {number} n */
    flashWrong(n) {
      const p = ports.find((x) => x.n === n);
      if (p) p.flashUntil = now() + NET.wrongMs;
    },
    banner(text, sub, ok) {
      drawBanner(text, sub, ok);
      bannerT0 = now();
      banner.mesh.visible = true;
    },
    reset() {
      holder = null;
      glide = null;
      refused = null;
      okRing = null;
      okRingMesh.visible = false;
      clearPlugged();
      plugReady = true;
      plug.visible = true;
      plug.position.copy(restAt());
      banner.mesh.visible = false;
      for (const p of ports) p.flashUntil = 0;
      cableKey = '';
      rebuildCable();
      hudKey = '';
      drawHud();
    },
    /** Per draw: glides, the ring's pulse, the banner, the clock. true while something moves. @param {THREE.Camera} camera */
    tick(camera) {
      cam = camera ?? cam;
      const t = now();
      let animating = false;
      if (glide) {
        const k = Math.min(1, Math.max(0, (t - glide.t0) / glide.ms)); // t0 may be ahead: the plug waits first
        const e = 1 - (1 - k) ** 3;
        plug.position.lerpVectors(glide.from, glide.to, e);
        if (k >= 1) {
          const port = glide.port;
          glide = null;
          if (port !== null) {
            // this plug stays in the port with its own cable; a fresh one hangs ready for the next task
            const group = makePlug();
            group.position.copy(plug.position);
            const c = portXY(port);
            const from = new THREE.Vector3(c.x * 1.2 + NET.sw.x * 0.2, 0, S.front + 0.5);
            const tube = new THREE.Mesh(new THREE.TubeGeometry(cableCurve(new THREE.Vector3(0, 0, 0), from.sub(plug.position)), 40, 0.0065, 6, false), cableMat);
            group.add(tube);
            bench.add(group);
            plugged.push({ n: port, group });
            plug.position.copy(restAt());
            if (!plugReady) plug.visible = false;
          }
          cableKey = '';
          rebuildCable();
        }
        animating = true;
      }
      if (ring.visible) {
        const s = 1 + 0.08 * Math.sin(t / 180);
        ring.scale.setScalar(s);
        ring.rotation.z = t / 1600;
        ringMat.opacity = 0.65 + 0.3 * Math.sin(t / 240) ** 2;
        animating = true;
      }
      if (okRing) {
        const k = (t - okRing.t0) / NET.ringMs;
        if (k >= 1) {
          okRing = null;
          okRingMesh.visible = false;
        } else {
          okRingMesh.visible = true;
          okRingMesh.position.copy(okRing.at);
          okRingMesh.scale.setScalar(1 + k * 1.6);
          okRingMat.opacity = 1 - k;
          animating = true;
        }
      }
      if (banner.mesh.visible) {
        const age = t - bannerT0;
        if (age > NET.bannerMs) banner.mesh.visible = false;
        else {
          /** @type {THREE.MeshBasicMaterial} */ (banner.mesh.material).opacity = Math.min(1, age / 120, (NET.bannerMs - age) / 300);
          banner.mesh.position.y = (portrait ? 1.66 : 1.71) + Math.min(1, age / 200) * 0.02;
          animating = true;
        }
      }
      drawHud();
      applyLooks(t);
      return animating;
    },
    // ── evidence (DEV, tests) ──
    /** World point of the plug ('plug') or of a port ('p1'..'p8'). @param {string} id */
    boneWorld(id) {
      root.updateMatrixWorld(true);
      if (id === 'plug') return plug.localToWorld(new THREE.Vector3(0, 0, NET.plug.len / 2)).toArray();
      const n = Number(String(id).replace(/^p/, ''));
      if (!(n >= 1 && n <= PORT_COUNT)) return null;
      const c = portXY(n);
      return bench.localToWorld(new THREE.Vector3(c.x, c.y, S.front)).toArray();
    },
    standWorld() {
      return api.boneWorld('plug');
    },
    getHandling: () => ({ holder, glide: !!glide, plug: plug.position.toArray(), plugged: plugged.map((c) => c.n), target, refused }),
    vlanOf: vlanOfPort,
    dispose() {
      clearPlugged();
      if (cable) cable.geometry.dispose();
      for (const o of owned) o.dispose();
    },
  };
  return api;
}

// ── canvas drawings (all ours) ──

/** Dark glass with a thin bright frame and corner ticks, like a hologram. */
function holoPanel(/** @type {CanvasRenderingContext2D} */ g, /** @type {number} */ W, /** @type {number} */ H) {
  g.fillStyle = 'rgba(8,20,38,0.72)';
  g.beginPath();
  g.roundRect(6, 6, W - 12, H - 12, 16);
  g.fill();
  g.strokeStyle = 'rgba(125,211,252,0.55)';
  g.lineWidth = 3;
  g.stroke();
  g.strokeStyle = '#e0f2fe';
  g.lineWidth = 5;
  const k = 26;
  for (const [x, y, dx, dy] of [[6, 6, 1, 1], [W - 6, 6, -1, 1], [6, H - 6, 1, -1], [W - 6, H - 6, -1, -1]]) {
    g.beginPath();
    g.moveTo(x, y + dy * k);
    g.lineTo(x, y);
    g.lineTo(x + dx * k, y);
    g.stroke();
  }
}

function canvasTexture(/** @type {Document | null} */ doc, /** @type {number} */ W, /** @type {number} */ H, /** @type {(g: CanvasRenderingContext2D) => void} */ fn) {
  if (!doc) return new THREE.Texture();
  const c = doc.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  if (g) fn(g);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Server units with rows of LEDs (mostly blue, a few green). Same pseudo-random pattern every time. */
function rackTexture(/** @type {Document | null} */ doc) {
  return canvasTexture(doc, 256, 512, (g) => {
    let a = 12345;
    const rand = () => ((a = (a * 1103515245 + 12345) >>> 0) / 4294967296);
    g.fillStyle = '#05070c';
    g.fillRect(0, 0, 256, 512);
    for (let y = 14; y < 500; y += 22) {
      g.fillStyle = '#121a27';
      g.fillRect(12, y, 232, 18);
      g.fillStyle = '#0a0f18';
      for (let x = 70; x < 230; x += 6) g.fillRect(x, y + 4, 3, 10);
      for (let i = 0; i < 6; i++) {
        if (rand() < 0.3) continue;
        g.fillStyle = rand() < 0.15 ? '#4ade80' : rand() < 0.5 ? '#38bdf8' : '#60a5fa';
        g.fillRect(18 + i * 8, y + 7, 4, 4);
      }
    }
    g.strokeStyle = '#1f2a3a';
    g.lineWidth = 6;
    g.strokeRect(3, 3, 250, 506);
  });
}

/** Floor tiles: light grey squares with thin dark joints. */
function tileTexture(/** @type {Document | null} */ doc) {
  const tex = canvasTexture(doc, 256, 256, (g) => {
    g.fillStyle = '#d7dee8';
    g.fillRect(0, 0, 256, 256);
    g.strokeStyle = '#8f9bad';
    g.lineWidth = 3;
    g.strokeRect(0, 0, 256, 256);
    g.fillStyle = 'rgba(255,255,255,0.35)';
    g.fillRect(6, 6, 244, 60);
  });
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(7, 26);
  return tex;
}

/** Front of the switch: a vent grille and status lights on the left, port numbers and VLAN colours on the right. */
function switchFaceTexture(/** @type {Document | null} */ doc) {
  const W = 1024;
  const H = Math.round((W * NET.sw.h) / NET.sw.w);
  return canvasTexture(doc, W, H, (g) => {
    const k = W / NET.sw.w; // px per metre
    g.fillStyle = '#1e2633';
    g.fillRect(0, 0, W, H);
    g.fillStyle = '#2a3443';
    g.fillRect(8, 8, W - 16, H - 16);
    // vent grille (hexagon holes) with a blue glow behind it
    const gx = 30;
    const gw = 170;
    const grad = g.createRadialGradient(gx + gw / 2, H / 2, 10, gx + gw / 2, H / 2, gw / 1.4);
    grad.addColorStop(0, '#38bdf8');
    grad.addColorStop(1, '#0c4a6e');
    g.fillStyle = grad;
    g.fillRect(gx, 22, gw, H - 44);
    g.fillStyle = '#1e2633';
    for (let y = 26; y < H - 22; y += 12) for (let x = gx + ((y / 12) % 2) * 7; x < gx + gw; x += 14) {
      g.beginPath();
      g.arc(x, y, 4, 0, Math.PI * 2);
      g.fill();
    }
    g.strokeStyle = '#7dd3fc';
    g.lineWidth = 2;
    g.strokeRect(gx, 22, gw, H - 44);
    // status lights
    for (let i = 0; i < 4; i++) {
      g.fillStyle = i === 3 ? '#f59e0b' : '#38bdf8';
      g.fillRect(214, 30 + i * 22, 14, 10);
    }
    g.fillStyle = '#cbd5e1';
    g.font = `700 24px ${FONT}`;
    g.fillText('NX-8 L2', 240, 50);
    g.font = `500 17px ${FONT}`;
    g.fillStyle = '#94a3b8';
    g.fillText('Managed Switch', 240, 78);
    // port numbers and the VLAN strip under each port (x in face px from the left edge of the box)
    for (let n = 1; n <= PORT_COUNT; n++) {
      const c = portXY(n);
      const x = (c.x - (NET.sw.x - NET.sw.w / 2)) * k;
      const yTop = (NET.sw.y + NET.sw.h / 2 - c.y) * k;
      const ph = NET.port.h * k;
      g.fillStyle = '#e2e8f0';
      g.font = `700 20px ${FONT}`;
      g.textAlign = 'center';
      g.fillText(String(n), x - 14, yTop - ph / 2 - 6);
      g.fillStyle = VLANS[/** @type {keyof typeof VLANS} */ (vlanOfPort(n))];
      g.fillRect(x - (NET.port.w * k) / 2, yTop + ph / 2 + 5, NET.port.w * k, 7);
      g.textAlign = 'left';
    }
  });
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

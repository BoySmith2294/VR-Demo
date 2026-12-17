// ด่านซ่อมเน็ต: the devices of a mission as 3D models, made in code (no model, texture or font file):
//   PC (monitor on a stand), server (a tower with LED rows), switch (8 ports with a VLAN strip under each, coloured from
//   the network state), router (a box with antennas), and the cables between them as tubes coloured by VLAN.
// Every device stands with its front face on the plane z = FRONT (the plane the carried items move on), at the mission's
// layout (x, y) in the stage's bench frame. Also here: the canvas plane and the glass look shared by the floating panels.

import * as THREE from 'three';
import { VLANS } from '../ui/network-game.js';

/** @typedef {import('../ui/net-sim.js').NetState} NetState */

/** The packet ball takes this long from one hop to the next. */
export const PACKET_MS_PER_HOP = 350;
/** Front plane of the devices (root-local z), the same as the front of the plug round's switch. */
export const FRONT = 1.3;
export const FONT = "system-ui, 'Segoe UI', 'Noto Sans Thai', sans-serif";
/** Glass panels: text and the main blue (spec §5.5). */
export const INK = '#0b1b33';
export const BLUE = '#0060df';

/** Size of each kind of device (w, h, d metres). */
export const DEVICE_SIZE = Object.freeze({
  pc: { w: 0.2, h: 0.17, d: 0.08 },
  server: { w: 0.13, h: 0.24, d: 0.16 },
  switch: { w: 0.42, h: 0.055, d: 0.16 },
  router: { w: 0.26, h: 0.05, d: 0.16 },
});
const PORT_PITCH = 0.044;

/** Colour of a switch port: its VLAN, or the trunk green. @param {any} p */
export function portColor(p) {
  if (!p) return '#94a3b8';
  return p.mode === 'trunk' ? VLANS.Trunk : (/** @type {any} */ (VLANS)[`VLAN ${p.vlan}`] ?? '#94a3b8');
}

/** Centre of port n on a switch's face, relative to the switch's front centre. @param {number} n */
export function portOffset(n) {
  return new THREE.Vector3((n - 4.5) * PORT_PITCH, -0.004, 0.002);
}

/**
 * @param {NetState} state @param {Record<string, {x: number, y: number}>} layout
 * @param {{document?: Document | null, chips?: string[]}} [opts]  chips: switches whose trunk ports get a VLAN chip each to tap
 */
export function buildDevices(state, layout, opts = {}) {
  const doc = opts.document ?? null;
  const group = new THREE.Group();
  group.name = 'net-devices';
  /** @type {THREE.Mesh[]} */
  const hits = [];
  const mat = (/** @type {number | string} */ color, /** @type {any} */ o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.45, metalness: 0.25, ...o });
  const body = mat(0xe9eef5);
  const dark = mat(0x1f2a3a, { roughness: 0.7 });
  const screen = mat(0xdbeafe, { emissive: 0x60a5fa, emissiveIntensity: 0.35, roughness: 0.2 });
  const hitMat = new THREE.MeshBasicMaterial({ visible: false });
  /** @type {{dispose: () => void}[]} */
  const extra = [body, dark, screen, hitMat];

  /** front centre of each device, in the bench frame */
  const at = (/** @type {string} */ id) => new THREE.Vector3(layout[id].x, layout[id].y, FRONT);
  const box = (/** @type {number} */ w, /** @type {number} */ h, /** @type {number} */ d, /** @type {THREE.Material | THREE.Material[]} */ m) => new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);

  for (const [id, dev] of Object.entries(state.devices)) {
    const d = /** @type {any} */ (dev);
    const size = /** @type {any} */ (DEVICE_SIZE)[d.kind];
    const g = new THREE.Group();
    g.position.copy(at(id));
    g.userData.device = id;
    if (d.kind === 'pc') {
      const mon = box(size.w, 0.13, 0.02, body);
      mon.position.set(0, 0.02, -0.01);
      const face = box(size.w - 0.02, 0.11, 0.004, screen);
      face.position.set(0, 0.02, 0.001);
      const neck = box(0.02, 0.05, 0.015, body);
      neck.position.set(0, -0.065, -0.03);
      const foot = box(0.09, 0.008, 0.06, body);
      foot.position.set(0, -0.085, -0.03);
      g.add(mon, face, neck, foot);
    } else if (d.kind === 'server') {
      const tower = box(size.w, size.h, size.d, [body, body, body, body, dark, body]);
      tower.position.z = -size.d / 2;
      g.add(tower);
      const led = mat(0x38bdf8, { emissive: 0x38bdf8, emissiveIntensity: 0.9 });
      extra.push(led);
      for (let i = 0; i < 5; i++) {
        const l = box(0.07, 0.006, 0.004, led);
        l.position.set(-0.01, 0.08 - i * 0.035, 0.002);
        g.add(l);
      }
    } else if (d.kind === 'switch') {
      const sw = box(size.w, size.h, size.d, [body, body, body, body, dark, body]);
      sw.position.z = -size.d / 2;
      g.add(sw);
      for (let n = 1; n <= 8; n++) {
        const o = portOffset(n);
        const hole = box(0.028, 0.02, 0.006, mat(0x05070c, { roughness: 0.9 }));
        hole.position.copy(o);
        const strip = box(0.03, 0.006, 0.004, mat(portColor(d.ports[n]), { emissive: portColor(d.ports[n]), emissiveIntensity: 0.5 }));
        strip.position.set(o.x, o.y - 0.017, o.z);
        g.add(hole, strip);
      }
    } else if (d.kind === 'router') {
      const r = box(size.w, size.h, size.d, [body, body, body, body, dark, body]);
      r.position.z = -size.d / 2;
      g.add(r);
      for (const x of [-0.09, 0.09]) {
        const a = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.007, 0.14, 8), dark);
        a.position.set(x, 0.095, -size.d + 0.02);
        g.add(a);
      }
    }
    // name + address on a small plate under the device
    const plate = makeCanvasPlane(doc, 320, 72, 0.15);
    extra.push(plate);
    plate.draw((c, W, H) => {
      glassPanel(c, W, H, 18);
      c.textBaseline = 'middle';
      c.fillStyle = INK;
      c.font = `700 26px ${FONT}`;
      c.fillText(id, 16, H / 2 - 12);
      c.font = `500 22px ${FONT}`;
      c.fillStyle = BLUE;
      c.fillText(d.ip ?? (d.kind === 'router' ? 'router' : 'switch'), 16, H / 2 + 16);
    });
    plate.mesh.position.set(0, -size.h / 2 - 0.035, 0.01);
    g.add(plate.mesh);
    // the ray hits a whole box around the device (easy to aim at)
    const hit = new THREE.Mesh(new THREE.BoxGeometry(size.w + 0.02, size.h + 0.02, size.d + 0.02), hitMat);
    hit.position.z = -size.d / 2;
    hit.userData.device = id;
    g.add(hit);
    hits.push(hit);
    group.add(g);
  }

  /** Where a cable meets device/port. @param {string} dev @param {string|number} port */
  function cableEnd(dev, port) {
    const d = /** @type {any} */ (state.devices[dev]);
    const p = at(dev);
    if (d.kind === 'switch') return p.add(portOffset(Number(port)));
    const size = /** @type {any} */ (DEVICE_SIZE)[d.kind];
    if (d.kind === 'router') {
      const i = Object.keys(d.ifaces).indexOf(String(port));
      return p.add(new THREE.Vector3((i - 1) * 0.05, -size.h / 2, -size.d / 2));
    }
    return p.add(new THREE.Vector3(0, -size.h / 2, -size.d / 2));
  }
  // trunk chips: one per VLAN over each trunk port; lit = the trunk lets that VLAN in
  /** @type {THREE.Mesh[]} */
  const chips = [];
  for (const id of opts.chips ?? []) {
    const d = /** @type {any} */ (state.devices[id]);
    for (const [port, cfg] of Object.entries(d?.ports ?? {})) {
      if (/** @type {any} */ (cfg).mode !== 'trunk') continue;
      [10, 20, 30].forEach((vlan, j) => {
        const on = /** @type {any} */ (cfg).allowed.includes(vlan);
        const color = /** @type {any} */ (VLANS)[`VLAN ${vlan}`];
        const chip = box(0.026, 0.02, 0.012, mat(color, { emissive: color, emissiveIntensity: on ? 0.8 : 0, transparent: !on, opacity: on ? 1 : 0.3 }));
        chip.position.copy(at(id).add(portOffset(Number(port))).add(new THREE.Vector3((j - 1) * 0.032, 0.055, 0.01)));
        chip.userData.chip = `${id}:${port}:${vlan}`;
        chip.userData.on = on;
        group.add(chip);
        chips.push(chip);
      });
    }
  }

  let cables = 0;
  for (const l of state.links) {
    const a = cableEnd(l.a[0], l.a[1]);
    const b = cableEnd(l.b[0], l.b[1]);
    const swEnd = /** @type {any} */ (state.devices[l.a[0]]).kind === 'switch' ? l.a : l.b;
    const color = portColor(/** @type {any} */ (state.devices[swEnd[0]]).ports?.[swEnd[1]]);
    const low = Math.min(a.y, b.y) - 0.12;
    const curve = new THREE.CatmullRomCurve3([
      a,
      a.clone().add(new THREE.Vector3(0, -0.04, 0.03)),
      new THREE.Vector3((a.x + b.x) / 2, low, FRONT - 0.02),
      b.clone().add(new THREE.Vector3(0, -0.04, 0.03)),
      b,
    ]);
    const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 40, 0.0055, 6, false), mat(color, { roughness: 0.5, metalness: 0.05 }));
    tube.userData.cable = l;
    group.add(tube);
    cables += 1;
  }

  return {
    group,
    hits,
    chips,
    cables,
    cableEnd,
    /** Where the packet ball passes a device: its centre, just in front of it. @param {string} deviceId */
    anchor: (deviceId) => at(deviceId).add(new THREE.Vector3(0, 0, 0.03)),
    /** A switch port's centre on the face (bench frame). @param {string} deviceId @param {number} n */
    port: (deviceId, n) => at(deviceId).add(portOffset(n)),
    meshes() {
      let n = 0;
      group.traverse((o) => {
        if (o instanceof THREE.Mesh) n += 1;
      });
      return n;
    },
    dispose() {
      group.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        o.geometry.dispose();
        for (const m of [o.material].flat()) m.dispose();
      });
      for (const x of extra) x.dispose();
      group.removeFromParent();
    },
  };
}

/** Light frosted glass with a bright rim and a soft top highlight (macOS look, blue-white). */
export function glassPanel(/** @type {CanvasRenderingContext2D} */ g, /** @type {number} */ W, /** @type {number} */ H, r = 26) {
  g.fillStyle = 'rgba(255,255,255,0.72)';
  g.beginPath();
  g.roundRect(4, 4, W - 8, H - 8, r);
  g.fill();
  const hi = g.createLinearGradient(0, 0, 0, H);
  hi.addColorStop(0, 'rgba(255,255,255,0.65)');
  hi.addColorStop(0.45, 'rgba(255,255,255,0)');
  hi.addColorStop(1, 'rgba(219,234,254,0.35)');
  g.fillStyle = hi;
  g.fill();
  g.strokeStyle = 'rgba(255,255,255,0.95)';
  g.lineWidth = 3;
  g.stroke();
  g.strokeStyle = 'rgba(0,96,223,0.18)';
  g.lineWidth = 1.5;
  g.beginPath();
  g.roundRect(7, 7, W - 14, H - 14, r - 3);
  g.stroke();
}

/**
 * A plane with a canvas texture (no canvas in node: the plane stays blank, drawing is skipped).
 * @param {Document | null} doc @param {number} W @param {number} H @param {number} widthM
 */
export function makeCanvasPlane(doc, W, H, widthM) {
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

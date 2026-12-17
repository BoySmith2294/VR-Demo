// ด่านซ่อมเน็ต: the 3D side of the missions (network-stage.js + network-devices.js), real three.js in node (no canvas).
import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { createNetworkStage, NET } from '../src/adapters/network-stage.js';
import { buildDevices, PACKET_MS_PER_HOP } from '../src/adapters/network-devices.js';
import { MISSIONS } from '../src/ui/net-missions.js';
import { trace } from '../src/ui/net-sim.js';

function stageWorld() {
  const clock = { t: 0 };
  const stage = createNetworkStage({ document: null, now: () => clock.t });
  stage.root.position.set(0, 0, -2.3);
  stage.root.updateMatrixWorld(true);
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 100);
  camera.position.set(0, 1.6, 0);
  camera.updateMatrixWorld(true);
  const eye = new THREE.Vector3(0, 1.6, 0);
  const ray = (/** @type {number[]} */ w) => new THREE.Raycaster(eye.clone(), new THREE.Vector3(...w).sub(eye).normalize());
  const at = (/** @type {number} */ ms) => {
    clock.t = ms;
    stage.tick(camera);
  };
  return { stage, camera, clock, eye, ray, at };
}
const v = (/** @type {any} */ p) => new THREE.Vector3(...(Array.isArray(p) ? p : p.toArray()));
const M = (/** @type {string} */ id) => /** @type {any} */ (MISSIONS.find((m) => m.id === id));

describe('network stage: devices and packets', () => {
  it('showMission builds one mesh per device at its layout, mission 0 shows the old switch only', () => {
    const { stage } = stageWorld();
    const m = M('m5-acl');
    stage.showMission(m, m.start);
    const shown = stage.getMission();
    expect(shown.round).toBe(false);
    expect(shown.devices.sort()).toEqual(Object.keys(m.start.devices).sort());
    for (const id of shown.devices) {
      const p = v(stage.anchor(id));
      expect(p.x).toBeCloseTo(m.layout[id].x, 5);
      expect(p.y).toBeCloseTo(m.layout[id].y, 5);
    }
    expect(shown.cables).toBe(m.start.links.length);
    stage.showMission(null, null);
    expect(stage.getMission()).toMatchObject({ round: true, devices: [], cables: 0 });
  });

  it('buildDevices on its own: anchors and a hit box per device', () => {
    const m = M('m2-gateway');
    const d = buildDevices(m.start, m.layout);
    expect(d.anchor('r1').x).toBeCloseTo(m.layout.r1.x, 5);
    expect(d.hits.map((h) => h.userData.device).sort()).toEqual(Object.keys(m.start.devices).sort());
    d.dispose();
  });

  it('packet ball walks hop anchors in PACKET_MS_PER_HOP steps and stops red at stop.device', () => {
    const { stage, at } = stageWorld();
    const m = M('m1-cable');
    stage.showMission(m, m.start);
    const t = /** @type {any} */ (trace(m.start, 'pc1', 'srv1'));
    expect(t.stop.device).toBe('sw1');
    stage.playPacket(t.hops, t.stop);
    at(0);
    expect(v(stage.getPacket().at).distanceTo(v(stage.anchor('pc1')))).toBeLessThan(1e-6);
    at(PACKET_MS_PER_HOP / 2);
    const mid = v(stage.anchor('pc1')).lerp(v(stage.anchor('sw1')), 0.5);
    expect(v(stage.getPacket().at).distanceTo(mid)).toBeLessThan(1e-6);
    at(PACKET_MS_PER_HOP * 3);
    const p = stage.getPacket();
    expect(v(p.at).distanceTo(v(stage.anchor('sw1')))).toBeLessThan(1e-6);
    expect(p).toMatchObject({ visible: true, done: true, stopped: true });
    expect(p.color).toBe(0xef4444);
  });

  it('a packet that arrives ends green at the last hop', () => {
    const { stage, at } = stageWorld();
    const m = M('m2-gateway');
    const s = /** @type {any} */ (structuredClone(m.start));
    s.devices.pc1.gateway = '192.168.10.1';
    stage.showMission(m, s);
    const t = trace(s, 'pc1', 'srv1');
    expect(t.ok).toBe(true);
    stage.playPacket(t.hops);
    at(PACKET_MS_PER_HOP * 10);
    expect(v(stage.getPacket().at).distanceTo(v(stage.anchor('srv1')))).toBeLessThan(1e-6);
    expect(stage.getPacket()).toMatchObject({ done: true, stopped: false, color: 0x22c55e });
  });

  it('playPacket again cancels the running one', () => {
    const { stage, at } = stageWorld();
    const m = M('m2-gateway');
    stage.showMission(m, m.start);
    stage.playPacket([{ device: 'srv1' }, { device: 'r1' }, { device: 'sw1' }]);
    at(PACKET_MS_PER_HOP * 1.5);
    stage.playPacket([{ device: 'pc1' }, { device: 'sw1' }]);
    at(PACKET_MS_PER_HOP * 1.5);
    expect(v(stage.getPacket().at).distanceTo(v(stage.anchor('pc1')))).toBeLessThan(1e-6);
    expect(stage.getPacket().done).toBe(false);
    stage.showMission(m, m.start); // a new mission (or reset) hides it
    expect(stage.getPacket().visible).toBe(false);
  });

  it('ray over a device hovers {kind:device, id}', () => {
    const { stage, ray } = stageWorld();
    const m = M('m2-gateway');
    stage.showMission(m, m.start);
    for (const id of Object.keys(m.start.devices)) expect(stage.pick(ray(stage.boneWorld(`dev:${id}`)))).toMatchObject({ kind: 'device', id });
    stage.showMission(null, null);
    expect(stage.pick(ray(/** @type {number[]} */ (stage.boneWorld('p5'))))).toMatchObject({ kind: 'port', id: 'p5' });
  });

  it('showMission twice does not leak: geometries disposed', () => {
    const { stage } = stageWorld();
    const m = M('m5-acl');
    stage.showMission(m, m.start);
    const spy = vi.spyOn(THREE.BufferGeometry.prototype, 'dispose');
    const before = stage.getMission().meshes;
    stage.showMission(m, m.start);
    expect(spy.mock.calls.length).toBeGreaterThanOrEqual(before);
    expect(stage.getMission().meshes).toBe(before);
    stage.setNetState(m.start);
    expect(stage.getMission().meshes).toBe(before);
    spy.mockRestore();
  });

  it('inside card and stars: shown in a mission, gone in the plug round', () => {
    const { stage } = stageWorld();
    const m = M('m2-gateway');
    stage.showMission(m, m.start);
    stage.showInside('pc1', 'Gateway ที่ตั้งไว้ไม่มีใครตอบ');
    stage.setStars(2, 3);
    expect(stage.getMission()).toMatchObject({ inside: 'pc1', stars: 2, best: 3 });
    stage.showMission(null, null);
    expect(stage.getMission()).toMatchObject({ inside: null, stars: null });
    expect(NET.snapTarget).toBe(0.045);
  });
});

describe('network stage: things the hands carry', () => {
  /** stageWorld + fingers: a pinch point on the eye's line to a world point */
  function hands() {
    const w = stageWorld();
    const none = { hover: null, ray: null, pinch: null };
    const pinchToward = (/** @type {number[]} */ p) => w.eye.clone().lerp(new THREE.Vector3(...p), 0.5);
    const move = (/** @type {THREE.Vector3} */ pinch, n = 10) => {
      for (let i = 0; i < n; i++) {
        w.stage.update({ Left: none, Right: { hover: null, ray: null, pinch } }, 1280, 720, w.camera);
        w.clock.t += 33;
        w.stage.tick(w.camera);
      }
    };
    /** @type {any[]} */ const drops = [];
    /** @type {any} */ let answer = null;
    w.stage.onDrop((id, target) => {
      drops.push([id, target]);
      return answer;
    });
    return { ...w, pinchToward, move, drops, answer: (/** @type {any} */ a) => (answer = a) };
  }
  const xy = (/** @type {any} */ a, /** @type {any} */ b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const cards = [
    { id: 'gw:192.168.10.1', kind: 'gateway_card', label: 'Gateway 192.168.10.1' },
    { id: 'gw:192.168.30.1', kind: 'gateway_card', label: 'Gateway 192.168.30.1' },
  ];

  it('carried card follows the pinch and drops onto the nearest target within releaseIn', () => {
    const t = hands();
    const m = M('m2-gateway');
    t.stage.showMission(m, m.start);
    t.stage.setPickables(cards);
    expect(t.stage.pick(t.ray(/** @type {any} */ (t.stage.boneWorld('item:gw:192.168.30.1'))))).toMatchObject({ kind: 'pickable', id: 'gw:192.168.30.1' });
    expect(t.stage.beginCarry('Right', 'gw:192.168.10.1')).toBe(true);
    expect(t.stage.beginCarry('Left', 'gw:192.168.30.1')).toBe(false); // one at a time
    const pc = /** @type {number[]} */ (t.stage.boneWorld('dev:pc1'));
    t.move(t.pinchToward(pc));
    expect(xy(t.stage.boneWorld('item:gw:192.168.10.1'), pc)).toBeLessThan(0.01);
    t.answer({ type: 'set_gateway', device: 'pc1', gateway: '192.168.10.1' });
    expect(t.stage.endHold('Right')).toBe(true);
    expect(t.drops).toEqual([['gw:192.168.10.1', { device: 'pc1' }]]);
    // far from everything: no target
    t.stage.beginCarry('Right', 'gw:192.168.30.1');
    t.move(t.pinchToward(t.stage.root.localToWorld(new THREE.Vector3(0.3, 1.95, NET.sw.front)).toArray()));
    t.stage.endHold('Right');
    expect(t.drops.at(-1)).toEqual(['gw:192.168.30.1', null]);
  });

  it('onDrop null sends the item back over returnMs', () => {
    const t = hands();
    const m = M('m2-gateway');
    t.stage.showMission(m, m.start);
    t.stage.setPickables(cards);
    const rest = t.stage.boneWorld('item:gw:192.168.10.1');
    t.stage.beginCarry('Right', 'gw:192.168.10.1');
    t.move(t.pinchToward(/** @type {number[]} */ (t.stage.boneWorld('dev:srv1'))));
    t.stage.endHold('Right');
    t.clock.t += NET.returnMs / 2;
    t.stage.tick(t.camera);
    expect(xy(t.stage.boneWorld('item:gw:192.168.10.1'), rest)).toBeGreaterThan(0.001);
    t.clock.t += NET.returnMs;
    t.stage.tick(t.camera);
    expect(xy(t.stage.boneWorld('item:gw:192.168.10.1'), rest)).toBeLessThan(1e-6);
    // the hand lost while carrying: it goes back too, and nothing is held
    t.stage.beginCarry('Right', 'gw:192.168.10.1');
    t.move(t.pinchToward(/** @type {number[]} */ (t.stage.boneWorld('dev:pc1'))), 4);
    t.stage.letGo();
    expect(t.stage.getCarry()).toBeNull();
    t.clock.t += NET.returnMs + 10;
    t.stage.tick(t.camera);
    expect(xy(t.stage.boneWorld('item:gw:192.168.10.1'), rest)).toBeLessThan(1e-6);
  });

  it('ACL rules sit as a vertical list; dropping between rows gives that index', () => {
    const t = hands();
    const m = M('m5-acl');
    t.stage.showMission(m, m.start);
    t.stage.setPickables(m.start.devices.r1.acl.map((/** @type {any} */ r, /** @type {number} */ i) => ({ id: `acl:r1:${i}`, kind: 'acl_rule', label: `${r.action} ${r.src}` })));
    const rows = [0, 1, 2].map((i) => /** @type {number[]} */ (t.stage.boneWorld(`item:acl:r1:${i}`)));
    expect(rows[0][0]).toBeCloseTo(rows[2][0], 6);
    expect(rows[0][1]).toBeGreaterThan(rows[1][1]);
    expect(rows[1][1]).toBeGreaterThan(rows[2][1]);
    t.stage.beginCarry('Right', 'acl:r1:2');
    t.move(t.pinchToward(/** @type {number[]} */ (t.stage.boneWorld('slot:r1:0'))));
    t.stage.endHold('Right');
    expect(t.drops.at(-1)).toEqual(['acl:r1:2', { device: 'r1', index: 0 }]);
    // the permit/deny badge of a row is its own thing to tap
    expect(t.stage.pick(t.ray(/** @type {any} */ (t.stage.boneWorld('badge:r1:1'))))).toMatchObject({ kind: 'rule', id: 'r1:1' });
  });

  it('cable plug sits in its port, VLAN tags carry to ports, trunk chips are hoverable', () => {
    const t = hands();
    const m1 = M('m1-cable');
    t.stage.showMission(m1, m1.start);
    t.stage.setPickables([{ id: 'cable:pc1', kind: 'cable', label: 'สาย pc1' }]);
    expect(xy(t.stage.boneWorld('item:cable:pc1'), t.stage.boneWorld('port:sw1:4'))).toBeLessThan(0.01);
    t.stage.beginCarry('Right', 'cable:pc1');
    t.move(t.pinchToward(/** @type {number[]} */ (t.stage.boneWorld('port:sw1:2'))));
    t.stage.endHold('Right');
    expect(t.drops.at(-1)).toEqual(['cable:pc1', { device: 'sw1', port: 2 }]);
    const m4 = M('m4-trunk');
    t.stage.showMission(m4, m4.start);
    for (const vlan of [10, 20, 30]) expect(t.stage.pick(t.ray(/** @type {any} */ (t.stage.boneWorld(`chip:sw2:8:${vlan}`))))).toMatchObject({ kind: 'chip', id: `sw2:8:${vlan}` });
    expect(t.stage.getMission().chips).toEqual({ 'sw1:8:10': true, 'sw1:8:20': true, 'sw1:8:30': true, 'sw2:8:10': true, 'sw2:8:20': true, 'sw2:8:30': false });
  });
});

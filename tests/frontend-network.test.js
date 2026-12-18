// ขั้น 29: ด่านเครือข่าย (เสียบสาย LAN). The rules, the real three.js stage in node (no canvas), the level and the
// controller with two levels on the menu bar.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createNetworkGame, formatClock, TASKS, XP_PER_PORT, vlanOfPort } from '../src/ui/network-game.js';
import { createNetworkLevel, WRONG_AFTER_MS } from '../src/ui/network-level.js';
import { createNetworkStage, NET, portXY } from '../src/adapters/network-stage.js';
import { createVrController, PINCH_HOLD_MS } from '../src/ui/vr-controller.js';

describe('network game rules', () => {
  it('the asked port gives XP, another port is a mistake, the round ends after the last task', () => {
    let t = 0;
    const g = createNetworkGame({ now: () => t });
    expect(g.current()).toEqual(TASKS[0]);
    expect(g.plug(2)).toMatchObject({ ok: false, reason: 'wrong', asked: { port: 1 } });
    expect(g.getState()).toMatchObject({ xp: 0, mistakes: 1, index: 0 });
    t = 1000;
    expect(g.plug(1)).toMatchObject({ ok: true, xp: XP_PER_PORT, done: false });
    expect(g.plug(1)).toMatchObject({ ok: false, reason: 'taken' });
    for (const task of TASKS.slice(1)) {
      t += 5000;
      expect(g.plug(task.port).ok).toBe(true);
    }
    expect(g.getState()).toMatchObject({ done: true, xp: XP_PER_PORT * TASKS.length, connected: TASKS.map((x) => x.port) });
    const end = g.elapsed();
    t += 60000;
    expect(g.elapsed()).toBe(end); // the clock stops at the end
    expect(g.plug(3)).toMatchObject({ ok: false, reason: 'over' });
    g.reset();
    expect(g.getState()).toMatchObject({ xp: 0, index: 0, done: false, connected: [], started: false });
  });

  it('every task asks a port whose VLAN it names, and the clock reads mm:ss', () => {
    for (const task of TASKS) expect(vlanOfPort(task.port)).toBe(task.vlan);
    expect(formatClock(0)).toBe('00:00');
    expect(formatClock(75_400)).toBe('01:15');
  });
});

/** The stage at the scene's place: the root where setLevel puts it (2.3 m ahead, user looking at -z). */
function stageWorld() {
  const clock = { t: 0 };
  const stage = createNetworkStage({ document: null, now: () => clock.t });
  stage.root.position.set(0, 0, -2.3);
  stage.root.updateMatrixWorld(true);
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 100);
  camera.position.set(0, 1.6, 0);
  camera.updateMatrixWorld(true);
  const eye = new THREE.Vector3(0, 1.6, 0);
  /** A pinch point half way from the eye to a world point: the eye's line through it ends there. */
  const pinchToward = (/** @type {number[]} */ w) => eye.clone().lerp(new THREE.Vector3(...w), 0.5);
  const none = { hover: null, ray: null, pinch: null };
  /** @param {THREE.Vector3 | null} pinch */
  const move = (pinch, n = 6) => {
    for (let i = 0; i < n; i++) {
      stage.update({ Left: none, Right: { hover: null, ray: null, pinch } }, 1280, 720, camera);
      clock.t += 33;
      stage.tick(camera);
    }
  };
  return { stage, camera, clock, eye, pinchToward, move };
}

describe('network stage (three.js, node)', () => {
  it('a ray at the plug picks the plug, at a port picks that port', () => {
    const { stage, eye } = stageWorld();
    const ray = (/** @type {number[]} */ w) => new THREE.Raycaster(eye.clone(), new THREE.Vector3(...w).sub(eye).normalize());
    expect(stage.pick(ray(/** @type {number[]} */ (stage.boneWorld('plug'))))).toMatchObject({ kind: 'plug', id: 'plug' });
    expect(stage.pick(ray(/** @type {number[]} */ (stage.boneWorld('p5'))))).toMatchObject({ kind: 'port', id: 'p5' });
  });

  it('the held plug follows the fingers and reaches the port they cover; a port that says no is not asked again', () => {
    const { stage, pinchToward, move, clock, camera } = stageWorld();
    /** @type {{n: number, ms: number, r: boolean | undefined}[]} */ const asked = [];
    stage.onReach((n, ms) => {
      // port 1 takes it at once; another one says "not yet" for 100 ms, then no
      const r = n === 1 ? (stage.connect(n), true) : ms < 100 ? undefined : false;
      asked.push({ n, ms, r });
      return r;
    });
    expect(stage.beginHold('Right')).toBe(true);
    move(pinchToward(/** @type {number[]} */ (stage.boneWorld('p3'))), 10);
    const on3 = asked.filter((a) => a.n === 3);
    expect(on3.at(-1)?.r).toBe(false); // asked while the plug stayed, until it said no
    expect(on3.slice(0, -1).every((a) => a.r === undefined)).toBe(true);
    expect(stage.getHandling().refused).toBe(3);
    const before = asked.length;
    move(pinchToward(/** @type {number[]} */ (stage.boneWorld('p3'))));
    expect(asked.length).toBe(before); // not asked again
    move(pinchToward(/** @type {number[]} */ (stage.boneWorld('p1'))));
    expect(asked.filter((a) => a.r === false).map((a) => a.n)).toEqual([3]); // passing over port 2 is not a try
    clock.t += NET.insertMs + 50;
    stage.tick(camera);
    expect(stage.getHandling().plugged).toEqual([1]);
  });

  it('a port that takes the plug keeps a cable in it and a new plug hangs ready', () => {
    const { stage, pinchToward, move, clock, camera } = stageWorld();
    stage.onReach((n) => {
      stage.connect(n);
      return true;
    });
    stage.beginHold('Right');
    move(pinchToward(/** @type {number[]} */ (stage.boneWorld('p6'))));
    clock.t += NET.insertMs + 50;
    stage.tick(camera);
    const h = stage.getHandling();
    expect(h.plugged).toEqual([6]);
    expect(h.holder).toBeNull();
    const rest = h.plug;
    expect(rest[1]).toBeCloseTo(NET.rest.y, 5); // back under the ports
    // letting go without a port: the plug glides back
    stage.beginHold('Left');
    stage.endHold('Left');
    expect(stage.getHandling().glide).toBe(true);
    stage.reset();
    expect(stage.getHandling().plugged).toEqual([]);
  });

  it('ports sit on the face of the switch, left to right', () => {
    for (let n = 1; n < 8; n++) expect(portXY(n + 1).x).toBeGreaterThan(portXY(n).x);
    expect(portXY(1).x - NET.port.w / 2).toBeGreaterThan(NET.sw.x - NET.sw.w / 2);
    expect(portXY(8).x + NET.port.w / 2).toBeLessThan(NET.sw.x + NET.sw.w / 2);
  });
});

describe('network level + controller', () => {
  /** Fake scene for the controller, the real level and stage. */
  async function setup() {
    const w = stageWorld();
    /** @type {any} */
    let shown = null;
    /** @type {{kind: string, id: string} | null} */
    let hover = null;
    /** @type {any[]} */ const cues = [];
    /** @type {any[]} */ const levelCues = [];
    /** @type {any[]} */ let menu = [];
    const scene = {
      setLevel: (/** @type {any} */ s) => (shown = s),
      hoverOf: () => hover,
      setMenu: (/** @type {boolean} */ _o, /** @type {any[]} */ items) => (menu = items ?? menu),
      shoot: () => false,
      grab: () => false,
      release: () => false,
      relayout() {},
    };
    const level = createNetworkLevel({ scene, load: async () => /** @type {any} */ (w.stage), onCue: (c) => levelCues.push(c), now: () => w.clock.t });
    const fakeAnatomy = { isActive: () => false, isLoading: () => false, enter: async () => {}, menuItems: () => [], menu: () => null, tap: () => ({ kind: 'miss', text: '' }), holdStart: () => null, holdEnd: () => false, isBusy: () => false, stopAll() {}, getState: () => ({}) };
    const c = createVrController({
      scene: /** @type {any} */ (scene),
      startOpen: true,
      onRecenter() {},
      levels: [
        { id: 'anatomy', label: 'ด่านกายวิภาค', level: fakeAnatomy },
        { id: 'network', label: 'ด่านเครือข่าย', level },
      ],
      onCue: (x) => cues.push(x),
      now: () => w.clock.t,
    });
    let ts = 1000;
    const frame = () => ({ timestampMs: ts, left: null, right: { isObserved: true, trackId: 1 } });
    const pinch = (/** @type {'start'|'end'} */ phase) => c.handle(frame(), [{ name: 'pinch', hand: 'Right', phase, trackId: 1 }]);
    const wait = (/** @type {number} */ ms) => {
      ts += ms;
      return c.handle(frame(), []);
    };
    return { ...w, level, c, cues, levelCues, menu: () => menu, shown: () => shown, setHover: (/** @type {any} */ h) => (hover = h), pinch, wait };
  }

  it('the bar has a button per level; the network level shows its own buttons', async () => {
    const t = await setup();
    expect(t.menu().map((i) => i.id)).toEqual(['recenter', 'relayout', 'sound', 'anatomy', 'network', 'close']);
    t.setHover({ kind: 'menu', id: 'network' });
    t.pinch('start');
    await Promise.resolve();
    await Promise.resolve();
    expect(t.level.isActive()).toBe(true);
    expect(t.shown()).toBe(t.stage);
    expect(t.menu().map((i) => i.id)).toEqual(['recenter', 'net_reset', 'net_next', 'net_exit', 'close']);
    expect(t.c.getState().level).toMatchObject({ active: true, index: 0, asked: TASKS[0].port });
  });

  it('pinch held on the plug takes it; the plug into the asked port scores +100 XP and moves on', async () => {
    const t = await setup();
    await t.level.enter();
    t.setHover({ kind: 'plug', id: 'plug' });
    t.pinch('start');
    const got = t.wait(PINCH_HOLD_MS + 10);
    expect(got.map((x) => x.kind)).toEqual(['grab']);
    expect(t.level.isBusy()).toBe(true);
    // wrong port first: it counts once the plug stayed there WRONG_AFTER_MS
    t.move(t.pinchToward(/** @type {number[]} */ (t.stage.boneWorld('p2'))), 4);
    expect(t.level.getState().mistakes).toBe(0);
    t.move(t.pinchToward(/** @type {number[]} */ (t.stage.boneWorld('p2'))), Math.ceil(WRONG_AFTER_MS / 33) + 2);
    expect(t.levelCues.at(-1)).toMatchObject({ kind: 'miss' });
    expect(t.level.getState()).toMatchObject({ xp: 0, mistakes: 1 });
    // then the asked one
    t.move(t.pinchToward(/** @type {number[]} */ (t.stage.boneWorld(`p${TASKS[0].port}`))));
    expect(t.levelCues.at(-1)).toMatchObject({ kind: 'shoot' });
    expect(t.level.getState()).toMatchObject({ xp: XP_PER_PORT, index: 1, connected: [TASKS[0].port], holder: null });
    // the fingers open: the plug is already in, nothing else happens
    expect(t.pinch('end')).toEqual([]);
    expect(t.level.isBusy()).toBe(false);
  });

  it('ขั้น 30: a held pinch anywhere takes the plug, and it flies to the fingers', async () => {
    const t = await setup();
    await t.level.enter();
    t.setHover(null); // not on the plug at all
    t.pinch('start');
    expect(t.wait(PINCH_HOLD_MS + 10).map((x) => x.kind)).toEqual(['grab']);
    const target = /** @type {number[]} */ (t.stage.boneWorld('p6'));
    t.move(t.pinchToward(target), 2); // not yet over any port: on its way
    t.move(t.pinchToward(/** @type {number[]} */ (t.stage.boneWorld('p6'))), 1);
    const plug = new THREE.Vector3(.../** @type {number[]} */ (t.stage.boneWorld('plug')));
    expect(plug.distanceTo(new THREE.Vector3(...target))).toBeLessThan(0.08);
  });

  it('ขั้น 30: fingers opening close to the asked port plug it in; elsewhere the plug waits, can be taken again, then goes back', async () => {
    const t = await setup();
    await t.level.enter();
    t.setHover({ kind: 'plug', id: 'plug' });
    t.pinch('start');
    t.wait(PINCH_HOLD_MS + 10);
    // 5.5 cm above the asked port (outside its snap radius, inside releaseIn), coming from higher up: no plug-in while held
    const c = portXY(TASKS[0].port);
    const at = (/** @type {number} */ dy) => t.stage.root.localToWorld(new THREE.Vector3(c.x, c.y + dy, NET.sw.front + 0.035)).toArray();
    t.move(t.pinchToward(at(0.11)), 10);
    t.move(t.pinchToward(at(0.055)), 10);
    expect(t.level.getState().xp).toBe(0);
    expect(t.pinch('end')).toEqual([]); // went in: only the level's own +XP cue
    expect(t.levelCues.at(-1)).toMatchObject({ kind: 'shoot' });
    expect(t.level.getState()).toMatchObject({ xp: XP_PER_PORT, connected: [TASKS[0].port] });
    // next task: let go far from the ports
    t.clock.t += NET.insertMs + 50;
    t.stage.tick(t.camera);
    t.pinch('start');
    t.wait(PINCH_HOLD_MS + 10);
    const far = t.stage.root.localToWorld(new THREE.Vector3(-0.4, 1.8, NET.sw.front + 0.035)).toArray();
    t.move(t.pinchToward(far), 8);
    expect(t.pinch('end').map((x) => x.kind)).toEqual(['release']);
    const waited = /** @type {number[]} */ (t.stage.getHandling().plug);
    t.clock.t += NET.returnDelayMs / 2;
    t.stage.tick(t.camera);
    expect(t.stage.getHandling().plug).toEqual(waited); // still where the fingers left it
    t.pinch('start');
    expect(t.wait(PINCH_HOLD_MS + 10).map((x) => x.kind)).toEqual(['grab']); // taken again
    t.pinch('end');
    t.clock.t += NET.returnDelayMs + NET.returnMs + 50;
    t.stage.tick(t.camera);
    expect(t.stage.getHandling().plug[1]).toBeCloseTo(NET.rest.y, 5); // back where it hangs
  });

  it('a short pinch on a port tells its VLAN; leaving the level hides it', async () => {
    const t = await setup();
    await t.level.enter();
    expect(t.level.tap({ kind: 'port', id: 'p4' }).text).toContain('VLAN 20');
    expect(t.level.menu('net_exit')).toMatchObject({ kind: 'menu_close' });
    expect(t.shown()).toBeNull();
    expect(t.level.isActive()).toBe(false);
  });
});

// ขั้น 19: menu bar you press and move with the hand. Scene part (real three.js in node, no WebGL) and
// controller rules (fake scene, then the real gesture engine on synthetic frames).
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createVrScene, layoutMenuBar, MENU_BAR, rayAnchorOf } from '../src/adapters/vr-scene.js';
import { createVrController, POKE_MS } from '../src/ui/vr-controller.js';
import { createGestureEngine, deriveConfig, DEFAULT_GESTURE_CONFIG } from '../src/core/gesture/index.js';
import { makeFrame, makeHand, makeHandOutput } from './fixtures/synthetic-hand.js';

const VIEW = { frameWidth: 1280, frameHeight: 720, viewWidth: 1280, viewHeight: 720, fit: /** @type {const} */ ('cover'), previewMirrored: /** @type {const} */ (false) };
const NONE = { Left: null, Right: null };
const ITEMS = [
  { id: 'recenter', label: 'หันกลับด้านหน้า' },
  { id: 'relayout', label: 'จัดฉากใหม่' },
  { id: 'sound', label: 'ปิดเสียง' },
  { id: 'close', label: 'ปิดเมนู' },
];

function handAt(pose, hand, to, size = 0.16) {
  const lm = makeHand(pose, { hand, size, cx: 0.5, cy: 0.55 });
  const a = rayAnchorOf(lm);
  return lm.map((p) => ({ x: p.x + to.x - a.x, y: p.y + to.y - a.y, z: p.z }));
}

function world(view = VIEW) {
  const s = createVrScene({ now: () => 1000, setTimer: () => 0 });
  s.setViewport(view);
  let t = 1000;
  /** Put the Right hand's ray on a world point (fixed-point aim at the hand's current distance). */
  const aim = (/** @type {number[]} */ worldPt, pose = 'open') => {
    for (let k = 0; k < 3; k++) {
      const [px, py] = s.aimScreen(/** @type {any} */ (worldPt), 'Right');
      const to = /** @type {{x: number, y: number}} */ (s.screenToFrame(px, py));
      t += 33;
      s.updateHands(makeFrame(t, { right: makeHandOutput('Right', 'TRACKED', handAt(pose, 'Right', to)) }), NONE);
    }
    return s.hoverOf('Right');
  };
  s.updateHands(makeFrame(t, { right: makeHandOutput('Right', 'TRACKED', handAt('open', 'Right', { x: 0.5, y: 0.6 })) }), NONE);
  return { s, aim };
}

describe('menu bar layout', () => {
  it('buttons sit inside the pill in order, with room between them, and fit the canvas', () => {
    for (const ids of [['close'], ['relayout', 'sound', 'close'], ITEMS.map((i) => i.id), ['a', 'b', 'c', 'd', 'e', 'close'], ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'close']]) {
      const l = layoutMenuBar(ids);
      expect(l.x).toBeGreaterThanOrEqual(0);
      expect(l.x + l.w).toBeLessThanOrEqual(MENU_BAR.W);
      for (let i = 0; i < ids.length; i++) {
        expect(l.cx[i] - MENU_BAR.btn / 2).toBeGreaterThan(l.statusX === null ? l.x : l.statusX + MENU_BAR.statusW); // many buttons: no clock
        expect(l.cx[i] + MENU_BAR.btn / 2).toBeLessThan(l.x + l.w);
        if (i) expect(l.cx[i] - l.cx[i - 1]).toBeGreaterThanOrEqual(MENU_BAR.btn + MENU_BAR.gap);
      }
    }
  });
});

describe('menu bar in 3D: press and move with the ray', () => {
  it('the ray finds each button, the bar body and the handle; nothing past the bar', () => {
    const { s, aim } = world();
    s.setMenu(true, ITEMS);
    const m = s.getMenu();
    expect(m.items.map((i) => i.id)).toEqual(ITEMS.map((i) => i.id));
    for (const it of m.items) expect(aim(it.world)).toEqual({ kind: 'menu', id: it.id });
    expect(aim(m.handle.world)).toEqual({ kind: 'menu', id: 'move' });
    // the left end of the pill (clock) is the bar, not a button
    const left = new THREE.Vector3(...m.items[0].world).lerp(new THREE.Vector3(...m.bar.world), -4);
    expect(aim(left.toArray())).toEqual({ kind: 'menu', id: 'bar' });
    // well above the bar: empty
    const above = new THREE.Vector3(...m.bar.world).add(new THREE.Vector3(0, 0.6, 0));
    expect(aim(above.toArray())).toBe(null);
  });

  it('ขั้น 20: with the bar open, the ray still reaches the boxes off the bar; the bar wins where it is nearer', () => {
    const { s, aim } = world();
    s.setMenu(true, ITEMS);
    const reached = s.getTargets().filter((t) => t.inFront).map((t) => aim(t.world)).filter((h) => h?.kind === 'target');
    expect(reached.length).toBeGreaterThan(0);
    for (const it of s.getMenu().items) expect(aim(it.world)).toEqual({ kind: 'menu', id: it.id });
  });

  it('grabMenu: the bar follows the ray, faces the eye, and stays where it is let go (world-locked)', () => {
    const { s, aim } = world();
    s.setMenu(true, ITEMS);
    const start = s.getMenu();
    aim(start.handle.world);
    expect(s.grabMenu('Right')).toBe(true);
    expect(s.getMenu().moving).toBe('Right');
    // carry it up and to the right
    const goal = new THREE.Vector3(...start.handle.world).add(new THREE.Vector3(0.35, 0.25, 0));
    aim(goal.toArray(), 'pinch');
    const moved = s.getMenu();
    const shift = new THREE.Vector3(...moved.bar.world).sub(new THREE.Vector3(...start.bar.world));
    expect(shift.x).toBeGreaterThan(0.2);
    expect(shift.y).toBeGreaterThan(0.12);
    expect(s.hoverOf('Right')).toEqual({ kind: 'menu', id: 'move' }); // the carrying hand keeps the handle
    // faces the eye: the bar normal points at the camera
    const P = (/** @type {any} */ p) => new THREE.Vector3(...p.world);
    const across = P(moved.items.at(-1)).sub(P(moved.items[0]));
    const up = P(moved.bar).sub(P(moved.handle));
    const n = across.clone().cross(up).normalize();
    expect(Math.abs(across.normalize().y)).toBeLessThan(1e-6); // no roll
    const toEye = s.camera.position.clone().sub(new THREE.Vector3(...moved.bar.world)).normalize();
    expect(n.dot(toEye)).toBeGreaterThan(0.99);
    expect(s.releaseMenu()).toBe(true);
    expect(s.getMenu().moving).toBe(null);
    // after release, moving the hand or turning the view leaves it there
    aim(start.handle.world);
    s.setLook(0.4, -0.1);
    expect(s.getMenu().bar.world).toEqual(moved.bar.world);
    // the moved bar still presses
    s.setLook(0, -0.1);
    expect(aim(s.getMenu().items[2].world)).toEqual({ kind: 'menu', id: 'sound' });
  });

  it('closing the menu or losing the camera ends a carry', () => {
    const { s, aim } = world();
    s.setMenu(true, ITEMS);
    aim(s.getMenu().handle.world);
    s.grabMenu('Right');
    s.setMenu(false);
    expect(s.getMenu().moving).toBe(null);
    s.setMenu(true);
    aim(s.getMenu().handle.world);
    s.grabMenu('Right');
    s.clearHands();
    expect(s.getMenu().moving).toBe(null);
  });

  it('portrait phone: the whole bar is on screen', () => {
    const { s } = world({ ...VIEW, viewWidth: 390, viewHeight: 844 });
    s.setMenu(true, ITEMS);
    const m = s.getMenu();
    for (const p of [...m.items, m.handle]) {
      expect(p.screen[0]).toBeGreaterThan(0);
      expect(p.screen[0]).toBeLessThan(390);
    }
    expect(m.bar.widthM).toBeLessThan(2 * 1.5 * Math.tan(Math.PI / 6) * (390 / 844));
  });
});

/** Scene double with the carry API. */
function fakeScene() {
  const log = [];
  const hover = { Left: null, Right: null };
  return {
    log,
    hover,
    hoverOf: (s) => hover[s],
    pointAt: (s) => hover[s], // the tests point with the same hand they aim with
    shoot: (id) => (log.push(['shoot', id]), true),
    grab: (id, s) => (log.push(['grab', id, s]), true),
    release: (id) => (log.push(['release', id]), true),
    relayout: () => log.push(['relayout']),
    setMenu: (open, items) => log.push(['menu', open, items?.map((i) => i.id) ?? null]),
    grabMenu: (s) => (log.push(['grabMenu', s]), true),
    releaseMenu: () => (log.push(['releaseMenu']), true),
  };
}
const ev = (name, phase, hand = 'Right', trackId = 1) => ({ name, phase, hand, trackId });
const frame = (ts) => ({ timestampMs: ts, left: { isObserved: false, trackId: null }, right: { isObserved: true, trackId: 1 } });

describe('menu bar: controller rules', () => {
  it('has a face-forward button when the app gives one; picking it recenters and the menu stays open', () => {
    const sc = fakeScene();
    let rec = 0;
    const c = createVrController({ scene: sc, onRecenter: () => (rec += 1) });
    c.handle(frame(0), [ev('fist_hold', 'start')]);
    expect(sc.log.at(-1)).toEqual(['menu', true, ['recenter', 'relayout', 'sound', 'close']]);
    sc.hover.Right = { kind: 'menu', id: 'recenter' };
    c.handle(frame(10), []);
    c.handle(frame(10 + POKE_MS), []); // pointed at it for 0.8 s
    expect(rec).toBe(1);
    expect(c.getState().menuOpen).toBe(true);
  });

  it('startOpen: the bar is open from the start, without a gesture, and fist_hold / close still close it', () => {
    const sc = fakeScene();
    const c = createVrController({ scene: sc, startOpen: true });
    expect(sc.log).toEqual([['menu', true, ['relayout', 'sound', 'close']]]);
    expect(c.getState().menuOpen).toBe(true);
    expect(c.getStats().menuToggles).toBe(0);
    c.handle(frame(0), [ev('fist_hold', 'start')]);
    expect(c.getState().menuOpen).toBe(false);
    c.handle(frame(10), [ev('fist_hold', 'start')]);
    sc.hover.Right = { kind: 'menu', id: 'close' };
    c.handle(frame(20), []);
    c.handle(frame(20 + POKE_MS), []);
    expect(c.getState().menuOpen).toBe(false);
  });

  it('pinch the handle carries the bar; pinch:end puts it down; no pick and no menu toggle meanwhile', () => {
    const sc = fakeScene();
    const c = createVrController({ scene: sc });
    c.handle(frame(0), [ev('fist_hold', 'start')]);
    sc.hover.Right = { kind: 'menu', id: 'move' };
    const cues = c.handle(frame(10), [ev('pinch', 'start')]);
    expect(cues.map((x) => x.kind)).toEqual(['grab']);
    expect(c.getState()).toMatchObject({ menuOpen: true, menuMovedBy: 'Right' });
    c.handle(frame(20), [ev('pinch', 'start', 'Left', 2)]); // the other hand cannot press while it moves
    c.handle(frame(30), [ev('fist_hold', 'start', 'Left', 2)]); // nor close it
    expect(c.getState().menuOpen).toBe(true);
    c.handle(frame(40), [ev('pinch', 'end')]);
    expect(c.getState()).toEqual({ held: { Left: null, Right: null }, menuOpen: true });
    expect(sc.log.filter((l) => l[0] === 'grabMenu' || l[0] === 'releaseMenu')).toEqual([['grabMenu', 'Right'], ['releaseMenu']]);
    expect(c.getStats()).toMatchObject({ menuMoves: 1, menuPicks: 0 });
  });

  it('a pinch on the bar body carries the bar, it is never a pick; pointing at the bar picks nothing; a fist never carries', () => {
    const sc = fakeScene();
    const c = createVrController({ scene: sc, startOpen: true });
    sc.hover.Right = { kind: 'menu', id: 'bar' };
    c.handle(frame(5), []);
    c.handle(frame(5 + POKE_MS + 50), []);
    expect(c.getStats()).toMatchObject({ menuPicks: 0, menuMoves: 0 });
    c.handle(frame(200 + POKE_MS), [ev('pinch', 'start')]);
    expect(c.getState().menuMovedBy).toBe('Right');
    c.handle(frame(1000), [ev('pinch', 'end')]);
    expect(c.getState()).toEqual({ held: { Left: null, Right: null }, menuOpen: true });
    c.handle(frame(1100), [ev('fist', 'start')]);
    c.handle(frame(1500), []);
    expect(c.getState().menuMovedBy).toBeUndefined();
    c.handle(frame(1600), [ev('fist_hold', 'start')]); // on the bar too, a long fist closes it
    expect(c.getState().menuOpen).toBe(false);
    expect(c.getStats().menuMoves).toBe(1);
  });

  it('closing the menu while carrying puts the bar down first', () => {
    const sc = fakeScene();
    const c = createVrController({ scene: sc });
    c.handle(frame(0), [ev('fist_hold', 'start')]);
    sc.hover.Right = { kind: 'menu', id: 'move' };
    c.handle(frame(10), [ev('pinch', 'start')]);
    c.closeMenu();
    expect(sc.log.slice(-2)).toEqual([['releaseMenu'], ['menu', false, null]]);
  });

  it('real gesture engine: hold a fist to open, pinch-hold the handle to carry, let go to place', () => {
    const sc = fakeScene();
    const c = createVrController({ scene: sc });
    const engine = createGestureEngine(deriveConfig(DEFAULT_GESTURE_CONFIG, null));
    let ts = 1000;
    const hold = (pose, ms) => {
      for (let k = 0; k * 33 < ms; k++) {
        ts += 33;
        const right = pose ? makeHandOutput('Right', 'TRACKED', makeHand(pose, { hand: 'Right', cx: 0.5, cy: 0.55 }), { trackId: 1, timestampMs: ts }) : undefined;
        const f = makeFrame(ts, { right });
        c.handle(f, engine.update(f), { confirmDelayMs: engine.getMetrics().lastConfirmDelayMs ?? 0 });
      }
    };
    hold('open', 400);
    hold('fist', 1000);
    expect(c.getState().menuOpen).toBe(true);
    hold('open', 400);
    sc.hover.Right = { kind: 'menu', id: 'move' };
    hold('pinch', 1500);
    expect(c.getState().menuMovedBy).toBe('Right');
    hold('open', 400);
    expect(c.getState().menuMovedBy).toBeUndefined();
    expect(c.getState().menuOpen).toBe(true);
    // hand lost mid-carry: the bar is put down, not stuck to a hand that is gone
    hold('pinch', 300);
    expect(c.getState().menuMovedBy).toBe('Right');
    hold(null, 600);
    expect(c.getState().menuMovedBy).toBeUndefined();
  });
});

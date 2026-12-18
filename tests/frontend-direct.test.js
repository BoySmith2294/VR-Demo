// ขั้น 27: a pinch right on a thing takes it (no aiming with the ray), and the index finger presses menu buttons.
// Real scene, controller and command gesture engine in node; synthetic hands.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createVrScene, pinchPoint, rayAnchorOf } from '../src/adapters/vr-scene.js';
import { createCommandGestures } from '../src/ui/gesture-profile.js';
import { createVrController, POKE_MS } from '../src/ui/vr-controller.js';
import { blendHands, makeFrame, makeHand, makeHandOutput } from './fixtures/synthetic-hand.js';

const VIEWS = {
  landscape: { frameWidth: 1280, frameHeight: 720, viewWidth: 1280, viewHeight: 720, fit: /** @type {const} */ ('cover'), previewMirrored: /** @type {const} */ (false) },
  portrait: { frameWidth: 1280, frameHeight: 720, viewWidth: 390, viewHeight: 844, fit: /** @type {const} */ ('cover'), previewMirrored: /** @type {const} */ (false) },
};
const shape = (/** @type {string} */ pose, o = {}) => makeHand(pose, { hand: 'Right', size: 0.16, cx: 0.5, cy: 0.55, ...(pose.startsWith('pinch') ? { pinchGap: 0 } : {}), ...o });

function setup(view = VIEWS.landscape) {
  let t = 1000;
  const s = createVrScene({ now: () => t, setTimer: () => 0 });
  s.setViewport(view);
  let on = true;
  const sound = { isOn: () => on, setOn: (/** @type {boolean} */ v) => { on = v; } };
  const g = createCommandGestures();
  const c = createVrController({ scene: s, sound, startOpen: true, onRecenter: () => {}, now: () => t });
  let at = { x: 0.5, y: 0.6 };
  /** One camera frame (33 ms) with the hand `lm` and its ray anchor on `to`. */
  const put = (/** @type {{x: number, y: number}[]} */ lm, to = at) => {
    at = to;
    t += 33;
    const a = rayAnchorOf(lm);
    const f = makeFrame(t, { right: makeHandOutput('Right', 'TRACKED', lm.map((p) => ({ x: p.x + to.x - a.x, y: p.y + to.y - a.y, z: p.z })), { trackId: 1, timestampMs: t }) });
    const ev = g.update(f);
    s.updateHands(f, g.getActive(), g.getPointing());
    const cues = c.handle(f, ev);
    c.watchAim(t);
    return cues;
  };
  const cur = () => /** @type {any} */ (s.getCursors()).Right;
  /** Anchor place that puts the pinch point ('pinchAt') or the index tip ('tipAt') of this hand over a world point. */
  const over = (/** @type {{x: number, y: number}[]} */ lm, /** @type {number[]} */ world, /** @type {'pinchAt'|'tipAt'} */ part, dx = 0, dy = 0) => {
    const [gx, gy] = s.worldToScreen(world);
    // solved on a scene of its own, so finding the place presses nothing here
    const probe = createVrScene({ now: () => 0, setTimer: () => 0 });
    probe.setViewport(view);
    let to = /** @type {{x: number, y: number}} */ (s.screenToFrame(gx, gy));
    for (let k = 0; k < 4; k++) {
      const a = rayAnchorOf(lm);
      probe.updateHands(makeFrame(1000 + k * 1000, { right: makeHandOutput('Right', 'TRACKED', lm.map((p) => ({ x: p.x + to.x - a.x, y: p.y + to.y - a.y, z: p.z })), { trackId: 1, timestampMs: 1000 + k * 1000 }) }), { Left: null, Right: null });
      const h = /** @type {any} */ (probe.getCursors()).Right;
      to = /** @type {any} */ (s.screenToFrame(h.screen[0] + gx + dx - h[part][0], h.screen[1] + gy + dy - h[part][1]));
    }
    return to;
  };
  const item = (/** @type {string} */ id) => /** @type {any} */ (s.getMenu().items.find((i) => i.id === id)).world;
  return { s, c, put, cur, over, item, isOn: () => on, at: () => at };
}
const times = (/** @type {number} */ n, /** @type {() => any[]} */ fn) => Array.from({ length: n }, fn).flat();

describe('pinch right on a thing', () => {
  for (const [name, view] of Object.entries(VIEWS)) {
    it(`${name}: fingertips over a box point at that box, wherever the ray goes; held, it comes along with no jump`, () => {
      let rayMissed = 0;
      for (let i = 0; i < 5; i++) {
        const w = setup(view);
        w.c.closeMenu();
        const id = `t${i}`;
        const box = () => /** @type {any} */ (w.s.getTargets().find((x) => x.id === id));
        // hand turned on its side: the ray and the fingertips are far apart on screen
        const open = shape('open', { rollDeg: 60 });
        const pinch = shape('pinch', { rollDeg: 60 });
        const to = w.over(pinch, box().world, 'pinchAt');
        times(4, () => w.put(open, to));
        times(4, () => w.put(pinch, to));
        expect(w.cur()).toMatchObject({ hover: { kind: 'target', id }, direct: true });
        const { origin, direction } = w.cur().ray;
        const miss = new THREE.Ray(new THREE.Vector3(...origin), new THREE.Vector3(...direction)).distanceToPoint(new THREE.Vector3(...box().world));
        if (miss > 0.3) rayMissed += 1;
        const before = box().screen;
        times(12, () => w.put(pinch));
        expect(w.c.getState().held.Right).toBe(id);
        expect(Math.hypot(box().screen[0] - before[0], box().screen[1] - before[1])).toBeLessThan(view.viewHeight * 0.01);
        // carried: it stays at the fingers
        for (let k = 1; k <= 10; k++) w.put(pinch, { x: to.x + (0.5 - to.x) * k * 0.05, y: to.y });
        times(6, () => w.put(pinch));
        const p = w.cur().pinchAt;
        expect(Math.hypot(box().screen[0] - p[0], box().screen[1] - p[1])).toBeLessThan(view.viewHeight * 0.05);
        expect(w.cur().hover).toEqual({ kind: 'target', id });
        times(5, () => w.put(open));
        expect(w.c.getState().held.Right).toBe(null);
      }
      expect(rayMissed, 'boxes the ray alone would have missed').toBeGreaterThan(2);
    });
  }

  it('the point stays put while the fingers close, so closing does not slide off', () => {
    const open = shape('open');
    const pinch = shape('pinch');
    const pos = [0, 0.25, 0.5, 0.75, 1].map((k) => {
      const p = blendHands(open, pinch, k).map((/** @type {any} */ q) => new THREE.Vector3(q.x * (16 / 9), q.y, 0));
      const a = new THREE.Vector3().addScaledVector(p[5], 0.7).addScaledVector(p[0], 0.3);
      const palm = p[5].distanceTo(p[17]);
      return pinchPoint(p, a, new THREE.Vector3()).sub(a).divideScalar(palm);
    });
    for (const q of pos) expect(q.distanceTo(pos[4])).toBeLessThan(0.4); // palm widths; between the open tips it is far more
  });

  for (const [name, view] of Object.entries(VIEWS)) {
    it(`${name}: what the open fingers are on stays the aim while they close; after that the point is where the tips meet`, () => {
      const w = setup(view);
      const at = () => /** @type {[number, number]} */ (w.cur().pinchAt);
      times(8, () => w.put(shape('open')));
      const open = at();
      const off = () => Math.hypot(at()[0] - open[0], at()[1] - open[1]);
      for (const k of [0.4, 0.8, 1, 1, 1, 1]) {
        w.put(blendHands(shape('open'), shape('pinch'), k));
        expect(off()).toBeLessThan(1);
      }
      // the palm moves meanwhile: the point goes along
      w.put(shape('pinch'), { x: 0.55, y: 0.6 });
      expect(off()).toBeGreaterThan(10);
      times(20, () => w.put(shape('pinch')));
      const c = w.cur().pinchAt;
      const tip = w.cur().tipAt;
      expect(Math.hypot(c[0] - tip[0], c[1] - tip[1])).toBeLessThan(view.viewHeight * 0.06);
    });
  }

  it('nothing under the fingers: the ray still picks, as before', () => {
    const w = setup();
    w.c.closeMenu();
    const side = shape('open', { rollDeg: 90 });
    let byRay = 0;
    for (const t of w.s.getTargets()) {
      for (let k = 0; k < 3; k++) w.put(side, /** @type {any} */ (w.s.screenToFrame(.../** @type {[number, number]} */ (w.s.aimScreen(/** @type {any} */ (t.world), 'Right')))));
      if (w.cur().hover?.id === t.id && !w.cur().direct) byRay += 1;
    }
    expect(byRay).toBeGreaterThan(2);
  });
});

describe('index finger on a menu button', () => {
  const point = shape('point');
  for (const [name, view] of Object.entries(VIEWS)) {
    it(`${name}: every button lights up under the fingertip and is pressed once, with no pinch`, () => {
      const w = setup(view);
      for (const id of ['recenter', 'relayout', 'sound', 'close']) {
        times(6, () => w.put(point, { x: 0.5, y: 0.98 })); // away from the buttons
        const to = w.over(point, w.item(id), 'tipAt');
        times(5, () => w.put(point, to));
        expect(w.cur()).toMatchObject({ hover: { kind: 'menu', id }, poke: id });
        const cues = times(40, () => w.put(point, to)); // and the finger stays there
        expect(cues.map((x) => x.kind), id).toEqual([id === 'close' ? 'menu_close' : 'menu_pick']);
      }
      expect(w.c.getStats()).toMatchObject({ menuPicks: 4, pokes: 4, shoot: 0, miss: 0 });
      expect(w.c.getState().menuOpen).toBe(false);
      expect(w.isOn()).toBe(false);
    });
  }

  it('passing over the buttons, an open hand and a fist press nothing', () => {
    const w = setup();
    const a = w.over(point, w.item('recenter'), 'tipAt', -200);
    const b = w.over(point, w.item('close'), 'tipAt', 200);
    const n = 16; // about half a second from side to side
    for (let k = 0; k <= n; k++) w.put(point, { x: a.x + ((b.x - a.x) * k) / n, y: a.y });
    for (const pose of ['open', 'fist']) {
      const lm = shape(pose);
      const to = w.over(lm, w.item('sound'), 'tipAt');
      for (let k = 0; k < 12; k++) w.put(lm, to); // shorter than the fist that closes the bar
      times(3, () => w.put(shape('open'), { x: 0.5, y: 0.98 }));
    }
    expect(w.c.getStats()).toMatchObject({ menuPicks: 0, pokes: 0 });
  });

  it('a finger that leaves and comes back presses again; closing it to a pinch right after is the same press', () => {
    const w = setup();
    const to = w.over(point, w.item('sound'), 'tipAt');
    const rest = Math.ceil(POKE_MS / 33) + 4;
    times(rest, () => w.put(point, to));
    expect(w.isOn()).toBe(false);
    times(8, () => w.put(point, { x: to.x, y: to.y + 0.2 }));
    times(rest, () => w.put(point, to));
    expect(w.isOn()).toBe(true);
    const pinch = shape('pinch_curled');
    const p = w.over(pinch, w.item('sound'), 'pinchAt');
    times(6, () => w.put(pinch, p));
    expect(w.isOn()).toBe(true);
    expect(w.c.getStats().menuPicks).toBe(2);
    // and a pinch on a button, opened to a pointing finger, does not press a second time
    times(8, () => w.put(shape('open'), { x: 0.5, y: 0.98 }));
    times(6, () => w.put(pinch, p));
    expect(w.isOn()).toBe(false);
    for (let k = 0; k <= 4; k++) w.put(blendHands(pinch, point, k / 4), { x: p.x + ((to.x - p.x) * k) / 4, y: p.y + ((to.y - p.y) * k) / 4 });
    times(20, () => w.put(point, to));
    expect(w.isOn()).toBe(false);
  });

  it('one frame in which the camera misses the hand does not start the press over', () => {
    const w = setup();
    const to = w.over(point, w.item('sound'), 'tipAt');
    times(9, () => w.put(point, to));
    w.put(shape('open'), to); // one shaky frame
    times(5, () => w.put(point, to));
    expect(w.isOn()).toBe(false);
  });
});

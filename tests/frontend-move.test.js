// Simulated 6DoF: moving the eye (keys, wheel, pinch, buttons), clamping (floor, ceiling, play area, objects),
// reset, and the scene side: objects stay world-locked while hands and rays stay on the eye. No WebGL: node scene.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { BASE_PITCH, LEVEL_DIST, createVrScene, rayAnchorOf } from '../src/adapters/vr-scene.js';
import { createLookControl } from '../src/ui/look-control.js';
import { MOVE, clampPosition, createMoveControl, dollyPosition, stepPosition } from '../src/ui/move-control.js';
import { makeFrame, makeHand, makeHandOutput } from './fixtures/synthetic-hand.js';

const VIEW = { frameWidth: 1280, frameHeight: 720, viewWidth: 1280, viewHeight: 720, fit: /** @type {const} */ ('cover'), previewMirrored: /** @type {const} */ (false) };
const NONE = { Left: null, Right: null };
const deg = THREE.MathUtils.degToRad;
const close = (a, b, eps = 1e-6) => expect(Math.abs(a - b), `${a} vs ${b}`).toBeLessThan(eps);
const HOME = /** @type {[number, number, number]} */ ([...MOVE.home]);

describe('stepPosition (walk on the floor plane along the view yaw)', () => {
  it('forward at yaw 0 goes to -z at MOVE.speed', () => {
    const p = stepPosition(HOME, { forward: 1 }, 0, 0.1);
    close(p[0], 0);
    close(p[1], HOME[1]);
    close(p[2], -MOVE.speed * 0.1);
  });
  it('turned left 90deg, forward goes to -x; strafe right at yaw 0 goes to +x', () => {
    const p = stepPosition(HOME, { forward: 1 }, deg(90), 0.1);
    close(p[0], -MOVE.speed * 0.1);
    close(p[2], 0);
    const r = stepPosition(HOME, { strafe: 1 }, 0, 0.1);
    close(r[0], MOVE.speed * 0.1);
  });
  it('diagonal is not faster, up uses vSpeed, a long hitch is capped at maxDt', () => {
    const d = stepPosition(HOME, { forward: 1, strafe: 1 }, 0, 0.1);
    close(Math.hypot(d[0], d[2]), MOVE.speed * 0.1);
    close(stepPosition(HOME, { up: 1 }, 0, 0.1)[1], HOME[1] + MOVE.vSpeed * 0.1);
    close(stepPosition(HOME, { forward: 1 }, 0, 5)[2], -MOVE.speed * MOVE.maxDt);
  });
});

describe('dollyPosition (toward the middle of the screen)', () => {
  it('looking level: straight ahead; looking down: also lower', () => {
    const a = dollyPosition(HOME, { yaw: 0, pitch: 0 }, 1);
    close(a[2], -1);
    close(a[1], HOME[1]);
    const b = dollyPosition(HOME, { yaw: 0, pitch: deg(-30) }, 1);
    close(b[1], HOME[1] - 0.5);
    close(b[2], -Math.cos(deg(30)));
  });
  it('negative metres back off', () => {
    close(dollyPosition(HOME, { yaw: 0, pitch: 0 }, -1)[2], 1);
  });
});

describe('clampPosition', () => {
  it('not into the floor, not over the ceiling', () => {
    expect(clampPosition([0, -3, 0])[1]).toBe(MOVE.minEye);
    expect(clampPosition([0, 99, 0])[1]).toBe(MOVE.maxEye);
    // looking straight down and dollying in stops at minEye
    expect(dollyPosition(HOME, { yaw: 0, pitch: -1.2 }, 50)[1]).toBe(MOVE.minEye);
  });
  it('stays inside the play area (radius around home)', () => {
    const p = clampPosition([100, 1.6, 0]);
    close(Math.hypot(p[0] - HOME[0], p[2] - HOME[2]), MOVE.radius);
    expect(p[0]).toBeGreaterThan(0);
  });
  it('a box pushes the eye out by the shortest way, pad included', () => {
    const box = { kind: /** @type {const} */ ('box'), min: /** @type {[number, number, number]} */ ([-0.2, 1.4, -2.2]), max: /** @type {[number, number, number]} */ ([0.2, 1.8, -1.8]) };
    const p = clampPosition([0, 1.6, -1.85], [box]); // just inside the near face
    close(p[2], -1.8 + MOVE.pad);
    // outside the padded box: untouched
    expect(clampPosition([0, 1.6, -1.5], [box])).toEqual([0, 1.6, -1.5]);
  });
  it('walking straight into a box stops at its padded face', () => {
    const box = { kind: /** @type {const} */ ('box'), min: /** @type {[number, number, number]} */ ([-0.2, 1.4, -2.2]), max: /** @type {[number, number, number]} */ ([0.2, 1.8, -1.8]) };
    let p = HOME;
    for (let i = 0; i < 100; i++) p = stepPosition(p, { forward: 1 }, 0, 0.05, [box]);
    close(p[2], -1.8 + MOVE.pad);
    close(p[0], 0);
  });
  it('a column pushes out sideways, never below its top; above it is free', () => {
    const col = { kind: /** @type {const} */ ('column'), c: /** @type {[number, number]} */ ([0, -2]), r: 0.4, y0: 0, y1: 2.05 };
    const p = clampPosition([0.1, 1.6, -2.3], [col]);
    close(Math.hypot(p[0], p[2] + 2), 0.4 + MOVE.pad);
    expect(clampPosition([0, 2.5, -2], [col])).toEqual([0, 2.5, -2]);
  });
});

/** Minimal DOM-ish fakes, a manual frame clock. */
function rig(opts = {}) {
  const surface = /** @type {any} */ (new EventTarget());
  surface.setPointerCapture = () => {};
  const win = /** @type {any} */ (new EventTarget());
  let t = 0;
  /** @type {((t: number) => void)[]} */
  let queue = [];
  const raf = (fn) => queue.push(fn);
  const advance = (ms) => {
    t += ms;
    const q = queue;
    queue = [];
    for (const fn of q) fn(t);
  };
  const view = { yaw: 0, pitch: 0 };
  const seen = /** @type {number[][]} */ ([]);
  const move = createMoveControl({ surface, win, raf, now: () => t, getView: () => view, onChange: (x, y, z) => seen.push([x, y, z]), ...opts });
  const fire = (target, type, props = {}) => {
    const { target: t, ...rest } = /** @type {any} */ (props);
    const e = Object.assign(new Event(type, { cancelable: true }), rest);
    if (t && t !== target) Object.defineProperty(e, 'target', { value: t }); // typing in a field
    return target.dispatchEvent(e);
  };
  return { surface, win, move, advance, view, seen, fire, pending: () => queue.length };
}

describe('createMoveControl', () => {
  it('W held walks forward every frame, keyup stops, by key position (Thai layout too)', () => {
    const r = rig();
    r.fire(r.win, 'keydown', { code: 'KeyW', key: 'ไ' });
    r.advance(100);
    r.advance(100);
    close(r.move.get()[2], -MOVE.speed * 0.2, 1e-9);
    r.fire(r.win, 'keyup', { code: 'KeyW' });
    r.advance(100);
    expect(r.pending()).toBe(0); // the loop ends when nothing is held
    close(r.move.get()[2], -MOVE.speed * 0.2, 1e-9);
  });
  it('walks along the current view yaw, E goes up, Q down', () => {
    const r = rig();
    r.view.yaw = deg(90);
    r.fire(r.win, 'keydown', { code: 'KeyW' });
    r.fire(r.win, 'keydown', { code: 'KeyE' });
    r.advance(100);
    const p = r.move.get();
    close(p[0], -MOVE.speed * 0.1, 1e-9);
    close(p[1], HOME[1] + MOVE.vSpeed * 0.1, 1e-9);
  });
  it('typing in a field, or Ctrl+W, does not walk; blur lets go of held keys', () => {
    const r = rig();
    r.fire(r.win, 'keydown', { code: 'KeyW', target: { tagName: 'INPUT' } });
    r.fire(r.win, 'keydown', { code: 'KeyW', ctrlKey: true });
    r.advance(100);
    expect(r.move.get()).toEqual(HOME);
    r.fire(r.win, 'keydown', { code: 'KeyD' });
    r.fire(r.win, 'blur');
    r.advance(100);
    expect(r.move.isMoving()).toBe(false);
  });
  it('wheel up dollies in, wheel down backs off', () => {
    const r = rig();
    r.fire(r.surface, 'wheel', { deltaY: -100 });
    close(r.move.get()[2], -MOVE.wheelStep);
    r.fire(r.surface, 'wheel', { deltaY: 100 });
    r.fire(r.surface, 'wheel', { deltaY: 100 });
    close(r.move.get()[2], MOVE.wheelStep);
  });
  it('two fingers pinched apart come closer; one finger alone does not move', () => {
    const r = rig();
    const s = r.surface;
    r.fire(s, 'pointerdown', { target: s, pointerId: 1, clientX: 100, clientY: 300 });
    r.fire(s, 'pointermove', { target: s, pointerId: 1, clientX: 180, clientY: 300 });
    expect(r.move.get()).toEqual(HOME);
    r.fire(s, 'pointerdown', { target: s, pointerId: 2, clientX: 280, clientY: 300 });
    r.fire(s, 'pointermove', { target: s, pointerId: 2, clientX: 380, clientY: 300 }); // spread 100 -> 200
    close(r.move.get()[2], -100 * MOVE.pinchPerPx);
  });
  it('on-screen buttons move while held', () => {
    const r = rig();
    r.move.press('back', true);
    r.advance(100);
    r.move.press('back', false);
    r.advance(100);
    close(r.move.get()[2], MOVE.speed * 0.1, 1e-9);
  });
  it('R and reset() bring the eye home and tell the scene', () => {
    const r = rig();
    r.move.dolly(2);
    r.fire(r.win, 'keydown', { code: 'KeyR' });
    expect(r.move.get()).toEqual(HOME);
    expect(r.seen.at(-1)).toEqual(HOME);
    r.move.dolly(1);
    r.move.reset();
    expect(r.move.get()).toEqual(HOME);
  });
  it('obstacles from the scene stop the walk, even a long dolly (no tunnelling through)', () => {
    const box = { kind: /** @type {const} */ ('box'), min: /** @type {[number, number, number]} */ ([-0.5, 0, -1.5]), max: /** @type {[number, number, number]} */ ([0.5, 3, -1]) };
    const r = rig({ getObstacles: () => [box] });
    r.move.dolly(5);
    close(r.move.get()[2], -1 + MOVE.pad);
  });
});

describe('look-control and pinch work together', () => {
  it('a second finger ends the drag-turn (that is a pinch)', () => {
    const r = rig();
    const turns = /** @type {number[]} */ ([]);
    const win = /** @type {any} */ (new EventTarget());
    const look = createLookControl({ surface: r.surface, win, basePitch: BASE_PITCH, useSensor: false, onChange: (y) => turns.push(y) });
    const s = r.surface;
    r.fire(s, 'pointerdown', { button: 0, target: s, pointerId: 1, clientX: 100, clientY: 300 });
    r.fire(s, 'pointerdown', { button: 0, target: s, pointerId: 2, clientX: 300, clientY: 300 });
    r.fire(s, 'pointermove', { target: s, pointerId: 1, clientX: 0, clientY: 300 });
    expect(look.get().yaw).toBe(0);
    expect(r.move.get()[2]).toBeLessThan(HOME[2]); // the pinch spread: closer
  });
});

describe('scene: the eye moves, the world stays, the hands come along', () => {
  function world() {
    const s = createVrScene({ now: () => 1000, setTimer: () => {} });
    s.setViewport(VIEW);
    return s;
  }
  function handAt(to) {
    const lm = makeHand('open', { hand: 'Right', size: 0.16, cx: 0.5, cy: 0.55 });
    const a = rayAnchorOf(lm);
    return lm.map((p) => ({ x: p.x + to.x - a.x, y: p.y + to.y - a.y, z: p.z }));
  }

  it('starts at home; setPosition moves the camera', () => {
    const s = world();
    expect(s.getPosition()).toEqual(s.getHome());
    expect(s.getHome()).toEqual(HOME);
    s.setPosition(0.5, 1.2, -1);
    expect(s.getPosition()).toEqual([0.5, 1.2, -1]);
    expect(s.camera.position.toArray()).toEqual([0.5, 1.2, -1]);
  });

  it('boxes are world-locked: moving closer does not move them, they get bigger on screen', () => {
    const s = world();
    const before = s.getTargets();
    s.setPosition(0, 1.6, -1);
    const after = s.getTargets();
    for (let i = 0; i < before.length; i++) expect(after[i].world).toEqual(before[i].world);
    // a resize re-places boxes from where they were placed, not from where the eye is now
    s.setViewport({ ...VIEW, viewWidth: 1000 });
    s.setViewport(VIEW);
    const again = s.getTargets();
    for (let i = 0; i < before.length; i++) for (let k = 0; k < 3; k++) close(again[i].world[k], before[i].world[k], 1e-9);
  });

  it('the hand and its ray move with the eye: same screen spot, same direction, origin shifted by the move', () => {
    const s = world();
    s.updateHands(makeFrame(1000, { right: makeHandOutput('Right', 'TRACKED', handAt({ x: 0.5, y: 0.5 })) }), NONE);
    const c0 = s.getCursors().Right;
    s.setPosition(0.4, 1.3, -0.7); // re-poses the last frame at once
    const c1 = s.getCursors().Right;
    expect(c1.screen).toEqual(c0.screen);
    for (let k = 0; k < 3; k++) close(c1.ray.direction[k], c0.ray.direction[k], 1e-9);
    const d = [0.4 - HOME[0], 1.3 - HOME[1], -0.7 - HOME[2]];
    for (let k = 0; k < 3; k++) close(c1.ray.origin[k] - c0.ray.origin[k], d[k], 1e-9);
  });

  it('moving + turning together: the ray turns with the view and starts at the moved eye', () => {
    const s = world();
    s.updateHands(makeFrame(1000, { right: makeHandOutput('Right', 'TRACKED', handAt({ x: 0.5, y: 0.5 })) }), NONE);
    s.setPosition(1, 1.6, 1);
    s.setLook(deg(90), BASE_PITCH);
    const c = s.getCursors().Right;
    const o = new THREE.Vector3(...c.ray.origin);
    expect(o.distanceTo(new THREE.Vector3(1, 1.6, 1))).toBeLessThan(1.2); // the hand is within arm's reach of the moved eye
    expect(c.ray.direction[0]).toBeLessThan(-0.5); // turned left = looking to -x
  });

  it('obstacles: every free box; a carried one is left out', () => {
    const s = world();
    const obs = s.getObstacles();
    expect(obs.length).toBe(s.getTargets().length);
    const t0 = s.getTargets()[0];
    const o0 = /** @type {any} */ (obs[0]);
    for (let k = 0; k < 3; k++) {
      expect(o0.min[k]).toBeLessThan(t0.world[k]);
      expect(o0.max[k]).toBeGreaterThan(t0.world[k]);
    }
  });

  it('walking into a box with the real scene obstacles stops outside it', () => {
    const s = world();
    const t = s.getTargets()[0];
    const yaw = Math.atan2(-(t.world[0] - HOME[0]), -(t.world[2] - HOME[2]));
    let p = /** @type {[number, number, number]} */ ([HOME[0], t.world[1], HOME[2]]);
    for (let i = 0; i < 200; i++) p = stepPosition(p, { forward: 1 }, yaw, 0.05, s.getObstacles());
    s.setPosition(...p);
    const o = /** @type {any} */ (s.getObstacles()[0]);
    const inside = [0, 1, 2].every((k) => p[k] > o.min[k] - 1e-9 && p[k] < o.max[k] + 1e-9);
    expect(inside).toBe(false);
  });

  it('after walking, new spots and a level open in front of where the user stands now', () => {
    const s = world();
    s.setPosition(3, 1.6, -2);
    s.relayout();
    for (const t of s.getTargets()) {
      expect(t.inFront).toBe(true);
      expect(t.world[2]).toBeLessThan(-2); // ahead of the new spot (looking to -z)
    }
    const root = new THREE.Group();
    s.setLevel(/** @type {any} */ ({ root, pick: () => null, update: () => {}, setPortrait: () => {}, tick: () => false, boneWorld: () => null, standWorld: () => [0, 0, 0] }));
    close(root.position.x, 3);
    close(root.position.z, -2 - LEVEL_DIST);
    expect(s.getObstacles()).toEqual([]); // an empty level root: nothing to bump into
  });
});

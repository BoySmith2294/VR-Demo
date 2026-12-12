// ขั้น 9: VR world + virtual hands (adapters only, no WebGL: the scene runs in node, render() gets a stub).
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { isMobileDevice } from '../src/camera/index.js';
import { computeTransform } from '../src/adapters/mapping.js';
import {
  createVrScene,
  estimateHandDistance,
  handPxPerMetre,
  HAND_DIST_RANGE,
  pinchGlow,
  rayAnchorOf,
  SHOULDER,
} from '../src/adapters/vr-scene.js';
import { makeFrame, makeHand, makeHandOutput } from './fixtures/synthetic-hand.js';

const VIEW = { frameWidth: 1280, frameHeight: 720, viewWidth: 1280, viewHeight: 720, fit: /** @type {const} */ ('cover'), previewMirrored: /** @type {const} */ (false) };
const NONE = { Left: null, Right: null };
const stubRenderer = /** @type {any} */ ({ render() {} });

describe('isMobileDevice (auto mode keeps asking a phone for its rear camera)', () => {
  const cases = [
    [{ userAgentData: { mobile: true }, userAgent: '' }, true],
    [{ userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36' }, true],
    [{ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' }, true],
    [{ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 5 }, true], // iPadOS desktop UA
    [{ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 0 }, false],
    [{ userAgentData: { mobile: false }, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, false],
    [undefined, false],
  ];
  for (const [nav, want] of cases) {
    it(`${JSON.stringify(nav)?.slice(0, 70)} -> ${want}`, () => expect(isMobileDevice(/** @type {any} */ (nav))).toBe(want));
  }
});

describe('hand distance: display-only estimate from palm size', () => {
  const t = computeTransform(VIEW);
  it('a bigger hand on screen is closer, clamped to the range', () => {
    const near = handPxPerMetre(makeHand('open', { size: 0.3 }), t);
    const far = handPxPerMetre(makeHand('open', { size: 0.08 }), t);
    expect(near).toBeGreaterThan(far);
    const f = 720 / 2 / Math.tan(Math.PI / 6);
    expect(estimateHandDistance(near, f)).toBeLessThan(estimateHandDistance(far, f));
    expect(estimateHandDistance(1e9, f)).toBe(HAND_DIST_RANGE[0]);
    expect(estimateHandDistance(1, f)).toBe(HAND_DIST_RANGE[1]);
    expect(estimateHandDistance(0, f)).toBe(HAND_DIST_RANGE[1]);
  });
  it('turning the palm sideways (yaw) does not throw the estimate far away (palm length backs it up)', () => {
    const flat = handPxPerMetre(makeHand('open', { size: 0.15 }), t);
    const side = handPxPerMetre(makeHand('open', { size: 0.15, yawDeg: 75 }), t);
    expect(side / flat).toBeGreaterThan(0.6);
  });
});

describe('pinchGlow (thumb + index tips glow as they close)', () => {
  const pts = () => Array.from({ length: 21 }, () => new THREE.Vector3());
  it('0 when apart, 1 when touching', () => {
    const p = pts();
    p[5].set(0, 0, 0);
    p[17].set(0.08, 0, 0);
    p[4].set(0, 0.1, 0);
    p[8].set(0.1, 0.1, 0);
    expect(pinchGlow(p)).toBe(0);
    p[8].set(0.005, 0.1, 0);
    expect(pinchGlow(p)).toBe(1);
  });
});

/** Scene with a manual clock; `step(ms)` moves time and draws once. */
function world() {
  let t = 1000;
  const scene = createVrScene({ now: () => t, setTimer: () => 0 });
  scene.setViewport(VIEW);
  return {
    scene,
    step(ms = 16) {
      t += ms;
      scene.render(stubRenderer);
    },
    get t() {
      return t;
    },
  };
}

const anchorOf = rayAnchorOf;

/** Move a hand so its ray anchor sits on frame point `to`. */
function handAt(pose, hand, to, size = 0.16) {
  const lm = makeHand(pose, { hand, size, cx: 0.5, cy: 0.55 });
  const a = anchorOf(lm);
  return lm.map((p) => ({ x: p.x + to.x - a.x, y: p.y + to.y - a.y, z: p.z }));
}

describe('VR world: virtual hands from 21 landmarks', () => {
  it('both hands drawn, never mirrored (x=0.3 on the left), display-only distance in range', () => {
    const w = world();
    const L = handAt('open', 'Left', { x: 0.3, y: 0.55 });
    const R = handAt('open', 'Right', { x: 0.7, y: 0.55 });
    w.scene.updateHands(makeFrame(w.t, { left: makeHandOutput('Left', 'TRACKED', L), right: makeHandOutput('Right', 'TRACKED', R) }), NONE);
    for (let i = 0; i < 30; i++) w.step();
    expect(w.scene.visibleHands()).toEqual(['Left', 'Right']);
    const c = w.scene.getCursors();
    expect(c.Left.screen[0]).toBeLessThan(VIEW.viewWidth / 2);
    expect(c.Right.screen[0]).toBeGreaterThan(VIEW.viewWidth / 2);
    for (const s of ['Left', 'Right']) {
      expect(c[s].opacity).toBe(1);
      expect(c[s].distM).toBeGreaterThanOrEqual(HAND_DIST_RANGE[0]);
      expect(c[s].distM).toBeLessThanOrEqual(HAND_DIST_RANGE[1]);
      expect(c[s].ray).not.toBeNull();
    }
  });

  it('a hand that is no longer observed fades out instead of freezing in the air', () => {
    const w = world();
    const R = handAt('open', 'Right', { x: 0.6, y: 0.5 });
    w.scene.updateHands(makeFrame(w.t, { right: makeHandOutput('Right', 'TRACKED', R) }), NONE);
    for (let i = 0; i < 30; i++) w.step();
    expect(w.scene.visibleHands()).toEqual(['Right']);
    w.scene.updateHands(makeFrame(w.t, { right: makeHandOutput('Right', 'LOST', null) }), NONE);
    w.step(16);
    const mid = w.scene.getCursors().Right;
    expect(mid.opacity).toBeGreaterThan(0);
    expect(mid.opacity).toBeLessThan(1);
    expect(mid.ray).toBeNull();
    for (let i = 0; i < 30; i++) w.step();
    expect(w.scene.visibleHands()).toEqual([]);
  });

  it('clearHands (camera stopped) hides at once', () => {
    const w = world();
    w.scene.updateHands(makeFrame(w.t, { left: makeHandOutput('Left', 'TRACKED', handAt('open', 'Left', { x: 0.4, y: 0.5 })) }), NONE);
    for (let i = 0; i < 30; i++) w.step();
    w.scene.clearHands();
    expect(w.scene.visibleHands()).toEqual([]);
  });

  it('the ray aims at a box in 3D, grab carries it with the hand, release drops it', () => {
    const w = world();
    const tg = w.scene.getTargets()[2];
    const frameOf = (lm) => makeFrame(w.t, { right: makeHandOutput('Right', 'TRACKED', lm) });
    // first frame sets the distance estimate, then aim using it
    w.scene.updateHands(frameOf(handAt('open', 'Right', { x: 0.5, y: 0.5 })), NONE);
    const [px, py] = w.scene.aimScreen(/** @type {any} */ (tg.world), 'Right');
    const aim = /** @type {{x: number, y: number}} */ (w.scene.screenToFrame(px, py));
    w.scene.updateHands(frameOf(handAt('open', 'Right', aim)), NONE);
    expect(w.scene.hoverOf('Right')).toEqual({ kind: 'target', id: tg.id });
    expect(w.scene.getCursors().Right.hitPoint).not.toBeNull();

    expect(w.scene.grab(tg.id, 'Right')).toBe(true);
    const before = new THREE.Vector3(...w.scene.getTargets()[2].world);
    w.scene.updateHands(frameOf(handAt('pinch', 'Right', { x: aim.x - 0.15, y: aim.y })), { Left: null, Right: { name: 'pinch', fistHold: false } });
    const moved = new THREE.Vector3(...w.scene.getTargets()[2].world);
    expect(w.scene.getTargets()[2].heldBy).toBe('Right');
    expect(moved.x).toBeLessThan(before.x - 0.05); // hand went left in the frame: box follows to the left
    expect(w.scene.getCursors().Right.tint.amount).toBeGreaterThanOrEqual(0); // tint eases in render
    expect(w.scene.release(tg.id)).toBe(true);
    expect(w.scene.getTargets()[2].heldBy).toBeNull();
  });

  it('pinching or closing the fist does not move the aim (the ray leaves the palm, not the thumb)', () => {
    const w = world();
    const dirOf = (pose) => {
      // same wrist place, only the fingers change (no re-centring on the anchor)
      w.scene.updateHands(makeFrame(w.t, { right: makeHandOutput('Right', 'TRACKED', makeHand(pose, { hand: 'Right', size: 0.16, cx: 0.55, cy: 0.55 })) }), NONE);
      const r = w.scene.getCursors().Right.ray;
      return { o: new THREE.Vector3(...r.origin), d: new THREE.Vector3(...r.direction) };
    };
    const open = dirOf('open');
    for (const pose of ['pinch', 'fist']) {
      const p = dirOf(pose);
      expect(THREE.MathUtils.radToDeg(p.d.angleTo(open.d)), pose).toBeLessThan(0.5);
      expect(p.o.distanceTo(open.o), pose).toBeLessThan(0.005);
    }
  });

  it('the beam rises visibly out of the hand (not straight into the screen) and starts at the thumb web', () => {
    const w = world();
    const lm = handAt('open', 'Right', { x: 0.55, y: 0.6 });
    w.scene.updateHands(makeFrame(w.t, { right: makeHandOutput('Right', 'TRACKED', lm) }), NONE);
    const r = w.scene.getCursors().Right.ray;
    const o = new THREE.Vector3(...r.origin);
    const d = new THREE.Vector3(...r.direction);
    const view = o.clone().sub(w.scene.camera.position).normalize();
    expect(THREE.MathUtils.radToDeg(d.angleTo(view))).toBeGreaterThan(8); // a line on screen, not a dot
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(w.scene.camera.quaternion);
    expect(d.dot(up)).toBeGreaterThan(view.dot(up)); // goes up and away from the hand
    expect(SHOULDER.down).toBeGreaterThanOrEqual(0.1);
  });

  for (const [vw, vh] of [[1280, 720], [390, 844]]) {
    it(`${vw}x${vh}: every box and menu row can be aimed with the hand anchor on screen`, () => {
      const s = createVrScene({ now: () => 1000, setTimer: () => 0 });
      s.setViewport({ ...VIEW, viewWidth: vw, viewHeight: vh });
      s.updateHands(makeFrame(1000, { right: makeHandOutput('Right', 'TRACKED', handAt('open', 'Right', { x: 0.5, y: 0.5 })) }), NONE);
      s.setMenu(true, [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }, { id: 'close', label: 'ปิด' }]);
      for (const it of [...s.getTargets(), ...s.getMenu().items]) {
        const [x, y] = s.aimScreen(/** @type {any} */ (it.world), 'Right');
        expect(x, it.id).toBeGreaterThanOrEqual(0);
        expect(x, it.id).toBeLessThanOrEqual(vw);
        expect(y, it.id).toBeGreaterThanOrEqual(0);
        expect(y, it.id).toBeLessThanOrEqual(vh * 0.92);
      }
    });
  }

  it('menu panels float in 3D and the ray picks them', () => {
    const w = world();
    w.scene.setMenu(true, [
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
    ]);
    const frameOf = (lm) => makeFrame(w.t, { left: makeHandOutput('Left', 'TRACKED', lm) });
    w.scene.updateHands(frameOf(handAt('open', 'Left', { x: 0.45, y: 0.5 })), NONE);
    const item = w.scene.getMenu().items[1];
    expect(item.world[2]).toBeLessThan(0); // in front of the eye
    const [px, py] = w.scene.aimScreen(/** @type {any} */ (item.world), 'Left');
    const aim = /** @type {{x: number, y: number}} */ (w.scene.screenToFrame(px, py));
    w.scene.updateHands(frameOf(handAt('open', 'Left', aim)), NONE);
    expect(w.scene.hoverOf('Left')).toEqual({ kind: 'menu', id: 'b' });
  });
});

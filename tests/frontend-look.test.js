// ขั้น 10: world-locked VR world + looking around (phone sensor / drag / keys). No WebGL: node scene.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { BASE_PITCH, createVrScene, rayAnchorOf } from '../src/adapters/vr-scene.js';
import { createLookControl, orientationToLook, PITCH_LIMIT, SNAP_TURN } from '../src/ui/look-control.js';
import { makeFrame, makeHand, makeHandOutput } from './fixtures/synthetic-hand.js';

const VIEW = { frameWidth: 1280, frameHeight: 720, viewWidth: 1280, viewHeight: 720, fit: /** @type {const} */ ('cover'), previewMirrored: /** @type {const} */ (false) };
const NONE = { Left: null, Right: null };
const deg = THREE.MathUtils.degToRad;
const close = (a, b, eps = 1e-3) => expect(Math.abs(a - b), `${a} vs ${b}`).toBeLessThan(eps);

describe('orientationToLook (phone back camera direction from the orientation sensor)', () => {
  it('phone upright, portrait: looks at the horizon, straight ahead', () => {
    const l = orientationToLook(0, 90, 0, 0);
    close(l.pitch, 0);
    close(l.yaw, 0);
  });
  it('turning the phone left (alpha +90) turns the view left by 90deg', () => {
    close(orientationToLook(90, 90, 0, 0).yaw, Math.PI / 2);
    close(orientationToLook(-30, 90, 0, 0).yaw, deg(-30));
  });
  it('tilting the top away (beta 135) looks up 45deg; flat on a table (beta 0) looks straight down', () => {
    close(orientationToLook(0, 135, 0, 0).pitch, deg(45));
    close(orientationToLook(0, 0, 0, 0).pitch, -Math.PI / 2);
  });
  it('landscape (screen 90deg) held upright still looks at the horizon', () => {
    // landscape-left: device rotated so gamma carries the tilt
    close(orientationToLook(0, 0, -90, 90).pitch, 0, 1e-2);
  });
});

function world(timers = /** @type {(() => void)[]} */ ([])) {
  const s = createVrScene({ now: () => 1000, setTimer: (fn) => timers.push(fn) });
  s.setViewport(VIEW);
  return s;
}
const anchorOf = rayAnchorOf;
function handAt(pose, hand, to) {
  const lm = makeHand(pose, { hand, size: 0.16, cx: 0.5, cy: 0.55 });
  const a = anchorOf(lm);
  return lm.map((p) => ({ x: p.x + to.x - a.x, y: p.y + to.y - a.y, z: p.z }));
}

describe('world-locked: turning the view does not move the objects', () => {
  it('boxes keep their world place; on screen they slide the other way', () => {
    const s = world();
    const before = s.getTargets();
    s.setLook(deg(20), BASE_PITCH); // turn left
    const after = s.getTargets();
    for (let i = 0; i < before.length; i++) {
      expect(after[i].world).toEqual(before[i].world);
      expect(after[i].screen[0]).toBeGreaterThan(before[i].screen[0]); // turn left -> world slides right
    }
  });

  it('turn 180deg: the front boxes are behind you; turn back: same pixels as before', () => {
    const s = world();
    const start = s.getTargets().map((t) => t.screen);
    s.setLook(Math.PI, BASE_PITCH);
    const cam = s.camera;
    for (const t of s.getTargets()) {
      const local = cam.worldToLocal(new THREE.Vector3(...t.world));
      expect(local.z).toBeGreaterThan(0); // behind the eye
    }
    s.setLook(0, BASE_PITCH);
    s.getTargets().forEach((t, i) => {
      close(t.screen[0], start[i][0], 1e-6);
      close(t.screen[1], start[i][1], 1e-6);
    });
  });

  it('a resize does not move boxes placed facing elsewhere into the current view', () => {
    const s = world();
    const before = s.getTargets().map((t) => t.world);
    s.setLook(deg(90), BASE_PITCH);
    s.setViewport(VIEW);
    expect(s.getTargets().map((t) => t.world)).toEqual(before);
  });

  it('hands follow the view: the same hand frame aims along the turned view', () => {
    const s = world();
    const f = makeFrame(1000, { right: makeHandOutput('Right', 'TRACKED', handAt('open', 'Right', { x: 0.5, y: 0.5 })) });
    s.updateHands(f, NONE);
    const d0 = new THREE.Vector3(...s.getCursors().Right.ray.direction);
    s.setLook(deg(90), BASE_PITCH); // re-poses the last frame at once (sensor is faster than the camera)
    const d1 = new THREE.Vector3(...s.getCursors().Right.ray.direction);
    close(d1.angleTo(d0.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), deg(90))), 0, 1e-3);
  });

  it('a held box comes along when you turn; dropped, it stays where you left it', () => {
    const s = world();
    const tg = s.getTargets()[0];
    const fr = (lm) => makeFrame(1000, { right: makeHandOutput('Right', 'TRACKED', lm) });
    s.updateHands(fr(handAt('open', 'Right', { x: 0.5, y: 0.5 })), NONE);
    const [px, py] = s.aimScreen(/** @type {any} */ (tg.world), 'Right');
    const aim = /** @type {{x: number, y: number}} */ (s.screenToFrame(px, py));
    s.updateHands(fr(handAt('pinch', 'Right', aim)), NONE);
    expect(s.grab(tg.id, 'Right')).toBe(true);
    const held = { Left: null, Right: { name: 'pinch', fistHold: false } };
    s.updateHands(fr(handAt('pinch', 'Right', aim)), held);
    const screenBefore = s.getTargets()[0].screen;
    s.setLook(deg(60), BASE_PITCH);
    const carried = s.getTargets()[0];
    close(carried.screen[0], screenBefore[0], 1);
    close(carried.screen[1], screenBefore[1], 1);
    expect(s.release(tg.id)).toBe(true);
    const dropped = s.getTargets()[0].world;
    s.setLook(0, BASE_PITCH);
    s.setViewport(VIEW); // a resize after the drop keeps it too
    const after = s.getTargets()[0].world;
    for (let i = 0; i < 3; i++) close(after[i], dropped[i], 1e-6);
  });

  it('a shot box respawns in front of where you look now', () => {
    const timers = [];
    const s = world(timers);
    s.setLook(deg(120), BASE_PITCH);
    expect(s.shoot('t1')).toBe(true);
    timers.forEach((fn) => fn());
    const t = s.getTargets()[1];
    expect(t.screen[0]).toBeGreaterThan(0);
    expect(t.screen[0]).toBeLessThan(VIEW.viewWidth);
    expect(t.screen[1]).toBeGreaterThan(0);
    expect(t.screen[1]).toBeLessThan(VIEW.viewHeight);
    expect(s.camera.worldToLocal(new THREE.Vector3(...t.world)).z).toBeLessThan(0);
  });

  it('the menu opens in front of the current view, then stays put', () => {
    const s = world();
    s.setLook(deg(-70), BASE_PITCH);
    s.setMenu(true, [{ id: 'a', label: 'A' }]);
    const m = s.getMenu().items[0];
    close(s.getMenu().bar.screen[0], VIEW.viewWidth / 2, 2); // the bar is centred in the view
    s.setLook(0, BASE_PITCH);
    expect(s.getMenu().items[0].world).toEqual(m.world);
  });
});

/** Minimal DOM-ish fakes: EventTarget surface + window. */
function fakes() {
  const surface = /** @type {any} */ (new EventTarget());
  surface.setPointerCapture = () => {};
  const win = /** @type {any} */ (new EventTarget());
  win.screen = { orientation: { angle: 0 } };
  win.DeviceOrientationEvent = function DeviceOrientationEvent() {};
  const fire = (target, type, props) => target.dispatchEvent(Object.assign(new Event(type), props));
  return { surface, win, fire };
}

describe('look control', () => {
  it('PC: drag turns (grab the world), arrows turn and tilt, Home recenters', () => {
    const { surface, win, fire } = fakes();
    const seen = [];
    const look = createLookControl({ surface, win, basePitch: BASE_PITCH, useSensor: false, onChange: (y, p) => seen.push([y, p]) });
    expect(seen.at(-1)).toEqual([0, BASE_PITCH]);
    fire(surface, 'pointerdown', { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
    fire(surface, 'pointermove', { pointerId: 1, clientX: 200, clientY: 100 });
    expect(seen.at(-1)[0]).toBeGreaterThan(0); // drag right = world moves right = view turned left
    fire(surface, 'pointerup', { pointerId: 1 });
    fire(surface, 'pointermove', { pointerId: 1, clientX: 900, clientY: 100 });
    const afterUp = look.get().yaw;
    close(afterUp, seen.at(-1)[0]);
    fire(win, 'keydown', { key: 'ArrowRight' });
    expect(look.get().yaw).toBeLessThan(afterUp);
    fire(win, 'keydown', { key: 'ArrowUp' });
    expect(look.get().pitch).toBeGreaterThan(BASE_PITCH);
    for (let i = 0; i < 40; i++) fire(win, 'keydown', { key: 'ArrowUp' });
    close(look.get().pitch, PITCH_LIMIT);
    fire(win, 'keydown', { key: 'Home' });
    expect(look.get()).toEqual({ yaw: 0, pitch: BASE_PITCH });
    look.turn(SNAP_TURN);
    close(look.get().yaw, SNAP_TURN);
    expect(look.getMode()).toBe('manual');
  });

  it('PC: the sensor is not used even if the browser sends readings', () => {
    const { surface, win, fire } = fakes();
    const look = createLookControl({ surface, win, basePitch: BASE_PITCH, useSensor: false, onChange: () => {} });
    fire(win, 'deviceorientation', { alpha: 90, beta: 90, gamma: 0 });
    expect(look.getMode()).toBe('manual');
  });

  it('phone: the sensor drives the view; the first reading faces the front; recenter re-faces it', () => {
    const { surface, win, fire } = fakes();
    const look = createLookControl({ surface, win, basePitch: BASE_PITCH, useSensor: true, onChange: () => {} });
    fire(win, 'deviceorientation', { alpha: null, beta: null, gamma: null }); // desktop-style empty reading
    expect(look.getMode()).toBe('manual');
    fire(win, 'deviceorientation', { alpha: 40, beta: 90, gamma: 0 });
    expect(look.getMode()).toBe('sensor');
    close(look.get().yaw, 0); // wherever the phone points at start is the front
    fire(win, 'deviceorientation', { alpha: 70, beta: 100, gamma: 0 });
    close(look.get().yaw, deg(30));
    close(look.get().pitch, deg(10));
    look.recenter();
    close(look.get().yaw, 0);
    look.turn(SNAP_TURN); // buttons still work on top of the sensor
    close(look.get().yaw, SNAP_TURN);
  });

  it('iOS: waits for permission, granted inside the start press', async () => {
    const { surface, win, fire } = fakes();
    let asked = 0;
    win.DeviceOrientationEvent.requestPermission = async () => {
      asked += 1;
      return 'granted';
    };
    const look = createLookControl({ surface, win, basePitch: BASE_PITCH, useSensor: true, onChange: () => {} });
    fire(win, 'deviceorientation', { alpha: 10, beta: 90, gamma: 0 });
    expect(look.getMode()).toBe('manual'); // not listening before permission
    expect(await look.enableSensor()).toBe('sensor');
    expect(asked).toBe(1);
    fire(win, 'deviceorientation', { alpha: 10, beta: 90, gamma: 0 });
    expect(look.getMode()).toBe('sensor');
  });

  it('iOS / recent Chrome: the first tap anywhere asks for the sensor (look around before the camera)', async () => {
    const { surface, win, fire } = fakes();
    let asked = 0;
    win.DeviceOrientationEvent.requestPermission = async () => {
      asked += 1;
      return 'granted';
    };
    const look = createLookControl({ surface, win, basePitch: BASE_PITCH, useSensor: true, onChange: () => {} });
    fire(win, 'pointerup', { pointerId: 1 });
    await Promise.resolve();
    await Promise.resolve();
    fire(win, 'pointerup', { pointerId: 2 }); // asked once only
    await Promise.resolve();
    expect(asked).toBe(1);
    fire(win, 'deviceorientation', { alpha: 10, beta: 90, gamma: 0 });
    expect(look.getMode()).toBe('sensor');
  });

  it('iOS: permission denied falls back to drag/buttons', async () => {
    const { surface, win } = fakes();
    win.DeviceOrientationEvent.requestPermission = async () => 'denied';
    const look = createLookControl({ surface, win, basePitch: BASE_PITCH, useSensor: true, onChange: () => {} });
    expect(await look.enableSensor()).toBe('manual');
    look.turn(SNAP_TURN);
    close(look.get().yaw, SNAP_TURN);
  });
});

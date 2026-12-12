// M4: gesture events -> scene commands. Controller rules with hand-made events, then the real
// gesture engine on synthetic frames (tests/fixtures/synthetic-hand.js) through the same controller.
import { describe, it, expect } from 'vitest';
import { createVrController } from '../src/ui/vr-controller.js';
import { createGestureEngine, deriveConfig, DEFAULT_GESTURE_CONFIG } from '../src/core/gesture/index.js';
import { computeTransform, toScreen, fromScreen } from '../src/adapters/mapping.js';
import { makeHand, makeHandOutput, makeFrame } from './fixtures/synthetic-hand.js';

/** Scene double: hover per hand is set by the test; every command is logged. */
function fakeScene() {
  const log = [];
  const hover = { Left: null, Right: null };
  return {
    log,
    hover,
    hoverOf: (s) => hover[s],
    shoot: (id) => (log.push(['shoot', id]), true),
    grab: (id, s) => (log.push(['grab', id, s]), true),
    release: (id) => (log.push(['release', id]), true),
    relayout: () => log.push(['relayout']),
    setMenu: (open, items) => log.push(['menu', open, items?.map((i) => i.label) ?? null]),
  };
}
const ev = (name, phase, hand = 'Right', trackId = 1) => ({ name, phase, hand, trackId });
const hand = (observed, trackId = 1) => ({ isObserved: observed, trackId });
const frame = (ts, right = hand(true), left = hand(false, null)) => ({ timestampMs: ts, left, right });

describe('vr controller: command rules', () => {
  it('pinch:start shoots the hovered target, a pinch on nothing is a miss', () => {
    const sc = fakeScene();
    const c = createVrController({ scene: sc, now: () => 0 });
    sc.hover.Right = { kind: 'target', id: 't2' };
    c.handle(frame(0), [ev('pinch', 'start')]);
    c.handle(frame(10), [ev('pinch', 'end')]);
    sc.hover.Right = null;
    c.handle(frame(20), [ev('pinch', 'start')]);
    expect(sc.log).toEqual([['shoot', 't2']]);
    expect(c.getStats()).toMatchObject({ shoot: 1, miss: 1 });
  });

  it('fist grabs, fist:end and open_palm:start release; only the holding hand', () => {
    const sc = fakeScene();
    const c = createVrController({ scene: sc });
    sc.hover.Right = { kind: 'target', id: 't1' };
    c.handle(frame(0), [ev('fist', 'start')]);
    expect(c.getState().held).toEqual({ Left: null, Right: 't1' });
    c.handle(frame(5), [ev('open_palm', 'start', 'Left', 2)]); // the other hand opens: nothing to drop
    expect(c.getState().held.Right).toBe('t1');
    c.handle(frame(10), [ev('fist', 'end')]);
    expect(c.getState().held.Right).toBe(null);
    sc.hover.Right = { kind: 'target', id: 't3' };
    c.handle(frame(20), [ev('fist', 'start')]);
    c.handle(frame(30), [ev('open_palm', 'start')]);
    expect(sc.log).toEqual([['grab', 't1', 'Right'], ['release', 't1'], ['grab', 't3', 'Right'], ['release', 't3']]);
    expect(c.getStats()).toMatchObject({ grab: 2, release: 2, dropsByLoss: 0 });
  });

  it('two hands cannot hold the same target', () => {
    const sc = fakeScene();
    const c = createVrController({ scene: sc });
    sc.hover.Right = sc.hover.Left = { kind: 'target', id: 't0' };
    c.handle(frame(0, hand(true), hand(true, 2)), [ev('fist', 'start', 'Left', 2), ev('fist', 'start', 'Right', 1)]);
    expect(c.getState().held).toEqual({ Left: 't0', Right: null });
  });

  it('fist:end on a hand that is not observed counts as dropped because the hand was lost', () => {
    const sc = fakeScene();
    const c = createVrController({ scene: sc });
    sc.hover.Right = { kind: 'target', id: 't0' };
    c.handle(frame(0), [ev('fist', 'start')]);
    const cues = c.handle(frame(33, hand(false)), [ev('fist', 'end')]);
    expect(cues.map((x) => x.kind)).toEqual(['drop']);
    expect(c.getStats()).toMatchObject({ dropsByLoss: 1, release: 0 });
    // a new track in the slot (old hand gone) is a loss too
    c.handle(frame(40), [ev('fist', 'start')]);
    c.handle(frame(50, hand(true, 9)), [ev('fist', 'end')]);
    expect(c.getStats().dropsByLoss).toBe(2);
  });

  it('fist_hold toggles the menu only when nothing is held', () => {
    const sc = fakeScene();
    const c = createVrController({ scene: sc });
    sc.hover.Right = { kind: 'target', id: 't0' };
    c.handle(frame(0), [ev('fist', 'start')]);
    c.handle(frame(500), [ev('fist_hold', 'start')]);
    expect(c.getState().menuOpen).toBe(false);
    expect(c.getStats().ignoredHoldWhileHolding).toBe(1);
    c.handle(frame(600), [ev('fist_hold', 'end'), ev('fist', 'end')]);
    sc.hover.Right = null;
    c.handle(frame(900), [ev('fist', 'start')]);
    c.handle(frame(1400), [ev('fist_hold', 'start')]);
    expect(c.getState()).toEqual({ held: { Left: null, Right: null }, menuOpen: true });
    c.handle(frame(1500), [ev('fist_hold', 'end'), ev('fist', 'end')]);
    c.handle(frame(1900), [ev('fist', 'start')]);
    c.handle(frame(2400), [ev('fist_hold', 'start')]);
    expect(c.getState().menuOpen).toBe(false);
  });

  it('menu: open next to the scene; off the menu fist grabs and pinch shoots; picks keep it open; close closes', () => {
    const sc = fakeScene();
    let soundOn = true;
    const c = createVrController({ scene: sc, sound: { isOn: () => soundOn, setOn: (v) => (soundOn = v) } });
    c.handle(frame(0), [ev('fist_hold', 'start')]);
    expect(sc.log.at(-1)).toEqual(['menu', true, ['จัดฉากใหม่', 'ปิดเสียง', 'ปิดเมนู']]);
    sc.hover.Right = { kind: 'target', id: 't0' };
    c.handle(frame(10), [ev('fist', 'start')]);
    expect(c.getState().held.Right).toBe('t0');
    c.handle(frame(15), [ev('fist', 'end')]);
    sc.hover.Right = { kind: 'target', id: 't1' };
    c.handle(frame(20), [ev('pinch', 'start')]); // not on the menu: shoots as usual
    expect(sc.log.filter((l) => l[0] === 'shoot')).toEqual([['shoot', 't1']]);
    sc.hover.Right = { kind: 'menu', id: 'sound' };
    c.handle(frame(30), [ev('pinch', 'start')]);
    expect(soundOn).toBe(false);
    expect(sc.log.at(-1)).toEqual(['menu', true, ['จัดฉากใหม่', 'เปิดเสียง', 'ปิดเมนู']]);
    sc.hover.Right = { kind: 'menu', id: 'relayout' };
    c.handle(frame(40), [ev('pinch', 'start')]);
    expect(sc.log.at(-1)).toEqual(['relayout']);
    expect(c.getState().menuOpen).toBe(true);
    sc.hover.Right = { kind: 'menu', id: 'close' };
    c.handle(frame(60), [ev('pinch', 'start')]);
    expect(c.getState().menuOpen).toBe(false);
    expect(c.getStats().menuPicks).toBe(3);
  });

  it('releaseAll lets go without counting a loss', () => {
    const sc = fakeScene();
    const c = createVrController({ scene: sc });
    sc.hover.Right = { kind: 'target', id: 't0' };
    c.handle(frame(0), [ev('fist', 'start')]);
    c.releaseAll();
    expect(c.getState().held.Right).toBe(null);
    expect(c.getStats()).toMatchObject({ dropsByLoss: 0, release: 0 });
    c.handle(frame(10, hand(false)), [ev('fist', 'end')]); // engine ends it later: nothing held, nothing counted
    expect(c.getStats().dropsByLoss).toBe(0);
  });

  it('latency = now - frame time (+ confirm delay for starts), p50/p95 over commands', () => {
    const sc = fakeScene();
    let t = 0;
    const c = createVrController({ scene: sc, now: () => t });
    sc.hover.Right = { kind: 'target', id: 't0' };
    t = 1012;
    c.handle(frame(1000), [ev('pinch', 'start')], { confirmDelayMs: 66 });
    expect(c.getStats().lastLatencyMs).toBe(78);
    t = 2005;
    c.handle(frame(2000), [ev('fist_hold', 'start')], { confirmDelayMs: 66 }); // a hold is not confirmed by frames
    expect(c.getStats().lastLatencyMs).toBe(5);
    expect(c.getStats()).toMatchObject({ latencyCount: 2, latencyP50: 5, latencyP95: 78 });
  });
});

describe('vr controller on the real gesture engine (synthetic frames)', () => {
  const DT = 33;
  function rig(hover = { kind: 'target', id: 't0' }) {
    const sc = fakeScene();
    sc.hover.Right = hover;
    const c = createVrController({ scene: sc });
    const engine = createGestureEngine(deriveConfig(DEFAULT_GESTURE_CONFIG, null));
    let ts = 1000;
    /** Feed `ms` of one pose (null = hand gone). */
    function hold(pose, ms) {
      for (let k = 0; k * DT < ms; k++) {
        ts += DT;
        const right = pose ? makeHandOutput('Right', 'TRACKED', makeHand(pose, { hand: 'Right', cx: 0.5, cy: 0.55 }), { trackId: 1, timestampMs: ts }) : undefined;
        const f = makeFrame(ts, { right });
        const events = engine.update(f);
        c.handle(f, events, { confirmDelayMs: engine.getMetrics().lastConfirmDelayMs ?? 0 });
      }
    }
    return { sc, c, hold };
  }

  it('a pinch held for 5 s is exactly one command', () => {
    const { sc, c, hold } = rig();
    hold('open', 400);
    hold('pinch', 5000);
    hold('open', 400);
    expect(sc.log.filter((l) => l[0] === 'shoot')).toHaveLength(1);
    expect(c.getStats().commands).toBe(1);
  });

  it('grab, carry past fist_hold (no menu), release with open palm', () => {
    const { sc, c, hold } = rig();
    hold('open', 400);
    hold('fist', 1500); // long enough for fist_hold:start
    expect(c.getState()).toEqual({ held: { Left: null, Right: 't0' }, menuOpen: false });
    expect(c.getStats().ignoredHoldWhileHolding).toBe(1);
    hold('open', 400);
    expect(c.getState().held.Right).toBe(null);
    expect(sc.log.map((l) => l[0])).toEqual(['grab', 'release']);
  });

  it('fist_hold with nothing hovered opens the menu, a pinch on an item picks it', () => {
    const { sc, c, hold } = rig(null);
    hold('open', 400);
    hold('fist', 1000);
    expect(c.getState().menuOpen).toBe(true);
    hold('open', 400);
    sc.hover.Right = { kind: 'menu', id: 'close' };
    hold('pinch', 400);
    expect(c.getState().menuOpen).toBe(false);
    expect(c.getStats().menuPicks).toBe(1);
  });

  it('hand disappears while holding: dropped and counted as a loss', () => {
    const { c, hold } = rig();
    hold('open', 400);
    hold('fist', 300);
    expect(c.getState().held.Right).toBe('t0');
    hold(null, 100);
    expect(c.getState().held.Right).toBe(null);
    expect(c.getStats().dropsByLoss).toBe(1);
  });
});

describe('mapping: fromScreen is the inverse of toScreen, never mirrored', () => {
  for (const [vw, vh] of [[390, 844], [1280, 720]]) {
    it(`${vw}x${vh}: x=0.3 lands on the left half`, () => {
      const t = computeTransform({ frameWidth: 1280, frameHeight: 720, viewWidth: vw, viewHeight: vh, fit: 'cover', previewMirrored: false });
      const [px, py] = toScreen(t, 0.3, 0.6);
      const back = fromScreen(t, px, py);
      expect(back.x).toBeCloseTo(0.3, 9);
      expect(back.y).toBeCloseTo(0.6, 9);
      // PICKED (USB) and AUTO rear: a hand on the frame's left (x=0.3) shows on the left
      expect(px).toBeLessThan(vw / 2);
    });
  }
});

// M4: gesture events -> scene commands. Controller rules with hand-made events, then the real
// gesture engine on synthetic frames (tests/fixtures/synthetic-hand.js) through the same controller.
import { describe, it, expect } from 'vitest';
import { createVrController, PINCH_HOLD_MS } from '../src/ui/vr-controller.js';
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
  it('a short pinch shoots the target when the fingers open, once; a short pinch on nothing is a miss', () => {
    const sc = fakeScene();
    const c = createVrController({ scene: sc, now: () => 0 });
    sc.hover.Right = { kind: 'target', id: 't2' };
    c.handle(frame(0), [ev('pinch', 'start')]);
    expect(sc.log).toEqual([]);
    sc.hover.Right = null; // opening the fingers moved the ray: the box it was closed on counts
    c.handle(frame(PINCH_HOLD_MS - 1), [ev('pinch', 'end')]);
    expect(sc.log).toEqual([['shoot', 't2']]);
    c.handle(frame(1000), [ev('pinch', 'start')]);
    c.handle(frame(1100), [ev('pinch', 'end')]);
    expect(sc.log).toHaveLength(1);
    expect(c.getStats()).toMatchObject({ shoot: 1, miss: 1, grab: 0 });
  });

  it('a held pinch grabs (by time, no event needed), opening the fingers releases and does not shoot', () => {
    const sc = fakeScene();
    const c = createVrController({ scene: sc });
    sc.hover.Right = { kind: 'target', id: 't1' };
    c.handle(frame(0), [ev('pinch', 'start')]);
    c.handle(frame(PINCH_HOLD_MS - 1), []);
    expect(c.getState().held.Right).toBe(null);
    expect(c.handle(frame(PINCH_HOLD_MS), []).map((x) => x.text)).toEqual(['หยิบแล้ว']);
    c.handle(frame(500), [ev('pinch', 'end', 'Left', 2)]); // the other hand opens: nothing to drop
    expect(c.getState().held).toEqual({ Left: null, Right: 't1' });
    expect(c.handle(frame(3000), [ev('pinch', 'end')]).map((x) => x.text)).toEqual(['ปล่อยแล้ว']);
    expect(sc.log).toEqual([['grab', 't1', 'Right'], ['release', 't1']]);
    expect(c.getStats()).toMatchObject({ grab: 1, release: 1, shoot: 0, dropsByLoss: 0 });
  });

  it('a hold waits for a frame that sees the hand; a held pinch on nothing does nothing', () => {
    const sc = fakeScene();
    const c = createVrController({ scene: sc });
    sc.hover.Right = { kind: 'target', id: 't1' };
    c.handle(frame(0), [ev('pinch', 'start')]);
    c.handle(frame(400, hand(false)), []);
    expect(sc.log).toEqual([]);
    c.handle(frame(433), []);
    expect(c.getState().held.Right).toBe('t1');
    c.handle(frame(500), [ev('pinch', 'end')]);
    sc.hover.Right = null;
    c.handle(frame(1000), [ev('pinch', 'start')]);
    c.handle(frame(2000), []);
    expect(c.handle(frame(2100), [ev('pinch', 'end')])).toEqual([]);
  });

  it('two hands cannot hold the same target, and a held one cannot be shot', () => {
    const sc = fakeScene();
    const c = createVrController({ scene: sc });
    const both = (ts) => frame(ts, hand(true), hand(true, 2));
    sc.hover.Right = sc.hover.Left = { kind: 'target', id: 't0' };
    c.handle(both(0), [ev('pinch', 'start', 'Left', 2), ev('pinch', 'start', 'Right', 1)]);
    c.handle(both(400), []);
    expect(c.getState().held).toEqual({ Left: 't0', Right: null });
    c.handle(both(500), [ev('pinch', 'end')]);
    c.handle(both(600), [ev('pinch', 'start')]);
    c.handle(both(700), [ev('pinch', 'end')]);
    expect(sc.log).toEqual([['grab', 't0', 'Left']]);
  });

  it('pinch:end on a hand that is not observed counts as dropped because the hand was lost', () => {
    const sc = fakeScene();
    const c = createVrController({ scene: sc });
    sc.hover.Right = { kind: 'target', id: 't0' };
    c.handle(frame(0), [ev('pinch', 'start')]);
    c.handle(frame(400), []);
    expect(c.handle(frame(433, hand(false)), [ev('pinch', 'end')]).map((x) => x.kind)).toEqual(['drop']);
    expect(c.getStats()).toMatchObject({ dropsByLoss: 1, release: 0 });
    // a new track in the slot (old hand gone) is a loss too
    c.handle(frame(500), [ev('pinch', 'start')]);
    c.handle(frame(900), []);
    c.handle(frame(950, hand(true, 9)), [ev('pinch', 'end')]);
    expect(c.getStats().dropsByLoss).toBe(2);
  });

  it('a fist only toggles the menu, also when it points at a box; not while the other hand holds something', () => {
    const sc = fakeScene();
    const c = createVrController({ scene: sc });
    sc.hover.Right = sc.hover.Left = { kind: 'target', id: 't0' };
    const fistHold = (ts, h = 'Right', id = 1) => {
      c.handle(frame(ts), [ev('fist', 'start', h, id)]);
      c.handle(frame(ts + 500), [ev('fist_hold', 'start', h, id)]);
      c.handle(frame(ts + 600), [ev('fist_hold', 'end', h, id), ev('fist', 'end', h, id)]);
    };
    fistHold(0);
    expect(c.getState()).toEqual({ held: { Left: null, Right: null }, menuOpen: true });
    fistHold(1000);
    expect(c.getState().menuOpen).toBe(false);
    expect(sc.log.map((l) => l[0])).toEqual(['menu', 'menu']);
    c.handle(frame(2000), [ev('pinch', 'start')]);
    c.handle(frame(2400), []);
    fistHold(2500, 'Left', 2);
    expect(c.getState()).toEqual({ held: { Left: null, Right: 't0' }, menuOpen: false });
    expect(c.getStats().ignoredHoldWhileHolding).toBe(1);
  });

  it('menu: open next to the scene; off the menu a held pinch grabs and a short one shoots; picks keep it open; close closes', () => {
    const sc = fakeScene();
    let soundOn = true;
    const c = createVrController({ scene: sc, sound: { isOn: () => soundOn, setOn: (v) => (soundOn = v) } });
    c.handle(frame(0), [ev('fist_hold', 'start')]);
    expect(sc.log.at(-1)).toEqual(['menu', true, ['จัดฉากใหม่', 'ปิดเสียง', 'ปิดเมนู']]);
    sc.hover.Right = { kind: 'target', id: 't0' };
    c.handle(frame(10), [ev('pinch', 'start')]);
    c.handle(frame(400), []);
    expect(c.getState().held.Right).toBe('t0');
    c.handle(frame(415), [ev('pinch', 'end')]);
    sc.hover.Right = { kind: 'target', id: 't1' };
    c.handle(frame(420), [ev('pinch', 'start')]); // not on the menu: shoots as usual
    c.handle(frame(500), [ev('pinch', 'end')]);
    expect(sc.log.filter((l) => l[0] === 'shoot')).toEqual([['shoot', 't1']]);
    sc.hover.Right = { kind: 'menu', id: 'sound' };
    c.handle(frame(530), [ev('pinch', 'start')]);
    expect(soundOn).toBe(false);
    expect(sc.log.at(-1)).toEqual(['menu', true, ['จัดฉากใหม่', 'เปิดเสียง', 'ปิดเมนู']]);
    sc.hover.Right = { kind: 'menu', id: 'relayout' };
    c.handle(frame(540), [ev('pinch', 'start')]);
    expect(sc.log.at(-1)).toEqual(['relayout']);
    expect(c.getState().menuOpen).toBe(true);
    sc.hover.Right = { kind: 'menu', id: 'close' };
    c.handle(frame(560), [ev('pinch', 'start')]);
    expect(c.getState().menuOpen).toBe(false);
    expect(c.getStats().menuPicks).toBe(3);
  });

  it('releaseAll lets go without counting a loss', () => {
    const sc = fakeScene();
    const c = createVrController({ scene: sc });
    sc.hover.Right = { kind: 'target', id: 't0' };
    c.handle(frame(0), [ev('pinch', 'start')]);
    c.handle(frame(400), []);
    c.releaseAll();
    expect(c.getState().held.Right).toBe(null);
    expect(c.getStats()).toMatchObject({ dropsByLoss: 0, release: 0 });
    c.handle(frame(410, hand(false)), [ev('pinch', 'end')]); // engine ends it later: nothing held, nothing counted
    expect(c.getStats().dropsByLoss).toBe(0);
    c.handle(frame(500), [ev('pinch', 'start')]); // a pinch that was still waiting is forgotten too
    c.releaseAll();
    c.handle(frame(600), [ev('pinch', 'end')]);
    expect(c.getStats().shoot).toBe(0);
  });

  it('latency = now - frame time (+ confirm delay for starts), p50/p95 over commands', () => {
    const sc = fakeScene();
    let t = 0;
    const c = createVrController({ scene: sc, now: () => t });
    sc.hover.Right = { kind: 'menu', id: 'relayout' };
    c.handle(frame(0), [ev('fist_hold', 'start')]);
    t = 1012;
    c.handle(frame(1000), [ev('pinch', 'start')], { confirmDelayMs: 66 });
    expect(c.getStats().lastLatencyMs).toBe(78);
    t = 2005;
    c.handle(frame(2000), [ev('fist_hold', 'start')], { confirmDelayMs: 66 }); // a hold is not confirmed by frames
    expect(c.getStats().lastLatencyMs).toBe(5);
    expect(c.getStats()).toMatchObject({ latencyCount: 3, latencyP50: 5, latencyP95: 78 });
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

  it('a short pinch shoots once', () => {
    const { sc, c, hold } = rig();
    hold('open', 400);
    hold('pinch', 250);
    hold('open', 400);
    expect(sc.log).toEqual([['shoot', 't0']]);
    expect(c.getStats().commands).toBe(1);
  });

  it('hold a pinch for 5 s: grabbed the whole time, no menu, no shot; open to let go', () => {
    const { sc, c, hold } = rig();
    hold('open', 400);
    hold('pinch', 5000);
    expect(c.getState()).toEqual({ held: { Left: null, Right: 't0' }, menuOpen: false });
    hold('open', 400);
    expect(c.getState().held.Right).toBe(null);
    expect(sc.log.map((l) => l[0])).toEqual(['grab', 'release']);
  });

  it('a held fist opens the menu and leaves the box alone, a pinch on an item picks it', () => {
    const { sc, c, hold } = rig();
    hold('open', 400);
    hold('fist', 1000);
    expect(c.getState()).toEqual({ held: { Left: null, Right: null }, menuOpen: true });
    hold('open', 400);
    sc.hover.Right = { kind: 'menu', id: 'close' };
    hold('pinch', 400);
    expect(c.getState().menuOpen).toBe(false);
    expect(c.getStats().menuPicks).toBe(1);
  });

  it('hand disappears while holding: dropped and counted as a loss', () => {
    const { c, hold } = rig();
    hold('open', 400);
    hold('pinch', 600);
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

// ขั้น 31: what a player sees with a shaky camera hand, on every hand-driven surface (owner Frontend).
// Real pipeline through docs/qa/evidence/m31-stability-sweep/measure-all.mjs: point noise 0.3 % + 0.2 % of the frame,
// one missed frame in 12, one misread hand shape in 40, one left/right label flip in 50.
import { describe, expect, it } from 'vitest';
import { sAim, sAnatomy, sCarry, sIdle, sLatency, sMenuCarry, sPoke, sTap } from '../docs/qa/evidence/m31-stability-sweep/measure-all.mjs';
import { computePalmCenter, resolveConfig } from '../src/core/contract/index.js';
import { createLandmarkFilter } from '../src/core/filter/index.js';
import { checkPlausibility } from '../src/core/validation/index.js';
import { createHandTracker } from '../src/core/tracking/index.js';
import { makeHand } from './fixtures/synthetic-hand.js';

describe('tracker: a hand shape that jumps for one frame', () => {
  const run = (/** @type {string[]} */ poses) => {
    const tracker = createHandTracker(resolveConfig(), { createLandmarkFilter, checkPlausibility });
    return poses.map((p, i) => {
      const lm = makeHand(p, { size: 0.16 });
      const det = { sourceIndex: 0, landmarks: lm, worldLandmarks: null, handedness: 'Right', handednessScore: 0.95, wrist: lm[0], palmCenter: computePalmCenter(lm) };
      const tick = { frameId: i + 1, timestampMs: (i + 1) * 33, frameWidth: 1280, frameHeight: 720 };
      return tracker.update(/** @type {any} */ ([det]), /** @type {any} */ (tick)).right;
    });
  };
  const open = makeHand('open', { size: 0.16 });
  const pinch = makeHand('pinch', { size: 0.16 });
  const tipOff = (/** @type {any} */ h, /** @type {any[]} */ to) => Math.hypot(h.landmarks[8].x - to[8].x, h.landmarks[8].y - to[8].y);

  it('a misread frame is not drawn; the camera points still report it', () => {
    const out = run([...Array(10).fill('open'), 'pinch', 'open']);
    expect(tipOff(out[10], open)).toBeLessThan(0.002);
    expect(out[10].rawLandmarks[8]).toEqual(pinch[8]);
  });

  it('a real change of shape goes in one frame later', () => {
    const out = run([...Array(10).fill('open'), 'pinch', 'pinch', 'pinch']);
    expect(tipOff(out[10], open)).toBeLessThan(0.002);
    expect(tipOff(out[11], pinch)).toBeLessThan(tipOff({ landmarks: open }, pinch) / 2);
  });
});

describe('a shaky camera hand', () => {
  it('the drawn hand stays put; a misread shape does not flash on it; nothing fires by itself', async () => {
    const r = await sIdle(1);
    expect(r.outlineTipPx).toBeLessThan(4); // was 6.7 px when each misread shape was drawn
    expect(r.falseActionsPerMin).toBe(0);
    expect(r.swapFrames).toBe(0);
    expect(r.trackChanges).toBe(0);
    expect(r.ownerDrops).toBe(0);
  });

  it('pointing at a box keeps it pointed at through missed frames', async () => {
    const r = await sAim(1);
    expect(r.hoverChangesPerSec).toBe(0); // was 5 a second: every missed frame cleared it
    expect(r.hoverOnTargetPct).toBe(100);
  });

  it('a carried box, the menu bar and the skeleton are never dropped by a misread or missed frame', async () => {
    expect((await sCarry(1)).dropsPerMin).toBe(0); // was 24
    expect((await sCarry(1, { gapEvery: 60, gapLen: 4 })).dropsPerMin).toBe(0); // the hand gone for 133 ms
    const m = await sMenuCarry(1);
    expect(m.menuDropsPerMin).toBe(0);
    expect(m.menuFramesNotHeld).toBe(0);
    const a = await sAnatomy(1);
    expect(a.anatomyOneHandFramesDropped).toBe(0);
    expect(a.anatomyTwoHand).toBe('zoom/zoom');
    expect(a.anatomyTwoHandFramesDropped).toBe(0);
  }, 60000);

  it('pointing and holding at a box always shoots it, and each visit of the finger to a button presses it once', async () => {
    expect((await sTap(1)).tapsLanded).toBe(10);
    expect((await sPoke(1)).pokePresses).toBe(5);
  });

  it('stays within the latency budget (+50 ms on any action)', async () => {
    const l = await sLatency();
    // before: move 100, pinch start 67, pinch end 33 (instant) / 67 (over 3 frames)
    expect(l.moveLagMs90).toBeLessThanOrEqual(100);
    expect(l.pinchStartMs).toBeLessThanOrEqual(67);
    expect(l.pinchEndMs).toBeLessThanOrEqual(33 + 50);
    expect(l.pinchEndOver3FramesMs).toBeLessThanOrEqual(67 + 50);
  });
});

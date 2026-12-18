// ขั้น 21: other people's hands are kept out before the tracker (src/core/owner/owner-gate.js).
// Unit rules, then the real tracker behind the gate.
import { describe, expect, it } from 'vitest';
import { createOwnerGate, OWNER_GATE, palmSizeFh } from '../src/core/owner/owner-gate.js';
import { createHandTracker } from '../src/core/tracking/index.js';
import { computePalmCenter } from '../src/core/contract/index.js';
import { createLandmarkFilter } from '../src/core/filter/index.js';
import { checkPlausibility } from '../src/core/validation/index.js';
import { makeHand } from './fixtures/synthetic-hand.js';
import { DEFAULT_CONFIG, makeTick } from './helpers/synthetic-hands.js';

const W = 1280;
const H = 720;
const ASPECT = W / H;
/** A detection like the inference engine gives: wrist at (wx, wy), palm length `size` fh. */
function det(wx, wy, size, hand = 'Right', pose = 'open') {
  const lm0 = makeHand(pose, { hand, size, cx: 0.5, cy: 0.5 });
  const landmarks = lm0.map((p) => ({ x: p.x - lm0[0].x + wx, y: p.y - lm0[0].y + wy, z: p.z }));
  return { sourceIndex: 0, landmarks, worldLandmarks: null, handedness: hand, handednessScore: 0.95, wrist: landmarks[0], palmCenter: computePalmCenter(landmarks) };
}
const tick = (i) => makeTick(i, 1000 + i * 33, W, H);

describe('owner gate: rules', () => {
  it('one hand reported twice in a frame (same points, other side label) counts once: the surer one stays', () => {
    const g = createOwnerGate();
    const right = det(0.5, 0.8, 0.12, 'Right', 'pinch');
    const ghost = { ...det(0.502, 0.801, 0.12, 'Right', 'pinch'), handedness: 'Left', handednessScore: 0.6 };
    const kept = g.filter([ghost, right], tick(0));
    expect(kept).toEqual([right]);
    expect(g.getState().droppedTwin).toBe(1);
    // two real hands side by side, even close together, both stay
    expect(g.filter([det(0.42, 0.8, 0.12, 'Right'), det(0.58, 0.8, 0.12, 'Left')], tick(1))).toHaveLength(2);
  });


  it('palm size is the same for open hand, fist and pinch', () => {
    for (const pose of ['open', 'fist', 'pinch']) expect(palmSizeFh(det(0.5, 0.8, 0.12, 'Right', pose).landmarks, ASPECT)).toBeCloseTo(0.12, 3);
  });

  it("lets the user's hand in from below and learns its size", () => {
    const g = createOwnerGate();
    for (let i = 0; i < 10; i++) expect(g.filter([det(0.5, 0.85 - i * 0.01, 0.12)], tick(i))).toHaveLength(1);
    expect(g.getState().ownerSizeFh).toBeCloseTo(0.12, 3);
  });

  it('a far-away hand (someone across the room) never gets in, with or without the user', () => {
    const g = createOwnerGate();
    expect(g.filter([det(0.3, 0.6, 0.03)], tick(0))).toHaveLength(0); // below the floor, nobody learned yet
    for (let i = 1; i < 10; i++) {
      const out = g.filter([det(0.5, 0.8, 0.12), det(0.25, 0.55, 0.05, 'Left')], tick(i));
      expect(out).toHaveLength(1);
      expect(out[0].handedness).toBe('Right');
    }
    expect(g.getState().droppedSmall).toBe(10);
  });

  it('a new hand high in the picture is dropped, unless it is as big as the user', () => {
    const g = createOwnerGate();
    expect(g.filter([det(0.5, 0.15, 0.12)], tick(0))).toHaveLength(0); // nobody learned: high = not the user
    expect(g.getState().droppedHigh).toBe(1);
    for (let i = 1; i < 6; i++) g.filter([det(0.5, 0.8, 0.12)], tick(i));
    expect(g.filter([det(0.5, 0.8, 0.12), det(0.8, 0.15, 0.08, 'Left')], tick(6))).toHaveLength(1); // smaller, high
    expect(g.filter([det(0.5, 0.8, 0.12), det(0.15, 0.15, 0.115, 'Left')], tick(7))).toHaveLength(2); // the user's other hand raised
  });

  it("a hand already followed stays, even when it goes high and the arm stretches (smaller)", () => {
    const g = createOwnerGate();
    for (let i = 0; i < 40; i++) {
      const k = i / 39;
      expect(g.filter([det(0.5, 0.85 - 0.7 * k, 0.12 - 0.06 * k)], tick(i))).toHaveLength(1);
    }
  });

  it('forgets the learned size after a while with no hand, and on reset', () => {
    const g = createOwnerGate();
    g.filter([det(0.5, 0.8, 0.2)], makeTick(0, 0, W, H));
    expect(g.filter([det(0.5, 0.8, 0.09)], makeTick(1, 1000, W, H))).toHaveLength(0); // < 0.55 x 0.2
    expect(g.filter([det(0.5, 0.8, 0.09)], makeTick(2, 1000 + OWNER_GATE.forgetOwnerMs + 1, W, H))).toHaveLength(1);
    g.reset();
    expect(g.getState().ownerSizeFh).toBe(null);
  });

  it('known limit: someone standing as close as the user, reaching in from below, gets in', () => {
    const g = createOwnerGate();
    for (let i = 0; i < 5; i++) g.filter([det(0.5, 0.8, 0.12)], tick(i));
    expect(g.filter([det(0.5, 0.8, 0.12), det(0.15, 0.9, 0.12, 'Left')], tick(5))).toHaveLength(2);
  });
});

describe('owner gate in front of the real tracker', () => {
  it("someone else's hand never becomes a tracked hand; the user's hand is tracked as before", () => {
    const g = createOwnerGate();
    const tracker = createHandTracker(DEFAULT_CONFIG, { createLandmarkFilter, checkPlausibility });
    let tr;
    for (let i = 0; i < 30; i++) {
      const dets = [det(0.55, 0.8, 0.12, 'Right')];
      if (i >= 10) dets.push(det(0.3, 0.45, 0.04, 'Left')); // a person behind, from frame 10
      if (i >= 20) dets.push(det(0.75, 0.12, 0.09, 'Left')); // a hand waving in at the top
      tr = tracker.update(g.filter(dets, tick(i)), tick(i));
    }
    expect(tr.right.isObserved).toBe(true);
    expect(tr.left.isObserved).toBe(false);
    expect(tr.left.state).toBe('LOST');
    // without the gate the same frames would give the stranger a hand
    const bare = createHandTracker(DEFAULT_CONFIG, { createLandmarkFilter, checkPlausibility });
    for (let i = 0; i < 30; i++) {
      const dets = [det(0.55, 0.8, 0.12, 'Right')];
      if (i >= 10) dets.push(det(0.3, 0.45, 0.04, 'Left'));
      tr = bare.update(dets, tick(i));
    }
    expect(tr.left.isObserved).toBe(true);
  });
});

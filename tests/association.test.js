import { describe, expect, it } from 'vitest';
import { associate, pairCost, countIdSwitches, createIdSwitchCounter } from '../src/core/association/index.js';
import { ASPECT, DEFAULT_CONFIG, makeDetection, resolveConfig } from './helpers/synthetic-hands.js';

const CFG = DEFAULT_CONFIG.association;
const T0 = 1000;

/** TrackSnapshot built from a synthetic detection. */
function track(trackId, handedness, x, y, { vx = 0, vy = 0, lastSeen = T0, state = 'TRACKED' } = {}) {
  const d = makeDetection({ x, y, hand: handedness });
  return { trackId, handedness, state, palmCenter: d.palmCenter, wrist: d.wrist, velocity: { x: vx, y: vy, z: 0 }, lastSeenTimestamp: lastSeen };
}

/** trackId -> palm x of the matched detection: content-based, independent of array order. */
function mapping(result, dets) {
  // Rounded: palm x comes from a mean of 5 landmarks and carries float noise (0.31 -> 0.30999...).
  return Object.fromEntries(result.matches.map((m) => [m.trackId, Math.round(dets[m.detectionIndex].palmCenter.x * 1e6) / 1e6]));
}

describe('associate: basics', () => {
  it('no tracks / no detections', () => {
    expect(associate([], [], T0, ASPECT, CFG)).toEqual({ matches: [], unmatchedDetectionIndices: [], unmatchedTrackIds: [], ambiguous: false });
    const d = [makeDetection({ x: 0.5, y: 0.5 })];
    expect(associate([], d, T0, ASPECT, CFG).unmatchedDetectionIndices).toEqual([0]);
    expect(associate([track(1, 'Right', 0.5, 0.5)], [], T0, ASPECT, CFG).unmatchedTrackIds).toEqual([1]);
  });

  it('2x2: picks the minimum total cost over both permutations', () => {
    const tracks = [track(1, 'Left', 0.3, 0.5), track(2, 'Right', 0.7, 0.5)];
    const dets = [makeDetection({ x: 0.71, y: 0.5, hand: 'Right' }), makeDetection({ x: 0.31, y: 0.5, hand: 'Left' })];
    const r = associate(tracks, dets, T0 + 33, ASPECT, CFG);
    expect(mapping(r, dets)).toEqual({ 1: 0.31, 2: 0.71 });
    expect(r.ambiguous).toBe(false);
    const sum = r.matches.reduce((s, m) => s + m.cost, 0);
    const swapped = pairCost(tracks[0], dets[0], T0 + 33, ASPECT, CFG).total + pairCost(tracks[1], dets[1], T0 + 33, ASPECT, CFG).total;
    expect(sum).toBeLessThan(swapped);
  });

  it('distances are aspect-corrected (fh): equal pixel distance in x and y costs the same', () => {
    const t = track(1, 'Right', 0.5, 0.5);
    const dx = makeDetection({ x: 0.5 + 0.1 / ASPECT, y: 0.5 });
    const dy = makeDetection({ x: 0.5, y: 0.6 });
    const cx = pairCost(t, dx, T0, ASPECT, CFG).geometric;
    const cy = pairCost(t, dy, T0, ASPECT, CFG).geometric;
    expect(cx).toBeCloseTo(0.1, 6);
    expect(cy).toBeCloseTo(0.1, 6);
  });
});

describe('associate: gate', () => {
  it('a detection beyond maxMatchDistanceFh is never matched', () => {
    const t = track(1, 'Right', 0.2, 0.5);
    const far = makeDetection({ x: 0.2 + 0.36 / ASPECT, y: 0.5 });
    const r = associate([t], [far], T0 + 33, ASPECT, CFG);
    expect(r.matches).toEqual([]);
    expect(r.unmatchedTrackIds).toEqual([1]);
    expect(r.unmatchedDetectionIndices).toEqual([0]);
  });

  it('just inside the gate still matches, even with a confident wrong label', () => {
    const t = track(1, 'Right', 0.2, 0.5);
    const near = makeDetection({ x: 0.2 + 0.34 / ASPECT, y: 0.5, label: 'Left', score: 1 });
    const r = associate([t], [near], T0 + 33, ASPECT, CFG);
    expect(r.matches).toHaveLength(1);
  });

  it('does not force a second match through two long reaches (unmatched cost, not max-matching)', () => {
    // A-det0 0.05 fh, B-det0 0.25, A-det1 0.32, B-det1 0.62 (gated out).
    // {A-det0} = 0.05 + 2 x 0.25 = 0.55  <  {A-det1, B-det0} = 0.57
    const R = 'Right';
    const A = track(1, R, 0.3, 0.5);
    const B = track(2, R, 0.3 + 0.3 / ASPECT, 0.5);
    const det0 = makeDetection({ x: 0.3 + 0.05 / ASPECT, y: 0.5, label: null, score: 0 });
    const det1 = makeDetection({ x: 0.3 - 0.32 / ASPECT, y: 0.5, label: null, score: 0 });
    const r = associate([A, B], [det0, det1], T0, ASPECT, CFG);
    expect(r.matches.map((m) => [m.trackId, m.detectionIndex])).toEqual([[1, 0]]);
    expect(r.unmatchedTrackIds).toEqual([2]);
    expect(r.unmatchedDetectionIndices).toEqual([1]);
  });
});

describe('associate: handedness is a prior, not the decider', () => {
  it('position wins over a confident wrong label', () => {
    const tracks = [track(1, 'Left', 0.3, 0.5), track(2, 'Right', 0.7, 0.5)];
    // Labels swapped (rear-camera inversion or model error) with high score.
    const dets = [makeDetection({ x: 0.3, y: 0.5, label: 'Right', score: 0.99 }), makeDetection({ x: 0.7, y: 0.5, label: 'Left', score: 0.99 })];
    const r = associate(tracks, dets, T0 + 33, ASPECT, CFG);
    expect(mapping(r, dets)).toEqual({ 1: 0.3, 2: 0.7 });
  });

  it('penalty is handednessWeight x score', () => {
    const t = track(1, 'Left', 0.5, 0.5);
    const lowScore = pairCost(t, makeDetection({ x: 0.5, y: 0.5, label: 'Right', score: 0.2 }), T0, ASPECT, CFG);
    expect(lowScore.handednessPenalty).toBeCloseTo(CFG.handednessWeight * 0.2, 9);
    expect(lowScore.total).toBeCloseTo(lowScore.geometric + CFG.handednessWeight * 0.2, 9);
  });

  it('label decides between two detections competing for one track', () => {
    // One live track, two detections at the same distance: the one with the agreeing label wins.
    const t = track(1, 'Left', 0.5, 0.5);
    const wrong = makeDetection({ x: 0.5 - 0.05 / ASPECT, y: 0.5, label: 'Right', score: 0.9 });
    const right = makeDetection({ x: 0.5 + 0.05 / ASPECT, y: 0.5, label: 'Left', score: 0.9 });
    for (const dets of [[wrong, right], [right, wrong]]) {
      const r = associate([t], dets, T0, ASPECT, CFG);
      expect(dets[r.matches[0].detectionIndex]).toBe(right);
    }
  });

  it('label is ignored for a contested detection (inside the gate of both tracks)', () => {
    // Overlapping hands: prediction says det near 0.505 belongs to track 2 by a hair; a
    // confident label pointing at track 1 must not flip it (labels are unreliable here).
    const tracks = [track(1, 'Left', 0.49, 0.5), track(2, 'Right', 0.51, 0.5)];
    const det = makeDetection({ x: 0.505, y: 0.5, label: 'Left', score: 1 });
    const r = associate(tracks, [det], T0, ASPECT, CFG);
    expect(r.matches).toEqual([{ trackId: 2, detectionIndex: 0, cost: pairCost(tracks[1], det, T0, ASPECT, CFG).geometric }]);
    expect(r.ambiguous).toBe(true);
  });

  it('missing label adds no penalty', () => {
    const c = pairCost(track(1, 'Left', 0.5, 0.5), makeDetection({ x: 0.5, y: 0.5, label: null, score: 0 }), T0, ASPECT, CFG);
    expect(c.handednessPenalty).toBe(0);
  });
});

describe('associate: temporal continuity', () => {
  it('uses velocity prediction capped at maxPredictMs', () => {
    const t = track(1, 'Right', 0.5, 0.5, { vx: 1.0 }); // 1 normalized unit / s to the right
    const at = makeDetection({ x: 0.5 + 1.0 * 0.033, y: 0.5 });
    expect(pairCost(t, at, T0 + 33, ASPECT, CFG).geometric).toBeCloseTo(0, 6);
    // 500 ms later the prediction is capped at 100 ms, not 500 ms.
    const capped = makeDetection({ x: 0.5 + 1.0 * 0.1, y: 0.5 });
    expect(pairCost(t, capped, T0 + 500, ASPECT, CFG).geometric).toBeCloseTo(0, 6);
  });
});

describe('associate: array order never decides identity', () => {
  it('same mapping for every input permutation of detections and tracks', () => {
    const tracks = [track(1, 'Left', 0.45, 0.5, { vx: 0.6 }), track(2, 'Right', 0.55, 0.52, { vx: -0.6 })];
    const a = makeDetection({ x: 0.47, y: 0.5, hand: 'Left', label: 'Right', score: 0.55 });
    const b = makeDetection({ x: 0.53, y: 0.52, hand: 'Right', label: 'Right', score: 0.55 });
    const ref = mapping(associate(tracks, [a, b], T0 + 33, ASPECT, CFG), [a, b]);
    expect(ref).toEqual({ 1: 0.47, 2: 0.53 });
    for (const ts of [tracks, tracks.slice().reverse()]) {
      for (const ds of [[a, b], [b, a]]) {
        expect(mapping(associate(ts, ds, T0 + 33, ASPECT, CFG), ds)).toEqual(ref);
      }
    }
  });

  it('exact cost ties resolve the same way in both orders', () => {
    const tracks = [track(1, 'Left', 0.5, 0.5), track(2, 'Right', 0.5, 0.5)];
    const a = makeDetection({ x: 0.5, y: 0.45, label: null, score: 0 });
    const b = makeDetection({ x: 0.5, y: 0.55, label: null, score: 0 });
    // x is identical, so map by y
    const byY = (r, ds) => Object.fromEntries(r.matches.map((m) => [m.trackId, ds[m.detectionIndex].palmCenter.y]));
    const r1 = byY(associate(tracks, [a, b], T0, ASPECT, CFG), [a, b]);
    const r2 = byY(associate(tracks, [b, a], T0, ASPECT, CFG), [b, a]);
    expect(Object.keys(r1)).toHaveLength(2);
    expect(r2).toEqual(r1);
  });
});

describe('associate: ambiguity (crossing)', () => {
  it('flags ambiguous when both permutations cost about the same', () => {
    const tracks = [track(1, 'Left', 0.5, 0.5), track(2, 'Right', 0.5, 0.51)];
    const dets = [makeDetection({ x: 0.5, y: 0.5, label: null, score: 0 }), makeDetection({ x: 0.5, y: 0.51, label: null, score: 0 })];
    expect(associate(tracks, dets, T0 + 33, ASPECT, CFG).ambiguous).toBe(true);
  });

  it('one detection between two tracks is ambiguous', () => {
    const tracks = [track(1, 'Left', 0.49, 0.5), track(2, 'Right', 0.51, 0.5)];
    const dets = [makeDetection({ x: 0.5, y: 0.5, label: null, score: 0 })];
    const r = associate(tracks, dets, T0 + 33, ASPECT, CFG);
    expect(r.matches).toHaveLength(1);
    expect(r.ambiguous).toBe(true);
  });

  it('well separated hands are not ambiguous', () => {
    const tracks = [track(1, 'Left', 0.3, 0.5), track(2, 'Right', 0.7, 0.5)];
    const dets = [makeDetection({ x: 0.3, y: 0.5 }), makeDetection({ x: 0.7, y: 0.5 })];
    expect(associate(tracks, dets, T0 + 33, ASPECT, CFG).ambiguous).toBe(false);
  });

  it('rejects config where palm+wrist weights are 0', () => {
    const bad = resolveConfig({ association: { palmWeight: 0, wristWeight: 0 } }).association;
    expect(() => associate([], [], T0, ASPECT, bad)).toThrow(RangeError);
  });
});

describe('ID switch counter', () => {
  it('counts a ground-truth hand shown under a different trackId', () => {
    expect(countIdSwitches([{ A: 1, B: 2 }, { A: 1, B: 2 }, { A: 2, B: 1 }, { A: null, B: 1 }, { A: 3, B: 1 }])).toBe(3);
    const c = createIdSwitchCounter();
    expect(c.add({ A: 1 })).toBe(0);
    expect(c.add({ A: 1 })).toBe(0);
    expect(c.add({ A: 4 })).toBe(1);
    expect(c.switches).toBe(1);
    c.reset();
    expect(c.switches).toBe(0);
  });
});

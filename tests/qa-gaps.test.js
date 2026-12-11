// QA gap tests: behaviour across module boundaries that the per-module suites do not cover.
// Owners if one fails: normalize -> Frontend, tracker -> Backend, metrics -> Frontend.
import { describe, expect, it } from 'vitest';
import { createLandmarkFilter } from '../src/core/filter/index.js';
import { createMetricsCollector } from '../src/core/metrics/index.js';
import { createHandTracker } from '../src/core/tracking/index.js';
import { checkPlausibility } from '../src/core/validation/index.js';
import { normalizeResult } from '../src/mediapipe/normalize.js';
import { ASPECT, DEFAULT_CONFIG, FRAME_H, FRAME_MS, makeDetection, makeTick } from './helpers/synthetic-hands.js';

const realTracker = () => createHandTracker(DEFAULT_CONFIG, { createLandmarkFilter, checkPlausibility });
const both = () => [
  makeDetection({ x: 0.25, y: 0.5, hand: 'Left', sourceIndex: 0 }),
  makeDetection({ x: 0.75, y: 0.5, hand: 'Right', sourceIndex: 1 }),
];

describe('QA: two-hand occlusion 200 ms', () => {
  it('both hands are held, then return with their own trackId', () => {
    const tracker = realTracker();
    let i = 0;
    const step = (dets) => tracker.update(dets, makeTick(i, 1000 + i++ * FRAME_MS));
    let r;
    for (let k = 0; k < 10; k++) r = step(both());
    const ids = [r.left.trackId, r.right.trackId];
    for (let k = 0; k < 5; k++) {
      r = step([]);
      expect([r.left.state, r.right.state]).toEqual(['TEMPORARILY_LOST', 'TEMPORARILY_LOST']);
    }
    r = step(both());
    expect([r.left.state, r.right.state]).toEqual(['TRACKED', 'TRACKED']);
    expect([r.left.trackId, r.right.trackId]).toEqual(ids);
  });
});

describe('QA: invalid landmarks from the model do not restart a track', () => {
  it('a NaN frame is rejected, held as temporarily lost, and the same trackId resumes', () => {
    const tracker = realTracker();
    const good = makeDetection({ x: 0.5, y: 0.5 }).landmarks;
    const bad = good.map((p, k) => (k === 7 ? { ...p, x: NaN } : p));
    const frame = (landmarks, n) => {
      const { detections, rejected } = normalizeResult(
        { landmarks: [landmarks], handedness: [[{ categoryName: 'Right', score: 0.95 }]] },
        DEFAULT_CONFIG.handedness,
        DEFAULT_CONFIG.validation,
      );
      return { out: tracker.update(detections, makeTick(n, 1000 + n * FRAME_MS)).right, rejected };
    };
    const first = frame(good, 0).out;
    const broken = frame(bad, 1);
    expect(broken.rejected).toHaveLength(1);
    expect(broken.out).toMatchObject({ state: 'TEMPORARILY_LOST', trackId: first.trackId });
    expect(broken.out.landmarks.every((p) => Number.isFinite(p.x))).toBe(true);
    expect(frame(good, 2).out).toMatchObject({ state: 'TRACKED', trackId: first.trackId });
  });
});

describe('QA: dashboard jitter and filter offset numbers', () => {
  it('reports the measured pixel movement for a still hand', () => {
    const c = createMetricsCollector(DEFAULT_CONFIG.metrics);
    const base = makeDetection({ x: 0.5, y: 0.5 }).landmarks;
    const shift = (px) => base.map((p) => ({ ...p, x: p.x + px / (FRAME_H * ASPECT) }));
    const lost = { handedness: 'Left', isObserved: false };
    let m;
    // raw wobbles 1 px frame to frame; filtered output sits 0.5 px from the base and never moves
    for (let n = 0; n < 20; n++) {
      const ts = 1000 + n * FRAME_MS;
      const right = { handedness: 'Right', isObserved: true, trackId: 1, rawLandmarks: shift(n % 2), landmarks: shift(0.5) };
      m = c.record({
        tick: makeTick(n, ts),
        inference: { inferenceMs: 10, rejected: [] },
        tracker: { left: lost, right, events: [] },
        schedulerStats: { framesSkippedBusy: 0, framesSkippedIdle: 0, timestampCorrections: 0 },
        delegate: 'CPU',
        publishTimeMs: ts,
      });
    }
    expect(m.jitterRawPx).toBeCloseTo(1, 3);
    expect(m.jitterFilteredPx).toBeCloseTo(0, 3);
    expect(m.filterOffsetPx).toBeCloseTo(0.5, 3);
  });
});

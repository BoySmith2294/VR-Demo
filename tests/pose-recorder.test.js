// Evaluation mode: per pose, how often a hand was seen and how often the app read the pose right.
import { describe, expect, it } from 'vitest';
import { createPoseRecorder, readOf, RECORD } from '../src/ui/pose-recorder.js';

const frame = (/** @type {boolean} */ seen) => ({ left: { isObserved: false }, right: { isObserved: seen } });
const act = (/** @type {string | null} */ name) => ({ Left: null, Right: name ? { name } : null });

describe('pose evaluation', () => {
  it('reads fist_hold as a fist and nothing as none', () => {
    expect(readOf(act('fist_hold'))).toBe('fist');
    expect(readOf(act(null))).toBe('none');
    expect(readOf({ Left: { name: 'pinch' }, Right: null })).toBe('pinch');
  });

  it('counts only while recording: frames, hand seen, read right', () => {
    let t = 0;
    const r = createPoseRecorder({ now: () => t });
    r.push(frame(true), act('fist')); // idle
    r.start('fist');
    expect(r.getStatus()).toMatchObject({ phase: 'countdown', label: 'fist', msLeft: RECORD.countdownMs });
    r.push(frame(true), act('fist')); // countdown
    t = RECORD.countdownMs + 1;
    // 10 frames: 2 without a hand, of the 8 seen 6 read as fist, 2 as none
    for (let i = 0; i < 10; i++) r.push(frame(i >= 2), act(i >= 4 ? 'fist_hold' : null));
    const s = r.getStatus();
    expect(s.phase).toBe('recording');
    expect(s.stats.fist).toEqual({ frames: 10, seen: 8, right: 6, read: { none: 2, fist: 6 } });
    t = RECORD.countdownMs + RECORD.recordMs + 1;
    r.push(frame(true), act('fist'));
    expect(r.getStatus().phase).toBe('idle');
    const j = r.toJSON();
    expect(j).toMatchObject({ kind: 'pose-evaluation', seenPct: 80, rightPct: 75 });
    expect(j.poses.fist).toMatchObject({ seenPct: 80, rightPct: 75 });
    expect(() => r.start('wave')).toThrow();
    r.clear();
    expect(r.toJSON().poses).toEqual({});
  });

  it('pointing should read as no pose', () => {
    let t = 0;
    const r = createPoseRecorder({ now: () => t });
    r.start('point');
    t = RECORD.countdownMs + 1;
    r.push(frame(true), act(null));
    r.push(frame(true), act('pinch'));
    expect(r.getStatus().stats.point).toMatchObject({ seen: 2, right: 1 });
  });
});

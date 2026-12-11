import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, LANDMARK_COUNT, REJECT_REASONS, computePalmCenter } from '../src/core/contract/index.js';
import { allowedJumpFh, checkPlausibility, validateLandmarks, validateTimestamp } from '../src/core/validation/index.js';

const cfg = DEFAULT_CONFIG.validation;
const ASPECT = 1280 / 720;

const hand = (dx = 0, dy = 0) =>
  Array.from({ length: LANDMARK_COUNT }, (_, i) => ({ x: 0.4 + dx + (i % 5) * 0.02, y: 0.5 + dy + Math.floor(i / 5) * 0.02, z: -0.01 * i }));

/** @returns {import('../src/core/contract/types.js').Detection} */
function detection(landmarks) {
  return {
    sourceIndex: 0,
    landmarks,
    worldLandmarks: null,
    handedness: 'Right',
    handednessScore: 0.9,
    wrist: landmarks[0],
    palmCenter: computePalmCenter(landmarks),
  };
}

/** @returns {import('../src/core/contract/types.js').TrackSnapshot} */
function track(landmarks, lastSeenTimestamp) {
  return {
    trackId: 1,
    handedness: 'Right',
    state: 'TRACKED',
    palmCenter: computePalmCenter(landmarks),
    wrist: landmarks[0],
    velocity: { x: 0, y: 0, z: 0 },
    lastSeenTimestamp,
  };
}

describe('validateLandmarks', () => {
  it('accepts 21 finite points inside the frame', () => {
    expect(validateLandmarks(hand(), cfg)).toEqual({ ok: true });
  });

  it.each([
    ['20 points', hand().slice(0, 20)],
    ['22 points', [...hand(), { x: 0.5, y: 0.5, z: 0 }]],
    ['empty', []],
    ['not an array', { length: 21 }],
    ['null', null],
    ['undefined', undefined],
  ])('rejects %s as WRONG_COUNT', (_n, lm) => {
    const r = validateLandmarks(lm, cfg);
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.reason).toBe(REJECT_REASONS.WRONG_COUNT);
  });

  it.each([
    ['NaN x', { x: NaN, y: 0.5, z: 0 }],
    ['Infinity y', { x: 0.5, y: Infinity, z: 0 }],
    ['-Infinity z', { x: 0.5, y: 0.5, z: -Infinity }],
    ['string x', { x: '0.5', y: 0.5, z: 0 }],
    ['missing z', { x: 0.5, y: 0.5 }],
    ['null point', null],
    ['number point', 3],
  ])('rejects %s as NON_FINITE and names the landmark', (_n, p) => {
    const lm = /** @type {any[]} */ (hand());
    lm[7] = p;
    const r = validateLandmarks(lm, cfg);
    expect(r).toMatchObject({ ok: false, reason: REJECT_REASONS.NON_FINITE });
    expect(r.ok === false && r.detail).toContain('landmark 7');
  });

  it('rejects x/y beyond the margin as OUT_OF_RANGE; margin is configurable; z is not range-checked', () => {
    const lm = hand();
    lm[4] = { x: 1.6, y: 0.5, z: 0 };
    expect(validateLandmarks(lm, cfg)).toMatchObject({ ok: false, reason: REJECT_REASONS.OUT_OF_RANGE });
    expect(validateLandmarks(lm, { ...cfg, coordMargin: 0.7 })).toEqual({ ok: true });
    lm[4] = { x: -0.2, y: 0.5, z: 5 }; // slightly outside image is normal, z unbounded
    expect(validateLandmarks(lm, cfg)).toEqual({ ok: true });
  });
});

describe('validateTimestamp', () => {
  it('accepts the first timestamp and strictly increasing ones', () => {
    expect(validateTimestamp(null, 0)).toEqual({ ok: true });
    expect(validateTimestamp(100, 100.001)).toEqual({ ok: true });
  });

  it.each([
    ['NaN', 100, NaN],
    ['Infinity', 100, Infinity],
    ['string', 100, '133'],
    ['undefined', 100, undefined],
    ['null', 100, null],
    ['duplicate', 100, 100],
    ['backwards', 100, 99],
    ['bad previous', NaN, 100],
  ])('rejects %s as BAD_TIMESTAMP', (_n, prev, ts) => {
    expect(validateTimestamp(/** @type {any} */ (prev), ts)).toMatchObject({ ok: false, reason: REJECT_REASONS.BAD_TIMESTAMP });
  });
});

describe('checkPlausibility', () => {
  const T0 = 1000;
  const DT = 33;

  it('accepts normal motion between frames', () => {
    const r = checkPlausibility(detection(hand(0.02, 0.01)), track(hand(), T0), T0 + DT, ASPECT, cfg);
    expect(r).toEqual({ ok: true });
  });

  it('rejects a jump faster than maxPalmSpeedFh as IMPLAUSIBLE_JUMP with numbers in detail', () => {
    // 0.5 fh in 33 ms, allowed = 0.15 + 6 * 0.033 = 0.348 fh
    const r = checkPlausibility(detection(hand(0, 0.5)), track(hand(), T0), T0 + DT, ASPECT, cfg);
    expect(r).toMatchObject({ ok: false, reason: REJECT_REASONS.IMPLAUSIBLE_JUMP });
    expect(r.ok === false && r.detail).toMatch(/0\.500 fh in 33 ms, allowed 0\.348 fh/);
  });

  it('allowance grows with the gap (same jump accepted after a longer gap)', () => {
    const det = detection(hand(0, 0.5));
    expect(checkPlausibility(det, track(hand(), T0), T0 + 33, ASPECT, cfg).ok).toBe(false);
    expect(checkPlausibility(det, track(hand(), T0), T0 + 100, ASPECT, cfg).ok).toBe(true); // 0.15 + 0.6
  });

  it('threshold is configurable (maxPalmSpeedFh, minJumpAllowanceFh)', () => {
    const det = detection(hand(0, 0.3));
    const tr = track(hand(), T0);
    expect(checkPlausibility(det, tr, T0 + DT, ASPECT, cfg).ok).toBe(true);
    expect(checkPlausibility(det, tr, T0 + DT, ASPECT, { ...cfg, maxPalmSpeedFh: 1 }).ok).toBe(false);
    expect(checkPlausibility(det, tr, T0 + DT, ASPECT, { ...cfg, maxPalmSpeedFh: 1, minJumpAllowanceFh: 0.3 }).ok).toBe(true);
  });

  it('measures in fh: horizontal motion is scaled by the aspect ratio', () => {
    // dx 0.25 normalized = 0.444 fh at 16:9 (reject) but 0.25 fh at 1:1 (accept)
    const det = detection(hand(0.25, 0));
    const tr = track(hand(), T0);
    expect(checkPlausibility(det, tr, T0 + DT, ASPECT, cfg).ok).toBe(false);
    expect(checkPlausibility(det, tr, T0 + DT, 1, cfg).ok).toBe(true);
  });

  it('exactly at the limit is accepted', () => {
    const allowed = allowedJumpFh(DT, cfg);
    const lm = hand();
    const det = detection(lm.map((p) => ({ ...p, y: p.y + allowed })));
    const r = checkPlausibility(det, track(lm, T0), T0 + DT, ASPECT, { ...cfg, minJumpAllowanceFh: cfg.minJumpAllowanceFh + 1e-9 });
    expect(r).toEqual({ ok: true });
  });

  it.each([
    ['duplicate', T0],
    ['backwards', T0 - 10],
    ['NaN', NaN],
    ['string', '1033'],
  ])('rejects %s frame timestamp as BAD_TIMESTAMP before looking at distance', (_n, ts) => {
    const r = checkPlausibility(detection(hand()), track(hand(), T0), /** @type {any} */ (ts), ASPECT, cfg);
    expect(r).toMatchObject({ ok: false, reason: REJECT_REASONS.BAD_TIMESTAMP });
  });

  it('rejects a non-finite palmCenter as NON_FINITE', () => {
    const det = detection(hand());
    det.palmCenter = { x: NaN, y: 0.5, z: 0 };
    expect(checkPlausibility(det, track(hand(), T0), T0 + DT, ASPECT, cfg)).toMatchObject({ ok: false, reason: REJECT_REASONS.NON_FINITE });
  });

  it('throws on an invalid aspect (programming error, not bad data)', () => {
    expect(() => checkPlausibility(detection(hand()), track(hand(), T0), T0 + DT, 0, cfg)).toThrow(RangeError);
    expect(() => checkPlausibility(detection(hand()), track(hand(), T0), T0 + DT, NaN, cfg)).toThrow(RangeError);
  });
});

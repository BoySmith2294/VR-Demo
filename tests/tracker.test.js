import { describe, expect, it } from 'vitest';
import { createHandTracker } from '../src/core/tracking/index.js';
import { createIdSwitchCounter } from '../src/core/association/index.js';
import { checkHandOutput, computePalmCenter, HAND_STATES } from '../src/core/contract/index.js';
import { createLandmarkFilter } from '../src/core/filter/index.js';
import { checkPlausibility } from '../src/core/validation/index.js';
import {
  acceptAll,
  createFakeFilterFactory,
  DEFAULT_CONFIG,
  FRAME_MS,
  makeDetection,
  makeTick,
  resolveConfig,
  rng,
  shuffled,
} from './helpers/synthetic-hands.js';

const { TRACKED, LOW_CONFIDENCE, TEMPORARILY_LOST, LOST } = HAND_STATES;

function fakeTracker(cfg = DEFAULT_CONFIG, checkFn = acceptAll) {
  const fake = createFakeFilterFactory();
  const tracker = createHandTracker(cfg, { createLandmarkFilter: fake.factory, checkPlausibility: checkFn });
  return { tracker, stats: fake.stats };
}

function realTracker(cfg = DEFAULT_CONFIG) {
  return createHandTracker(cfg, { createLandmarkFilter, checkPlausibility });
}

/**
 * Runs frames through a tracker. Each frame: {ts, hands: [{gt, x, y, hand, label?, score?}]}.
 * Checks every HandOutput invariant on every frame and maps ground truth -> trackId by the
 * raw palm position (exact for any filter), never by array index.
 */
function run(tracker, frames, { shuffleSeed = null } = {}) {
  const rand = shuffleSeed === null ? null : rng(shuffleSeed);
  const counter = createIdSwitchCounter();
  const out = [];
  const events = [];
  frames.forEach((f, i) => {
    let dets = f.hands.map((h, k) => ({ ...makeDetection({ ...h, sourceIndex: k }), gt: h.gt }));
    if (rand) dets = shuffled(dets, rand);
    const r = tracker.update(dets, makeTick(i, f.ts, f.w, f.h));
    for (const slot of ['Left', 'Right']) {
      const h = slot === 'Left' ? r.left : r.right;
      expect(checkHandOutput(h, slot), `frame ${i} ${slot}`).toEqual([]);
      expect(Object.isFrozen(h)).toBe(true);
    }
    const gtMap = {};
    for (const h of [r.left, r.right]) {
      if (!h.isObserved) continue;
      const pc = computePalmCenter(h.rawLandmarks);
      const match = dets.find((d) => Math.abs(d.palmCenter.x - pc.x) < 1e-9 && Math.abs(d.palmCenter.y - pc.y) < 1e-9);
      if (match) gtMap[match.gt] = h.trackId;
    }
    counter.add(gtMap);
    out.push({ ...r, gtMap });
    events.push(...r.events);
  });
  const count = (type) => events.filter((e) => e.type === type).length;
  return { out, events, idSwitches: counter.switches, created: count('CREATED'), relabels: count('RELABELED'), count };
}

/** One hand visible, then hidden for gapMs (last seen -> seen again), then visible. */
function occlusionFrames(gapMs, { before = 10, after = 10 } = {}) {
  const frames = [];
  const hand = { gt: 'A', x: 0.5, y: 0.5, hand: 'Right' };
  let ts = 1000;
  for (let i = 0; i < before; i++, ts += FRAME_MS) frames.push({ ts, hands: [hand] });
  const lastSeen = ts - FRAME_MS;
  for (ts = lastSeen + FRAME_MS; ts < lastSeen + gapMs; ts += FRAME_MS) frames.push({ ts, hands: [] });
  const back = lastSeen + gapMs;
  for (let i = 0; i < after; i++) frames.push({ ts: back + i * FRAME_MS, hands: [hand] });
  return { frames, lastSeen, back, hiddenCount: frames.length - before - after };
}

describe('tracker: construction and boundaries', () => {
  it('requires injected filter and plausibility check', () => {
    expect(() => createHandTracker(DEFAULT_CONFIG)).toThrow(TypeError);
    expect(() => createHandTracker(DEFAULT_CONFIG, { createLandmarkFilter })).toThrow(TypeError);
  });

  it('starts with both slots LOST and trackId null', () => {
    const { tracker } = fakeTracker();
    const r = tracker.update([], makeTick(0, 1000));
    expect(r.left).toMatchObject({ state: LOST, trackId: null, handedness: 'Left' });
    expect(r.right).toMatchObject({ state: LOST, trackId: null, handedness: 'Right' });
    expect(r.events).toEqual([]);
  });

  it('throws on non-increasing or non-finite timestamps (no silent reorder)', () => {
    const { tracker } = fakeTracker();
    tracker.update([], makeTick(0, 1000));
    expect(() => tracker.update([], makeTick(1, 1000))).toThrow(RangeError);
    expect(() => tracker.update([], makeTick(1, 999))).toThrow(RangeError);
    expect(() => tracker.update([], makeTick(1, NaN))).toThrow(RangeError);
  });
});

describe('tracker: observed output', () => {
  it('computes wrist, palmCenter, velocity, ageMs, lastSeenTimestamp', () => {
    const { tracker } = fakeTracker();
    const frames = Array.from({ length: 5 }, (_, i) => ({ ts: 1000 + i * FRAME_MS, hands: [{ gt: 'A', x: 0.4 + i * 0.01, y: 0.5 }] }));
    const { out } = run(tracker, frames);
    const last = out.at(-1).right;
    expect(last.state).toBe(TRACKED);
    expect(last.isObserved).toBe(true);
    expect(last.confidence).toBe(0.95);
    expect(last.ageMs).toBe(0);
    expect(last.lastSeenTimestamp).toBe(frames.at(-1).ts);
    expect(last.wrist).toEqual(last.landmarks[0]);
    expect(last.palmCenter.x).toBeCloseTo(0.44, 9);
    expect(last.velocity.x).toBeCloseTo(0.01 / (FRAME_MS / 1000), 6); // 0.3 /s
    expect(last.velocity.y).toBeCloseTo(0, 9);
    expect(out[0].right.velocity).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('calls the injected filter once per observation', () => {
    const { tracker, stats } = fakeTracker();
    run(tracker, Array.from({ length: 4 }, (_, i) => ({ ts: 1000 + i * FRAME_MS, hands: [{ gt: 'A', x: 0.5, y: 0.5 }] })));
    expect(stats).toMatchObject({ created: 1, applies: 4, resets: 0 });
  });

  it('LOW_CONFIDENCE hysteresis follows the handedness score', () => {
    const { tracker } = fakeTracker();
    const scores = [0.95, 0.65, 0.5, 0.65, 0.75];
    const { out } = run(tracker, scores.map((score, i) => ({ ts: 1000 + i * FRAME_MS, hands: [{ gt: 'A', x: 0.5, y: 0.5, score }] })));
    expect(out.map((r) => r.right.state)).toEqual([TRACKED, TRACKED, LOW_CONFIDENCE, LOW_CONFIDENCE, TRACKED]);
    expect(out[2].right.confidence).toBe(0.5);
  });
});

describe('tracker: occlusion and recovery', () => {
  it('occlusion 200 ms: held with isObserved=false, then same trackId and filter reset', () => {
    const { tracker, stats } = fakeTracker();
    const { frames, lastSeen, back, hiddenCount } = occlusionFrames(200);
    const { out, idSwitches, created } = run(tracker, frames);
    const id = out[0].right.trackId;
    const seen = out[9].right;
    const held = out.slice(10, 10 + hiddenCount).map((r) => r.right);
    expect(held.length).toBeGreaterThan(0);
    for (const h of held) {
      expect(h).toMatchObject({ state: TEMPORARILY_LOST, isObserved: false, confidence: 0, trackId: id, lastSeenTimestamp: lastSeen });
      expect(h.landmarks).toEqual(seen.landmarks); // held, not extrapolated
      expect(h.palmCenter).toEqual(seen.palmCenter);
      expect(h.ageMs).toBeGreaterThan(0);
    }
    expect(held.at(-1).ageMs).toBeCloseTo(held.length * FRAME_MS, 6);
    const again = out[10 + hiddenCount].right;
    expect(again).toMatchObject({ state: TRACKED, trackId: id, isObserved: true, ageMs: 0, lastSeenTimestamp: back });
    expect(stats.resets).toBe(1);
    expect(created).toBe(1);
    expect(idSwitches).toBe(0);
  });

  it('occlusion 1 s: LOST after 300 ms keeps the ended id, return gets a NEW id', () => {
    const { tracker } = fakeTracker();
    const { frames, lastSeen } = occlusionFrames(1000);
    const { out, events, created, idSwitches } = run(tracker, frames);
    const firstLost = out.findIndex((r) => r.right.state === LOST && r.right.trackId !== null);
    expect(frames[firstLost].ts - lastSeen).toBeGreaterThanOrEqual(300);
    expect(frames[firstLost - 1].ts - lastSeen).toBeLessThan(300);
    expect(out[firstLost].right).toMatchObject({ trackId: 1, lastSeenTimestamp: lastSeen, landmarks: [], wrist: null, palmCenter: null, velocity: null });
    expect(events.filter((e) => e.type === 'ENDED')).toHaveLength(1);
    expect(out.at(-1).right).toMatchObject({ state: TRACKED, trackId: 2 });
    expect(created).toBe(2); // trackRestarts proxy
    expect(idSwitches).toBe(1); // same physical hand, new id: by design after the timeout
  });

  it('gap exactly equal to the timeout ends the track (boundary inclusive)', () => {
    const { tracker } = fakeTracker();
    const { out } = run(tracker, occlusionFrames(300).frames);
    expect(out.at(-1).right.trackId).toBe(2);
  });

  it('recovery timeout is configurable at construction', () => {
    const cfg = resolveConfig({ tracking: { recoveryTimeoutMs: 1500 } });
    const { out, created } = run(fakeTracker(cfg).tracker, occlusionFrames(1000).frames);
    expect(out.at(-1).right.trackId).toBe(1);
    expect(created).toBe(1);
    const short = resolveConfig({ tracking: { recoveryTimeoutMs: 100 } });
    expect(run(fakeTracker(short).tracker, occlusionFrames(200).frames).out.at(-1).right.trackId).toBe(2);
  });

  it('recovery timeout changes at runtime via setConfig, without reset', () => {
    const { tracker, stats } = fakeTracker();
    const { frames } = occlusionFrames(1000);
    run(tracker, frames.slice(0, 10));
    tracker.setConfig(resolveConfig({ tracking: { recoveryTimeoutMs: 1500 }, filter: { beta: 5 } }));
    expect(stats.setParams).toBe(1);
    const rest = run(tracker, frames.slice(10)).out;
    expect(rest.at(-1).right.trackId).toBe(1);
  });
});

describe('tracker: identity is independent of MediaPipe array order', () => {
  it('two hands, array order shuffled every frame, labels noisy: no ID switch', () => {
    const frames = [];
    const rand = rng(7);
    for (let i = 0; i < 120; i++) {
      const j = 0.002 * Math.sin(i / 3);
      // Single-frame confident label swaps after a clean start. (A swap on frame 0 would
      // correctly put the new tracks in the wrong slots and RELABEL them 10 frames later.)
      const swap = i >= 5 && rand() < 0.2;
      frames.push({
        ts: 1000 + i * FRAME_MS,
        hands: [
          { gt: 'L', x: 0.3 + j, y: 0.5, hand: 'Left', label: swap ? 'Right' : 'Left', score: 0.9 },
          { gt: 'R', x: 0.7 - j, y: 0.5, hand: 'Right', label: swap ? 'Left' : 'Right', score: 0.9 },
        ],
      });
    }
    const { out, idSwitches, created, relabels } = run(fakeTracker().tracker, frames, { shuffleSeed: 42 });
    expect(idSwitches).toBe(0);
    expect(created).toBe(2);
    expect(relabels).toBe(0);
    expect(out.every((r) => r.gtMap.L === out[0].gtMap.L && r.gtMap.R === out[0].gtMap.R)).toBe(true);
    expect(out.at(-1).left.trackId).toBe(out[0].gtMap.L);
  });

  it('same input in reversed array order gives identical trackers output', () => {
    const mk = (rev) => {
      const { tracker } = fakeTracker();
      const res = [];
      for (let i = 0; i < 20; i++) {
        let dets = [makeDetection({ x: 0.3, y: 0.5, hand: 'Left' }), makeDetection({ x: 0.7, y: 0.5, hand: 'Right' })];
        if (rev && i % 2) dets = dets.reverse();
        const r = tracker.update(dets, makeTick(i, 1000 + i * FRAME_MS));
        res.push([r.left.trackId, r.left.palmCenter.x, r.right.trackId, r.right.palmCenter.x]);
      }
      return res;
    };
    expect(mk(true)).toEqual(mk(false));
  });

  it('labels inverted for the whole session (rear-camera risk): identity still stable', () => {
    const frames = Array.from({ length: 60 }, (_, i) => ({
      ts: 1000 + i * FRAME_MS,
      hands: [
        { gt: 'L', x: 0.3 + 0.001 * i, y: 0.5, hand: 'Left', label: 'Right', score: 0.95 },
        { gt: 'R', x: 0.7 - 0.001 * i, y: 0.5, hand: 'Right', label: 'Left', score: 0.95 },
      ],
    }));
    const { out, idSwitches, relabels } = run(fakeTracker().tracker, frames, { shuffleSeed: 3 });
    expect(idSwitches).toBe(0);
    expect(relabels).toBe(0);
    // Slot follows the (inverted) label consistently: fixing invertReported fixes the meaning.
    expect(out.at(-1).right.trackId).toBe(out[0].gtMap.L);
  });
});

describe('tracker: crossed hands', () => {
  /**
   * Two hands move toward each other and cross (0.6 units/s each). Near the crossing the
   * labels are noisy, the array order is shuffled, and for 3 frames only the front hand is
   * detected (MediaPipe often merges/drops overlapping hands).
   */
  function crossingFrames() {
    const rand = rng(11);
    const frames = [];
    for (let i = 0; i < 36; i++) {
      const t = i * FRAME_MS / 1000;
      const xa = 0.3 + 0.6 * t; // anatomical Right hand, moving right
      const xb = 0.7 - 0.6 * t; // anatomical Left hand, moving left
      const near = Math.abs(xa - xb) < 0.1;
      const noisy = () => (near ? { label: rand() < 0.5 ? 'Left' : 'Right', score: 0.5 + 0.15 * rand() } : {});
      const hands = [{ gt: 'A', x: xa, y: 0.5, hand: 'Right', ...noisy() }];
      if (Math.abs(xa - xb) > 0.05) hands.push({ gt: 'B', x: xb, y: 0.53, hand: 'Left', ...noisy() });
      frames.push({ ts: 1000 + i * FRAME_MS, hands });
    }
    return frames;
  }

  it('no ID switch and no relabel through the crossing (fake filter)', () => {
    const { out, idSwitches, relabels, created } = run(fakeTracker().tracker, crossingFrames(), { shuffleSeed: 5 });
    expect(idSwitches).toBe(0);
    expect(relabels).toBe(0);
    expect(created).toBe(2);
    // B was dropped for a few frames: held, not observed, same id afterwards.
    const bId = out[0].gtMap.B;
    const heldB = out.filter((r) => r.left.trackId === bId && r.left.state === TEMPORARILY_LOST);
    expect(heldB.length).toBeGreaterThan(0);
    expect(out.at(-1).gtMap.B).toBe(bId);
    // Crossing frames are flagged: at least one LOW_CONFIDENCE from ambiguity / low score.
    expect(out.some((r) => r.right.state === LOW_CONFIDENCE)).toBe(true);
  });

  it('no ID switch through the crossing with Data\'s real One Euro filter and plausibility check', () => {
    const { idSwitches, relabels, count } = run(realTracker(), crossingFrames(), { shuffleSeed: 5 });
    expect(idSwitches).toBe(0);
    expect(relabels).toBe(0);
    expect(count('REJECTED')).toBe(0);
  });
});

describe('tracker: handedness slots and relabel', () => {
  const steady = (n, label, score = 0.95, start = 0) =>
    Array.from({ length: n }, (_, i) => ({ ts: 1000 + (start + i) * FRAME_MS, hands: [{ gt: 'A', x: 0.5, y: 0.5, hand: 'Right', label, score }] }));

  it('a confident wrong label for < relabelAfterFrames does not move the track', () => {
    const { tracker } = fakeTracker();
    const { out, relabels } = run(tracker, [...steady(5, 'Right'), ...steady(9, 'Left', 0.95, 5)]);
    expect(relabels).toBe(0);
    expect(out.at(-1).right.trackId).toBe(1);
  });

  it('relabelAfterFrames consecutive confident votes move the track, trackId kept', () => {
    const { tracker } = fakeTracker();
    const { out, events } = run(tracker, [...steady(5, 'Right'), ...steady(10, 'Left', 0.95, 5)]);
    const re = events.filter((e) => e.type === 'RELABELED');
    expect(re).toEqual([expect.objectContaining({ trackId: 1, slot: 'Left' })]);
    expect(out.at(-1).left).toMatchObject({ trackId: 1, state: TRACKED });
    expect(out.at(-1).right).toMatchObject({ state: LOST, trackId: null });
  });

  it('low-score labels do not vote', () => {
    const { tracker } = fakeTracker();
    const { relabels } = run(tracker, [...steady(5, 'Right'), ...steady(30, 'Left', 0.55, 5)]);
    expect(relabels).toBe(0);
  });

  it('both tracks consistently voting for the other slot swap together', () => {
    const frames = Array.from({ length: 20 }, (_, i) => {
      const flip = i >= 5;
      return {
        ts: 1000 + i * FRAME_MS,
        hands: [
          { gt: 'L', x: 0.3, y: 0.5, hand: 'Left', label: flip ? 'Right' : 'Left' },
          { gt: 'R', x: 0.7, y: 0.5, hand: 'Right', label: flip ? 'Left' : 'Right' },
        ],
      };
    });
    const { out, relabels, idSwitches } = run(fakeTracker().tracker, frames);
    expect(relabels).toBe(2);
    expect(idSwitches).toBe(0);
    expect(out.at(-1).left.trackId).toBe(out[0].gtMap.R);
  });

  it('a second hand goes to its labelled free slot', () => {
    const frames = [
      ...steady(3, 'Right'),
      { ts: 1000 + 3 * FRAME_MS, hands: [{ gt: 'A', x: 0.5, y: 0.5 }, { gt: 'B', x: 0.2, y: 0.5, hand: 'Left' }] },
    ];
    const { out } = run(fakeTracker().tracker, frames);
    expect(out.at(-1).left).toMatchObject({ trackId: 2, state: TRACKED });
    expect(out.at(-1).right.trackId).toBe(1);
  });
});

describe('tracker: gate, plausibility and resets', () => {
  it('a hand that jumps beyond the gate replaces the unobserved track in its slot (new id)', () => {
    const frames = [
      { ts: 1000, hands: [{ gt: 'A', x: 0.2, y: 0.5 }] },
      { ts: 1000 + FRAME_MS, hands: [{ gt: 'A', x: 0.2, y: 0.5 }] },
      { ts: 1000 + 2 * FRAME_MS, hands: [{ gt: 'A', x: 0.7, y: 0.5 }] },
    ];
    const { out, events } = run(fakeTracker().tracker, frames);
    expect(out.at(-1).right).toMatchObject({ trackId: 2, state: TRACKED });
    expect(out.at(-1).left).toMatchObject({ state: LOST, trackId: null });
    expect(events.filter((e) => e.type === 'ENDED')).toEqual([expect.objectContaining({ trackId: 1, slot: 'Right' })]);
  });

  it('a matched detection that fails checkPlausibility is dropped: REJECTED, held, no new track', () => {
    let reject = false;
    const check = () => (reject ? { ok: false, reason: 'IMPLAUSIBLE_JUMP' } : { ok: true });
    const { tracker } = fakeTracker(DEFAULT_CONFIG, check);
    tracker.update([makeDetection({ x: 0.5, y: 0.5 })], makeTick(0, 1000));
    reject = true;
    const r = tracker.update([makeDetection({ x: 0.52, y: 0.5 })], makeTick(1, 1033));
    expect(r.events).toEqual([expect.objectContaining({ type: 'REJECTED', trackId: 1, reason: 'IMPLAUSIBLE_JUMP' }), expect.objectContaining({ type: 'STATE_CHANGED', to: TEMPORARILY_LOST })]);
    expect(r.right).toMatchObject({ state: TEMPORARILY_LOST, trackId: 1, isObserved: false });
    expect(r.left.state).toBe(LOST);
  });

  it('reset(): every slot LOST with reason, filters dropped, next hand gets a new id', () => {
    const { tracker } = fakeTracker();
    tracker.update([makeDetection({ x: 0.5, y: 0.5 })], makeTick(0, 1000));
    const r = tracker.reset('USER', 1010);
    expect(r.events).toEqual([expect.objectContaining({ type: 'ENDED', trackId: 1, reason: 'USER', from: TRACKED, to: LOST })]);
    expect(r.right).toMatchObject({ state: LOST, trackId: 1, lastSeenTimestamp: 1000, ageMs: 10 });
    expect(checkHandOutput(r.right, 'Right')).toEqual([]);
    expect(tracker.reset('USER', 1011).events).toEqual([]); // idempotent
    expect(tracker.update([makeDetection({ x: 0.5, y: 0.5 })], makeTick(1, 1033)).right.trackId).toBe(2);
  });

  it('frame size change resets tracks when resetOnFrameResize', () => {
    const { tracker } = fakeTracker();
    tracker.update([makeDetection({ x: 0.5, y: 0.5 })], makeTick(0, 1000));
    const r = tracker.update([makeDetection({ x: 0.5, y: 0.5 })], makeTick(1, 1033, 720, 1280));
    expect(r.events[0]).toMatchObject({ type: 'ENDED', trackId: 1, reason: 'FRAME_RESIZED' });
    expect(r.right.trackId).toBe(2);

    const keep = fakeTracker(resolveConfig({ tracking: { resetOnFrameResize: false } })).tracker;
    keep.update([makeDetection({ x: 0.5, y: 0.5 })], makeTick(0, 1000));
    expect(keep.update([makeDetection({ x: 0.5, y: 0.5 })], makeTick(1, 1033, 720, 1280)).right.trackId).toBe(1);
  });
});

describe('tracker: occlusion with Data\'s real filter and validation', () => {
  it('200 ms keeps the id, 1 s gives a new id', () => {
    expect(run(realTracker(), occlusionFrames(200).frames).out.at(-1).right.trackId).toBe(1);
    expect(run(realTracker(), occlusionFrames(1000).frames).out.at(-1).right.trackId).toBe(2);
  });
});

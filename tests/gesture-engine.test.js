// Gesture engine (CONTRACT.md §11.2–11.3, §11.6). Two kinds of tests:
//   - state machine with a STUB classifier (pose written on the landmarks), so every rule is exact;
//   - end to end with Data's REAL computeHandFeatures/classifyPose on Data's synthetic hands
//     (tests/fixtures/synthetic-hand.js), and the real tracker + filter + output for the crossing case.
// Synthetic hands are not real MediaPipe output.
import { describe, expect, it } from 'vitest';
import { createGestureEngine, DEFAULT_GESTURE_CONFIG, computeHandFeatures, classifyPose } from '../src/core/gesture/index.js';
import { computePalmCenter, DEFAULT_CONFIG } from '../src/core/contract/index.js';
import { createHandTracker } from '../src/core/tracking/index.js';
import { createLandmarkFilter } from '../src/core/filter/index.js';
import { checkPlausibility } from '../src/core/validation/index.js';
import { createOutputApi } from '../src/core/output/index.js';
import { makeHand, makeHandOutput, makeFrame, createRng } from './fixtures/synthetic-hand.js';
import { FRAME_MS, makeTick, rng, shuffled } from './helpers/synthetic-hands.js';

const CFG = DEFAULT_GESTURE_CONFIG;
const T0 = 1000;
const at = (i) => T0 + i * FRAME_MS;

// ---------- stub classifier: the pose is written on landmark 0 ----------
const stubDeps = () => {
  const calls = [];
  return {
    calls,
    deps: {
      computeHandFeatures: (lm, opts) => Object.freeze({ pose: lm[0].pose, aspect: opts.aspect }),
      classifyPose: (f, prevPose) => {
        calls.push(prevPose);
        return f.pose;
      },
    },
  };
};
const poseLm = (pose) => Array.from({ length: 21 }, (_, i) => ({ x: 0.5 + i * 0.001, y: 0.5, z: 0, pose }));
/** HandOutput for a slot. state TRACKED / LOW_CONFIDENCE / TEMPORARILY_LOST / LOST. */
const hand = (slot, pose, { id = 1, state = 'TRACKED', conf } = {}) => {
  if (state === 'LOST' && pose === null) return makeHandOutput(slot, 'LOST', null);
  const h = makeHandOutput(slot, state, poseLm(pose ?? 'none'), { trackId: id });
  if (state === 'LOST') return { ...h, trackId: id };
  return conf === undefined ? h : { ...h, confidence: conf };
};
const fr = (ts, { L, R } = {}) => makeFrame(ts, { left: L, right: R });
/** Feeds `poses` (one per frame, string or {pose, id, state}) to one slot; returns all events. */
function feed(engine, slot, seq, start = 0) {
  const out = [];
  seq.forEach((p, k) => {
    const o = typeof p === 'string' || p === null ? { pose: p } : p;
    const h = hand(slot, o.pose, o);
    out.push(...engine.update(fr(o.ts ?? at(start + k), slot === 'Left' ? { L: h } : { R: h })));
  });
  return out;
}
const brief = (evs) => evs.map((e) => `${e.hand[0]}:${e.name}:${e.phase}:${e.trackId}`);
const rep = (x, n) => Array.from({ length: n }, () => x);

function expectDeepFrozen(v, path = 'value') {
  if (v === null || typeof v !== 'object') return;
  expect(Object.isFrozen(v), `${path} frozen`).toBe(true);
  for (const [k, c] of Object.entries(v)) expectDeepFrozen(c, `${path}.${k}`);
}

describe('gesture engine: rule 1, observed hands only', () => {
  it('a held (TEMPORARILY_LOST) or LOST hand whose landmarks show a clear pinch never starts anything', () => {
    for (const state of ['TEMPORARILY_LOST', 'LOST']) {
      const { deps, calls } = stubDeps();
      const e = createGestureEngine(CFG, deps);
      const evs = feed(e, 'Right', rep({ pose: 'pinch', state }, 60));
      expect(evs).toEqual([]);
      expect(calls).toEqual([]); // not even classified
      expect(e.getMetrics().suppressedNotObserved).toBe(state === 'LOST' ? 0 : 60); // LOST carries no landmarks
      expect(e.getActive().Right).toBeNull();
    }
  });

  it('same with Data real features on a synthetic pinch held for 2 s', () => {
    const e = createGestureEngine(CFG);
    const lm = makeHand('pinch', { hand: 'Right' });
    let n = 0;
    for (let i = 0; i < 60; i++) n += e.update(makeFrame(at(i), { right: { ...makeHandOutput('Right', 'TEMPORARILY_LOST', lm, { trackId: 3 }) } })).length;
    expect(n).toBe(0);
  });

  it('an active pinch ends in the very frame the hand stops being observed', () => {
    const { deps } = stubDeps();
    const e = createGestureEngine(CFG, deps);
    const evs = feed(e, 'Right', ['pinch', 'pinch', 'pinch', 'pinch', { pose: 'pinch', state: 'TEMPORARILY_LOST' }]);
    expect(brief(evs)).toEqual(['R:pinch:start:1', 'R:pinch:end:1']);
    expect(evs[1].atMs).toBe(at(4));
    expect(e.getActive().Right).toBeNull();
    expect(e.getMetrics().endsLost).toBe(1);
  });

  it('a hand lost for one frame ends; coming back needs a new confirm run (and the cooldown)', () => {
    const { deps } = stubDeps();
    const e = createGestureEngine(CFG, deps);
    const seq = [...rep('pinch', 3), { pose: 'pinch', state: 'TEMPORARILY_LOST' }, ...rep('pinch', 12)];
    const evs = feed(e, 'Right', seq);
    expect(brief(evs)).toEqual(['R:pinch:start:1', 'R:pinch:end:1', 'R:pinch:start:1']);
    expect(evs[2].atMs).toBeGreaterThanOrEqual(evs[1].atMs + CFG.cooldownMs);
  });

});

describe('gesture engine: rule 1b, only TRACKED starts (Dev Lead ruling on Architect #4)', () => {
  const LC = (pose, extra = {}) => ({ pose, state: 'LOW_CONFIDENCE', ...extra });

  it('LOW_CONFIDENCE hand with a clear pinch for 60 frames: 0 starts, not classified, counted', () => {
    const { deps, calls } = stubDeps();
    const e = createGestureEngine(CFG, deps);
    expect(feed(e, 'Right', rep(LC('pinch'), 60))).toEqual([]);
    expect(calls).toEqual([]);
    expect(e.getActive().Right).toBeNull();
    expect(e.getMetrics()).toMatchObject({ suppressedLowConfidence: 60, starts: { pinch: 0, fist: 0, open_palm: 0, fist_hold: 0 } });
  });

  it('same with Data real features on a synthetic pinch (gap 0.1) for 60 frames: 0 events', () => {
    const e = createGestureEngine(CFG);
    const lm = makeHand('pinch', { hand: 'Right', pinchGap: 0.1 });
    let n = 0;
    for (let i = 0; i < 60; i++) n += e.update(makeFrame(at(i), { right: makeHandOutput('Right', 'LOW_CONFIDENCE', lm, { trackId: 3 }) })).length;
    expect(n).toBe(0);
    // control: the same landmarks TRACKED start a pinch after 3 frames
    const evs = [];
    for (let i = 60; i < 63; i++) evs.push(...e.update(makeFrame(at(i), { right: makeHandOutput('Right', 'TRACKED', lm, { trackId: 3 }) })));
    expect(brief(evs)).toEqual(['R:pinch:start:3']);
  });

  it('active pinch -> LOW_CONFIDENCE (landmarks even show open_palm): no end, no change, active kept', () => {
    const { deps, calls } = stubDeps();
    const e = createGestureEngine(CFG, deps);
    const evs = feed(e, 'Right', [...rep('pinch', 4), ...rep(LC('open_palm'), 30)]);
    expect(brief(evs)).toEqual(['R:pinch:start:1']);
    expect(calls).toHaveLength(4);
    expect(e.getActive().Right).toMatchObject({ name: 'pinch', trackId: 1, sinceMs: at(2) });
  });

  it('back to TRACKED with the same pose: continues, no second start; prevPose = held gesture; release ends once', () => {
    const { deps, calls } = stubDeps();
    const e = createGestureEngine(CFG, deps);
    const evs = feed(e, 'Right', [...rep('pinch', 4), ...rep(LC('pinch'), 20), ...rep('pinch', 30), 'none']);
    expect(brief(evs)).toEqual(['R:pinch:start:1', 'R:pinch:end:1']);
    expect(calls[4]).toBe('pinch'); // first TRACKED frame after the LC stretch
    expect(e.getMetrics()).toMatchObject({ endsReleased: 1, endsLost: 0, suppressedLowConfidence: 20 });
  });

  it('back to TRACKED with another pose: end then a fresh 3-frame confirm (LC frames do not count)', () => {
    const { deps } = stubDeps();
    const e = createGestureEngine(CFG, deps);
    const evs = feed(e, 'Right', [...rep('pinch', 4), ...rep(LC('fist'), 10), ...rep('fist', 3)]);
    expect(brief(evs)).toEqual(['R:pinch:start:1', 'R:pinch:end:1', 'R:fist:start:1']);
    expect(evs[1].atMs).toBe(at(14)); // end only on the first TRACKED frame
    expect(evs[2].atMs).toBe(at(16));
  });

  it('LOW_CONFIDENCE cuts a confirm run: 2 TRACKED + 1 LC + 2 TRACKED = 0 starts', () => {
    const { deps } = stubDeps();
    const e = createGestureEngine(CFG, deps);
    expect(feed(e, 'Right', ['pinch', 'pinch', LC('pinch'), 'pinch', 'pinch'])).toEqual([]);
    expect(brief(feed(e, 'Right', ['pinch'], 5))).toEqual(['R:pinch:start:1']);
  });

  it('fist_hold does not start during LOW_CONFIDENCE; it starts on the first TRACKED frame after', () => {
    const { deps } = stubDeps();
    const e = createGestureEngine(CFG, deps);
    const evs = feed(e, 'Right', [...rep('fist', 3), ...rep(LC('fist'), 20), 'fist']);
    expect(brief(evs)).toEqual(['R:fist:start:1', 'R:fist_hold:start:1']);
    expect(evs[1].atMs).toBe(at(23));
  });

  it('LOW_CONFIDENCE does not override the other rules: trackId change ends, held/LOST end', () => {
    const { deps } = stubDeps();
    const e = createGestureEngine(CFG, deps);
    const a = feed(e, 'Right', [...rep('pinch', 3), LC('pinch', { id: 2 })]);
    expect(brief(a)).toEqual(['R:pinch:start:1', 'R:pinch:end:1']);
    const e2 = createGestureEngine(CFG, stubDeps().deps);
    const b = feed(e2, 'Right', [...rep('pinch', 3), LC('pinch'), { pose: 'pinch', state: 'TEMPORARILY_LOST' }]);
    expect(brief(b)).toEqual(['R:pinch:start:1', 'R:pinch:end:1']);
    expect(e2.getMetrics().endsLost).toBe(1);
  });
});

describe('gesture engine: rule 2, confirm frames, latch, cooldown', () => {
  it('needs confirmFrames (3) frames in a row; 2 frames then a different pose = 0 starts', () => {
    const { deps } = stubDeps();
    const e = createGestureEngine(CFG, deps);
    expect(feed(e, 'Right', ['pinch', 'pinch', 'none', 'pinch', 'pinch', 'open_palm', 'pinch', 'pinch'])).toEqual([]);
    const evs = feed(e, 'Right', ['pinch'], 8);
    expect(brief(evs)).toEqual(['R:pinch:start:1']);
    expect(evs[0].atMs).toBe(at(8));
  });

  it('alternating pinch / not pinch every frame for 10 s = 0 starts', () => {
    const { deps } = stubDeps();
    const e = createGestureEngine(CFG, deps);
    expect(feed(e, 'Right', Array.from({ length: 300 }, (_, i) => (i % 2 ? 'none' : 'pinch')))).toEqual([]);
  });

  it('latch: pinch held 5 s = exactly 1 start and no end while held', () => {
    const { deps } = stubDeps();
    const e = createGestureEngine(CFG, deps);
    const evs = feed(e, 'Right', rep('pinch', 150));
    expect(brief(evs)).toEqual(['R:pinch:start:1']);
    expect(e.getActive().Right).toMatchObject({ name: 'pinch', trackId: 1, sinceMs: at(2), fistHold: false });
  });

  it('release: end on the first frame whose pose differs', () => {
    const { deps } = stubDeps();
    const e = createGestureEngine(CFG, deps);
    const evs = feed(e, 'Right', [...rep('pinch', 5), 'none']);
    expect(brief(evs)).toEqual(['R:pinch:start:1', 'R:pinch:end:1']);
    expect(evs[1].atMs).toBe(at(5));
    expect(e.getMetrics().endsReleased).toBe(1);
  });

  it('cooldown 250 ms per (hand, name): re-pinch right after release waits, then starts once if still held', () => {
    const { deps } = stubDeps();
    const e = createGestureEngine(CFG, deps);
    // start at frame 2, end at frame 4, then pinch again from frame 5 (confirmed at 7 = 100 ms after end)
    const evs = feed(e, 'Right', [...rep('pinch', 4), 'none', ...rep('pinch', 20)]);
    expect(brief(evs)).toEqual(['R:pinch:start:1', 'R:pinch:end:1', 'R:pinch:start:1']);
    const end = evs[1].atMs;
    expect(evs[2].atMs).toBeGreaterThanOrEqual(end + CFG.cooldownMs);
    expect(evs[2].atMs - FRAME_MS).toBeLessThan(end + CFG.cooldownMs); // first frame after the cooldown
    expect(e.getMetrics().cooldownBlocked).toBe(1);
    expect(e.getMetrics().suppressedByCooldown).toBe(1);
  });

  it('cooldown: a re-pinch released before the cooldown ends never starts', () => {
    const { deps } = stubDeps();
    const e = createGestureEngine(CFG, deps);
    const evs = feed(e, 'Right', [...rep('pinch', 4), 'none', ...rep('pinch', 4), ...rep('none', 10)]);
    expect(brief(evs)).toEqual(['R:pinch:start:1', 'R:pinch:end:1']);
  });

  it('cooldown is per name and per hand: other gestures and the other hand are not blocked', () => {
    const { deps } = stubDeps();
    const e = createGestureEngine(CFG, deps);
    const a = feed(e, 'Right', [...rep('pinch', 4), ...rep('fist', 3)]);
    expect(brief(a)).toEqual(['R:pinch:start:1', 'R:pinch:end:1', 'R:fist:start:1']);
    const b = feed(e, 'Left', rep('pinch', 3), 7);
    expect(brief(b)).toEqual(['R:fist:end:1', 'L:pinch:start:1']); // right hand LOST in those frames
  });

  it('prevPose given to classifyPose is the previous observed pose of the same track, none after a cut', () => {
    const { deps, calls } = stubDeps();
    const e = createGestureEngine(CFG, deps);
    feed(e, 'Right', ['pinch', 'fist', { pose: 'pinch', state: 'TEMPORARILY_LOST' }, 'open_palm', { pose: 'pinch', id: 2 }]);
    expect(calls).toEqual(['none', 'pinch', 'none', 'none']);
  });
});

describe('gesture engine: rule 3, bound to trackId', () => {
  it('trackId changes in the slot mid-pinch: end with the OLD id in that frame, new id must confirm again', () => {
    const { deps } = stubDeps();
    const e = createGestureEngine(CFG, deps);
    const evs = feed(e, 'Right', [...rep('pinch', 4), ...rep({ pose: 'pinch', id: 2 }, 10)]);
    expect(brief(evs)).toEqual(['R:pinch:start:1', 'R:pinch:end:1', 'R:pinch:start:2']);
    expect(evs[1].atMs).toBe(at(4));
    expect(evs[2].atMs).toBeGreaterThanOrEqual(at(4) + CFG.cooldownMs); // cooldown is per slot, kept across ids
    expect(e.getMetrics().endsLost).toBe(1);
  });

  it('new id doing another pose: old ends and new starts after only 3 frames of its own', () => {
    const { deps } = stubDeps();
    const e = createGestureEngine(CFG, deps);
    const evs = feed(e, 'Left', [...rep('pinch', 4), ...rep({ pose: 'fist', id: 9 }, 3)]);
    expect(brief(evs)).toEqual(['L:pinch:start:1', 'L:pinch:end:1', 'L:fist:start:9']);
    expect(evs[2].atMs).toBe(at(6));
  });

  it('frames of the old id do not count toward the new id run', () => {
    const { deps } = stubDeps();
    const e = createGestureEngine(CFG, deps);
    expect(feed(e, 'Left', ['fist', 'fist', { pose: 'fist', id: 2 }, { pose: 'fist', id: 2 }])).toEqual([]);
  });
});

describe('gesture engine: rule 4, fist_hold', () => {
  it('fist held >= fistHoldMs: one fist_hold start (fist stays active); release ends fist_hold then fist', () => {
    const { deps } = stubDeps();
    const e = createGestureEngine(CFG, deps);
    const evs = feed(e, 'Right', [...rep('fist', 60), 'open_palm']);
    expect(brief(evs)).toEqual(['R:fist:start:1', 'R:fist_hold:start:1', 'R:fist_hold:end:1', 'R:fist:end:1']);
    const [fs, hs] = evs;
    expect(hs.atMs - fs.atMs).toBeGreaterThanOrEqual(CFG.fistHoldMs);
    expect(hs.atMs - FRAME_MS - fs.atMs).toBeLessThan(CFG.fistHoldMs);
    expect(e.getMetrics().starts).toEqual({ pinch: 0, fist: 1, open_palm: 0, fist_hold: 1 });
  });

  it('getActive shows fistHold, and fist shorter than fistHoldMs gives no fist_hold', () => {
    const { deps } = stubDeps();
    const e = createGestureEngine(CFG, deps);
    feed(e, 'Right', rep('fist', 20));
    expect(e.getActive().Right).toMatchObject({ name: 'fist', fistHold: true });
    const e2 = createGestureEngine(CFG, stubDeps().deps);
    const evs = feed(e2, 'Right', [...rep('fist', 15), 'none']);
    expect(brief(evs)).toEqual(['R:fist:start:1', 'R:fist:end:1']);
  });

  it('fist_hold also ends when the hand is lost', () => {
    const { deps } = stubDeps();
    const e = createGestureEngine(CFG, deps);
    const evs = feed(e, 'Right', [...rep('fist', 20), { pose: 'fist', state: 'LOST' }]);
    expect(brief(evs).slice(-2)).toEqual(['R:fist_hold:end:1', 'R:fist:end:1']);
  });
});

describe('gesture engine: rule 5, pose change order', () => {
  it('pinch → open_palm: end pinch before start open_palm; new pose confirms from the release frame', () => {
    const { deps } = stubDeps();
    const e = createGestureEngine(CFG, deps);
    const evs = feed(e, 'Right', [...rep('pinch', 5), ...rep('open_palm', 3)]);
    expect(brief(evs)).toEqual(['R:pinch:start:1', 'R:pinch:end:1', 'R:open_palm:start:1']);
    expect(evs[1].atMs).toBe(at(5));
    expect(evs[2].atMs).toBe(at(7));
  });

  it('one frame with both hands: Left before Right, per hand ends before starts', () => {
    const { deps } = stubDeps();
    // confirmFrames = 1 so the ends and the new starts of both hands land in one frame
    const e1 = createGestureEngine({ ...CFG, confirmFrames: 1 }, deps);
    for (let i = 0; i < 20; i++) e1.update(fr(at(i), { L: hand('Left', 'fist'), R: hand('Right', 'pinch', { id: 2 }) }));
    const evs = e1.update(fr(at(20), { L: hand('Left', 'open_palm'), R: hand('Right', 'open_palm', { id: 2 }) }));
    expect(brief(evs)).toEqual(['L:fist_hold:end:1', 'L:fist:end:1', 'L:open_palm:start:1', 'R:pinch:end:2', 'R:open_palm:start:2']);
  });
});

describe('gesture engine: rule 6, time and immutability', () => {
  it('timestamp going back throws RangeError and leaves the engine unchanged', () => {
    const run = (withBad) => {
      const e = createGestureEngine(CFG, stubDeps().deps);
      const out = [];
      for (let i = 0; i < 10; i++) {
        if (withBad && i === 5) expect(() => e.update(fr(at(2), { R: hand('Right', 'none') }))).toThrow(RangeError);
        out.push(...e.update(fr(at(i), { R: hand('Right', i < 4 ? 'pinch' : 'fist') })));
      }
      return { out, m: e.getMetrics(), a: e.getActive() };
    };
    const good = run(false);
    const bad = run(true);
    expect(bad.out).toEqual(good.out);
    expect(bad.m).toEqual(good.m);
    expect(bad.a).toEqual(good.a);
  });

  it('equal timestamp (republished reset frame, both hands LOST) does not throw and ends everything', () => {
    const { deps } = stubDeps();
    const e = createGestureEngine(CFG, deps);
    for (let i = 0; i < 20; i++) e.update(fr(at(i), { L: hand('Left', 'pinch'), R: hand('Right', 'fist', { id: 2 }) }));
    const evs = e.update(fr(at(19), { L: hand('Left', null, { state: 'LOST' }), R: hand('Right', null, { state: 'LOST' }) }));
    expect(brief(evs)).toEqual(['L:pinch:end:1', 'R:fist_hold:end:2', 'R:fist:end:2']);
    expect(e.getActive()).toEqual({ Left: null, Right: null });
  });

  it('bad frames throw instead of being ignored', () => {
    const e = createGestureEngine(CFG, stubDeps().deps);
    expect(() => e.update(null)).toThrow(TypeError);
    expect(() => e.update({ ...fr(at(0)), timestampMs: NaN })).toThrow(TypeError);
    expect(() => e.update({ ...fr(at(0)), frameHeight: 0 })).toThrow(RangeError);
    expect(() => e.update({ ...fr(at(0)), left: fr(at(0)).right })).toThrow(TypeError);
    const bad = createGestureEngine(CFG, { computeHandFeatures: () => ({}), classifyPose: () => 'wave' });
    expect(() => bad.update(fr(at(0), { R: hand('Right', 'none') }))).toThrow(TypeError);
  });

  it('events, the returned array, getActive and getMetrics are deep-frozen', () => {
    const e = createGestureEngine(CFG, stubDeps().deps);
    const all = [];
    for (let i = 0; i < 25; i++) {
      const r = e.update(fr(at(i), { R: hand('Right', i < 20 ? 'fist' : 'none') }));
      expectDeepFrozen(r, `update ${i}`);
      all.push(...r);
      expectDeepFrozen(e.getActive(), 'active');
      expectDeepFrozen(e.getMetrics(), 'metrics');
    }
    expect(all).toHaveLength(4);
    for (const ev of all) {
      expect(Object.keys(ev).sort()).toEqual(['atMs', 'confidence', 'hand', 'name', 'phase', 'source', 'trackId', 'v']);
      expect(ev).toMatchObject({ v: 1, source: 'observed' });
    }
  });

  it('input frames are not mutated (published frames are frozen)', () => {
    const e = createGestureEngine(CFG);
    const f = makeFrame(at(0), { right: makeHandOutput('Right', 'TRACKED', makeHand('pinch')) });
    const copy = structuredClone(f);
    expectDeepFrozen(deepFreeze(f), 'frame');
    for (let i = 0; i < 5; i++) e.update({ ...f, timestampMs: at(i) });
    expect(structuredClone(f)).toEqual(copy);
  });

  it('confidence of start = min hand confidence over the confirm frames; end copies it', () => {
    const e = createGestureEngine(CFG, stubDeps().deps);
    const evs = feed(e, 'Right', [{ pose: 'pinch', conf: 0.9 }, { pose: 'pinch', conf: 0.6 }, { pose: 'pinch', conf: 0.8 }, 'none']);
    expect(evs.map((x) => x.confidence)).toEqual([0.6, 0.6]);
  });

  it('reset() clears active, cooldown, metrics and the timestamp floor, and emits nothing', () => {
    const e = createGestureEngine(CFG, stubDeps().deps);
    feed(e, 'Right', [...rep('pinch', 4), 'none']);
    e.reset();
    expect(e.getMetrics()).toMatchObject({ frames: 0, eventsEmitted: 0, lastConfirmDelayMs: null });
    expect(brief(feed(e, 'Right', rep('pinch', 3), 0))).toEqual(['R:pinch:start:1']); // earlier ts ok, no cooldown
  });

  it('replaying the same frames gives identical events (no clock)', () => {
    const frames = randomFrames(400, 3);
    const a = createGestureEngine(CFG, stubDeps().deps);
    const b = createGestureEngine(CFG, stubDeps().deps);
    expect(frames.map((f) => b.update(f))).toEqual(frames.map((f) => a.update(f)));
  });

  it('setCalibration: tighter pinch threshold from the next update; active pinch is kept; null restores', () => {
    const e = createGestureEngine(CFG);
    const lm = makeHand('pinch', { pinchGap: 0.1 });
    const ratio = computeHandFeatures(lm, { aspect: 16 / 9 }).pinchRatio; // ~0.173 (synthetic)
    expect(ratio).toBeLessThan(CFG.pinchEnter);
    const upd = (i, id) => e.update(makeFrame(at(i), { right: makeHandOutput('Right', 'TRACKED', lm, { trackId: id }) }));
    for (let i = 0; i < 3; i++) upd(i, 4);
    expect(e.getActive().Right?.name).toBe('pinch');
    e.setCalibration({ openPinchRatio: 0.3 }); // Data deriveConfig: enter 0.12, exit 0.18
    upd(3, 4);
    expect(e.getActive().Right?.name).toBe('pinch'); // active kept (ratio < new exit, hysteresis)
    const evs = [];
    for (let i = 4; i < 30; i++) evs.push(...upd(i, 5)); // new track: needs < 0.12 to enter now
    expect(brief(evs)).toEqual(['R:pinch:end:4']);
    expect(() => e.setCalibration({ openPinchRatio: -1 })).toThrow(RangeError);
    e.setCalibration(null); // back to enter 0.22
    for (let i = 30; i < 33; i++) evs.push(...upd(i, 5));
    expect(brief(evs).at(-1)).toBe('R:pinch:start:5');
  });
});

describe('gesture engine: property test, 1000 random frames x 20 seeds', () => {
  it('every start has exactly one later end; no start from unobserved; order and cooldown hold', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const frames = randomFrames(1000, seed);
      frames.push(fr(frames.at(-1).timestampMs + FRAME_MS)); // both LOST: flush
      const e = createGestureEngine(CFG, stubDeps().deps);
      const open = new Map();
      const lastEnd = new Map();
      const history = { Left: [], Right: [] };
      for (const f of frames) {
        const evs = e.update(f);
        // order: Left before Right; per slot ends before starts; fist_hold:end before fist:end
        const rank = (x) => (x.hand === 'Left' ? 0 : 2) + (x.phase === 'start' ? 1 : 0);
        for (let k = 1; k < evs.length; k++) expect(rank(evs[k]), `seed ${seed}`).toBeGreaterThanOrEqual(rank(evs[k - 1]));
        for (const slot of ['Left', 'Right']) {
          const h = slot === 'Left' ? f.left : f.right;
          // LOW_CONFIDENCE frames are 'lc' so a start needs 3 TRACKED frames in a row
          history[slot].push(!h.isObserved ? 'x' : h.state === 'TRACKED' ? `${h.trackId}:${h.landmarks[0].pose}` : 'lc');
          const fe = evs.filter((x) => x.hand === slot && x.phase === 'end').map((x) => x.name);
          if (fe.includes('fist_hold')) expect(fe.indexOf('fist_hold')).toBeLessThan(fe.indexOf('fist'));
          // on a LOW_CONFIDENCE frame nothing starts and an end only comes from a trackId change
          if (h.isObserved && h.state === 'LOW_CONFIDENCE') {
            for (const x of evs.filter((y) => y.hand === slot)) {
              expect(x.phase, `seed ${seed} LC start`).toBe('end');
              expect(x.trackId, `seed ${seed} LC end same id`).not.toBe(h.trackId);
            }
          }
        }
        for (const ev of evs) {
          const key = `${ev.name}|${ev.hand}|${ev.trackId}`;
          expect(ev.atMs).toBe(f.timestampMs);
          if (ev.phase === 'start') {
            expect(open.has(key), `double start ${key} seed ${seed}`).toBe(false);
            open.set(key, ev);
            if (ev.name !== 'fist_hold') {
              const h = ev.hand === 'Left' ? f.left : f.right;
              expect(h.isObserved).toBe(true);
              expect(h.state).toBe('TRACKED');
              expect(history[ev.hand].slice(-3)).toEqual(rep(`${ev.trackId}:${ev.name}`, 3));
              const le = lastEnd.get(`${ev.name}|${ev.hand}`);
              if (le !== undefined) expect(ev.atMs).toBeGreaterThanOrEqual(le + CFG.cooldownMs);
            } else {
              expect(open.has(`fist|${ev.hand}|${ev.trackId}`)).toBe(true);
            }
          } else {
            expect(open.has(key), `end without start ${key} seed ${seed}`).toBe(true);
            open.delete(key);
            lastEnd.set(`${ev.name}|${ev.hand}`, ev.atMs);
          }
        }
      }
      expect([...open.keys()], `seed ${seed} unmatched`).toEqual([]);
    }
  });
});

describe('gesture engine with Data real features: confirm delay at 30 fps', () => {
  it('pinch / fist / open_palm from a neutral hand: confirm delay <= 150 ms (synthetic hands, noise 0.01)', () => {
    const delays = [];
    for (const [pose, expected] of [['pinch', 'pinch'], ['fist', 'fist'], ['open', 'open_palm']]) {
      for (let seed = 1; seed <= 20; seed++) {
        const r = createRng(seed);
        const e = createGestureEngine(CFG);
        const opts = { hand: 'Right', rollDeg: r.range(-30, 30), size: r.range(0.08, 0.2), noise: 0.01, rng: r };
        let firstPoseMs = null;
        let start = null;
        for (let i = 0; i < 30 && !start; i++) {
          const p = i < 10 ? 'point' : pose;
          const lm = makeHand(p, { ...opts, seed: seed * 100 + i });
          if (i === 10) firstPoseMs = at(i);
          const evs = e.update(makeFrame(at(i), { right: makeHandOutput('Right', 'TRACKED', lm, { trackId: 1 }) }));
          start = evs.find((x) => x.phase === 'start') ?? null;
          if (i < 10) expect(evs).toEqual([]);
        }
        expect(start?.name, `${pose} seed ${seed}`).toBe(expected);
        const d = start.atMs - firstPoseMs;
        expect(e.getMetrics().lastConfirmDelayMs).toBeCloseTo(d, 6);
        delays.push(d);
      }
    }
    const max = Math.max(...delays);
    expect(max).toBeLessThanOrEqual(150);
    expect(Math.min(...delays)).toBeCloseTo((CFG.confirmFrames - 1) * FRAME_MS, 6); // 66.7 ms
  });
});

describe('gesture engine: rule 7, crossing hands (real tracker + filter + output + features)', () => {
  // A = Right hand pinching, moves right; B = Left hand open, moves left; they cross, labels are noisy
  // while close, and B is hidden behind A for `hideMs` (same scenario as tracker-crossing-occlusion).
  function detection(pose, handName, x, y, label, score, seedN) {
    const lm = makeHand(pose, { hand: handName, size: 0.12, noise: 0.005, rng: createRng(seedN) });
    const pc = computePalmCenter(lm);
    const landmarks = lm.map((p) => ({ x: p.x - pc.x + x, y: p.y - pc.y + y, z: p.z }));
    return { landmarks, worldLandmarks: null, handedness: label, handednessScore: score, wrist: landmarks[0], palmCenter: computePalmCenter(landmarks) };
  }

  function run(hideMs, seed) {
    const tracker = createHandTracker(DEFAULT_CONFIG, { createLandmarkFilter, checkPlausibility });
    const output = createOutputApi();
    const engine = createGestureEngine(CFG);
    const events = [];
    const ids = { A: new Set(), B: new Set() };
    output.subscribe((f) => events.push(...engine.update(f)));
    const rand = rng(seed);
    const order = rng(seed + 1000);
    let hideFrom = null;
    for (let i = 0; i < 45; i++) {
      const ts = at(i);
      const t = (i * FRAME_MS) / 1000;
      const xa = 0.3 + 0.6 * t;
      const xb = 0.7 - 0.6 * t;
      const near = Math.abs(xa - xb) < 0.15;
      const lab = (h) => (near ? [rand() < 0.5 ? 'Left' : 'Right', 0.5 + 0.15 * rand()] : [h, 0.95]);
      if (hideFrom === null && Math.abs(xa - xb) < 0.06) hideFrom = ts;
      const dets = [{ gt: 'A', ...detection('pinch', 'Right', xa, 0.5, ...lab('Right'), seed * 1000 + i) }];
      if (!(hideFrom !== null && ts < hideFrom + hideMs)) dets.push({ gt: 'B', ...detection('open', 'Left', xb, 0.53, ...lab('Left'), seed * 2000 + i) });
      const r = tracker.update(shuffled(dets, order), makeTick(i, ts));
      for (const h of [r.left, r.right]) {
        if (!h.isObserved) continue;
        const pc = computePalmCenter(h.rawLandmarks);
        const d = dets.find((x) => Math.abs(x.palmCenter.x - pc.x) < 1e-9 && Math.abs(x.palmCenter.y - pc.y) < 1e-9);
        ids[d.gt].add(h.trackId);
      }
      output.publish({ frameId: i, timestampMs: ts, frameWidth: 1280, frameHeight: 720, left: r.left, right: r.right, metrics: {} });
    }
    const last = output.getLatest();
    const after = tracker.reset('USER', last.timestampMs); // main republishes the latest frame with LOST hands
    output.publish({ ...last, left: after.left, right: after.right });
    return { events, ids };
  }

  for (const hideMs of [0, 200, 400, 1000]) {
    it(`B hidden ${hideMs} ms: pinch only from A on Right, open_palm only from B on Left, all starts ended`, () => {
      const bad = [];
      for (let seed = 1; seed <= 30; seed++) {
        const { events, ids } = run(hideMs, seed);
        const pinchStarts = events.filter((x) => x.name === 'pinch' && x.phase === 'start');
        const openStarts = events.filter((x) => x.name === 'open_palm' && x.phase === 'start');
        const wrong = events.filter((x) => (x.name === 'pinch' && (x.hand !== 'Right' || !ids.A.has(x.trackId))) || (x.name === 'open_palm' && (x.hand !== 'Left' || !ids.B.has(x.trackId))) || x.name === 'fist' || x.name === 'fist_hold');
        const starts = events.filter((x) => x.phase === 'start').length;
        const ends = events.filter((x) => x.phase === 'end').length;
        if (wrong.length || pinchStarts.length !== 1 || ids.A.size !== 1 || starts !== ends || openStarts.length < 1) {
          bad.push({ seed, wrong: wrong.map((x) => `${x.hand}:${x.name}:${x.phase}:${x.trackId}`), pinchStarts: pinchStarts.length, aIds: [...ids.A], starts, ends });
        }
      }
      expect(bad).toEqual([]);
    });
  }
});

// ---------- helpers ----------
function deepFreeze(v) {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    for (const c of Object.values(v)) deepFreeze(c);
    Object.freeze(v);
  }
  return v;
}

/** Random frames for the stub engine: poses held for random runs, hands appear/vanish, ids change, equal ts. */
function randomFrames(n, seed) {
  const r = rng(seed);
  const poses = ['pinch', 'fist', 'open_palm', 'none'];
  const slot = () => ({ pose: 'none', left: 0, id: 1, state: 'TRACKED' });
  const st = { Left: slot(), Right: slot() };
  let ts = T0;
  const out = [];
  for (let i = 0; i < n; i++) {
    if (r() > 0.05) ts += FRAME_MS * (r() < 0.1 ? 3 : 1); // 5% equal timestamps, some dropped frames
    const hands = {};
    for (const s of ['Left', 'Right']) {
      const x = st[s];
      if (x.left <= 0) {
        x.pose = poses[Math.floor(r() * poses.length)];
        x.left = 1 + Math.floor(r() * (r() < 0.3 ? 30 : 6));
        const u = r();
        x.state = u < 0.08 ? 'TEMPORARILY_LOST' : u < 0.12 ? 'LOST' : u < 0.2 ? 'LOW_CONFIDENCE' : 'TRACKED';
        if (r() < 0.05) x.id++;
      }
      x.left--;
      hands[s] = hand(s, x.pose, { id: x.id, state: x.state });
    }
    out.push(deepFreeze(fr(ts, { L: hands.Left, R: hands.Right })));
  }
  return out;
}

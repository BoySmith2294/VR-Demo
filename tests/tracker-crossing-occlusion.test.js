// QA gap (ขั้น 4): hands cross and the back hand stays hidden behind the front one.
// Expected by design (CONTRACT §6, docs/ASSOCIATION.md limitation 1/3):
//   - the front hand keeps its trackId the whole time (no switch, no relabel);
//   - the hidden hand is held (TEMPORARILY_LOST, isObserved=false) and keeps its id below the
//     recovery timeout; at gap >= recoveryTimeoutMs it ends (LOST, ENDED) and returns with a NEW id;
//   - the held hand never steals the front hand's detection.
import { describe, expect, it } from 'vitest';
import { createHandTracker } from '../src/core/tracking/index.js';
import { createIdSwitchCounter } from '../src/core/association/index.js';
import { checkHandOutput, computePalmCenter, HAND_STATES } from '../src/core/contract/index.js';
import { createLandmarkFilter } from '../src/core/filter/index.js';
import { checkPlausibility } from '../src/core/validation/index.js';
import { acceptAll, createFakeFilterFactory, DEFAULT_CONFIG, FRAME_MS, makeDetection, makeTick, rng, shuffled } from './helpers/synthetic-hands.js';

const { TEMPORARILY_LOST, LOST } = HAND_STATES;
const T0 = 1000;
const FRAMES = 45; // 1.5 s

const fakeDeps = () => ({ createLandmarkFilter: createFakeFilterFactory().factory, checkPlausibility: acceptAll });
const realDeps = () => ({ createLandmarkFilter, checkPlausibility });

/**
 * A = anatomical Right hand moving right (front), B = anatomical Left hand moving left (back),
 * 0.6 units/s each, crossing at t ≈ 0.33 s. B is not detected from the moment the palms are
 * closer than 0.06 until `hideMs` later. Labels are random with low score while the hands are
 * close, correct (0.95) otherwise. Array order is shuffled every frame.
 */
function scenario(hideMs, seed) {
  const rand = rng(seed);
  const order = rng(seed + 1000);
  let hideFrom = null;
  const frames = [];
  for (let i = 0; i < FRAMES; i++) {
    const ts = T0 + i * FRAME_MS;
    const t = i * FRAME_MS / 1000;
    const xa = 0.3 + 0.6 * t;
    const xb = 0.7 - 0.6 * t;
    const near = Math.abs(xa - xb) < 0.15;
    const label = (hand) => (near ? { label: rand() < 0.5 ? 'Left' : 'Right', score: 0.5 + 0.15 * rand() } : { label: hand, score: 0.95 });
    if (hideFrom === null && Math.abs(xa - xb) < 0.06) hideFrom = ts;
    const bHidden = hideFrom !== null && ts < hideFrom + hideMs;
    const hands = [{ gt: 'A', ...makeDetection({ x: xa, y: 0.5, hand: 'Right', ...label('Right') }) }];
    if (!bHidden) hands.push({ gt: 'B', ...makeDetection({ x: xb, y: 0.53, hand: 'Left', ...label('Left') }) });
    frames.push({ ts, dets: shuffled(hands, order) });
  }
  return frames;
}

function run(deps, frames) {
  const tracker = createHandTracker(DEFAULT_CONFIG, deps);
  const switches = { A: createIdSwitchCounter(), B: createIdSwitchCounter() };
  const rows = [];
  const events = [];
  frames.forEach(({ ts, dets }, i) => {
    const r = tracker.update(dets, makeTick(i, ts));
    expect(checkHandOutput(r.left, 'Left'), `frame ${i} left`).toEqual([]);
    expect(checkHandOutput(r.right, 'Right'), `frame ${i} right`).toEqual([]);
    const ids = {};
    for (const h of [r.left, r.right]) {
      if (!h.isObserved) continue;
      const pc = computePalmCenter(h.rawLandmarks);
      const d = dets.find((x) => Math.abs(x.palmCenter.x - pc.x) < 1e-9 && Math.abs(x.palmCenter.y - pc.y) < 1e-9);
      ids[d.gt] = h.trackId;
    }
    switches.A.add({ A: ids.A ?? null });
    switches.B.add({ B: ids.B ?? null });
    rows.push({ ts, r, ids, bVisible: dets.some((d) => d.gt === 'B') });
    events.push(...r.events);
  });
  const count = (type) => events.filter((e) => e.type === type).length;
  return { rows, events, count, aSwitches: switches.A.switches, bSwitches: switches.B.switches };
}

/** Real gap of B: last frame seen before hiding -> first frame seen again. */
function bGap(rows) {
  const firstHidden = rows.findIndex((x) => !x.bVisible);
  const back = rows.findIndex((x, i) => i > firstHidden && x.bVisible);
  return { firstHidden, back, gapMs: rows[back].ts - rows[firstHidden - 1].ts, lastSeen: rows[firstHidden - 1].ts };
}

describe('tracker: hands cross and the back hand is hidden longer than the recovery timeout', () => {
  for (const [name, deps] of [['fake filter', fakeDeps], ["Data's One Euro filter + plausibility", realDeps]]) {
    for (const hideMs of [400, 1000]) {
      it(`${hideMs} ms behind the front hand (${name}): front id kept, back hand LOST then a new id`, () => {
        const { rows, count, aSwitches, bSwitches } = run(deps(), scenario(hideMs, 5));
        const { firstHidden, back, gapMs, lastSeen } = bGap(rows);
        expect(gapMs).toBeGreaterThanOrEqual(DEFAULT_CONFIG.tracking.recoveryTimeoutMs);

        // Front hand A: seen every frame, one id, never stolen by the held track.
        const aId = rows[0].ids.A;
        expect(rows.every((x) => x.ids.A === aId)).toBe(true);
        expect(aSwitches).toBe(0);

        // Back hand B: held with its old id, then LOST at gap >= timeout, then a new id.
        const bOld = rows[0].ids.B;
        const hidden = rows.slice(firstHidden, back).map((x) => x.r.left);
        const timeout = DEFAULT_CONFIG.tracking.recoveryTimeoutMs;
        hidden.forEach((h, k) => {
          const age = rows[firstHidden + k].ts - lastSeen;
          if (age < timeout) expect(h).toMatchObject({ state: TEMPORARILY_LOST, isObserved: false, trackId: bOld, confidence: 0 });
          else expect(h).toMatchObject({ state: LOST, isObserved: false, trackId: bOld, landmarks: [] });
          expect(h.ageMs).toBeCloseTo(age, 6); // data age, CONTRACT v1.1
        });
        expect(hidden.some((h) => h.state === LOST)).toBe(true);
        const bNew = rows[back].ids.B;
        expect(bNew).not.toBe(bOld);
        expect(bNew).not.toBe(aId);
        expect(bNew).toBeGreaterThan(Math.max(aId, bOld)); // ids never reused
        expect(rows.slice(back).every((x) => x.ids.B === bNew)).toBe(true);
        expect(rows.at(-1).r.left.trackId).toBe(bNew); // confident Left label after the crossing
        expect(bSwitches).toBe(1); // the one switch is the timeout, by design

        expect(count('ENDED')).toBe(1);
        expect(count('CREATED')).toBe(3);
        expect(count('RELABELED')).toBe(0);
        expect(count('REJECTED')).toBe(0);
      });
    }

    it(`200 ms behind the front hand (${name}): both ids kept (below the timeout)`, () => {
      const { rows, count, aSwitches, bSwitches } = run(deps(), scenario(200, 5));
      expect(bGap(rows).gapMs).toBeLessThan(DEFAULT_CONFIG.tracking.recoveryTimeoutMs);
      expect(aSwitches).toBe(0);
      expect(bSwitches).toBe(0);
      expect(count('CREATED')).toBe(2);
      expect(count('ENDED')).toBe(0);
    });
  }

  it('over 100 seeds (array order + noisy labels): front id never switches, back hand switches exactly once', () => {
    const bad = [];
    for (let seed = 1; seed <= 100; seed++) {
      for (const deps of [fakeDeps, realDeps]) {
        const res = run(deps(), scenario(400, seed));
        if (res.aSwitches !== 0 || res.bSwitches !== 1 || res.count('RELABELED') !== 0) {
          bad.push({ seed, a: res.aSwitches, b: res.bSwitches, relabels: res.count('RELABELED') });
        }
      }
    }
    expect(bad).toEqual([]);
  });
});

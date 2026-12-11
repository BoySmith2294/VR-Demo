import { describe, expect, it } from 'vitest';
import { nextHandState } from '../src/core/tracking/index.js';
import { DEFAULT_CONFIG, HAND_STATES, isAllowedTransition } from '../src/core/contract/index.js';

const CFG = DEFAULT_CONFIG.tracking; // enter 0.6, exit 0.7, timeout 300
const { TRACKED, LOW_CONFIDENCE, TEMPORARILY_LOST, LOST } = HAND_STATES;
const obs = (confidence, gapMs = 33, ambiguous = false) => ({ observed: true, confidence, ambiguous, gapMs });
const miss = (gapMs) => ({ observed: false, confidence: 0, ambiguous: false, gapMs });

describe('nextHandState: CONTRACT §6 decision table', () => {
  it('rule 2: entry from no track / LOST always creates a new track', () => {
    expect(nextHandState(null, obs(0.9, null), CFG)).toEqual({ state: TRACKED, newTrack: true, resetFilter: false });
    expect(nextHandState(LOST, obs(0.65, 500), CFG)).toEqual({ state: LOW_CONFIDENCE, newTrack: true, resetFilter: false });
    expect(nextHandState(null, obs(0.9, null, true), CFG).state).toBe(LOW_CONFIDENCE);
  });

  it('rule 3: back from TEMPORARILY_LOST keeps the id and resets the filter', () => {
    expect(nextHandState(TEMPORARILY_LOST, obs(0.9, 200), CFG)).toEqual({ state: TRACKED, newTrack: false, resetFilter: true });
    expect(nextHandState(TEMPORARILY_LOST, obs(0.5, 200), CFG)).toEqual({ state: LOW_CONFIDENCE, newTrack: false, resetFilter: true });
  });

  it('rules 4/5: hysteresis between enter 0.6 and exit 0.7', () => {
    expect(nextHandState(TRACKED, obs(0.65), CFG).state).toBe(TRACKED);
    expect(nextHandState(TRACKED, obs(0.59), CFG).state).toBe(LOW_CONFIDENCE);
    expect(nextHandState(TRACKED, obs(0.95, 33, true), CFG).state).toBe(LOW_CONFIDENCE);
    expect(nextHandState(LOW_CONFIDENCE, obs(0.65), CFG).state).toBe(LOW_CONFIDENCE);
    expect(nextHandState(LOW_CONFIDENCE, obs(0.7), CFG).state).toBe(TRACKED);
    expect(nextHandState(LOW_CONFIDENCE, obs(0.9, 33, true), CFG).state).toBe(LOW_CONFIDENCE);
  });

  it('rules 6/7: not observed', () => {
    expect(nextHandState(null, miss(null), CFG).state).toBe(LOST);
    expect(nextHandState(LOST, miss(1000), CFG).state).toBe(LOST);
    expect(nextHandState(TRACKED, miss(33), CFG).state).toBe(TEMPORARILY_LOST);
    expect(nextHandState(LOW_CONFIDENCE, miss(299), CFG).state).toBe(TEMPORARILY_LOST);
    expect(nextHandState(TEMPORARILY_LOST, miss(299), CFG).state).toBe(TEMPORARILY_LOST);
  });

  it('rule 1: gap >= recoveryTimeoutMs ends the track (boundary inclusive)', () => {
    expect(nextHandState(TEMPORARILY_LOST, miss(300), CFG).state).toBe(LOST);
    expect(nextHandState(TRACKED, miss(1000), CFG).state).toBe(LOST);
    expect(nextHandState(TEMPORARILY_LOST, obs(0.9, 300), CFG)).toEqual({ state: TRACKED, newTrack: true, resetFilter: false });
    expect(nextHandState(TEMPORARILY_LOST, obs(0.9, 299), CFG).newTrack).toBe(false);
  });

  it('recovery timeout is configurable', () => {
    const long = { ...CFG, recoveryTimeoutMs: 1500 };
    expect(nextHandState(TEMPORARILY_LOST, obs(0.9, 1000), long)).toEqual({ state: TRACKED, newTrack: false, resetFilter: true });
    const short = { ...CFG, recoveryTimeoutMs: 100 };
    expect(nextHandState(TEMPORARILY_LOST, obs(0.9, 200), short).newTrack).toBe(true);
  });

  it('every reachable transition is in ALLOWED_TRANSITIONS', () => {
    const prevs = [null, TRACKED, LOW_CONFIDENCE, TEMPORARILY_LOST, LOST];
    const inputs = [];
    for (const observed of [true, false])
      for (const confidence of [0, 0.59, 0.65, 0.7, 1])
        for (const ambiguous of [true, false])
          for (const gapMs of [null, 0, 33, 299, 300, 5000]) inputs.push({ observed, confidence, ambiguous, gapMs });
    for (const p of prevs) {
      for (const input of inputs) {
        const { state, newTrack } = nextHandState(p, input, CFG);
        expect(isAllowedTransition(p ?? LOST, state), `${p} -> ${state}`).toBe(true);
        if (newTrack) expect([TRACKED, LOW_CONFIDENCE]).toContain(state);
      }
    }
  });

  it('throws on an unknown state', () => {
    expect(() => nextHandState('FOO', miss(0), CFG)).toThrow(TypeError);
  });
});

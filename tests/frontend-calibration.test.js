// PLAN-VR M3: calibration flow after camera start (fake calibrator + Data's real calibrator) and the
// ?debug=1 switch. DOM checks (no tuning inputs in user mode) run in headless Chrome:
// docs/qa/evidence/m3-user-mode/verify-m3.mjs.
import { describe, expect, it } from 'vitest';
import { createCalibrationFlow } from '../src/ui/calibration-flow.js';
import { isDebugMode, CALIBRATION_TEXT } from '../src/ui/dashboard.js';
import { createCalibrator } from '../src/core/gesture/index.js';
import { makeFrame, makeHand, makeHandOutput } from './fixtures/synthetic-hand.js';

const FRAME_MS = 1000 / 30;
const RESULT = Object.freeze({ openPinchRatio: 1.2, palmWidth: 0.1, samples: 90 });

/** Fake with the locked interface: 'waiting' until `startAt` ms, then collecting for `needMs`, then done. */
function fakeCalibrator({ needMs = 3000, startAt = 0, never = false } = {}) {
  const calls = { push: 0, reset: 0 };
  let first = null;
  return {
    calls,
    push(frame) {
      calls.push += 1;
      if (first === null) first = frame.timestampMs;
      const t = frame.timestampMs - first - startAt;
      if (never || t <= 0) return { phase: 'waiting', progress: 0, result: null };
      if (t < needMs) return { phase: 'collecting', progress: t / needMs, result: null };
      return { phase: 'done', progress: 1, result: RESULT };
    },
    reset() {
      calls.reset += 1;
      first = null;
    },
  };
}

function run(flow, fromMs, toMs) {
  let s = flow.getState();
  for (let ts = fromMs; ts <= toMs; ts += FRAME_MS) s = flow.push({ timestampMs: ts });
  return s;
}

describe('calibration flow (M3)', () => {
  it('is off until the camera starts and ignores frames while off', () => {
    const cal = fakeCalibrator();
    const flow = createCalibrationFlow({ calibrator: cal });
    expect(flow.getState().phase).toBe('off');
    run(flow, 0, 500);
    expect(cal.calls.push).toBe(0);
    expect(flow.getResult()).toBeNull();
  });

  it('restart -> waiting -> collecting -> done with the calibrator result', () => {
    const cal = fakeCalibrator({ startAt: 400 });
    const seen = [];
    const flow = createCalibrationFlow({ calibrator: cal, onChange: (s) => seen.push(s.phase) });
    flow.restart();
    expect(cal.calls.reset).toBe(1);
    expect(flow.getState()).toMatchObject({ phase: 'waiting', progress: 0 });
    const s = run(flow, 1000, 1000 + 4000);
    expect(s.phase).toBe('done');
    expect(s.progress).toBe(1);
    expect(flow.getResult()).toBe(RESULT);
    expect(seen[0]).toBe('waiting');
    expect(seen).toContain('collecting');
    expect(seen.at(-1)).toBe('done');
    // progress only moves forward while collecting
    const pushesAtDone = cal.calls.push;
    run(flow, 6000, 7000);
    expect(cal.calls.push).toBe(pushesAtDone); // done: frames no longer reach the calibrator
  });

  it('times out after 10 s of frame time: result null, defaults stay, nothing blocks', () => {
    const cal = fakeCalibrator({ never: true });
    const flow = createCalibrationFlow({ calibrator: cal, timeoutMs: 10000 });
    flow.restart();
    expect(run(flow, 0, 9900).phase).toBe('waiting');
    const s = run(flow, 9900 + FRAME_MS, 10100);
    expect(s.phase).toBe('timeout');
    expect(s.result).toBeNull();
    expect(flow.getResult()).toBeNull();
    expect(cal.calls.reset).toBe(2); // restart + timeout cleanup
    run(flow, 10200, 12000); // later frames are ignored, not re-collected
    expect(flow.getState().phase).toBe('timeout');
  });

  it('reset during or after calibration clears the result and starts again', () => {
    const cal = fakeCalibrator();
    const flow = createCalibrationFlow({ calibrator: cal });
    flow.restart();
    run(flow, 0, 3500);
    expect(flow.getResult()).toBe(RESULT);
    flow.restart(); // user pressed "รีเซ็ต": camera stays on, calibration runs again
    expect(flow.getState()).toMatchObject({ phase: 'waiting', result: null });
    expect(flow.getResult()).toBeNull();
    expect(run(flow, 5000, 9000).phase).toBe('done');
    // reset after a timeout works too
    const slow = fakeCalibrator({ never: true });
    const f2 = createCalibrationFlow({ calibrator: slow, timeoutMs: 1000 });
    f2.restart();
    expect(run(f2, 0, 1500).phase).toBe('timeout');
    f2.restart();
    expect(f2.getState().phase).toBe('waiting');
  });

  it('timeout clock restarts from the first frame after restart (no stale start time)', () => {
    const flow = createCalibrationFlow({ calibrator: fakeCalibrator({ never: true }), timeoutMs: 1000 });
    flow.restart();
    run(flow, 0, 900);
    flow.restart();
    expect(run(flow, 50000, 50900).phase).toBe('waiting');
  });

  it('stop: off; keeps a finished result, drops an unfinished one', () => {
    const cal = fakeCalibrator();
    const flow = createCalibrationFlow({ calibrator: cal });
    flow.restart();
    run(flow, 0, 1000);
    flow.stop();
    expect(flow.getState().phase).toBe('off');
    expect(flow.getResult()).toBeNull();
    flow.restart();
    run(flow, 0, 3500);
    flow.stop();
    expect(flow.getState().phase).toBe('off');
    expect(flow.getResult()).toBe(RESULT);
  });

  it('ignores frames without a usable timestamp and only notifies on change', () => {
    let n = 0;
    const flow = createCalibrationFlow({ calibrator: fakeCalibrator({ never: true }), onChange: () => n++ });
    flow.restart();
    const after = n;
    flow.push({});
    flow.push({ timestampMs: NaN });
    run(flow, 0, 500); // waiting, progress 0 every frame: no change
    expect(n).toBe(after);
    expect(Object.isFrozen(flow.getState())).toBe(true);
    expect(() => createCalibrationFlow({ calibrator: fakeCalibrator(), timeoutMs: 0 })).toThrow(RangeError);
  });

  it("works with Data's real createCalibrator({durationMs:3000}) on a still open palm", () => {
    const flow = createCalibrationFlow({ calibrator: createCalibrator({ durationMs: 3000 }), timeoutMs: 10000 });
    flow.restart();
    const lm = makeHand('open', { aspect: 16 / 9 });
    let s = flow.getState();
    for (let ts = 0; ts <= 4000 && s.phase !== 'done'; ts += FRAME_MS) {
      s = flow.push(makeFrame(ts, { right: makeHandOutput('Right', 'TRACKED', lm, { timestampMs: ts }) }));
    }
    expect(s.phase).toBe('done');
    expect(s.elapsedMs).toBeGreaterThanOrEqual(3000);
    expect(s.result.openPinchRatio).toBeGreaterThan(0);
  });

  it('real calibrator with no hand: times out at 10 s and the app keeps defaults', () => {
    const flow = createCalibrationFlow({ calibrator: createCalibrator({ durationMs: 3000 }), timeoutMs: 10000 });
    flow.restart();
    let s = flow.getState();
    for (let ts = 0; ts <= 10500; ts += FRAME_MS) s = flow.push(makeFrame(ts, {}));
    expect(s.phase).toBe('timeout');
    expect(flow.getResult()).toBeNull();
  });
});

describe('debug switch (M3)', () => {
  it('only ?debug=1 turns the QA panel on', () => {
    expect(isDebugMode('?debug=1')).toBe(true);
    expect(isDebugMode('?x=2&debug=1')).toBe(true);
    for (const q of ['', '?debug', '?debug=0', '?debug=true', '?DEBUG=1']) expect(isDebugMode(q)).toBe(false);
  });

  it('calibration text matches the plan', () => {
    expect(CALIBRATION_TEXT.title).toBe('แบมือค้างไว้ตรงกลาง');
  });
});

// ขั้น 28: start screen steps (pick a level -> open the camera -> calibrate) and skipping calibration.
import { describe, expect, it } from 'vitest';
import { initialStartState, reduceStart, stepItems } from '../src/ui/start-screen.js';
import { createCalibrationFlow } from '../src/ui/calibration-flow.js';

/** Run events from a state; collect every effect. */
function run(events, s = initialStartState()) {
  const effects = [];
  for (const ev of events) {
    const r = reduceStart(s, ev);
    s = r.state;
    effects.push(...r.effects);
  }
  return { s, effects };
}

const ready = { type: 'running', ready: true, running: false };
const opening = { type: 'running', ready: true, running: true };
const stopped = { type: 'running', ready: true, running: false };

describe('start screen steps', () => {
  it('starts on the level step with the boxes picked', () => {
    const s = initialStartState();
    expect(s.view).toBe('level');
    expect(s.level).toBe('cubes');
    expect(stepItems(s).map((i) => i.state)).toEqual(['current', 'todo', 'todo']);
  });

  it('full flow: pick anatomy, open the camera, calibrate, then plays the picked level once', () => {
    const { s, effects } = run([
      ready,
      { type: 'pick', level: 'anatomy' },
      { type: 'next' },
      { type: 'allow' },
      opening,
      { type: 'calibration', phase: 'waiting' },
      { type: 'calibration', phase: 'collecting' },
      { type: 'calibration', phase: 'done' },
    ]);
    expect(effects).toEqual([{ type: 'start' }, { type: 'play', level: 'anatomy' }]);
    expect(s.view).toBe('hidden');
  });

  it('the step strip marks earlier steps done and names the picked level', () => {
    const { s } = run([ready, { type: 'pick', level: 'anatomy' }, { type: 'next' }, { type: 'allow' }, opening, { type: 'calibration', phase: 'waiting' }]);
    const items = stepItems(s);
    expect(items.map((i) => i.state)).toEqual(['done', 'done', 'current']);
    expect(items[0].sub).toBe('ด่านกายวิภาค');
  });

  it('does not start the camera before the model is ready', () => {
    const { s, effects } = run([{ type: 'next' }, { type: 'allow' }]);
    expect(effects).toEqual([]);
    expect(s.view).toBe('camera');
  });

  it('skip and timeout also go into the game', () => {
    for (const phase of ['skipped', 'timeout']) {
      const { effects } = run([ready, { type: 'next' }, { type: 'allow' }, opening, { type: 'calibration', phase: 'waiting' }, { type: 'calibration', phase }]);
      expect(effects.at(-1)).toEqual({ type: 'play', level: 'cubes' });
    }
  });

  it('a failed camera open stays on the camera step', () => {
    const { s, effects } = run([ready, { type: 'next' }, { type: 'allow' }, opening, stopped]);
    expect(s.view).toBe('camera');
    expect(effects).toEqual([{ type: 'start' }]);
  });

  it('stopping the camera in the game goes back to the level step, keeping the choice', () => {
    const { s } = run([ready, { type: 'pick', level: 'anatomy' }, { type: 'next' }, { type: 'allow' }, opening, { type: 'calibration', phase: 'waiting' }, { type: 'calibration', phase: 'done' }, stopped]);
    expect(s.view).toBe('level');
    expect(s.level).toBe('anatomy');
  });

  it('a reset recalibration shows the ring but never changes the level', () => {
    const game = run([ready, { type: 'next' }, { type: 'allow' }, opening, { type: 'calibration', phase: 'waiting' }, { type: 'calibration', phase: 'done' }]).s;
    const { s, effects } = run([{ type: 'calibration', phase: 'waiting' }, { type: 'calibration', phase: 'done' }], game);
    expect(effects).toEqual([]);
    expect(s.view).toBe('hidden');
  });

  it('a PC webcam reopened by the app after a first failed try still plays the picked level', () => {
    const { effects } = run([ready, { type: 'pick', level: 'anatomy' }, { type: 'next' }, { type: 'allow' }, opening, stopped, opening, { type: 'calibration', phase: 'waiting' }, { type: 'calibration', phase: 'done' }]);
    expect(effects).toEqual([{ type: 'start' }, { type: 'play', level: 'anatomy' }]);
  });

  it('back is locked while the camera is opening', () => {
    const { s } = run([ready, { type: 'next' }, { type: 'allow' }, opening, { type: 'back' }]);
    expect(s.view).toBe('camera');
  });
});

describe('calibration skip', () => {
  const calibrator = { push: () => ({ phase: 'collecting', progress: 0.4, result: null }), reset() {} };

  it('ends a running calibration with default limits', () => {
    const seen = [];
    const flow = createCalibrationFlow({ calibrator, onChange: (s) => seen.push(s.phase) });
    flow.restart();
    flow.push({ timestampMs: 0 });
    flow.skip();
    expect(flow.getState().phase).toBe('skipped');
    expect(flow.getResult()).toBeNull();
    expect(seen).toEqual(['waiting', 'collecting', 'skipped']);
  });

  it('does nothing when no calibration runs', () => {
    const flow = createCalibrationFlow({ calibrator });
    flow.skip();
    expect(flow.getState().phase).toBe('off');
  });
});

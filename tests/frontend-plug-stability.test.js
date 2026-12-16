// ขั้น 30: what a player sees while carrying the LAN plug with a shaky camera hand (owner Frontend).
// Runs the real pipeline (owner gate, tracker, command gestures, VR scene, controller, network level and stage)
// through the measurement script docs/qa/evidence/m30-plug-stability/measure-plug.mjs: noise 0.3 % + 0.2 % of the frame,
// one missed frame in 12, one pinch misread as open in 40.
import { describe, expect, it } from 'vitest';
import { run } from '../docs/qa/evidence/m30-plug-stability/measure-plug.mjs';
import { createCommandGestures } from '../src/ui/gesture-profile.js';
import { makeHand, makeHandOutput, makeFrame } from './fixtures/synthetic-hand.js';

describe('carrying the plug with a shaky hand', () => {
  it('never drops the plug, keeps it steady and plugs into the asked port with no wrong try', async () => {
    for (const seed of [1, 2, 3]) {
      const r = await run(seed);
      expect(r.grabs, `seed ${seed}`).toBe(1);
      expect(r.falseDropsPerMin, `seed ${seed}`).toBe(0);
      expect(r.plugJitterMm, `seed ${seed}`).toBeLessThan(8); // was ~13 mm when every misread frame dropped it
      expect(r.timeToPlugMs, `seed ${seed}`).not.toBeNull();
      expect(r.wrongTries, `seed ${seed}`).toBe(0);
    }
  }, 60000);

  it('one misread frame keeps a held pinch; two in a row end it', () => {
    const pinch = makeHand('pinch');
    const open = makeHand('open');
    const play = (/** @type {any[]} */ frames) => {
      const g = createCommandGestures();
      return frames.flatMap((lm, i) => g.update(makeFrame(i * 33, { right: makeHandOutput('Right', 'TRACKED', lm, { trackId: 1, timestampMs: i * 33 }) })).map((e) => `${e.name}:${e.phase}`));
    };
    const pinchEvents = (/** @type {string[]} */ ev) => ev.filter((e) => e.startsWith('pinch'));
    expect(pinchEvents(play([...Array(5).fill(pinch), open, ...Array(5).fill(pinch)]))).toEqual(['pinch:start']);
    expect(pinchEvents(play([...Array(5).fill(pinch), open, open, ...Array(5).fill(open)]))).toEqual(['pinch:start', 'pinch:end']);
  });
});

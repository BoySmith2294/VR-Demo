// MediaPipe's pretrained gesture classifier inside the command gestures: when it is sure, it decides fist / open palm /
// neither; pinch stays with the rules (the classifier has no pinch); unsure or 'None' = the rules alone.
import { describe, expect, it } from 'vitest';
import { createCommandGestures, COMMAND_GESTURES } from '../src/ui/gesture-profile.js';
import { makeFrame, makeHand, makeHandOutput } from './fixtures/synthetic-hand.js';

/** Play one hand shape for n frames at 30 fps with the classifier's answer on every frame. */
function play(/** @type {any[]} */ lm, /** @type {{name: string, score: number} | null} */ gesture, n = 6) {
  const g = createCommandGestures();
  const events = [];
  for (let i = 0; i < n; i++) {
    const hand = { ...makeHandOutput('Right', 'TRACKED', lm, { trackId: 1, timestampMs: i * 33 }), gesture };
    events.push(...g.update(makeFrame(i * 33, { right: hand })).map((e) => `${e.name}:${e.phase}`));
  }
  return events;
}
const sure = (/** @type {string} */ name) => ({ name, score: 0.9 });

describe('pretrained classifier in the command gestures', () => {
  it('a sure Closed_Fist is a fist, even where the rules see none', () => {
    expect(play(makeHand('open'), null)).not.toContain('fist:start');
    expect(play(makeHand('open'), sure('Closed_Fist'))).toContain('fist:start');
  });

  it('a sure open palm, pointing or thumbs-up is never a fist (no menu by mistake)', () => {
    expect(play(makeHand('fist'), null)).toContain('fist:start');
    for (const name of ['Open_Palm', 'Pointing_Up', 'Thumb_Up', 'Victory']) expect(play(makeHand('fist'), sure(name))).not.toContain('fist:start');
  });

  it('pinch stays with the rules: a pinch the classifier calls a fist or an open palm is still a pinch', () => {
    for (const name of ['Closed_Fist', 'Open_Palm']) {
      const ev = play(makeHand('pinch', { pinchGap: 0 }), sure(name));
      expect(ev).toContain('pinch:start');
      expect(ev).not.toContain('fist:start');
    }
  });

  it('an unsure classifier or None leaves it to the rules', () => {
    const unsure = { name: 'Closed_Fist', score: COMMAND_GESTURES.modelMinScore - 0.01 };
    expect(play(makeHand('open'), unsure)).not.toContain('fist:start');
    expect(play(makeHand('fist'), sure('None'))).toContain('fist:start');
  });
});

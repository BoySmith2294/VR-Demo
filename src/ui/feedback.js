// Short command sounds, synthesized with WebAudio on the device (no files, no network).
// The AudioContext is created on the first unlock() call, which main.js makes from the
// "start camera" click (autoplay policy: audio may only start after a user gesture).

/** @typedef {'shoot'|'miss'|'grab'|'release'|'drop'|'menu_open'|'menu_close'|'menu_pick'|'ignored'} CueKind */

/** Notes per cue: [frequency Hz, start s, length s, wave]. */
const TONES = /** @type {Record<CueKind, Array<[number, number, number, OscillatorType]>>} */ ({
  shoot: [[880, 0, 0.07, 'square'], [1320, 0.05, 0.09, 'square']],
  miss: [[220, 0, 0.12, 'triangle']],
  grab: [[392, 0, 0.08, 'sine'], [523, 0.06, 0.08, 'sine']],
  release: [[523, 0, 0.08, 'sine'], [392, 0.06, 0.1, 'sine']],
  drop: [[330, 0, 0.1, 'sawtooth'], [196, 0.08, 0.16, 'sawtooth']],
  menu_open: [[660, 0, 0.07, 'triangle'], [880, 0.07, 0.09, 'triangle']],
  menu_close: [[880, 0, 0.07, 'triangle'], [660, 0.07, 0.09, 'triangle']],
  menu_pick: [[740, 0, 0.1, 'sine']],
  ignored: [],
});

export function createFeedbackSound() {
  /** @type {AudioContext | null} */
  let ctx = null;
  let on = true;
  let played = 0;
  return {
    /** Call from a user gesture. Safe to call again. */
    unlock() {
      const AC = globalThis.AudioContext ?? /** @type {any} */ (globalThis).webkitAudioContext;
      if (!AC) return false;
      if (!ctx) ctx = new AC();
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      return true;
    },
    isOn: () => on,
    /** @param {boolean} v */
    setOn(v) {
      on = v;
    },
    /** @param {CueKind} kind */
    play(kind) {
      if (!on || !ctx || ctx.state === 'closed') return false;
      const notes = TONES[kind] ?? [];
      const t0 = ctx.currentTime + 0.005;
      for (const [freq, at, len, type] of notes) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type;
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, t0 + at);
        gain.gain.exponentialRampToValueAtTime(0.18, t0 + at + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + len);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t0 + at);
        osc.stop(t0 + at + len + 0.02);
      }
      if (notes.length) played += 1;
      return notes.length > 0;
    },
    getState: () => ({ unlocked: !!ctx, contextState: ctx?.state ?? 'none', on, played }),
  };
}

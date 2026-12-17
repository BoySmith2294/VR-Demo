// Evaluation mode (?record=1): the user holds one pose for a while; every frame counts whether a hand was seen (the
// tracking-loss rate on this phone) and whether the app read the pose right (what the commands actually get: the
// confirmed gesture of the gesture engine). Pure: frames and the clock come in, numbers go out; the panel
// (pose-recorder-panel.js) is the DOM around it.

/** What the user is asked to do, and what the app should read meanwhile. */
export const RECORD_LABELS = Object.freeze([
  { id: 'open_palm', text: 'แบมือ', expect: 'open_palm' },
  { id: 'pinch', text: 'หยิก (นิ้วโป้งแตะนิ้วชี้)', expect: 'pinch' },
  { id: 'fist', text: 'กำมือ', expect: 'fist' },
  { id: 'point', text: 'ชี้นิ้วชี้ (ต้องไม่เป็นท่าใด)', expect: 'none' },
  { id: 'none', text: 'มือผ่อนคลาย / ขยับไปมา (ต้องไม่เป็นท่าใด)', expect: 'none' },
]);
export const RECORD = Object.freeze({ countdownMs: 3000, recordMs: 30000 });

/** The app's reading of a frame: a confirmed gesture of either hand (fist_hold is a fist), else none.
 *  @param {{Left: {name: string} | null, Right: {name: string} | null} | null | undefined} active */
export function readOf(active) {
  const name = active?.Right?.name ?? active?.Left?.name ?? 'none';
  return name === 'fist_hold' ? 'fist' : name;
}

/** @param {{now: () => number}} o */
export function createPoseRecorder({ now }) {
  /** @type {'idle'|'countdown'|'recording'} */
  let phase = 'idle';
  /** @type {(typeof RECORD_LABELS)[number] | null} */
  let label = null;
  let t0 = 0;
  /** per label: frames while recording, frames with a hand, frames read right (of those with a hand), what was read
   *  @type {Record<string, {frames: number, seen: number, right: number, read: Record<string, number>}>} */
  let stats = {};

  function tick() {
    const t = now();
    if (phase === 'countdown' && t - t0 >= RECORD.countdownMs) {
      phase = 'recording';
      t0 += RECORD.countdownMs;
    }
    if (phase === 'recording' && t - t0 >= RECORD.recordMs) phase = 'idle';
    return t;
  }

  return {
    /** @param {string} id */
    start(id) {
      label = RECORD_LABELS.find((l) => l.id === id) ?? null;
      if (!label) throw new RangeError(`unknown label ${id}`);
      phase = 'countdown';
      t0 = now();
    },
    stop() {
      phase = 'idle';
    },
    /**
     * @param {{left: {isObserved: boolean}, right: {isObserved: boolean}}} frame  a published tracking frame
     * @param {Parameters<typeof readOf>[0]} active  the gesture engine's confirmed gestures after that frame
     */
    push(frame, active) {
      tick();
      if (phase !== 'recording' || !label) return;
      const s = (stats[label.id] ??= { frames: 0, seen: 0, right: 0, read: {} });
      s.frames += 1;
      if (!frame.left?.isObserved && !frame.right?.isObserved) return;
      s.seen += 1;
      const read = readOf(active);
      s.read[read] = (s.read[read] ?? 0) + 1;
      if (read === label.expect) s.right += 1;
    },
    getStatus() {
      const t = tick();
      const left = phase === 'countdown' ? RECORD.countdownMs - (t - t0) : phase === 'recording' ? RECORD.recordMs - (t - t0) : 0;
      return { phase, label: label?.id ?? null, msLeft: Math.max(0, left), stats: structuredClone(stats) };
    },
    /** Totals for the report: hand seen % and read right % per pose and over all. */
    toJSON() {
      const pct = (/** @type {number} */ a, /** @type {number} */ b) => (b ? Math.round((1000 * a) / b) / 10 : null);
      let frames = 0;
      let seen = 0;
      let right = 0;
      const poses = Object.fromEntries(
        Object.entries(stats).map(([id, s]) => {
          frames += s.frames;
          seen += s.seen;
          right += s.right;
          return [id, { ...s, seenPct: pct(s.seen, s.frames), rightPct: pct(s.right, s.seen) }];
        }),
      );
      return { version: 2, kind: 'pose-evaluation', createdAt: new Date().toISOString(), poses, seenPct: pct(seen, frames), rightPct: pct(right, seen) };
    },
    clear() {
      stats = {};
      phase = 'idle';
    },
  };
}

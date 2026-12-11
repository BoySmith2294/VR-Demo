// ID-switch counting against ground truth (CLEAR-MOT definition).
// The live app has no ground truth, so on-screen numbers are proxies (metrics.relabels /
// metrics.trackRestarts). This counter is for tests and for QA sequences labelled by hand.

/**
 * One frame of ground truth: real hand id -> trackId shown for it (null = not output this frame).
 * @typedef {Record<string, number | null>} GroundTruthFrame
 */

/**
 * Creates an incremental counter. An ID switch = a ground-truth hand is shown with a
 * different trackId than the last time it was shown. Frames where it is not shown do not
 * reset its last trackId, so "lost then new id" counts as a switch (identity break).
 * @returns {{ add(frame: GroundTruthFrame): number, readonly switches: number, reset(): void }}
 *   add() returns the number of switches found in that frame.
 */
export function createIdSwitchCounter() {
  /** @type {Map<string, number>} */
  const last = new Map();
  let switches = 0;
  return {
    add(frame) {
      let found = 0;
      for (const [gt, trackId] of Object.entries(frame)) {
        if (trackId === null || trackId === undefined) continue;
        const prev = last.get(gt);
        if (prev !== undefined && prev !== trackId) found++;
        last.set(gt, trackId);
      }
      switches += found;
      return found;
    },
    get switches() {
      return switches;
    },
    reset() {
      last.clear();
      switches = 0;
    },
  };
}

/**
 * @param {ReadonlyArray<GroundTruthFrame>} frames
 * @returns {number}
 */
export function countIdSwitches(frames) {
  const c = createIdSwitchCounter();
  for (const f of frames) c.add(f);
  return c.switches;
}

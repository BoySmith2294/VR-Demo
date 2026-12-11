// Output API (CONTRACT.md §2.2, §3, §7; owner Backend). The only thing consumers see.
//
//   createOutputApi() → { publish(frame), subscribe(listener): unsubscribe, getLatest() }
//
// publish():
//   - checks the slot guarantee (left.handedness 'Left', right.handedness 'Right', both present):
//     a frame that breaks it would draw the wrong hand, so it throws instead of publishing;
//   - deep-freezes the frame in place (frame, hands, point arrays, metrics), so a consumer may keep
//     a reference across frames and nobody can mutate a published frame;
//   - stores it as latest, then notifies listeners synchronously in subscribe order.
// A throwing listener does not stop the others: every listener still gets the frame, then the
// errors are rethrown (one Error as is, several as an AggregateError). Nothing is swallowed.
// publish() from inside a listener throws: it would deliver frames out of order.

/** @typedef {import('../contract/types.js').TrackingFrame} TrackingFrame */
/** @typedef {import('../contract/types.js').OutputApi} OutputApi */
/** @typedef {(frame: TrackingFrame) => void} FrameListener */

/** @returns {OutputApi} */
export function createOutputApi() {
  /** @type {TrackingFrame | null} */
  let latest = null;
  /** @type {Set<FrameListener>} insertion order = notify order */
  const listeners = new Set();
  let publishing = false;

  return {
    publish(frame) {
      if (publishing) throw new Error('output.publish: called from inside a listener (would reorder frames)');
      checkFrame(frame);
      deepFreeze(frame);
      latest = frame;

      publishing = true;
      /** @type {unknown[]} */
      const errors = [];
      try {
        // Snapshot: a listener added during dispatch starts from the next frame; one removed
        // during dispatch is not called anymore.
        for (const listener of [...listeners]) {
          if (!listeners.has(listener)) continue;
          try {
            listener(frame);
          } catch (e) {
            errors.push(e);
          }
        }
      } finally {
        publishing = false;
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) throw new AggregateError(errors, `output.publish: ${errors.length} listeners threw`);
    },

    subscribe(listener) {
      if (typeof listener !== 'function') throw new TypeError('output.subscribe: listener must be a function');
      listeners.add(listener);
      return () => {
        listeners.delete(listener); // idempotent
      };
    },

    getLatest() {
      return latest;
    },
  };
}

/** @param {unknown} frame */
function checkFrame(frame) {
  if (frame === null || typeof frame !== 'object') throw new TypeError('output.publish: frame must be an object');
  const f = /** @type {Record<string, any>} */ (frame);
  if (f.left?.handedness !== 'Left') {
    throw new TypeError(`output.publish: frame.left.handedness must be 'Left', got ${f.left?.handedness}`);
  }
  if (f.right?.handedness !== 'Right') {
    throw new TypeError(`output.publish: frame.right.handedness must be 'Right', got ${f.right?.handedness}`);
  }
}

/**
 * Freezes plain objects and arrays recursively. Already-frozen subtrees are still walked
 * (a frozen parent can hold an unfrozen child); cycles are cut by `seen`.
 * @param {unknown} value
 * @param {Set<object>} [seen]
 */
function deepFreeze(value, seen = new Set()) {
  if (value === null || typeof value !== 'object' || seen.has(value)) return;
  seen.add(value);
  for (const key of Object.keys(value)) deepFreeze(/** @type {any} */ (value)[key], seen);
  Object.freeze(value);
}

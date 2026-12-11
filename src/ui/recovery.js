// Graphics recovery (B3). A lost WebGL context (common on mobile when the app is backgrounded, and on
// iOS in particular) breaks both the Three.js renderer and MediaPipe's GPU delegate, often without an
// error: detection keeps returning empty frames while the UI still says "tracking". Recovery rebuilds
// the parts that own GPU state, then reports whether it worked.
//
// DOM-free: every side effect is injected, so the rules are unit-testable without a browser.
//  - one recovery at a time; further losses during a run join it instead of piling up;
//  - a failed run is reported and a later loss may try again;
//  - both rebuilds are attempted even if the first one fails, so a renderer-only failure still
//    restores inference.

/**
 * @typedef {Object} GraphicsRecoveryDeps
 * @property {() => void} onLost            Show the honest state (and reset stale hand cards).
 * @property {() => Promise<void>} rebuildStage      New renderer/context.
 * @property {() => Promise<void>} rebuildInference  New landmarker (CPU if GPU died).
 * @property {() => void} onRecovered       Back to a truthful "running" status.
 * @property {(errors: unknown[]) => void} onFailed
 */

/** @param {GraphicsRecoveryDeps} deps */
export function createGraphicsRecovery(deps) {
  /** @type {Promise<boolean> | null} */
  let pending = null;

  async function run() {
    deps.onLost();
    /** @type {unknown[]} */
    const errors = [];
    for (const step of [deps.rebuildStage, deps.rebuildInference]) {
      try {
        await step();
      } catch (e) {
        errors.push(e);
      }
    }
    if (errors.length > 0) {
      deps.onFailed(errors);
      return false;
    }
    deps.onRecovered();
    return true;
  }

  return {
    /** @returns {Promise<boolean>} true when both rebuilds succeeded */
    handleLost() {
      if (!pending) {
        pending = run().finally(() => {
          pending = null;
        });
      }
      return pending;
    },
    isRecovering: () => pending !== null,
  };
}

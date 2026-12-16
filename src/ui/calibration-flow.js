// Calibration flow after the camera starts (PLAN-VR M3). DOM-free; the calibrator is injected so the
// flow is testable with a fake and does not depend on how Data computes the result.
// Calibrator interface (locked): push(frame) -> {phase:'waiting'|'collecting'|'done', progress, result|null}, reset().
// Never blocks: no result within timeoutMs (frame time) -> 'timeout', and the app runs on default thresholds.

/**
 * @typedef {{push(frame: any): {phase: 'waiting'|'collecting'|'done', progress: number, result: any}, reset(): void}} Calibrator
 * @typedef {'off'|'waiting'|'collecting'|'done'|'timeout'|'skipped'} FlowPhase
 * @typedef {{phase: FlowPhase, progress: number, result: any, elapsedMs: number}} FlowState
 */

/**
 * @param {{calibrator: Calibrator, timeoutMs?: number, onChange?: (s: FlowState) => void}} deps
 */
export function createCalibrationFlow({ calibrator, timeoutMs = 10000, onChange }) {
  if (!(timeoutMs > 0)) throw new RangeError('timeoutMs must be > 0');
  /** @type {FlowState} */
  let state = Object.freeze({ phase: 'off', progress: 0, result: null, elapsedMs: 0 });
  /** Timestamp of the first frame after (re)start: timeout runs on frame time, not the wall clock. */
  /** @type {number | null} */
  let startTs = null;

  /** @param {FlowState} next */
  function set(next) {
    const changed =
      next.phase !== state.phase || next.progress !== state.progress || next.result !== state.result;
    state = Object.freeze(next);
    if (changed) onChange?.(state);
  }

  return {
    /** Camera started or the user pressed reset: forget the old result and calibrate again. */
    restart() {
      calibrator.reset();
      startTs = null;
      set({ phase: 'waiting', progress: 0, result: null, elapsedMs: 0 });
    },
    /** Camera stopped: nothing to calibrate. A finished result is kept for the next start's restart() to clear. */
    stop() {
      startTs = null;
      if (state.phase === 'waiting' || state.phase === 'collecting') calibrator.reset();
      set({ phase: 'off', progress: 0, result: state.phase === 'done' ? state.result : null, elapsedMs: 0 });
    },
    /** The user does not want to wait: default limits now, same as a timeout but said as a choice. */
    skip() {
      if (state.phase !== 'waiting' && state.phase !== 'collecting') return;
      calibrator.reset();
      startTs = null;
      set({ phase: 'skipped', progress: state.progress, result: null, elapsedMs: state.elapsedMs });
    },
    /** @param {{timestampMs: number}} frame */
    push(frame) {
      if (state.phase !== 'waiting' && state.phase !== 'collecting') return state;
      const ts = frame?.timestampMs;
      if (typeof ts !== 'number' || !Number.isFinite(ts)) return state;
      if (startTs === null) startTs = ts;
      const elapsedMs = Math.max(0, ts - startTs);
      const s = calibrator.push(frame);
      if (s.phase === 'done' && s.result) {
        set({ phase: 'done', progress: 1, result: s.result, elapsedMs });
      } else if (elapsedMs >= timeoutMs) {
        calibrator.reset();
        set({ phase: 'timeout', progress: s.progress, result: null, elapsedMs });
      } else {
        set({ phase: s.phase === 'collecting' ? 'collecting' : 'waiting', progress: s.progress, result: null, elapsedMs });
      }
      return state;
    },
    getState: () => state,
    /** Result to derive thresholds from; null = use defaults (not calibrated, timed out, or reset). */
    getResult: () => (state.phase === 'done' || state.phase === 'off' ? state.result : null),
  };
}

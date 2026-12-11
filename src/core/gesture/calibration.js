// Automatic 3 s calibration (owner Data). Pure: feed it TrackingFrames, read the status.
// Counts time only while an OBSERVED, TRACKED hand shows a still open palm; pauses (does not reset)
// when the hand is lost, held (TEMPORARILY_LOST), low-confidence, moving or not open.
// Result uses medians, so a few bad frames cannot move it.

import { computeHandFeatures, classifyPose } from './features.js';
import { DEFAULT_GESTURE_CONFIG } from './config.js';

/**
 * @typedef {Object} CalibrationResult
 * @property {number} openPinchRatio  Median thumb-index pinchRatio of this person's open hand.
 * @property {number} palmWidth  Median hand scale in fh during calibration (depends on distance; info only).
 * @property {number} samples  Hand-frames used.
 */

/**
 * @typedef {Object} CalibrationStatus
 * @property {'waiting'|'collecting'|'done'} phase  waiting = this frame was not usable (or none yet).
 * @property {number} progress  0..1 of durationMs collected.
 * @property {Readonly<CalibrationResult>|null} result  Non-null only when phase is 'done'.
 */

function median(values) {
  const a = Float64Array.from(values).sort();
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

/**
 * @param {{durationMs?: number, maxSpeed?: number, maxGapMs?: number}} [opts]
 *   maxSpeed: palm speed limit in palmWidths/s; maxGapMs: longest gap between usable frames that counts as time.
 */
export function createCalibrator({
  durationMs = DEFAULT_GESTURE_CONFIG.calibrationMs,
  maxSpeed = DEFAULT_GESTURE_CONFIG.calibrationMaxSpeed,
  maxGapMs = DEFAULT_GESTURE_CONFIG.calibrationMaxGapMs,
} = {}) {
  for (const [k, v] of Object.entries({ durationMs, maxSpeed, maxGapMs })) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new RangeError(`${k} must be a finite number > 0`);
  }

  /** @type {number[]} */ let ratios = [];
  /** @type {number[]} */ let widths = [];
  let collectedMs = 0;
  /** @type {number|null} */ let lastTs = null;
  /** Timestamp of the previous frame if that frame was usable, else null (time counts only between two usable frames). */
  /** @type {number|null} */ let lastUsableTs = null;
  /** @type {'waiting'|'collecting'} */ let lastPhase = 'waiting';
  /** Previous palm center per slot (fh) with its timestamp, for the stillness check. */
  /** @type {{Left: {x:number,y:number,ts:number}|null, Right: {x:number,y:number,ts:number}|null}} */
  let prevPalm = { Left: null, Right: null };
  /** @type {Readonly<CalibrationStatus>|null} */ let doneStatus = null;

  const status = (phase) =>
    Object.freeze({ phase, progress: Math.min(1, collectedMs / durationMs), result: null });

  /** Usable features of one hand or null. Also updates the stillness history of that slot. */
  function usableHand(hand, ts, aspect) {
    const slot = hand?.handedness === 'Left' || hand?.handedness === 'Right' ? hand.handedness : null;
    if (!slot) return null;
    if (hand.isObserved !== true || hand.state !== 'TRACKED' || !Array.isArray(hand.landmarks) || hand.landmarks.length !== 21) {
      prevPalm[slot] = null;
      return null;
    }
    let f;
    try {
      f = computeHandFeatures(hand.landmarks, { aspect });
    } catch {
      prevPalm[slot] = null;
      return null;
    }
    const pc = hand.palmCenter;
    const prev = prevPalm[slot];
    const cur = pc && Number.isFinite(pc.x) && Number.isFinite(pc.y) ? { x: pc.x * aspect, y: pc.y, ts } : null;
    prevPalm[slot] = cur;
    if (!cur || !prev || classifyPose(f, null) !== 'open_palm' || !Number.isFinite(f.pinchRatio)) return null;
    const dtS = (ts - prev.ts) / 1000;
    if (!(dtS > 0) || ts - prev.ts > maxGapMs) return null;
    const speed = Math.hypot(cur.x - prev.x, cur.y - prev.y) / dtS / f.palmWidth;
    return speed <= maxSpeed ? f : null;
  }

  return {
    /**
     * @param {import('../contract/types.js').TrackingFrame} frame
     * @returns {Readonly<CalibrationStatus>}
     */
    push(frame) {
      if (doneStatus) return doneStatus;
      const ts = frame?.timestampMs;
      const aspect = frame ? frame.frameWidth / frame.frameHeight : NaN;
      if (typeof ts !== 'number' || !Number.isFinite(ts) || (lastTs !== null && ts <= lastTs)) {
        // bad or non-increasing time: ignore the frame, change nothing
        return status(lastPhase);
      }
      lastTs = ts;
      if (!Number.isFinite(aspect) || aspect <= 0) {
        prevPalm = { Left: null, Right: null };
        lastUsableTs = null;
        lastPhase = 'waiting';
        return status(lastPhase);
      }
      let usable = false;
      for (const hand of [frame.left, frame.right]) {
        const f = usableHand(hand, ts, aspect);
        if (f) {
          usable = true;
          ratios.push(f.pinchRatio);
          widths.push(f.palmWidth);
        }
      }
      if (!usable) {
        lastUsableTs = null;
        lastPhase = 'waiting';
        return status(lastPhase);
      }
      if (lastUsableTs !== null) collectedMs += Math.min(ts - lastUsableTs, maxGapMs);
      lastUsableTs = ts;
      lastPhase = 'collecting';
      if (collectedMs < durationMs) return status(lastPhase);
      const result = Object.freeze({ openPinchRatio: median(ratios), palmWidth: median(widths), samples: ratios.length });
      doneStatus = Object.freeze({ phase: 'done', progress: 1, result });
      return doneStatus;
    },
    reset() {
      ratios = [];
      widths = [];
      collectedMs = 0;
      lastTs = null;
      lastUsableTs = null;
      lastPhase = 'waiting';
      prevPalm = { Left: null, Right: null };
      doneStatus = null;
    },
  };
}

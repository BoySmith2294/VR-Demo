// Metrics Collector (CONTRACT.md §3, §7). Measured values only: null = not enough samples yet.
// Reads TrackerResult + events only, never tracker internals.

import { aspectDistance, computePalmCenter, LANDMARK_COUNT, TRACK_EVENT_TYPES } from '../contract/index.js';

/** @typedef {import('../contract/types.js').PipelineMetrics} PipelineMetrics */
/** @typedef {import('../contract/types.js').AppConfig} AppConfig */
/** @typedef {import('../contract/types.js').HandOutput} HandOutput */

/** Rolling window of {t, v} samples. */
function createWindow() {
  /** @type {number[]} */ const ts = [];
  /** @type {number[]} */ const vs = [];
  return {
    /** @param {number} t @param {number} v */
    push(t, v) {
      ts.push(t);
      vs.push(v);
    },
    /** @param {number} now @param {number} windowMs */
    trim(now, windowMs) {
      let n = 0;
      while (n < ts.length && now - ts[n] > windowMs) n += 1;
      if (n) {
        ts.splice(0, n);
        vs.splice(0, n);
      }
    },
    values: () => vs,
    times: () => ts,
    clear() {
      ts.length = 0;
      vs.length = 0;
    },
  };
}

/** @param {number[]} values @param {number} q */
export function quantile(values, q) {
  if (values.length === 0) return null;
  const s = values.slice().sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1));
  return s[idx];
}

/** @param {number[]} v */
const mean = (v) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);

/**
 * @param {AppConfig['metrics']} cfg
 */
export function createMetricsCollector(cfg) {
  let windowMs = cfg.windowMs;
  let stillSpeedFh = cfg.stillSpeedFh;
  const inferMs = createWindow(); // detectForVideo wall time, keyed by publish time
  const detected = createWindow(); // 1 if >= 1 accepted hand
  const jitterRawSq = createWindow(); // squared px displacement per landmark
  const jitterFiltSq = createWindow();
  const offset = createWindow(); // |filtered - raw| px per observed hand (mean of 21)
  const counters = { relabels: 0, trackRestarts: 0, rejectedObservations: 0, inferenceErrors: 0 };
  /** @type {Record<'Left'|'Right', {trackId: number, ts: number, raw: any[], filt: any[]} | null>} */
  const prev = { Left: null, Right: null };
  /** Slots that already had a track: a later CREATED there is a restart. */
  const slotHadTrack = { Left: false, Right: false };

  /**
   * @param {HandOutput} hand
   * @param {number} ts
   * @param {number} aspect
   * @param {number} fhPx
   * @param {number} now
   */
  function sampleHand(hand, ts, aspect, fhPx, now) {
    const slot = hand.handedness;
    if (!hand.isObserved) {
      prev[slot] = null;
      return;
    }
    let off = 0;
    for (let i = 0; i < LANDMARK_COUNT; i++) off += aspectDistance(hand.landmarks[i], hand.rawLandmarks[i], aspect);
    offset.push(now, (off / LANDMARK_COUNT) * fhPx);

    const p = prev[slot];
    if (p && p.trackId === hand.trackId && ts > p.ts) {
      const dtS = (ts - p.ts) / 1000;
      // Raw palm speed decides "still": filtered speed would hide the jitter we want to measure.
      const speed = aspectDistance(computePalmCenter(hand.rawLandmarks), computePalmCenter(p.raw), aspect) / dtS;
      if (speed < stillSpeedFh) {
        for (let i = 0; i < LANDMARK_COUNT; i++) {
          const dr = aspectDistance(hand.rawLandmarks[i], p.raw[i], aspect) * fhPx;
          const df = aspectDistance(hand.landmarks[i], p.filt[i], aspect) * fhPx;
          jitterRawSq.push(now, dr * dr);
          jitterFiltSq.push(now, df * df);
        }
      }
    }
    prev[slot] = { trackId: /** @type {number} */ (hand.trackId), ts, raw: hand.rawLandmarks, filt: hand.landmarks };
  }

  return {
    /**
     * @param {{tick: any, inference: any, tracker: any, schedulerStats: any, delegate: any, publishTimeMs: number}} s
     * @returns {PipelineMetrics}
     */
    record({ tick, inference, tracker, schedulerStats, delegate, publishTimeMs }) {
      const now = publishTimeMs;
      if (inference) {
        inferMs.push(now, inference.inferenceMs);
        counters.rejectedObservations += inference.rejected.length;
      } else {
        counters.inferenceErrors += 1;
      }
      for (const ev of tracker.events) {
        if (ev.type === TRACK_EVENT_TYPES.RELABELED) counters.relabels += 1;
        else if (ev.type === TRACK_EVENT_TYPES.REJECTED) counters.rejectedObservations += 1;
        else if (ev.type === TRACK_EVENT_TYPES.CREATED) {
          const slot = ev.slot === 'Left' || ev.slot === 'Right' ? ev.slot : null;
          if (slot && slotHadTrack[slot]) counters.trackRestarts += 1;
          if (slot) slotHadTrack[slot] = true;
        }
      }
      const handsDetected = /** @type {0|1|2} */ ((tracker.left.isObserved ? 1 : 0) + (tracker.right.isObserved ? 1 : 0));
      if (inference) detected.push(now, handsDetected > 0 ? 1 : 0);

      const aspect = tick.frameWidth / tick.frameHeight;
      sampleHand(tracker.left, tick.timestampMs, aspect, tick.frameHeight, now);
      sampleHand(tracker.right, tick.timestampMs, aspect, tick.frameHeight, now);

      for (const w of [inferMs, detected, jitterRawSq, jitterFiltSq, offset]) w.trim(now, windowMs);

      const iv = inferMs.values();
      const it = inferMs.times();
      const spanMs = it.length >= 2 ? it[it.length - 1] - it[0] : 0;
      const jr = mean(jitterRawSq.values());
      const jf = mean(jitterFiltSq.values());
      const frameAge = tick.sourceTimeMs != null ? now - tick.sourceTimeMs : null;

      return {
        delegate: delegate ?? null,
        inferenceMs: inference ? inference.inferenceMs : null,
        inferenceMsP50: quantile(iv, 0.5),
        inferenceMsP95: quantile(iv, 0.95),
        inferenceFps: spanMs > 0 ? ((it.length - 1) * 1000) / spanMs : null,
        frameAgeMs: frameAge,
        frameAgeSource: frameAge != null ? tick.sourceTimeKind : null,
        detectionRate: mean(detected.values()),
        handsDetected,
        jitterRawPx: jr == null ? null : Math.sqrt(jr),
        jitterFilteredPx: jf == null ? null : Math.sqrt(jf),
        filterOffsetPx: mean(offset.values()),
        framesSkippedBusy: schedulerStats.framesSkippedBusy,
        framesSkippedIdle: schedulerStats.framesSkippedIdle,
        relabels: counters.relabels,
        trackRestarts: counters.trackRestarts,
        rejectedObservations: counters.rejectedObservations,
        timestampCorrections: schedulerStats.timestampCorrections,
        inferenceErrors: counters.inferenceErrors,
      };
    },
    /** @param {AppConfig['metrics']} c */
    setConfig(c) {
      windowMs = c.windowMs;
      stillSpeedFh = c.stillSpeedFh;
    },
    reset() {
      for (const w of [inferMs, detected, jitterRawSq, jitterFiltSq, offset]) w.clear();
      counters.relabels = 0;
      counters.trackRestarts = 0;
      counters.rejectedObservations = 0;
      counters.inferenceErrors = 0;
      prev.Left = null;
      prev.Right = null;
      slotHadTrack.Left = false;
      slotHadTrack.Right = false;
    },
  };
}

// Frame Scheduler (CONTRACT.md §7). One inference in flight at most; a frame that arrives while
// busy is SKIPPED and counted, never queued, so latency cannot pile up.
// Prefers requestVideoFrameCallback (fires once per new decoded frame, gives frame times);
// falls back to requestAnimationFrame and de-duplicates frames by video.currentTime.

import { nextMonotonicTimestamp } from '../contract/index.js';

/** @typedef {import('../contract/types.js').FrameTick} FrameTick */
/** @typedef {import('../contract/types.js').AppConfig} AppConfig */

/**
 * Pick the best frame time available, in the performance.now() domain.
 * captureTime: WebRTC capture (best). presentationTime: frame handed to compositor. Else callback time.
 * @param {number} now
 * @param {any} [meta]  VideoFrameCallbackMetadata
 * @returns {{sourceTimeMs: number, sourceTimeKind: 'capture'|'presentation'|'callback'}}
 */
export function pickFrameTime(now, meta) {
  if (meta && Number.isFinite(meta.captureTime) && meta.captureTime > 0) {
    return { sourceTimeMs: meta.captureTime, sourceTimeKind: 'capture' };
  }
  if (meta && Number.isFinite(meta.presentationTime) && meta.presentationTime > 0) {
    return { sourceTimeMs: meta.presentationTime, sourceTimeKind: 'presentation' };
  }
  return { sourceTimeMs: now, sourceTimeKind: 'callback' };
}

/**
 * @param {HTMLVideoElement} video
 * @param {(tick: FrameTick) => Promise<void>} onFrame
 * @param {AppConfig['scheduler']} cfg
 * @param {{now?: () => number, raf?: (cb: FrameRequestCallback) => number, caf?: (id: number) => void, doc?: {hidden: boolean}}} [env]
 */
export function createFrameScheduler(video, onFrame, cfg, env = {}) {
  const now = env.now ?? (() => performance.now());
  const raf = env.raf ?? ((cb) => requestAnimationFrame(cb));
  const caf = env.caf ?? ((id) => cancelAnimationFrame(id));
  const doc = env.doc ?? globalThis.document;
  const useRvfc = typeof (/** @type {any} */ (video).requestVideoFrameCallback) === 'function';

  let running = false;
  let busy = false;
  /** @type {number | null} */
  let handle = null;
  let frameId = 0;
  /** @type {number | null} */
  let lastTs = null;
  let lastMediaTime = -1;
  /** @type {number | null} */
  let idleSince = null;
  let lastRunAt = -Infinity;
  const stats = { framesSkippedBusy: 0, framesSkippedIdle: 0, timestampCorrections: 0, badTimestamps: 0 };

  function schedule() {
    if (!running) return;
    handle = useRvfc
      ? /** @type {any} */ (video).requestVideoFrameCallback(onVideoFrame)
      : raf((t) => onVideoFrame(t, null));
  }

  function cancel() {
    if (handle === null) return;
    if (useRvfc) /** @type {any} */ (video).cancelVideoFrameCallback(handle);
    else caf(handle);
    handle = null;
  }

  /** @param {number} cbNow @param {any} meta */
  function onVideoFrame(cbNow, meta) {
    handle = null;
    if (!running) return;
    if (doc?.hidden) {
      stop();
      return;
    }
    schedule(); // keep listening; the work below never blocks the next callback registration

    const fw = video.videoWidth;
    const fh = video.videoHeight;
    if (video.readyState < 2 || !fw || !fh) return;

    if (!useRvfc) {
      // rAF fires per display refresh, not per video frame: skip repeats of the same frame.
      const mt = video.currentTime;
      if (mt === lastMediaTime) return;
      lastMediaTime = mt;
    }

    if (busy) {
      stats.framesSkippedBusy += 1;
      return;
    }

    const t = now();
    if (idleSince !== null && t - idleSince >= cfg.idleAfterMs && t - lastRunAt < cfg.idleIntervalMs) {
      stats.framesSkippedIdle += 1;
      return;
    }

    const { sourceTimeMs, sourceTimeKind } = pickFrameTime(Number.isFinite(cbNow) ? cbNow : t, meta);
    const mono = nextMonotonicTimestamp(lastTs, sourceTimeMs);
    if (mono === null) {
      stats.badTimestamps += 1;
      return;
    }
    if (mono.corrected) stats.timestampCorrections += 1;
    lastTs = mono.timestampMs;
    lastRunAt = t;
    frameId += 1;

    /** @type {FrameTick} */
    const tick = {
      frameId,
      timestampMs: mono.timestampMs,
      sourceTimeMs,
      sourceTimeKind,
      frameWidth: fw,
      frameHeight: fh,
    };
    busy = true;
    Promise.resolve()
      .then(() => onFrame(tick))
      .catch((e) => console.error('[scheduler] onFrame failed', e))
      .finally(() => {
        busy = false;
      });
  }

  function start() {
    if (running) return;
    running = true;
    lastMediaTime = -1;
    schedule();
  }

  function stop() {
    running = false;
    cancel();
  }

  return {
    start,
    stop,
    isRunning: () => running,
    /** @param {boolean} idle */
    setIdle(idle) {
      if (!idle) idleSince = null;
      else if (idleSince === null) idleSince = now();
    },
    getStats: () => ({
      framesSkippedBusy: stats.framesSkippedBusy,
      framesSkippedIdle: stats.framesSkippedIdle,
      timestampCorrections: stats.timestampCorrections,
    }),
    /** Not in the contract interface: for the dashboard only. */
    getMode: () => (useRvfc ? 'requestVideoFrameCallback' : 'requestAnimationFrame'),
  };
}

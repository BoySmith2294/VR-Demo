// Gesture engine (CONTRACT.md §11.2–11.3; owner Backend). Pure state machine over published TrackingFrames.
// No DOM, no MediaPipe, no clock: the only time is frame.timestampMs.
//
// Per slot (Left / Right), keyed by the slot's trackId:
//   - only observed frames (isObserved === true) count; a non-observed frame cuts the confirm run
//     and ends every active gesture of that slot in the same update;
//   - only TRACKED frames are classified / confirm / start; a LOW_CONFIDENCE frame cuts the confirm run and
//     freezes an active gesture as is (no end, no pose change, no fist_hold start);
//   - a trackId change in the slot ends the old track's gestures (event carries the OLD trackId), then
//     counting starts from zero for the new track;
//   - 'start' after cfg.confirmFrames consecutive observed frames with the same pose (latch: one start until
//     its end); the frame that releases a pose is the first frame of the next confirm run;
//   - cooldown per (slot, name): no 'start' of N before end(N).atMs + cooldownMs; a run confirmed inside the
//     cooldown waits and starts on the first frame after it, if the pose is still held;
//   - fist_hold starts once when fist has been active >= fistHoldMs and always ends with (before) fist.
// Order in one update(): Left then Right; per slot all 'end' before any 'start'; fist_hold:end before fist:end.
//
// update() is atomic: both slots are computed into new state first and committed only if nothing threw,
// so an error (bad frame, timestamp going back) leaves the engine exactly as before.

import { computeHandFeatures as defaultComputeHandFeatures, classifyPose as defaultClassifyPose } from './features.js';
import { deriveConfig } from './config.js';

/** @typedef {import('../contract/types.js').TrackingFrame} TrackingFrame */
/** @typedef {import('../contract/types.js').HandOutput} HandOutput */
/** @typedef {import('../contract/types.js').GestureEvent} GestureEvent */
/** @typedef {import('./config.js').GestureConfig} GestureConfig  values + keys owned by Data (config.js) */
/** @typedef {import('../contract/types.js').ActiveGesture} ActiveGesture */

const SLOTS = /** @type {const} */ (['Left', 'Right']);
const POSES = Object.freeze(['pinch', 'fist', 'open_palm']);
const NAMES = Object.freeze([...POSES, 'fist_hold']);

/**
 * @typedef {Object} Run  confirm run of one pose on one slot+track
 * @property {string} pose
 * @property {number} count
 * @property {number} firstMs
 * @property {number} minConf
 * @property {boolean} blocked  already counted once in cooldownBlocked
 */
/**
 * @typedef {Object} SlotState
 * @property {number|null} trackId  track the run/prevPose/active belong to (null = none)
 * @property {string} prevPose  classifyPose result of the previous observed frame of this track
 * @property {Run|null} run
 * @property {Readonly<ActiveGesture>|null} active
 * @property {number} [leaving]  observed frames in a row of another pose while `active` runs (cfg.releaseFrames)
 * @property {Readonly<Record<string, number>>} cooldownUntil  per name, ms
 */

/** @returns {SlotState} */
const emptySlot = () => ({ trackId: null, prevPose: 'none', run: null, active: null, leaving: 0, cooldownUntil: Object.freeze({}) });

const emptyMetrics = () => ({
  frames: 0,
  starts: { pinch: 0, fist: 0, open_palm: 0, fist_hold: 0 },
  endsReleased: 0,
  endsLost: 0,
  cooldownBlocked: 0,
  suppressedNotObserved: 0,
  suppressedLowConfidence: 0,
  eventsEmitted: 0,
  lastConfirmDelayMs: /** @type {number|null} */ (null),
});

/**
 * @param {Readonly<GestureConfig>} cfg  e.g. DEFAULT_GESTURE_CONFIG
 * @param {{computeHandFeatures?: Function, classifyPose?: Function}} [deps]
 */
export function createGestureEngine(cfg, deps = {}) {
  const baseCfg = deriveConfig(cfg, null); // validates keys/ranges, returns cfg itself
  const computeHandFeatures = deps.computeHandFeatures ?? defaultComputeHandFeatures;
  const classifyPose = deps.classifyPose ?? defaultClassifyPose;
  if (typeof computeHandFeatures !== 'function' || typeof classifyPose !== 'function') {
    throw new TypeError('createGestureEngine: deps.computeHandFeatures and deps.classifyPose must be functions');
  }

  let config = baseCfg;
  /** @type {{Left: SlotState, Right: SlotState}} */
  let slots = { Left: emptySlot(), Right: emptySlot() };
  /** @type {number|null} */
  let lastTs = null;
  let metrics = emptyMetrics();
  let activeView = freezeActive(slots);

  return {
    /** @param {TrackingFrame} frame */
    update(frame) {
      checkFrame(frame);
      const ts = frame.timestampMs;
      if (lastTs !== null && ts < lastTs) {
        throw new RangeError(`gesture.update: timestampMs went back (${ts} < ${lastTs})`);
      }
      const m = cloneMetrics(metrics);
      m.frames++;
      /** @type {GestureEvent[]} */
      const events = [];
      /** @type {{Left: SlotState, Right: SlotState}} */
      const next = { Left: slots.Left, Right: slots.Right };
      for (const slot of SLOTS) {
        const hand = slot === 'Left' ? frame.left : frame.right;
        next[slot] = stepSlot(slot, slots[slot], hand, frame, config, { computeHandFeatures, classifyPose }, events, m);
      }
      // commit (nothing above threw)
      m.eventsEmitted += events.length;
      slots = next;
      lastTs = ts;
      metrics = m;
      activeView = freezeActive(slots);
      return Object.freeze(events);
    },

    getActive() {
      return activeView;
    },

    /** @param {{openPinchRatio: number} | null} calibration */
    setCalibration(calibration) {
      config = deriveConfig(baseCfg, calibration); // throws on a bad calibration, config unchanged then
    },

    reset() {
      slots = { Left: emptySlot(), Right: emptySlot() };
      lastTs = null;
      metrics = emptyMetrics();
      activeView = freezeActive(slots);
    },

    getMetrics() {
      const m = cloneMetrics(metrics);
      return Object.freeze({ ...m, suppressedByCooldown: m.cooldownBlocked, starts: Object.freeze(m.starts) });
    },
  };
}

/**
 * One slot, one frame. Returns the new slot state; pushes events and counts into `events`/`m`.
 * Never mutates `prev`.
 * @param {'Left'|'Right'} slot
 * @param {SlotState} prev
 * @param {HandOutput} hand
 * @param {TrackingFrame} frame
 * @param {Readonly<GestureConfig>} cfg
 * @param {{computeHandFeatures: Function, classifyPose: Function}} fns
 * @param {GestureEvent[]} events
 * @param {ReturnType<typeof emptyMetrics>} m
 * @returns {SlotState}
 */
function stepSlot(slot, prev, hand, frame, cfg, fns, events, m) {
  const ts = frame.timestampMs;
  /** @type {SlotState} */
  const s = { ...prev };
  const ends = [];
  const starts = [];

  const endActive = (/** @type {'released'|'lost'} */ why) => {
    const a = /** @type {Readonly<ActiveGesture>} */ (s.active);
    if (a.fistHold) ends.push(makeEvent('fist_hold', slot, a.trackId, 'end', ts, a.confidence));
    ends.push(makeEvent(a.name, slot, a.trackId, 'end', ts, a.confidence));
    const n = a.fistHold ? 2 : 1;
    if (why === 'released') m.endsReleased += n;
    else m.endsLost += n;
    s.cooldownUntil = Object.freeze({ ...s.cooldownUntil, [a.name]: ts + cfg.cooldownMs });
    s.active = null;
  };

  if (hand.isObserved !== true) {
    // Rule 1: held / LOST data never starts anything; active gestures end now.
    if (s.active) endActive('lost');
    if (Array.isArray(hand.landmarks) && hand.landmarks.length > 0) m.suppressedNotObserved++;
    s.trackId = null;
    s.prevPose = 'none';
    s.run = null;
    events.push(...ends);
    return s;
  }

  if (s.trackId !== hand.trackId) {
    // Rule 4: different track in this slot (new hand, relabel, return after LOST) -> old one ends.
    if (s.active) endActive('lost');
    s.trackId = hand.trackId;
    s.prevPose = 'none';
    s.run = null;
  }

  if (hand.state !== 'TRACKED') {
    // Rule 1b (Dev Lead, Architect #4): observed but LOW_CONFIDENCE (crossing / unsure label) never starts
    // anything and is not classified: the confirm run is cut, an active gesture stays as it is (no end, no
    // change, no fist_hold start). Back on TRACKED, classification resumes with prevPose = the held gesture.
    m.suppressedLowConfidence++;
    s.run = null;
    s.prevPose = s.active ? s.active.name : 'none';
    events.push(...ends);
    return s;
  }

  const features = fns.computeHandFeatures(hand.landmarks, { aspect: frame.frameWidth / frame.frameHeight });
  const pose = fns.classifyPose(features, s.prevPose, cfg);
  if (pose !== 'none' && !POSES.includes(pose)) {
    throw new TypeError(`gesture.update: classifyPose returned ${String(pose)}`);
  }
  s.prevPose = pose;
  const conf = clamp01(hand.confidence);

  // Rule 2b (ขั้น 30): a gesture ends after cfg.releaseFrames observed frames in a row of another pose, the way it
  // starts after confirmFrames. One misread frame (a pinch read open for a frame) then does not drop what it carries.
  // The next pose counts its confirm run meanwhile, so waiting for the end does not also delay the next start.
  if (s.active && pose !== s.active.name) {
    const leaving = (s.leaving ?? 0) + 1;
    if (leaving >= cfg.releaseFrames) {
      s.leaving = 0;
      endActive('released');
    } else s.leaving = leaving;
  } else {
    s.leaving = 0;
    if (s.active) s.run = null;
  }

  if (!s.active || pose !== s.active.name) {
    if (pose === 'none') {
      s.run = null;
    } else if (s.run && s.run.pose === pose) {
      s.run = { ...s.run, count: s.run.count + 1, minConf: Math.min(s.run.minConf, conf) };
    } else {
      s.run = { pose, count: 1, firstMs: ts, minConf: conf, blocked: false };
    }
    if (!s.active && s.run && s.run.count >= cfg.confirmFrames) {
      const until = s.cooldownUntil[pose];
      if (until !== undefined && ts < until) {
        if (!s.run.blocked) {
          m.cooldownBlocked++;
          s.run = { ...s.run, blocked: true };
        }
      } else {
        s.active = Object.freeze({ name: pose, trackId: /** @type {number} */ (hand.trackId), sinceMs: ts, confidence: s.run.minConf, fistHold: false });
        starts.push(makeEvent(pose, slot, s.active.trackId, 'start', ts, s.run.minConf));
        m.starts[pose]++;
        m.lastConfirmDelayMs = ts - s.run.firstMs;
        s.run = null;
      }
    }
  }

  const a = s.active;
  if (a && a.name === 'fist' && !a.fistHold && ts - a.sinceMs >= cfg.fistHoldMs) {
    s.active = Object.freeze({ ...a, fistHold: true });
    starts.push(makeEvent('fist_hold', slot, a.trackId, 'start', ts, a.confidence));
    m.starts.fist_hold++;
  }

  events.push(...ends, ...starts);
  return s;
}

/** @returns {GestureEvent} */
function makeEvent(name, hand, trackId, phase, atMs, confidence) {
  return Object.freeze({ v: 1, name, hand, trackId, phase, atMs, confidence, source: 'observed' });
}

function clamp01(v) {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}

function cloneMetrics(m) {
  return { ...m, starts: { ...m.starts } };
}

/** @param {{Left: SlotState, Right: SlotState}} slots */
function freezeActive(slots) {
  return Object.freeze({ Left: slots.Left.active, Right: slots.Right.active });
}

/** @param {unknown} frame */
function checkFrame(frame) {
  if (frame === null || typeof frame !== 'object') throw new TypeError('gesture.update: frame must be an object');
  const f = /** @type {Record<string, any>} */ (frame);
  if (typeof f.timestampMs !== 'number' || !Number.isFinite(f.timestampMs)) {
    throw new TypeError(`gesture.update: frame.timestampMs must be a finite number, got ${String(f.timestampMs)}`);
  }
  if (!(f.frameWidth > 0) || !(f.frameHeight > 0)) {
    throw new RangeError(`gesture.update: frameWidth/frameHeight must be > 0, got ${f.frameWidth}x${f.frameHeight}`);
  }
  if (f.left?.handedness !== 'Left' || f.right?.handedness !== 'Right') {
    throw new TypeError("gesture.update: frame.left/right must be the 'Left'/'Right' hand slots");
  }
  for (const h of [f.left, f.right]) {
    if (h.isObserved === true && typeof h.trackId !== 'number') {
      throw new TypeError(`gesture.update: observed ${h.handedness} hand has no numeric trackId`);
    }
  }
}

export const GESTURE_NAMES = NAMES;

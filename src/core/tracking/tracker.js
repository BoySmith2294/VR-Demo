// Hand tracker = association + temporal validation + landmark filter + state machine + recovery
// (CONTRACT.md §6, §7; owner Backend). Owns all identity state; consumers only see TrackerResult.
//
// Dependencies are injected so this module never constructs Data's filter or validator itself:
//   createHandTracker(cfg, { createLandmarkFilter, checkPlausibility })
// The orchestrator passes the real ones from src/core/filter and src/core/validation.
//
// Event semantics (what MetricsCollector counts):
//   CREATED        new trackId (field `to` = first state, `slot`)            -> trackRestarts
//   STATE_CHANGED  live -> live state change (`from`, `to`, `slot`)
//   RELABELED      live track moved slot, trackId kept (`slot` = new slot)   -> relabels
//   ENDED          live -> LOST (`from`, `to`='LOST', `slot`, `reason` if a reset caused it)
//   REJECTED       matched observation failed checkPlausibility (`reason`)   -> rejectedObservations

import { HAND_STATES, HANDEDNESS, TRACK_EVENT_TYPES } from '../contract/constants.js';
import { computePalmCenter } from '../contract/geometry.js';
import { createEmptyHandOutput, isObservedState } from '../contract/hand.js';
import { associate } from '../association/associate.js';
import { nextHandState } from './state.js';

/** @typedef {import('../contract/types.js').Detection} Detection */
/** @typedef {import('../contract/types.js').FrameTick} FrameTick */
/** @typedef {import('../contract/types.js').HandOutput} HandOutput */
/** @typedef {import('../contract/types.js').HandState} HandState */
/** @typedef {import('../contract/types.js').Handedness} Handedness */
/** @typedef {import('../contract/types.js').HandTracker} HandTracker */
/** @typedef {import('../contract/types.js').LandmarkFilter} LandmarkFilter */
/** @typedef {import('../contract/types.js').Point3} Point3 */
/** @typedef {import('../contract/types.js').ResetReason} ResetReason */
/** @typedef {import('../contract/types.js').TrackEvent} TrackEvent */
/** @typedef {import('../contract/types.js').TrackerResult} TrackerResult */
/** @typedef {import('../contract/types.js').TrackSnapshot} TrackSnapshot */
/** @typedef {import('../contract/types.js').ValidationApi} ValidationApi */
/** @typedef {import('../contract/config.js').AppConfig} AppConfig */

/**
 * @typedef {Object} TrackerDeps
 * @property {(params: AppConfig['filter']) => LandmarkFilter} createLandmarkFilter
 * @property {ValidationApi['checkPlausibility']} checkPlausibility
 */

/**
 * Internal live track. Lives in exactly one slot; removed from the slot when it ends.
 * @typedef {Object} Track
 * @property {number} trackId
 * @property {Handedness} slot
 * @property {HandState} state  Never LOST while in a slot.
 * @property {LandmarkFilter} filter
 * @property {number} disagreeVotes  Consecutive confident handedness votes for the other slot.
 * @property {number} confidence  handednessScore of the last accepted observation.
 * @property {ReadonlyArray<Point3>} landmarks  Filtered, frozen.
 * @property {ReadonlyArray<Point3>} rawLandmarks  Frozen copy of the detection.
 * @property {ReadonlyArray<Point3> | null} worldLandmarks
 * @property {{name: string, score: number} | null} [gesture]  Pretrained classifier's pose of the last observation.
 * @property {Readonly<Point3>} palmCenter  Of filtered landmarks.
 * @property {Readonly<Point3>} velocity  Of filtered palmCenter, normalized units / s.
 * @property {number} lastSeenTimestamp
 * @property {boolean} [spikeHeld]  The last observation's shape jumped and was held back one frame (SHAPE_SPIKE).
 */

const { LOST } = HAND_STATES;
const { LEFT, RIGHT } = HANDEDNESS;
/** @type {ReadonlyArray<Handedness>} */
const SLOTS = Object.freeze([LEFT, RIGHT]);
const ZERO = Object.freeze({ x: 0, y: 0, z: 0 });

/**
 * ขั้น 31: a one-frame jump of the hand's shape larger than this is held back one frame (see ingest). Mean move of the
 * five fingertips relative to the wrist, in wrist -> middle-knuckle lengths. Chosen on the synthetic sweep
 * (docs/qa/evidence/m31-stability-sweep): point noise of 0.3 % + 0.2 % of the frame stays under 0.075, a pinch read
 * as open jumps 0.24, a fist read as open 1.06. NOT measured on a camera.
 */
export const SHAPE_SPIKE = 0.15;
const TIPS = [4, 8, 12, 16, 20];
/** How far the hand's shape moved from a to b (see SHAPE_SPIKE). @param {ReadonlyArray<{x: number, y: number}>} a @param {ReadonlyArray<{x: number, y: number}>} b */
export function shapeJump(a, b) {
  const len = Math.hypot(b[9].x - b[0].x, b[9].y - b[0].y) || 1e-6;
  let s = 0;
  for (const i of TIPS) s += Math.hypot(b[i].x - b[0].x - (a[i].x - a[0].x), b[i].y - b[0].y - (a[i].y - a[0].y));
  return s / TIPS.length / len;
}

/** @param {Handedness} s @returns {Handedness} */
const otherSlot = (s) => (s === LEFT ? RIGHT : LEFT);

/**
 * @param {AppConfig} cfg
 * @param {TrackerDeps} deps
 * @returns {HandTracker}
 */
export function createHandTracker(cfg, deps) {
  if (!deps || typeof deps.createLandmarkFilter !== 'function' || typeof deps.checkPlausibility !== 'function') {
    throw new TypeError('createHandTracker(cfg, deps): deps.createLandmarkFilter and deps.checkPlausibility are required');
  }
  let config = cfg;
  let nextTrackId = 1;
  /** @type {Record<Handedness, Track | null>} */
  const slots = { Left: null, Right: null };
  /** Last ended track per slot, for the LOST output. @type {Record<Handedness, {trackId: number, lastSeenTimestamp: number} | null>} */
  const ended = { Left: null, Right: null };
  /** @type {number | null} */
  let lastUpdateTs = null;
  /** @type {{w: number, h: number} | null} */
  let frameSize = null;

  /**
   * @param {Handedness} slot
   * @param {number} ts
   * @param {TrackEvent[]} events
   * @param {ResetReason} [reason]
   */
  function endTrack(slot, ts, events, reason) {
    const t = /** @type {Track} */ (slots[slot]);
    /** @type {TrackEvent} */
    const ev = { type: TRACK_EVENT_TYPES.ENDED, trackId: t.trackId, timestampMs: ts, from: t.state, to: LOST, slot };
    if (reason) ev.reason = reason;
    events.push(ev);
    ended[slot] = { trackId: t.trackId, lastSeenTimestamp: t.lastSeenTimestamp };
    slots[slot] = null;
  }

  /**
   * Store an accepted observation on the track.
   * @param {Track} t
   * @param {Detection} det
   * @param {number} ts
   * @param {boolean} resetFilter
   */
  function ingest(t, det, ts, resetFilter) {
    if (resetFilter) t.filter.reset();
    const raw = freezePoints(det.landmarks);
    // ขั้น 31: a hand shape that jumps in one frame (MediaPipe misreads a pinch as open for a frame) waits one frame
    // before it is smoothed in: meanwhile the last shape moves along with the wrist. A real change is still there on the
    // next frame and goes in then. rawLandmarks stay the camera's own points.
    const prev = !resetFilter && !t.spikeHeld && t.rawLandmarks?.length === 21 && raw.length === 21 ? t.rawLandmarks : null;
    t.spikeHeld = !!prev && shapeJump(prev, raw) > SHAPE_SPIKE;
    const input = t.spikeHeld && prev ? prev.map((p) => ({ x: p.x + raw[0].x - prev[0].x, y: p.y + raw[0].y - prev[0].y, z: p.z + raw[0].z - prev[0].z })) : raw;
    const filtered = freezePoints(t.filter.apply(input, ts));
    const palm = Object.freeze(computePalmCenter(filtered));
    let velocity = ZERO;
    if (t.palmCenter) {
      const dtS = (ts - t.lastSeenTimestamp) / 1000;
      velocity = Object.freeze({
        x: (palm.x - t.palmCenter.x) / dtS,
        y: (palm.y - t.palmCenter.y) / dtS,
        z: (palm.z - t.palmCenter.z) / dtS,
      });
    }
    t.rawLandmarks = raw;
    t.landmarks = filtered;
    t.worldLandmarks = det.worldLandmarks ? freezePoints(det.worldLandmarks) : null;
    t.palmCenter = palm;
    t.velocity = velocity;
    t.confidence = det.handednessScore;
    t.gesture = det.gesture ?? null;
    t.lastSeenTimestamp = ts;
  }

  /** @param {Track} t @returns {TrackSnapshot} */
  function snapshotOf(t) {
    return {
      trackId: t.trackId,
      handedness: t.slot,
      state: t.state,
      palmCenter: t.palmCenter,
      wrist: t.landmarks[0],
      velocity: t.velocity,
      lastSeenTimestamp: t.lastSeenTimestamp,
    };
  }

  /**
   * Slot plan for detections that matched no track. Up to 2 candidates x 2 slots: try every
   * injective placement, place as many as possible, then lowest cost:
   *   free slot = 0, displace a live track NOT observed this frame = 1,
   *   confident label disagrees with slot = +2 + score.
   * Ranking: free+label ok < displace in label slot < free but label disagrees < displace elsewhere.
   * @param {Detection[]} cands  in canonical order
   * @param {Set<number>} observedIds
   * @returns {Array<{det: Detection, slot: Handedness}>}
   */
  function planNewTracks(cands, observedIds) {
    const open = SLOTS.filter((s) => slots[s] === null || !observedIds.has(/** @type {Track} */ (slots[s]).trackId));
    const minVote = config.handedness.minVoteScore;
    /** @param {Detection} d @param {Handedness} s */
    const cost = (d, s) =>
      (slots[s] === null ? 0 : 1) +
      (d.handedness !== null && d.handednessScore >= minVote && d.handedness !== s ? 2 + d.handednessScore : 0);

    /** @type {{plan: Array<{det: Detection, slot: Handedness}>, cost: number} | null} */
    let best = null;
    /** @param {number} i @param {Array<{det: Detection, slot: Handedness}>} plan @param {Set<Handedness>} used @param {number} c */
    const walk = (i, plan, used, c) => {
      if (i === cands.length) {
        if (!best || plan.length > best.plan.length || (plan.length === best.plan.length && c < best.cost)) {
          best = { plan: plan.slice(), cost: c };
        }
        return;
      }
      for (const s of open) {
        if (used.has(s)) continue;
        used.add(s);
        plan.push({ det: cands[i], slot: s });
        walk(i + 1, plan, used, c + cost(cands[i], s));
        plan.pop();
        used.delete(s);
      }
      walk(i + 1, plan, used, c); // not placed (no slot left)
    };
    walk(0, [], new Set(), 0);
    return best ? /** @type {{plan: Array<{det: Detection, slot: Handedness}>}} */ (best).plan : [];
  }

  /**
   * Handedness voting and relabel. Only confident, non-conflicting labels vote, and only on
   * non-ambiguous frames. A track changes slot after relabelAfterFrames consecutive votes for
   * the other slot, if that slot is empty or its track also wants to swap.
   * @param {Map<number, Detection>} observed
   * @param {ReadonlyArray<Detection>} detections
   * @param {boolean} ambiguous
   * @param {number} ts
   * @param {TrackEvent[]} events
   */
  function voteAndRelabel(observed, detections, ambiguous, ts, events) {
    const { minVoteScore, relabelAfterFrames } = config.handedness;
    const isVote = (/** @type {Detection} */ d) => d.handedness !== null && d.handednessScore >= minVoteScore;
    const labels = detections.filter(isVote).map((d) => d.handedness);
    const labelConflict = labels.length !== new Set(labels).size; // two hands claim the same side
    if (!ambiguous && !labelConflict) {
      for (const s of SLOTS) {
        const t = slots[s];
        const d = t && observed.get(t.trackId);
        if (!t || !d || !isVote(d)) continue;
        t.disagreeVotes = d.handedness === t.slot ? 0 : t.disagreeVotes + 1;
      }
    }
    const L = slots.Left;
    const R = slots.Right;
    const wantL = !!L && L.disagreeVotes >= relabelAfterFrames;
    const wantR = !!R && R.disagreeVotes >= relabelAfterFrames;
    /** @param {Track} t @param {Handedness} to */
    const move = (t, to) => {
      t.slot = to;
      t.disagreeVotes = 0;
      events.push({ type: TRACK_EVENT_TYPES.RELABELED, trackId: t.trackId, timestampMs: ts, slot: to });
    };
    if (wantL && wantR) {
      slots.Left = R;
      slots.Right = L;
      move(/** @type {Track} */ (L), RIGHT);
      move(/** @type {Track} */ (R), LEFT);
    } else if (wantL && !R) {
      slots.Right = L;
      slots.Left = null;
      move(/** @type {Track} */ (L), RIGHT);
    } else if (wantR && !L) {
      slots.Left = R;
      slots.Right = null;
      move(/** @type {Track} */ (R), LEFT);
    }
  }

  /** @param {Handedness} slot @param {number} ts @returns {HandOutput} */
  function outputFor(slot, ts) {
    const t = slots[slot];
    if (!t) {
      const e = ended[slot];
      const empty = createEmptyHandOutput(slot);
      if (e) {
        empty.trackId = e.trackId;
        empty.lastSeenTimestamp = e.lastSeenTimestamp;
        empty.ageMs = ts - e.lastSeenTimestamp;
      }
      return Object.freeze(empty);
    }
    const observed = isObservedState(t.state);
    return /** @type {HandOutput} */ (
      Object.freeze({
        trackId: t.trackId,
        handedness: slot,
        state: t.state,
        isObserved: observed,
        confidence: observed ? t.confidence : 0,
        landmarks: t.landmarks,
        rawLandmarks: t.rawLandmarks,
        worldLandmarks: t.worldLandmarks,
        gesture: observed ? t.gesture : null,
        wrist: t.landmarks[0],
        palmCenter: t.palmCenter,
        velocity: t.velocity,
        lastSeenTimestamp: t.lastSeenTimestamp,
        ageMs: ts - t.lastSeenTimestamp,
      })
    );
  }

  /** @param {number} ts @param {TrackEvent[]} events @returns {TrackerResult} */
  function result(ts, events) {
    return { left: outputFor(LEFT, ts), right: outputFor(RIGHT, ts), events };
  }

  return {
    update(detections, tick) {
      const ts = tick.timestampMs;
      if (!Number.isFinite(ts)) throw new RangeError(`tracker.update: non-finite timestamp ${ts}`);
      if (lastUpdateTs !== null && !(ts > lastUpdateTs)) {
        throw new RangeError(`tracker.update: timestamp ${ts} not after ${lastUpdateTs} (use nextMonotonicTimestamp)`);
      }
      if (!(tick.frameWidth > 0 && tick.frameHeight > 0)) {
        throw new RangeError(`tracker.update: bad frame size ${tick.frameWidth}x${tick.frameHeight}`);
      }
      /** @type {TrackEvent[]} */
      const events = [];

      const resized = frameSize !== null && (frameSize.w !== tick.frameWidth || frameSize.h !== tick.frameHeight);
      if (resized && config.tracking.resetOnFrameResize) {
        for (const s of SLOTS) if (slots[s]) endTrack(s, ts, events, 'FRAME_RESIZED');
      }
      frameSize = { w: tick.frameWidth, h: tick.frameHeight };
      lastUpdateTs = ts;
      const aspect = tick.frameWidth / tick.frameHeight;

      // Rule 1 first, so an expired track can neither be matched nor keep its id.
      for (const s of SLOTS) {
        const t = slots[s];
        if (t && ts - t.lastSeenTimestamp >= config.tracking.recoveryTimeoutMs) endTrack(s, ts, events);
      }

      /** @type {Track[]} */
      const live = SLOTS.map((s) => slots[s]).filter((t) => t !== null);
      const snapshots = live.map(snapshotOf);
      const assoc = associate(snapshots, detections, ts, aspect, config.association);

      /** @type {Map<number, Detection>} trackId -> accepted detection */
      const observed = new Map();
      for (const m of assoc.matches) {
        const det = detections[m.detectionIndex];
        const snap = /** @type {TrackSnapshot} */ (snapshots.find((s) => s.trackId === m.trackId));
        const check = deps.checkPlausibility(det, snap, ts, aspect, config.validation);
        if (check.ok) {
          observed.set(m.trackId, det);
        } else {
          events.push({ type: TRACK_EVENT_TYPES.REJECTED, trackId: m.trackId, timestampMs: ts, reason: check.reason });
        }
      }

      for (const t of live) {
        const det = observed.get(t.trackId);
        const tr = nextHandState(
          t.state,
          { observed: !!det, confidence: det ? det.handednessScore : 0, ambiguous: assoc.ambiguous, gapMs: ts - t.lastSeenTimestamp },
          config.tracking,
        );
        if (tr.newTrack || tr.state === LOST) {
          // Expired tracks were ended above, so a live track can only stay live here.
          throw new Error(`tracker invariant: live track ${t.trackId} got ${tr.state}/newTrack=${tr.newTrack}`);
        }
        if (det) ingest(t, det, ts, tr.resetFilter);
        if (tr.state !== t.state) {
          events.push({ type: TRACK_EVENT_TYPES.STATE_CHANGED, trackId: t.trackId, timestampMs: ts, from: t.state, to: tr.state, slot: t.slot });
          t.state = tr.state;
        }
      }

      voteAndRelabel(observed, detections, assoc.ambiguous, ts, events);

      // Unmatched detections start new tracks. Rejected ones were matched, so never get here.
      const cands = assoc.unmatchedDetectionIndices
        .map((i) => detections[i])
        .sort((a, b) => b.handednessScore - a.handednessScore || a.palmCenter.x - b.palmCenter.x || a.palmCenter.y - b.palmCenter.y);
      for (const { det, slot } of planNewTracks(cands, new Set(observed.keys()))) {
        if (slots[slot]) endTrack(slot, ts, events); // displaced: not observed this frame
        const tr = nextHandState(null, { observed: true, confidence: det.handednessScore, ambiguous: assoc.ambiguous, gapMs: null }, config.tracking);
        /** @type {Track} */
        const t = {
          trackId: nextTrackId++,
          slot,
          state: tr.state,
          filter: deps.createLandmarkFilter(config.filter),
          disagreeVotes: 0,
          confidence: 0,
          landmarks: [],
          rawLandmarks: [],
          worldLandmarks: null,
          palmCenter: /** @type {any} */ (null),
          velocity: ZERO,
          lastSeenTimestamp: ts,
        };
        ingest(t, det, ts, false);
        slots[slot] = t;
        events.push({ type: TRACK_EVENT_TYPES.CREATED, trackId: t.trackId, timestampMs: ts, to: t.state, slot });
      }

      return result(ts, events);
    },

    reset(reason, timestampMs) {
      if (!Number.isFinite(timestampMs)) throw new RangeError(`tracker.reset: non-finite timestamp ${timestampMs}`);
      if (lastUpdateTs !== null && timestampMs < lastUpdateTs) {
        throw new RangeError(`tracker.reset: timestamp ${timestampMs} before last update ${lastUpdateTs}`);
      }
      /** @type {TrackEvent[]} */
      const events = [];
      for (const s of SLOTS) if (slots[s]) endTrack(s, timestampMs, events, reason);
      return result(timestampMs, events);
    },

    setConfig(next) {
      config = next;
      for (const s of SLOTS) slots[s]?.filter.setParams(next.filter);
    },
  };
}

/** Frozen deep copy: published outputs may share these arrays across frames safely. */
/** @param {ReadonlyArray<Point3>} points @returns {ReadonlyArray<Point3>} */
function freezePoints(points) {
  return Object.freeze(points.map((p) => Object.freeze({ x: p.x, y: p.y, z: p.z })));
}

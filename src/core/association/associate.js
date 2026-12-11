// Hand association (CONTRACT.md §7, owner Backend). Pure: no state, no side effects.
// Identity comes from geometry + time + a weak handedness prior, never from MediaPipe array order.
// Limitations: docs/ASSOCIATION.md.

import { aspectDistance } from '../contract/geometry.js';

/** @typedef {import('../contract/types.js').TrackSnapshot} TrackSnapshot */
/** @typedef {import('../contract/types.js').Detection} Detection */
/** @typedef {import('../contract/types.js').AssociationResult} AssociationResult */
/** @typedef {import('../contract/types.js').AssociationMatch} AssociationMatch */
/** @typedef {import('../contract/config.js').AppConfig} AppConfig */

/**
 * @typedef {Object} PairCost
 * @property {number} geometric  Weighted mean of predicted palm / wrist distance, fh. The gate applies to this only.
 * @property {number} handednessPenalty  handednessWeight * score when the label disagrees with the track slot.
 * @property {number} total  geometric + handednessPenalty, fh. This is AssociationMatch.cost.
 * @property {boolean} feasible  geometric <= maxMatchDistanceFh.
 */

/**
 * Cost of explaining `det` with `track` at `timestampMs`.
 * Position is predicted with the track velocity over min(gap, maxPredictMs): the prediction
 * is used for matching only and never leaves this function.
 * @param {TrackSnapshot} track
 * @param {Detection} det
 * @param {number} timestampMs
 * @param {number} aspect  frameWidth / frameHeight
 * @param {AppConfig['association']} cfg
 * @returns {PairCost}
 */
export function pairCost(track, det, timestampMs, aspect, cfg) {
  const dtMs = Math.min(Math.max(timestampMs - track.lastSeenTimestamp, 0), cfg.maxPredictMs);
  const k = dtMs / 1000;
  const v = track.velocity;
  const predPalm = { x: track.palmCenter.x + v.x * k, y: track.palmCenter.y + v.y * k };
  const predWrist = { x: track.wrist.x + v.x * k, y: track.wrist.y + v.y * k };
  const dPalm = aspectDistance(predPalm, det.palmCenter, aspect);
  const dWrist = aspectDistance(predWrist, det.wrist, aspect);
  const geometric = (cfg.palmWeight * dPalm + cfg.wristWeight * dWrist) / (cfg.palmWeight + cfg.wristWeight);
  const handednessPenalty =
    det.handedness !== null && det.handedness !== track.handedness ? cfg.handednessWeight * det.handednessScore : 0;
  return {
    geometric,
    handednessPenalty,
    total: geometric + handednessPenalty,
    feasible: geometric <= cfg.maxMatchDistanceFh,
  };
}

/**
 * Match 0..2 detections to 0..2 live tracks.
 *
 * Every assignment (each track gets one unused feasible detection or nothing) is scored:
 *   total = Σ pair cost + unmatchedCost × (unmatched tracks + unmatched detections)
 *   pair cost = pair.total, or pair.geometric when the detection is contested
 *               (inside the gate of 2+ tracks: overlapping hands, labels unreliable)
 *   unmatchedCost = (maxMatchDistanceFh + handednessWeight) / 2
 * so any pair inside the gate is always cheaper than leaving both sides unmatched: the
 * handedness penalty can reorder pairs but can never veto a geometrically valid match.
 *
 * `ambiguous` = another assignment with the same number of matches but different pairs
 * costs less than ambiguityMarginFh more than the best (e.g. hands crossing).
 *
 * Order independence: detections are enumerated in a canonical order (by palm, then wrist
 * position) and tracks by trackId, so permuting the input arrays cannot change the result,
 * even on exact cost ties.
 *
 * @param {ReadonlyArray<TrackSnapshot>} tracks  Live tracks only (never LOST).
 * @param {ReadonlyArray<Detection>} detections
 * @param {number} timestampMs
 * @param {number} aspect
 * @param {AppConfig['association']} cfg
 * @returns {AssociationResult}
 */
export function associate(tracks, detections, timestampMs, aspect, cfg) {
  if (!(cfg.palmWeight + cfg.wristWeight > 0)) {
    throw new RangeError('association: palmWeight + wristWeight must be > 0');
  }
  if (!(Number.isFinite(aspect) && aspect > 0)) throw new RangeError(`association: bad aspect ${aspect}`);

  const trackOrder = tracks.map((_, i) => i).sort((a, b) => tracks[a].trackId - tracks[b].trackId);
  const detOrder = detections.map((_, i) => i).sort((a, b) => compareDetections(detections[a], detections[b]));

  /** @type {(PairCost)[][]} costs[trackIdx][detIdx], original indices */
  const costs = tracks.map((t) => detections.map((d) => pairCost(t, d, timestampMs, aspect, cfg)));
  // Contested detection = inside the gate of 2+ tracks, i.e. the hands overlap or nearly so.
  // That is exactly where MediaPipe handedness is least reliable, so its label is ignored and
  // prediction alone decides. Labels still choose between detections competing for one track.
  const contested = detections.map((_, d) => tracks.filter((_, t) => costs[t][d].feasible).length > 1);
  /** @param {number} t @param {number} d */
  const cost = (t, d) => (contested[d] ? costs[t][d].geometric : costs[t][d].total);
  const unmatchedCost = (cfg.maxMatchDistanceFh + cfg.handednessWeight) / 2;

  /** @type {{pairs: Array<[number, number]>, total: number}[]} */
  const assignments = [];
  /** @type {Array<[number, number]>} */
  const current = [];
  const usedDet = new Set();

  /** @param {number} ti position in trackOrder */
  const enumerate = (ti) => {
    if (ti === trackOrder.length) {
      let total = 0;
      for (const [t, d] of current) total += cost(t, d);
      const unmatched = tracks.length - current.length + (detections.length - current.length);
      assignments.push({ pairs: current.slice(), total: total + unmatchedCost * unmatched });
      return;
    }
    const t = trackOrder[ti];
    for (const d of detOrder) {
      if (usedDet.has(d) || !costs[t][d].feasible) continue;
      usedDet.add(d);
      current.push([t, d]);
      enumerate(ti + 1);
      current.pop();
      usedDet.delete(d);
    }
    enumerate(ti + 1); // this track unmatched
  };
  enumerate(0);

  // Strict "<" keeps the first in canonical enumeration order on exact ties.
  let best = assignments[0];
  for (const a of assignments) if (a.total < best.total) best = a;

  let ambiguous = false;
  for (const a of assignments) {
    if (a === best || a.pairs.length !== best.pairs.length || a.pairs.length === 0) continue;
    if (samePairs(a.pairs, best.pairs)) continue;
    if (a.total - best.total < cfg.ambiguityMarginFh) {
      ambiguous = true;
      break;
    }
  }

  /** @type {AssociationMatch[]} */
  const matches = best.pairs.map(([t, d]) => ({ trackId: tracks[t].trackId, detectionIndex: d, cost: cost(t, d) }));
  const matchedDet = new Set(best.pairs.map(([, d]) => d));
  const matchedTrack = new Set(best.pairs.map(([t]) => t));
  return {
    matches,
    unmatchedDetectionIndices: detections.map((_, i) => i).filter((i) => !matchedDet.has(i)),
    unmatchedTrackIds: tracks.filter((_, i) => !matchedTrack.has(i)).map((t) => t.trackId),
    ambiguous,
  };
}

/** Canonical, content-based detection order (never sourceIndex / array position). */
/** @param {Detection} a @param {Detection} b */
function compareDetections(a, b) {
  return (
    a.palmCenter.x - b.palmCenter.x ||
    a.palmCenter.y - b.palmCenter.y ||
    a.wrist.x - b.wrist.x ||
    a.wrist.y - b.wrist.y ||
    b.handednessScore - a.handednessScore
  );
}

/** @param {Array<[number, number]>} a @param {Array<[number, number]>} b */
function samePairs(a, b) {
  if (a.length !== b.length) return false;
  const key = (/** @type {[number, number]} */ [t, d]) => `${t}:${d}`;
  const set = new Set(a.map(key));
  return b.every((p) => set.has(key(p)));
}

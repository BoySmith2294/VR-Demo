// HandOutput helpers: the empty value, state predicates, and an invariant checker for tests.

import { ALLOWED_TRANSITIONS, HAND_STATES, HANDEDNESS, LANDMARK_COUNT, LANDMARK } from './constants.js';

/** @typedef {import('./types.js').HandOutput} HandOutput */
/** @typedef {import('./types.js').HandOutputLost} HandOutputLost */
/** @typedef {import('./types.js').HandState} HandState */
/** @typedef {import('./types.js').Handedness} Handedness */
/** @typedef {import('./types.js').Point3} Point3 */

/**
 * The LOST value for a slot that never had a track.
 * @param {Handedness} handedness
 * @returns {HandOutputLost}
 */
export function createEmptyHandOutput(handedness) {
  if (handedness !== HANDEDNESS.LEFT && handedness !== HANDEDNESS.RIGHT) {
    throw new TypeError(`handedness must be 'Left' or 'Right', got ${String(handedness)}`);
  }
  return {
    trackId: null,
    handedness,
    state: HAND_STATES.LOST,
    isObserved: false,
    confidence: 0,
    landmarks: [],
    rawLandmarks: [],
    worldLandmarks: null,
    wrist: null,
    palmCenter: null,
    velocity: null,
    lastSeenTimestamp: null,
    ageMs: null,
  };
}

/**
 * TRACKED and LOW_CONFIDENCE are the only states whose data was detected in this frame.
 * @param {HandState} state
 * @returns {state is 'TRACKED' | 'LOW_CONFIDENCE'}
 */
export function isObservedState(state) {
  return state === HAND_STATES.TRACKED || state === HAND_STATES.LOW_CONFIDENCE;
}

/**
 * Has landmarks to draw (observed or held). Held ones must be drawn as held.
 * @param {HandOutput} hand
 * @returns {boolean}
 */
export function hasLandmarks(hand) {
  return hand.state !== HAND_STATES.LOST;
}

/**
 * @param {HandState} from
 * @param {HandState} to
 * @returns {boolean}
 */
export function isAllowedTransition(from, to) {
  const allowed = ALLOWED_TRANSITIONS[from];
  return Array.isArray(allowed) && allowed.includes(to);
}

/**
 * Checks every HandOutput invariant from CONTRACT.md §2. Returns violations ([] = valid).
 * For tests and debug mode; not for the per-frame hot path.
 * @param {unknown} value
 * @param {Handedness} [expectedSlot]
 * @returns {string[]}
 */
export function checkHandOutput(value, expectedSlot) {
  /** @type {string[]} */
  const errors = [];
  const h = /** @type {any} */ (value);
  if (!h || typeof h !== 'object') return ['not an object'];

  if (h.handedness !== HANDEDNESS.LEFT && h.handedness !== HANDEDNESS.RIGHT) errors.push('handedness invalid');
  if (expectedSlot && h.handedness !== expectedSlot) errors.push(`handedness ${h.handedness} in ${expectedSlot} slot`);
  if (!Object.values(HAND_STATES).includes(h.state)) errors.push(`state invalid: ${h.state}`);
  if (h.trackId !== null && !(Number.isInteger(h.trackId) && h.trackId > 0)) errors.push('trackId must be positive integer or null');
  if (h.isObserved !== isObservedState(h.state)) errors.push('isObserved must equal (state is TRACKED|LOW_CONFIDENCE)');
  if (!(typeof h.confidence === 'number' && h.confidence >= 0 && h.confidence <= 1)) errors.push('confidence must be in [0,1]');
  if (!h.isObserved && h.confidence !== 0) errors.push('confidence must be 0 when not observed');

  if (h.state === HAND_STATES.LOST) {
    if (h.landmarks?.length !== 0 || h.rawLandmarks?.length !== 0) errors.push('LOST must have empty landmark arrays');
    for (const k of ['worldLandmarks', 'wrist', 'palmCenter', 'velocity']) {
      if (h[k] !== null) errors.push(`LOST must have ${k} = null`);
    }
    if ((h.trackId === null) !== (h.lastSeenTimestamp === null)) errors.push('LOST: trackId and lastSeenTimestamp null together');
    return errors;
  }

  if (h.trackId === null) errors.push('live hand must have trackId');
  if (!isPointArray(h.landmarks)) errors.push('landmarks must be 21 finite points');
  if (!isPointArray(h.rawLandmarks)) errors.push('rawLandmarks must be 21 finite points');
  if (h.worldLandmarks !== null && !isPointArray(h.worldLandmarks)) errors.push('worldLandmarks must be null or 21 finite points');
  for (const k of ['wrist', 'palmCenter', 'velocity']) {
    if (!isPoint(h[k])) errors.push(`${k} must be a finite point`);
  }
  if (isPointArray(h.landmarks) && isPoint(h.wrist) && !samePoint(h.wrist, h.landmarks[LANDMARK.WRIST])) {
    errors.push('wrist must equal landmarks[0]');
  }
  if (!Number.isFinite(h.lastSeenTimestamp)) errors.push('live hand must have lastSeenTimestamp');
  if (!(Number.isFinite(h.ageMs) && h.ageMs >= 0)) errors.push('ageMs must be >= 0');
  if (h.isObserved && h.ageMs !== 0) errors.push('observed hand must have ageMs 0');
  return errors;
}

/** @param {any} p @returns {p is Point3} */
function isPoint(p) {
  return !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
}

/** @param {any} a @returns {boolean} */
function isPointArray(a) {
  return Array.isArray(a) && a.length === LANDMARK_COUNT && a.every(isPoint);
}

/** @param {Point3} a @param {Point3} b */
function samePoint(a, b) {
  return a.x === b.x && a.y === b.y && a.z === b.z;
}

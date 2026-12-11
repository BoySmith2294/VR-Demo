// Shared constants of the tracking contract. See docs/CONTRACT.md.
// Pure data only. No MediaPipe import: nothing below src/mediapipe may depend on MediaPipe types.

export const LANDMARK_COUNT = 21;
export const MAX_HANDS = 2;

/** @type {Readonly<{TRACKED:'TRACKED', LOW_CONFIDENCE:'LOW_CONFIDENCE', TEMPORARILY_LOST:'TEMPORARILY_LOST', LOST:'LOST'}>} */
export const HAND_STATES = Object.freeze({
  TRACKED: 'TRACKED',
  LOW_CONFIDENCE: 'LOW_CONFIDENCE',
  TEMPORARILY_LOST: 'TEMPORARILY_LOST',
  LOST: 'LOST',
});

/** Values match MediaPipe Category.categoryName for the hand model. */
/** @type {Readonly<{LEFT:'Left', RIGHT:'Right'}>} */
export const HANDEDNESS = Object.freeze({ LEFT: 'Left', RIGHT: 'Right' });

/** Landmark indices of the 21-point MediaPipe hand model. */
export const LANDMARK = Object.freeze({
  WRIST: 0,
  THUMB_CMC: 1,
  THUMB_MCP: 2,
  THUMB_IP: 3,
  THUMB_TIP: 4,
  INDEX_FINGER_MCP: 5,
  INDEX_FINGER_PIP: 6,
  INDEX_FINGER_DIP: 7,
  INDEX_FINGER_TIP: 8,
  MIDDLE_FINGER_MCP: 9,
  MIDDLE_FINGER_PIP: 10,
  MIDDLE_FINGER_DIP: 11,
  MIDDLE_FINGER_TIP: 12,
  RING_FINGER_MCP: 13,
  RING_FINGER_PIP: 14,
  RING_FINGER_DIP: 15,
  RING_FINGER_TIP: 16,
  PINKY_MCP: 17,
  PINKY_PIP: 18,
  PINKY_DIP: 19,
  PINKY_TIP: 20,
});

/** palmCenter = mean of these landmarks (wrist + the four finger MCPs). */
export const PALM_LANDMARKS = Object.freeze([0, 5, 9, 13, 17]);

/**
 * Skeleton edges [from, to]. Same topology as HandLandmarker.HAND_CONNECTIONS,
 * duplicated here so UI/adapters never import MediaPipe.
 * @type {ReadonlyArray<readonly [number, number]>}
 */
export const HAND_CONNECTIONS = Object.freeze(
  /** @type {Array<[number, number]>} */ ([
    [0, 1], [1, 2], [2, 3], [3, 4],
    [0, 5], [5, 6], [6, 7], [7, 8],
    [5, 9], [9, 10], [10, 11], [11, 12],
    [9, 13], [13, 14], [14, 15], [15, 16],
    [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
  ]).map((edge) => Object.freeze(edge)),
);

/**
 * Legal state transitions (self-transitions included). Any other transition is a bug.
 * LOST -> TRACKED/LOW_CONFIDENCE always means a NEW trackId.
 */
export const ALLOWED_TRANSITIONS = Object.freeze({
  TRACKED: Object.freeze(['TRACKED', 'LOW_CONFIDENCE', 'TEMPORARILY_LOST', 'LOST']),
  LOW_CONFIDENCE: Object.freeze(['LOW_CONFIDENCE', 'TRACKED', 'TEMPORARILY_LOST', 'LOST']),
  TEMPORARILY_LOST: Object.freeze(['TEMPORARILY_LOST', 'TRACKED', 'LOW_CONFIDENCE', 'LOST']),
  LOST: Object.freeze(['LOST', 'TRACKED', 'LOW_CONFIDENCE']),
});

/** Why an observation or frame was not accepted. */
export const REJECT_REASONS = Object.freeze({
  NON_FINITE: 'NON_FINITE', // NaN / Infinity in any coordinate
  WRONG_COUNT: 'WRONG_COUNT', // landmark array length !== 21
  OUT_OF_RANGE: 'OUT_OF_RANGE', // x/y outside [-margin, 1+margin]
  IMPLAUSIBLE_JUMP: 'IMPLAUSIBLE_JUMP', // palm moved faster than allowed since last seen
  BAD_TIMESTAMP: 'BAD_TIMESTAMP', // timestamp non-finite (or previous non-finite), OR not strictly increasing vs previous (duplicate / going back)
});

/** Why all tracks were force-reset to LOST. */
export const RESET_REASONS = Object.freeze({
  USER: 'USER', // reset button
  CAMERA_STOPPED: 'CAMERA_STOPPED',
  FRAME_RESIZED: 'FRAME_RESIZED', // video dimensions changed (orientation / device switch)
  CONFIG_CHANGED: 'CONFIG_CHANGED', // only for changes that invalidate tracks (e.g. handedness.invertReported)
});

export const TRACK_EVENT_TYPES = Object.freeze({
  CREATED: 'CREATED', // new trackId
  STATE_CHANGED: 'STATE_CHANGED',
  RELABELED: 'RELABELED', // live track moved to the other handedness slot (trackId kept)
  ENDED: 'ENDED', // track went LOST
  REJECTED: 'REJECTED', // matched observation failed temporal validation
});

export const CAMERA_ERROR_CODES = Object.freeze({
  NOT_SUPPORTED: 'NOT_SUPPORTED', // no navigator.mediaDevices.getUserMedia
  INSECURE_CONTEXT: 'INSECURE_CONTEXT', // not https / localhost
  PERMISSION_DENIED: 'PERMISSION_DENIED', // NotAllowedError
  NOT_FOUND: 'NOT_FOUND', // NotFoundError / OverconstrainedError
  NOT_REAR: 'NOT_REAR', // track settings did not confirm facingMode 'environment'
  IN_USE: 'IN_USE', // NotReadableError
  UNKNOWN: 'UNKNOWN',
});

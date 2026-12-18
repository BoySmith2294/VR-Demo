// ขั้น 21: keep other people's hands out. Runs on raw detections BEFORE the tracker, so tracking,
// association and the contract are untouched: a detection it drops is simply never seen.
//
// Two rules, both only for a NEW hand (one not next to a hand the gate let through a moment ago):
//   1. size:  the user's hands are at arm's length and look big; a hand much smaller than the user's
//             (someone further away) is dropped. The user's size is learned from the hands it lets through.
//   2. place: the user's arm comes in from below, so a new hand whose wrist is high in the picture is
//             dropped, unless it is as big as the user's own hand.
// A hand already followed always passes (stretching the arm must not lose it).
//
// Size = palm length (wrist -> middle-finger knuckle, landmarks 0 -> 9) in frame heights (fh). It barely
// changes between open hand, fist and pinch. ~0.12 fh at arm's length on a phone (tests/fixtures).

/** @typedef {import('../contract/types.js').Detection} Detection */

export const OWNER_GATE = Object.freeze({
  minSizeFh: 0.045, // never accept a hand smaller than this (a person ~2 m away is ~0.03)
  ratioOfOwner: 0.55, // a new hand must be at least this share of the user's learned size
  ownerAlpha: 0.15, // how fast the learned size follows the user's hands
  forgetOwnerMs: 8000, // no hand for this long: forget the learned size (another user may come)
  newHandMinWristY: 0.3, // a new hand's wrist must be below this (0 = top of the picture)
  highNeedsOwnerShare: 0.85, // ...unless it is at least this share of the user's size
  sameHandPalms: 2, // within this many palm lengths of a recent hand = the same hand
  keepMs: 400, // how long a let-through hand counts as "recent"
  // MediaPipe (numHands 2) sometimes reports one hand twice, the copy labelled the other side: both slots then
  // did what that one hand did (pinch right = pinch left). Mean distance of the 21 points below this share of the
  // palm length = the same hand; two real hands never lie on top of each other that closely.
  twinPalms: 0.35,
});

/** Palm length in frame heights. @param {{x: number, y: number}[]} lm @param {number} aspect width / height */
export function palmSizeFh(lm, aspect) {
  return Math.hypot((lm[9].x - lm[0].x) * aspect, lm[9].y - lm[0].y);
}

/** Mean distance of the 21 points of two hands, in frame heights. */
function meanDist(/** @type {{x: number, y: number}[]} */ a, /** @type {{x: number, y: number}[]} */ b, /** @type {number} */ aspect) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.hypot((a[i].x - b[i].x) * aspect, a[i].y - b[i].y);
  return sum / a.length;
}

/**
 * @param {Partial<typeof OWNER_GATE>} [overrides]
 */
export function createOwnerGate(overrides = {}) {
  const cfg = { ...OWNER_GATE, ...overrides };
  /** @type {number | null} learned palm size of the user's hands */
  let owner = null;
  let lastSeenMs = -Infinity;
  /** @type {{x: number, y: number, size: number, ts: number}[]} wrists let through lately (x in fh) */
  let recent = [];
  const stats = { passed: 0, droppedSmall: 0, droppedHigh: 0, droppedTwin: 0 };

  /**
   * @template {Pick<Detection, 'landmarks'>} D
   * @param {D[]} detections
   * @param {{timestampMs: number, frameWidth: number, frameHeight: number}} frame
   * @returns {D[]} the detections to track
   */
  function filter(detections, { timestampMs: ts, frameWidth, frameHeight }) {
    const aspect = frameWidth > 0 && frameHeight > 0 ? frameWidth / frameHeight : 16 / 9;
    if (ts - lastSeenMs > cfg.forgetOwnerMs) owner = null;
    recent = recent.filter((r) => ts - r.ts <= cfg.keepMs);
    const kept = [];
    const now = [];
    // the surer of two copies of one hand first, so it is the one that stays
    const sorted = [...detections].sort((a, b) => (/** @type {any} */ (b).handednessScore ?? 0) - (/** @type {any} */ (a).handednessScore ?? 0));
    for (const d of sorted) {
      if (kept.some((k) => meanDist(k.landmarks, d.landmarks, aspect) < cfg.twinPalms * palmSizeFh(d.landmarks, aspect))) {
        stats.droppedTwin += 1;
        continue;
      }
      const lm = d.landmarks;
      const size = palmSizeFh(lm, aspect);
      const x = lm[0].x * aspect;
      const y = lm[0].y;
      const known = recent.some((r) => Math.hypot(r.x - x, r.y - y) <= cfg.sameHandPalms * Math.max(r.size, size));
      if (!known) {
        const floor = Math.max(cfg.minSizeFh, owner === null ? 0 : cfg.ratioOfOwner * owner);
        if (size < floor) {
          stats.droppedSmall += 1;
          continue;
        }
        if (y < cfg.newHandMinWristY && !(owner !== null && size >= cfg.highNeedsOwnerShare * owner)) {
          stats.droppedHigh += 1;
          continue;
        }
      }
      kept.push(d);
      now.push({ x, y, size, ts });
      owner = owner === null ? size : owner + cfg.ownerAlpha * (size - owner);
      lastSeenMs = ts;
      stats.passed += 1;
    }
    recent = [...recent.filter((r) => !now.some((n) => Math.hypot(r.x - n.x, r.y - n.y) <= cfg.sameHandPalms * r.size)), ...now];
    return kept;
  }

  return {
    filter,
    /** Forget everything (camera restarted, tracking reset). */
    reset() {
      owner = null;
      lastSeenMs = -Infinity;
      recent = [];
    },
    getState: () => ({ ownerSizeFh: owner, ...stats }),
  };
}

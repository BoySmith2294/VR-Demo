// Timestamp rule (CONTRACT.md §4): one clock (performance.now() domain, ms), strictly increasing,
// because HandLandmarker.detectForVideo rejects timestamps that do not increase.

/** Smallest bump applied when a candidate timestamp does not increase. */
export const TIMESTAMP_BUMP_MS = 1;

/**
 * Turn a candidate frame time into the timestamp passed to detectForVideo.
 * - non-finite candidate -> null (drop the frame, count BAD_TIMESTAMP)
 * - candidate <= prev    -> prev + TIMESTAMP_BUMP_MS, corrected = true (count timestampCorrections)
 * @param {number | null} prevMs  Last timestamp handed to detectForVideo, null before the first frame.
 * @param {number} candidateMs
 * @returns {{timestampMs: number, corrected: boolean} | null}
 */
export function nextMonotonicTimestamp(prevMs, candidateMs) {
  if (!Number.isFinite(candidateMs)) return null;
  if (prevMs === null || candidateMs > prevMs) return { timestampMs: candidateMs, corrected: false };
  return { timestampMs: prevMs + TIMESTAMP_BUMP_MS, corrected: true };
}

// Per-slot state transition (CONTRACT.md §6). Pure. Rules are evaluated in table order.

import { HAND_STATES } from '../contract/constants.js';

/** @typedef {import('../contract/types.js').HandState} HandState */
/** @typedef {import('../contract/types.js').StateInput} StateInput */
/** @typedef {import('../contract/types.js').StateTransition} StateTransition */
/** @typedef {import('../contract/config.js').AppConfig} AppConfig */

const { TRACKED, LOW_CONFIDENCE, TEMPORARILY_LOST, LOST } = HAND_STATES;

/**
 * @param {HandState | null} prev  null = slot has no track.
 * @param {StateInput} input
 * @param {AppConfig['tracking']} cfg
 * @returns {StateTransition}
 */
export function nextHandState(prev, input, cfg) {
  if (prev !== null && !(prev in HAND_STATES)) throw new TypeError(`nextHandState: unknown state ${String(prev)}`);
  const { observed, confidence, ambiguous, gapMs } = input;

  // Rule 1: a live track whose gap reached the timeout has ended; continue as if prev were LOST.
  let p = prev;
  if (p !== null && p !== LOST && gapMs !== null && gapMs >= cfg.recoveryTimeoutMs) p = LOST;

  const confident = confidence >= cfg.lowConfidenceExit && !ambiguous;

  if (observed) {
    if (p === null || p === LOST) {
      return { state: confident ? TRACKED : LOW_CONFIDENCE, newTrack: true, resetFilter: false }; // rule 2
    }
    if (p === TEMPORARILY_LOST) {
      return { state: confident ? TRACKED : LOW_CONFIDENCE, newTrack: false, resetFilter: true }; // rule 3
    }
    if (p === TRACKED) {
      const low = confidence < cfg.lowConfidenceEnter || ambiguous;
      return { state: low ? LOW_CONFIDENCE : TRACKED, newTrack: false, resetFilter: false }; // rule 4
    }
    return { state: confident ? TRACKED : LOW_CONFIDENCE, newTrack: false, resetFilter: false }; // rule 5
  }
  if (p === null || p === LOST) return { state: LOST, newTrack: false, resetFilter: false }; // rule 6
  return { state: TEMPORARILY_LOST, newTrack: false, resetFilter: false }; // rule 7
}

// ด่านซ่อมเน็ต: one run of a mission (clock, repairs, hint, stars) and the best result per mission kept on this device.
// Pure: the clock and the storage are passed in. Stars: passed = 1, time <= parMs = +1 (not after a hint),
// repairs <= parActions = +1. Sending a packet is free: only a repair that changes the network counts.

import { applyAction, checkMission, trace } from './net-sim.js';

/** @typedef {import('./net-missions.js').Mission} Mission */
/** @typedef {import('./net-sim.js').FixAction} FixAction */

/** @param {{passed:boolean, elapsedMs:number, actions:number, hintUsed:boolean}} r @param {Mission} m @returns {0|1|2|3} */
export function starsFor(r, m) {
  if (!r.passed) return 0;
  return /** @type {1|2|3} */ (1 + (!r.hintUsed && r.elapsedMs <= m.parMs ? 1 : 0) + (r.actions <= m.parActions ? 1 : 0));
}

/** @param {Mission} mission @param {{now?: () => number}} [opts] */
export function createMissionRun(mission, opts = {}) {
  const now = opts.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  let state = mission.start;
  let actions = 0;
  let hintUsed = false;
  let passed = false;
  /** @type {number | null} */ let startedAt = null;
  /** @type {number | null} */ let endedAt = null;
  const startClock = () => {
    if (startedAt === null) startedAt = now();
  };
  const elapsedMs = () => (startedAt === null ? 0 : (endedAt ?? now()) - startedAt);
  const snapshot = () => {
    const r = { actions, elapsedMs: elapsedMs(), hintUsed, passed };
    return { ...r, stars: starsFor(r, mission) };
  };

  return {
    state: () => state,
    /** @param {FixAction} a */
    act(a) {
      if (passed) return { ok: false, changed: false, passed };
      startClock();
      const r = applyAction(state, a, mission.fixables);
      if (!r.ok || !r.changed) return { ok: r.ok, changed: false, passed };
      state = r.state;
      actions += 1;
      passed = checkMission(state, mission.checks).pass;
      if (passed) endedAt = now();
      return { ok: true, changed: true, passed };
    },
    send() {
      startClock();
      return trace(state, mission.send.from, mission.send.to);
    },
    useHint() {
      hintUsed = true;
      return mission.hint;
    },
    getState: snapshot,
    reset() {
      state = mission.start;
      actions = 0;
      hintUsed = passed = false;
      startedAt = endedAt = null;
    },
  };
}

export const PROGRESS_KEY = 'vr-demo.netfix.v1';

/**
 * Bests per mission under one key. Storage that throws or holds bad JSON (iPhone private mode) only means nothing is kept.
 * @param {Pick<Storage,'getItem'|'setItem'> | null} storage
 */
export function createProgressStore(storage) {
  /** @returns {Record<string, {bestStars:number, bestMs:number}>} */
  const load = () => {
    try {
      const v = JSON.parse(storage?.getItem(PROGRESS_KEY) ?? '{}');
      return v && typeof v === 'object' ? v : {};
    } catch {
      return {};
    }
  };
  return {
    /** @param {string} id */
    get(id) {
      const b = load()[id];
      return b && Number.isFinite(b.bestStars) && Number.isFinite(b.bestMs) ? { bestStars: b.bestStars, bestMs: b.bestMs } : null;
    },
    /** A passed run (stars >= 1): keep the most stars and the shortest time. @param {string} id @param {number} stars @param {number} ms */
    record(id, stars, ms) {
      if (!(stars >= 1)) return;
      const all = load();
      const b = all[id];
      all[id] = b ? { bestStars: Math.max(b.bestStars, stars), bestMs: Math.min(b.bestMs, ms) } : { bestStars: stars, bestMs: ms };
      try {
        storage?.setItem(PROGRESS_KEY, JSON.stringify(all));
      } catch {
        // storage full or blocked: the run still counts on screen
      }
    },
  };
}

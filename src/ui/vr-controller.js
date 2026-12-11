// Gesture events -> scene commands (PLAN-VR M4). Pure logic over a small scene interface, so it is
// tested in node with a fake scene and with the real gesture engine on synthetic frames.
//
//   pinch:start      shoot the hovered target, or pick the hovered menu item (acts at start, once)
//   fist:start       grab the hovered target; it follows that hand's cursor while the fist is active
//   open_palm:start  release what that hand holds
//   fist:end         release what that hand holds (a hand that is gone = "dropped because the hand was lost")
//   fist_hold:start  open/close the menu, only when no hand holds anything
//
// Latency per command = now() when the command ran - the frame time the engine used
// (+ engine lastConfirmDelayMs for starts: the time the pose waited to be confirmed).

import { quantile } from '../core/metrics/index.js';

/** @typedef {'Left'|'Right'} Slot */
/** @typedef {{kind: 'target'|'menu', id: string} | null} Hover */
/**
 * @typedef {Object} VrSceneApi
 * @property {(slot: Slot) => Hover} hoverOf
 * @property {(id: string) => boolean} shoot
 * @property {(id: string, slot: Slot) => boolean} grab
 * @property {(id: string) => boolean} release
 * @property {() => void} relayout
 * @property {(open: boolean, items?: {id: string, label: string}[]) => void} setMenu
 */
/**
 * @typedef {'shoot'|'miss'|'grab'|'release'|'drop'|'menu_open'|'menu_close'|'menu_pick'|'ignored'} CueKind
 * @typedef {{kind: CueKind, text: string, hand: Slot | null}} Cue
 */

const LATENCY_WINDOW = 200;
export const MENU_IDS = Object.freeze(['relayout', 'sound', 'close']);

/**
 * @param {Object} o
 * @param {VrSceneApi} o.scene
 * @param {(cue: Cue) => void} [o.onCue]
 * @param {{isOn: () => boolean, setOn: (v: boolean) => void}} [o.sound]
 * @param {() => number} [o.now]
 */
export function createVrController({ scene, onCue = () => {}, sound, now = () => performance.now() }) {
  /** @type {Record<Slot, string | null>} what each hand holds */
  const held = { Left: null, Right: null };
  let menuOpen = false;
  /** @type {number[]} */ const latencies = [];
  const counts = { shoot: 0, miss: 0, grab: 0, release: 0, dropsByLoss: 0, menuToggles: 0, menuPicks: 0, ignoredHoldWhileHolding: 0, commands: 0 };
  let lastLatencyMs = null;

  const menuItems = () => [
    { id: 'relayout', label: 'จัดฉากใหม่' },
    { id: 'sound', label: sound?.isOn() === false ? 'เปิดเสียง' : 'ปิดเสียง' },
    { id: 'close', label: 'ปิดเมนู' },
  ];

  function measure(frameTs, extraMs) {
    const ms = now() - frameTs + extraMs;
    lastLatencyMs = ms;
    latencies.push(ms);
    if (latencies.length > LATENCY_WINDOW) latencies.shift();
    counts.commands += 1;
  }

  /** @param {Slot} slot @param {boolean} lost */
  function releaseHand(slot, lost) {
    const id = held[slot];
    if (!id) return false;
    held[slot] = null;
    scene.release(id);
    if (lost) counts.dropsByLoss += 1;
    else counts.release += 1;
    return true;
  }

  function setMenu(open) {
    menuOpen = open;
    scene.setMenu(open, open ? menuItems() : undefined);
    counts.menuToggles += 1;
  }

  /**
   * One frame of gesture events. Call after the scene updated its cursors/hover for this frame.
   * @param {{timestampMs: number, left: any, right: any}} frame
   * @param {ReadonlyArray<{name: string, hand: Slot, phase: 'start'|'end', trackId: number}>} events
   * @param {{confirmDelayMs?: number | null}} [extra]
   * @returns {Cue[]}
   */
  function handle(frame, events, extra = {}) {
    /** @type {Cue[]} */
    const cues = [];
    const cue = (kind, text, hand) => {
      const c = { kind, text, hand };
      cues.push(c);
      onCue(c);
    };
    const confirm = extra.confirmDelayMs ?? 0;
    for (const ev of events) {
      const slot = ev.hand;
      const key = `${ev.name}:${ev.phase}`;
      if (key === 'pinch:start') {
        const h = scene.hoverOf(slot);
        if (menuOpen) {
          if (h?.kind !== 'menu') {
            cue('miss', 'ชี้ที่เมนูก่อนแล้วหยิก', slot);
            continue;
          }
          counts.menuPicks += 1;
          if (h.id === 'relayout') {
            scene.relayout();
            setMenu(false);
            measure(frame.timestampMs, confirm);
            cue('menu_pick', 'จัดฉากใหม่แล้ว', slot);
          } else if (h.id === 'sound') {
            const on = !(sound?.isOn() ?? true);
            sound?.setOn(on);
            scene.setMenu(true, menuItems());
            measure(frame.timestampMs, confirm);
            cue('menu_pick', on ? 'เปิดเสียงแล้ว' : 'ปิดเสียงแล้ว', slot);
          } else {
            setMenu(false);
            measure(frame.timestampMs, confirm);
            cue('menu_close', 'ปิดเมนู', slot);
          }
          continue;
        }
        if (h?.kind === 'target' && held.Left !== h.id && held.Right !== h.id && scene.shoot(h.id)) {
          counts.shoot += 1;
          measure(frame.timestampMs, confirm);
          cue('shoot', 'ยิงโดน!', slot);
        } else {
          counts.miss += 1;
          measure(frame.timestampMs, confirm);
          cue('miss', 'พลาด', slot);
        }
      } else if (key === 'fist:start') {
        if (menuOpen || held[slot]) continue;
        const h = scene.hoverOf(slot);
        if (h?.kind === 'target' && held.Left !== h.id && held.Right !== h.id && scene.grab(h.id, slot)) {
          held[slot] = h.id;
          counts.grab += 1;
          measure(frame.timestampMs, confirm);
          cue('grab', 'หยิบแล้ว', slot);
        }
      } else if (key === 'open_palm:start' || key === 'fist:end') {
        const hand = slot === 'Left' ? frame.left : frame.right;
        // engine ends a gesture with no pose change only when the hand is not observed (endsLost)
        const lost = key === 'fist:end' && (!hand?.isObserved || hand.trackId !== ev.trackId);
        if (releaseHand(slot, lost)) {
          measure(frame.timestampMs, key === 'open_palm:start' ? confirm : 0);
          cue(lost ? 'drop' : 'release', lost ? 'มือหาย ของหลุดมือ' : 'ปล่อยแล้ว', slot);
        }
      } else if (key === 'fist_hold:start') {
        if (held.Left || held.Right) {
          counts.ignoredHoldWhileHolding += 1;
          continue; // holding something: the long fist is part of carrying, not a menu request
        }
        setMenu(!menuOpen);
        measure(frame.timestampMs, 0);
        cue(menuOpen ? 'menu_open' : 'menu_close', menuOpen ? 'เปิดเมนู' : 'ปิดเมนู', slot);
      }
    }
    return cues;
  }

  return {
    handle,
    /** Drop everything without counting it as a loss (engine replaced, tracking reset, camera stopped). */
    releaseAll() {
      for (const s of /** @type {Slot[]} */ (['Left', 'Right'])) {
        const id = held[s];
        if (id) scene.release(id);
        held[s] = null;
      }
    },
    closeMenu() {
      if (menuOpen) setMenu(false);
    },
    getState: () => ({ held: { ...held }, menuOpen }),
    getStats() {
      return {
        ...counts,
        latencyCount: latencies.length,
        latencyP50: quantile(latencies, 0.5),
        latencyP95: quantile(latencies, 0.95),
        lastLatencyMs,
      };
    },
    getLatencies: () => latencies.slice(),
  };
}

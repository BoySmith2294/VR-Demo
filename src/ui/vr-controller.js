// Gesture events -> scene commands (PLAN-VR M4). Pure logic over a small scene interface, so it is
// tested in node with a fake scene and with the real gesture engine on synthetic frames.
//
//   pinch:start      shoot the hovered target, or pick the hovered menu item (acts at start, once)
//   fist:start       grab the hovered target; it follows that hand's cursor while the fist is active
//   open_palm:start  release what that hand holds
//   fist:end         release what that hand holds (a hand that is gone = "dropped because the hand was lost")
//   fist_hold:start  open/close the menu, only when no hand holds anything (or carries the menu bar)
//   menu bar (ขั้น 19): pinch the handle, or fist the bar, to carry it; pinch:end / fist:end /
//                    open_palm:start of that hand puts it down where it is
//   ขั้น 20: the bar can stay open (startOpen) next to the scene. Pinch/fist on the bar act on the bar,
//            off the bar they shoot/grab as usual; picks do not close it (only the close button or fist_hold).
//   ขั้น 22: option `level` (src/ui/anatomy-level.js) adds the 'anatomy' button. In the level the bar shows the
//            level buttons, a pinch selects/answers on a bone, a fist on a bone or the stand turns the skeleton
//            (open palm / opening the fist stops), and fist_hold does not toggle the bar while turning.
//
// Latency per command = now() when the command ran - the frame time the engine used
// (+ engine lastConfirmDelayMs for starts: the time the pose waited to be confirmed).

import { quantile } from '../core/metrics/index.js';

/** @typedef {'Left'|'Right'} Slot */
/** @typedef {{kind: 'target'|'menu'|'bone'|'stand', id: string} | null} Hover */
/**
 * @typedef {Object} VrSceneApi
 * @property {(slot: Slot) => Hover} hoverOf
 * @property {(id: string) => boolean} shoot
 * @property {(id: string, slot: Slot) => boolean} grab
 * @property {(id: string) => boolean} release
 * @property {() => void} relayout
 * @property {(open: boolean, items?: {id: string, label: string, off?: boolean}[]) => void} setMenu
 * @property {(slot: Slot) => boolean} [grabMenu]  start carrying the menu bar with this hand
 * @property {() => boolean} [releaseMenu]  put the menu bar down where it is
 */
/**
 * @typedef {'shoot'|'miss'|'grab'|'release'|'drop'|'menu_open'|'menu_close'|'menu_pick'|'ignored'} CueKind
 * @typedef {{kind: CueKind, text: string, hand: Slot | null}} Cue
 */

const LATENCY_WINDOW = 200;
export const MENU_IDS = Object.freeze(['recenter', 'relayout', 'sound', 'close']);

/**
 * @param {Object} o
 * @param {VrSceneApi} o.scene
 * @param {(cue: Cue) => void} [o.onCue]
 * @param {{isOn: () => boolean, setOn: (v: boolean) => void}} [o.sound]
 * @param {() => void} [o.onRecenter]  "face forward" button on the menu bar (left out when not given)
 * @param {boolean} [o.startOpen]  the bar is open from the start; picks keep it open (ปุ่มปิด / กำค้าง ยังปิดได้)
 * @param {ReturnType<typeof import('./anatomy-level.js').createAnatomyLevel>} [o.level]  ด่านกายวิภาค (button left out when not given)
 * @param {() => number} [o.now]
 */
export function createVrController({ scene, onCue = () => {}, sound, onRecenter, startOpen = false, level, now = () => performance.now() }) {
  /** @type {Record<Slot, string | null>} what each hand holds */
  const held = { Left: null, Right: null };
  let menuOpen = false;
  /** @type {{slot: Slot, by: 'pinch'|'fist'} | null} the hand carrying the menu bar */
  let menuMove = null;
  /** @type {number[]} */ const latencies = [];
  const counts = { shoot: 0, miss: 0, grab: 0, release: 0, dropsByLoss: 0, menuToggles: 0, menuPicks: 0, menuMoves: 0, ignoredHoldWhileHolding: 0, commands: 0 };
  let lastLatencyMs = null;

  const menuItems = () => [
    ...(onRecenter ? [{ id: 'recenter', label: 'หันกลับด้านหน้า' }] : []),
    ...(level?.isActive()
      ? level.menuItems()
      : [
          { id: 'relayout', label: 'จัดฉากใหม่' },
          { id: 'sound', label: sound?.isOn() === false ? 'เปิดเสียง' : 'ปิดเสียง', off: sound?.isOn() === false },
          ...(level ? [{ id: 'anatomy', label: 'ด่านกายวิภาค' }] : []),
        ]),
    { id: 'close', label: 'ปิดเมนู' },
  ];

  /** Open the level (the model loads the first time). The "in" cue comes when it is on screen. @param {Slot} slot */
  function enterLevel(slot) {
    if (!level || level.isActive()) return;
    if (level.isLoading()) {
      onCue({ kind: 'miss', text: 'กำลังโหลดด่าน รอสักครู่', hand: slot });
      return;
    }
    for (const s of /** @type {Slot[]} */ (['Left', 'Right'])) releaseHand(s, false); // the boxes go away in the level
    onCue({ kind: 'menu_pick', text: 'กำลังเปิดด่านกายวิภาค…', hand: slot });
    level.enter().then(
      () => {
        if (menuOpen) scene.setMenu(true, menuItems());
        onCue({ kind: 'menu_open', text: 'ด่านกายวิภาค: ชี้ดูชื่อ หยิกเลือก กำที่แท่นแล้วขยับมือเพื่อหมุน', hand: slot });
      },
      (e) => {
        console.error('[vr] anatomy level failed to load', e);
        onCue({ kind: 'miss', text: 'โหลดด่านไม่สำเร็จ ลองใหม่อีกครั้ง', hand: slot });
      },
    );
  }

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

  /** Put the menu bar down (it stays where it is). */
  function dropMenu() {
    if (!menuMove) return false;
    menuMove = null;
    scene.releaseMenu?.();
    return true;
  }
  /** @param {Slot} slot @param {'pinch'|'fist'} by */
  function carryMenu(slot, by) {
    if (menuMove || !scene.grabMenu?.(slot)) return false;
    menuMove = { slot, by };
    counts.menuMoves += 1;
    return true;
  }

  function setMenu(open, count = true) {
    if (!open) dropMenu();
    menuOpen = open;
    scene.setMenu(open, open ? menuItems() : undefined);
    if (count) counts.menuToggles += 1;
  }
  if (startOpen) setMenu(true, false);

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
        // the bar stays open next to the scene: a pinch off the bar shoots as usual
        if (menuOpen && h?.kind === 'menu') {
          if (h.id === 'move') {
            if (carryMenu(slot, 'pinch')) {
              measure(frame.timestampMs, confirm);
              cue('grab', 'จับเมนูแล้ว ขยับมือเพื่อย้าย ปล่อยนิ้วเพื่อวาง', slot);
            }
            continue;
          }
          if (h.id === 'bar' || menuMove) {
            cue('miss', 'ชี้ที่ปุ่มแล้วหยิก (หยิกแถบใต้เมนูเพื่อย้าย)', slot);
            continue;
          }
          counts.menuPicks += 1;
          if (level && h.id === 'anatomy') {
            measure(frame.timestampMs, confirm);
            enterLevel(slot);
            continue;
          }
          const lc = level?.menu(h.id);
          if (lc) {
            if (menuOpen) scene.setMenu(true, menuItems());
            measure(frame.timestampMs, confirm);
            cue(lc.kind, lc.text, slot);
            continue;
          }
          if (h.id === 'recenter' && onRecenter) {
            onRecenter();
            measure(frame.timestampMs, confirm);
            cue('menu_pick', 'หันกลับด้านหน้าแล้ว', slot);
          } else if (h.id === 'relayout') {
            scene.relayout();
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
        if (level?.isActive()) {
          const c = level.pinch(h);
          measure(frame.timestampMs, confirm);
          cue(c.kind, c.text, slot);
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
      } else if (key === 'pinch:end') {
        if (menuMove?.slot === slot && menuMove.by === 'pinch') {
          dropMenu();
          measure(frame.timestampMs, 0);
          cue('release', 'วางเมนูแล้ว', slot);
        }
      } else if (key === 'fist:start') {
        if (held[slot]) continue;
        const h = scene.hoverOf(slot);
        if (menuOpen && h?.kind === 'menu') {
          // a fist on the bar (or its handle) carries it; a fist off the bar grabs as usual
          if (carryMenu(slot, 'fist')) {
            measure(frame.timestampMs, confirm);
            cue('grab', 'จับเมนูแล้ว ขยับมือเพื่อย้าย แบมือเพื่อวาง', slot);
          }
          continue;
        }
        if (level?.isActive()) {
          if (level.turnStart(slot, h)) {
            measure(frame.timestampMs, confirm);
            cue('grab', 'หมุนโครง: ขยับมือไปซ้าย-ขวา แบมือเพื่อปล่อย', slot);
          }
          continue;
        }
        if (h?.kind === 'target' && held.Left !== h.id && held.Right !== h.id && scene.grab(h.id, slot)) {
          held[slot] = h.id;
          counts.grab += 1;
          measure(frame.timestampMs, confirm);
          cue('grab', 'หยิบแล้ว', slot);
        }
      } else if (key === 'open_palm:start' || key === 'fist:end') {
        if (menuMove?.slot === slot && (key === 'open_palm:start' || menuMove.by === 'fist')) {
          dropMenu();
          measure(frame.timestampMs, key === 'open_palm:start' ? confirm : 0);
          cue('release', 'วางเมนูแล้ว', slot);
          continue;
        }
        if (level?.turnEnd(slot)) {
          measure(frame.timestampMs, key === 'open_palm:start' ? confirm : 0);
          cue('release', 'หยุดหมุนแล้ว', slot);
          continue;
        }
        const hand = slot === 'Left' ? frame.left : frame.right;
        // engine ends a gesture with no pose change only when the hand is not observed (endsLost)
        const lost = key === 'fist:end' && (!hand?.isObserved || hand.trackId !== ev.trackId);
        if (releaseHand(slot, lost)) {
          measure(frame.timestampMs, key === 'open_palm:start' ? confirm : 0);
          cue(lost ? 'drop' : 'release', lost ? 'มือหาย ของหลุดมือ' : 'ปล่อยแล้ว', slot);
        }
      } else if (key === 'fist_hold:start') {
        if (held.Left || held.Right || menuMove || level?.isTurning()) {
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
      dropMenu();
      level?.stopTurn();
      for (const s of /** @type {Slot[]} */ (['Left', 'Right'])) {
        const id = held[s];
        if (id) scene.release(id);
        held[s] = null;
      }
    },
    closeMenu() {
      if (menuOpen) setMenu(false);
    },
    getState: () => ({ held: { ...held }, menuOpen, ...(menuMove ? { menuMovedBy: menuMove.slot } : {}), ...(level ? { level: level.getState() } : {}) }),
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

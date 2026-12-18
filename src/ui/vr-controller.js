// Gesture events -> scene commands (PLAN-VR M4). Pure logic over a small scene interface, so it is
// tested in node with a fake scene and with the real gesture engine on synthetic frames.
//
//   ขั้น 33 (commands only, each hand on its own):
//   pinch            grab what the hand points at, at once; it follows the hand until the fingers open
//                    (a hand that is gone = "dropped because the hand was lost"). A pinch never clicks.
//   point + hold     the index finger points at a thing for POKE_MS (0.8 s, a ring fills up there): click it
//                    (menu button, shoot a box, the level's tap: details, look inside, ...). Once per visit.
//   both hands pinch on nothing: zoom the view by pulling the hands apart / together; with one hand holding a box:
//                    zoom (scale) that box. In a level the level decides first (the anatomy model zooms itself).
//   fist_hold:start  open/close the menu, wherever the hand points, only while no hand holds anything. A fist does
//                    nothing else (ขั้น 25: it used to grab, so one gesture had two meanings)
//   menu bar (ขั้น 19-20): the bar can stay open (startOpen) next to the scene. A pinch on a button picks at once and
//                    keeps the bar open (only the close button or fist_hold closes it). A pinch on the handle, or a
//                    held pinch on the bar between the buttons, carries the bar until the fingers open.
//   ขั้น 22: option `level` (src/ui/anatomy-level.js) adds the 'anatomy' button. In the level the bar shows the
//            level buttons, a short pinch is level.tap, a held one level.holdStart/holdEnd.
//   ขั้น 24: closing the fingers can push the ray off a small target. A pinch that starts on nothing uses what that
//            hand pointed at a moment before (watchAim, AIM_MEMORY_MS).
//   ขั้น 29: option `levels` gives more than one level, one button each (ด่านเครือข่าย: src/ui/network-level.js). Only one is
//            open at a time; `level` alone is the anatomy level as before.
//   ขั้น 27: "pointed at" is first what the fingertips cover on screen, then what the ray hits (the scene decides). The
//            index finger resting on a button for POKE_MS presses it, once per visit, without a pinch.
//
// Latency per command = now() when the command ran - the frame time the engine used
// (+ engine lastConfirmDelayMs for what runs at pinch:start: the time the pose waited to be confirmed).

import { quantile } from '../core/metrics/index.js';

/** @typedef {'Left'|'Right'} Slot */
/** @typedef {{kind: 'target'|'menu'|'bone'|'stand'|'model'|'plug'|'port', id: string} | null} Hover */
/**
 * What vr-controller needs from a level (anatomy-level.js, network-level.js).
 * @typedef {{isActive: () => boolean, isLoading: () => boolean, enter: () => Promise<void>, menuItems: () => {id: string, label: string, off?: boolean}[],
 *   menu: (id: string) => {kind: any, text: string} | null, tap: (h: Hover) => {kind: any, text: string},
 *   holdStart: (slot: Slot, h: Hover) => {kind: any, text: string} | null, holdEnd: (slot: Slot) => boolean,
 *   isBusy: () => boolean, stopAll: () => any, getState: () => any}} Level
 * @typedef {{id: string, label: string, level: Level, loadingText?: string, openText?: string}} LevelEntry
 */
/** Hover kinds that belong to a level: remembered as an aim only while a level is open. */
const LEVEL_KINDS = new Set(['bone', 'stand', 'plug', 'port']);
/**
 * @typedef {Object} VrSceneApi
 * @property {(slot: Slot) => Hover} hoverOf
 * @property {(id: string) => boolean} shoot
 * @property {(id: string, slot: Slot) => boolean} grab
 * @property {(id: string) => boolean} release
 * @property {() => void} relayout
 * @property {(open: boolean, items?: {id: string, label: string, off?: boolean}[]) => void} setMenu
 * @property {(slot: Slot) => boolean} [grabMenu]  start carrying the menu bar with this hand
 * @property {(slot: Slot) => boolean} [isDirect]  what hoverOf gives is under the fingertips, not only on the ray
 * @property {(slot: Slot) => Hover} [pointAt]  what that hand points at with its index finger (null = not pointing)
 * @property {() => number | null} [handsGap]  how far apart the two hands are on screen (null = not both seen)
 * @property {() => number} [getZoom]  view zoom, 1 = normal
 * @property {(z: number) => void} [setZoom]
 * @property {(id: string) => number} [getTargetScale]
 * @property {(id: string, k: number) => void} [setTargetScale]
 * @property {(slot: Slot, v: number) => void} [setPokeProgress]  ring at that fingertip, 0 = none
 * @property {() => boolean} [releaseMenu]  put the menu bar down where it is
 */
/**
 * @typedef {'shoot'|'miss'|'grab'|'release'|'drop'|'menu_open'|'menu_close'|'menu_pick'|'ignored'} CueKind
 * @typedef {{kind: CueKind, text: string, hand: Slot | null}} Cue
 */

const LATENCY_WINDOW = 200;
/** How long before the fingers began to close an aim still counts. */
export const AIM_MEMORY_MS = 200;
/** The index finger points at a thing this long to click it: passing over one does not. */
export const POKE_MS = 800;
/** Two-hand zoom limits: view zoom (1 = normal) and a box's size. */
export const ZOOM_RANGE = Object.freeze({ view: [1, 3], box: [0.5, 3] });
/** The finger may be missed this long and still be on its button. */
const POKE_GRACE_MS = 150;
/** Closing fingers can slip off the thing they were on: for this long it still beats what the ray then hits. */
export const DIRECT_MEMORY_MS = 120;
/** A box that was just shot moves away: do not remember it for a second shot. */
const SHOT_FORGET_MS = 800;
export const MENU_IDS = Object.freeze(['recenter', 'relayout', 'sound', 'close']);

/**
 * @param {Object} o
 * @param {VrSceneApi} o.scene
 * @param {(cue: Cue) => void} [o.onCue]
 * @param {{isOn: () => boolean, setOn: (v: boolean) => void}} [o.sound]
 * @param {() => void} [o.onRecenter]  "face forward" button on the menu bar (left out when not given)
 * @param {boolean} [o.startOpen]  the bar is open from the start; picks keep it open (ปุ่มปิด / กำค้าง ยังปิดได้)
 * @param {Level} [o.level]  ด่านกายวิภาค (button left out when not given)
 * @param {LevelEntry[]} [o.levels]  every level with its menu button (instead of `level`)
 * @param {() => number} [o.now]
 */
export function createVrController({ scene, onCue = () => {}, sound, onRecenter, startOpen = false, level, levels, now = () => performance.now() }) {
  /** @type {LevelEntry[]} */
  const entries =
    levels ??
    (level
      ? [{ id: 'anatomy', label: 'ด่านกายวิภาค', level, loadingText: 'กำลังเปิดด่านกายวิภาค…', openText: 'ด่านกายวิภาค: ชี้ค้าง = ดูรายละเอียด หยิก = จับเลื่อน' }]
      : []);
  /** The level that is open now, or null. */
  const current = () => entries.find((e) => e.level.isActive())?.level ?? null;
  const anyBusy = () => entries.some((e) => e.level.isBusy());
  /** @type {Record<Slot, string | null>} what each hand holds */
  const held = { Left: null, Right: null };
  let menuOpen = false;
  /** @type {Slot | null} the hand carrying the menu bar */
  let menuMove = null;
  /** Fingers closed now (pinch:start .. pinch:end): 'took' = the pinch took something, 'empty' = it took nothing.
   *  @type {Record<Slot, 'took' | 'empty' | null>} */
  const pinching = { Left: null, Right: null };
  /** Two-hand zoom running: hand gap and size when it began, the box it scales (null = the view).
   *  @type {{gap: number, base: number, id: string | null} | null} */
  let zoom = null;
  /** @type {Record<Slot, {hover: NonNullable<Hover>, ts: number, direct: boolean} | null>} last thing each hand pointed at */
  const aimed = { Left: null, Right: null };
  /** @type {{id: string, ts: number} | null} */
  let lastShot = null;
  /** Pointing finger on a thing: which (kind:id), since when, last seen there, and the thing it already clicked.
   *  @type {Record<Slot, {id: string | null, since: number, seen: number, pressed: string | null}>} */
  const poke = /** @type {any} */ ({});
  function pokeReset(/** @type {Slot} */ slot) {
    poke[slot] = { id: null, since: 0, seen: -Infinity, pressed: null };
    scene.setPokeProgress?.(slot, 0);
  }
  pokeReset('Left');
  pokeReset('Right');
  /** @type {number[]} */ const latencies = [];
  const counts = { shoot: 0, miss: 0, grab: 0, release: 0, dropsByLoss: 0, menuToggles: 0, menuPicks: 0, menuMoves: 0, pokes: 0, ignoredHoldWhileHolding: 0, commands: 0 };
  let lastLatencyMs = null;

  const menuItems = () => [
    ...(onRecenter ? [{ id: 'recenter', label: 'หันกลับด้านหน้า' }] : []),
    ...(current()?.menuItems() ?? [
      { id: 'relayout', label: 'จัดฉากใหม่' },
      { id: 'sound', label: sound?.isOn() === false ? 'เปิดเสียง' : 'ปิดเสียง', off: sound?.isOn() === false },
      ...entries.map((e) => ({ id: e.id, label: e.label })),
    ]),
    { id: 'close', label: 'ปิดเมนู' },
  ];

  /** Open a level (the model loads the first time). The "in" cue comes when it is on screen. @param {LevelEntry} e @param {Slot} slot */
  function enterLevel(e, slot) {
    const level = e.level;
    if (current()) return;
    if (level.isLoading()) {
      onCue({ kind: 'miss', text: 'กำลังโหลดด่าน รอสักครู่', hand: slot });
      return;
    }
    for (const s of /** @type {Slot[]} */ (['Left', 'Right'])) releaseHand(s, false); // the boxes go away in the level
    zoom = null;
    onCue({ kind: 'menu_pick', text: e.loadingText ?? `กำลังเปิด${e.label}…`, hand: slot });
    level.enter().then(
      () => {
        if (menuOpen) scene.setMenu(true, menuItems());
        onCue({ kind: 'menu_open', text: e.openText ?? e.label, hand: slot });
      },
      (err) => {
        console.error(`[vr] level ${e.id} failed to load`, err);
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

  /**
   * What a pinch that starts now acts on: what the hand points at, or just pointed at if that is nothing.
   * @param {Slot} slot @param {number} ts @param {number} confirmMs time since the pose was first seen
   * @returns {Hover}
   */
  function aimOf(slot, ts, confirmMs) {
    const h = scene.hoverOf(slot);
    const last = aimed[slot];
    aimed[slot] = null;
    // between two buttons, or between the bones of the level's model: what it pointed at just before is the better guess
    // the fingers just slipped off a thing (and only the ray is on something now): the same
    const slipped = !!last?.direct && !scene.isDirect?.(slot) && ts - last.ts <= DIRECT_MEMORY_MS + confirmMs;
    if (h && !slipped && !(h.kind === 'menu' && h.id === 'bar') && h.kind !== 'model') return h;
    if (!last || ts - last.ts > AIM_MEMORY_MS + confirmMs) return h;
    if (last.hover.kind === 'menu' && !menuOpen) return h;
    if (h?.kind === 'menu' && last.hover.kind !== 'menu') return h; // on the bar now: never act on something behind it
    if (last.hover.kind === 'target' && lastShot?.id === last.hover.id && ts - lastShot.ts < SHOT_FORGET_MS) return h;
    if (LEVEL_KINDS.has(last.hover.kind) !== !!current() && last.hover.kind !== 'menu') return h;
    return last.hover;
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
  /** @param {Slot} slot @returns {{kind: CueKind, text: string} | null} */
  function carryMenu(slot) {
    if (menuMove || !scene.grabMenu?.(slot)) return null;
    menuMove = slot;
    counts.menuMoves += 1;
    return { kind: 'grab', text: 'จับเมนูแล้ว ขยับมือเพื่อย้าย ปล่อยนิ้วเพื่อวาง' };
  }

  /** A click (point + hold) on something that is not a menu button. @param {Hover} h @param {number} ts @returns {{kind: CueKind, text: string}} */
  function tap(h, ts) {
    const lv = current();
    if (lv) return lv.tap(h);
    if (h?.kind === 'target' && held.Left !== h.id && held.Right !== h.id && scene.shoot(h.id)) {
      lastShot = { id: h.id, ts };
      counts.shoot += 1;
      return { kind: 'shoot', text: 'ยิงโดน!' };
    }
    counts.miss += 1;
    return { kind: 'miss', text: 'พลาด' };
  }

  /** A pinch began on this. @param {Slot} slot @param {Hover} h @returns {{kind: CueKind, text: string} | null} */
  function holdStart(slot, h) {
    if (h?.kind === 'menu') return menuOpen ? carryMenu(slot) : null;
    const lv = current();
    if (lv) return lv.holdStart(slot, h);
    if (h?.kind !== 'target' || held.Left === h.id || held.Right === h.id || !scene.grab(h.id, slot)) return null;
    held[slot] = h.id;
    counts.grab += 1;
    return { kind: 'grab', text: 'หยิบแล้ว' };
  }

  function setMenu(open, count = true) {
    if (!open) dropMenu();
    menuOpen = open;
    scene.setMenu(open, open ? menuItems() : undefined);
    if (count) counts.menuToggles += 1;
  }
  if (startOpen) setMenu(true, false);

  /**
   * A menu button, clicked by pointing at it.
   * @param {string} id @param {Slot} slot @param {number} ts @param {number} confirm
   * @param {(kind: CueKind, text: string, hand: Slot) => void} cue
   */
  function pressButton(id, slot, ts, confirm, cue) {
    counts.menuPicks += 1;
    const entry = entries.find((e) => e.id === id);
    if (entry) {
      measure(ts, confirm);
      enterLevel(entry, slot);
      return;
    }
    const lc = current()?.menu(id) ?? null;
    if (lc) {
      if (menuOpen) scene.setMenu(true, menuItems());
      measure(ts, confirm);
      cue(lc.kind, lc.text, slot);
      return;
    }
    if (id === 'recenter' && onRecenter) {
      onRecenter();
      measure(ts, confirm);
      cue('menu_pick', 'หันกลับด้านหน้าแล้ว', slot);
    } else if (id === 'relayout') {
      scene.relayout();
      measure(ts, confirm);
      cue('menu_pick', 'จัดฉากใหม่แล้ว', slot);
    } else if (id === 'sound') {
      const on = !(sound?.isOn() ?? true);
      sound?.setOn(on);
      scene.setMenu(true, menuItems());
      measure(ts, confirm);
      cue('menu_pick', on ? 'เปิดเสียงแล้ว' : 'ปิดเสียงแล้ว', slot);
    } else {
      setMenu(false);
      measure(ts, confirm);
      cue('menu_close', 'ปิดเมนู', slot);
    }
  }

  /** This hand pressed a button: its finger must leave the buttons before it presses again. */
  function pokeDone(/** @type {Slot} */ slot, /** @type {string} */ id, /** @type {number} */ ts) {
    poke[slot] = { id: null, since: 0, seen: ts, pressed: id };
    scene.setPokeProgress?.(slot, 0);
  }

  /**
   * A pointing finger on a thing: it clicks after resting there for POKE_MS, once, until the finger leaves it.
   * @param {Slot} slot @param {number} ts @param {(kind: CueKind, text: string, hand: Slot) => void} cue
   */
  function watchPoke(slot, ts, cue) {
    const p = poke[slot];
    const h = menuMove || held[slot] || pinching[slot] || anyBusy() ? null : (scene.pointAt?.(slot) ?? null);
    const ok = !!h && h.kind !== 'model' && !(h.kind === 'menu' && (!menuOpen || h.id === 'bar' || h.id === 'move'));
    const key = ok && h ? `${h.kind}:${h.id}` : null;
    if (key) p.seen = ts;
    if (p.pressed) {
      // one click per visit: the finger must leave that thing first (a missed frame does not count as leaving)
      if (key === p.pressed || (!key && ts - p.seen <= POKE_GRACE_MS)) return;
      pokeReset(slot);
    }
    if (!key || !h) {
      if (p.id && ts - p.seen > POKE_GRACE_MS) pokeReset(slot);
      scene.setPokeProgress?.(slot, 0);
      return;
    }
    if (p.id !== key) {
      p.id = key;
      p.since = ts;
    }
    if (ts - p.since < POKE_MS) {
      scene.setPokeProgress?.(slot, Math.max(0.02, (ts - p.since) / POKE_MS));
      return;
    }
    pokeDone(slot, key, ts);
    counts.pokes += 1;
    if (h.kind === 'menu') {
      pressButton(h.id, slot, ts, 0, cue);
      return;
    }
    const c = tap(h, ts);
    measure(ts, 0);
    cue(c.kind, c.text, slot);
  }

  /** This hand's pinch took nothing and the other hand pinches too: zoom the view, or the box the other one holds.
   *  A level's own two-hand hold (the anatomy model's zoom) is the level's. @param {Slot} slot */
  function maybeZoom(slot) {
    const other = slot === 'Left' ? 'Right' : 'Left';
    if (zoom || menuMove || anyBusy() || pinching[slot] !== 'empty' || !pinching[other]) return;
    const box = pinching[other] === 'took' ? held[other] : null;
    if (pinching[other] === 'took' && !box) return;
    const gap = scene.handsGap?.();
    if (!gap) return;
    zoom = box ? { gap, base: scene.getTargetScale?.(box) ?? 1, id: box } : { gap, base: scene.getZoom?.() ?? 1, id: null };
  }

  /**
   * One frame. Call for every frame, also without events (a held pinch becomes a grab by time), after the scene
   * updated its cursors/hover for this frame.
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
        pinching[slot] = 'took';
        const h = aimOf(slot, frame.timestampMs, confirm);
        if (menuOpen && h?.kind === 'menu' && h.id !== 'bar' && !menuMove) {
          // the handle carries the bar; a button is clicked by pointing at it, never by a pinch
          const c = h.id === 'move' ? carryMenu(slot) : { kind: /** @type {CueKind} */ ('ignored'), text: 'ชี้ค้างที่ปุ่มเพื่อกด' };
          if (c) {
            measure(frame.timestampMs, confirm);
            cue(c.kind, c.text, slot);
          }
          continue;
        }
        const c = holdStart(slot, h);
        if (c) {
          measure(frame.timestampMs, confirm);
          cue(c.kind, c.text, slot);
        } else pinching[slot] = 'empty';
        maybeZoom(slot);
      } else if (key === 'pinch:end') {
        pinching[slot] = null;
        zoom = null;
        const hand = slot === 'Left' ? frame.left : frame.right;
        // engine ends a gesture with no pose change only when the hand is not observed (endsLost)
        const lost = !hand?.isObserved || hand.trackId !== ev.trackId;
        /** @type {{kind: CueKind, text: string} | null} */
        let c = null;
        if (menuMove === slot) {
          dropMenu();
          c = { kind: 'release', text: 'วางเมนูแล้ว' };
        } else if (entries.some((e) => e.level.holdEnd(slot))) c = { kind: 'release', text: 'ปล่อยแล้ว' };
        else if (releaseHand(slot, lost)) c = lost ? { kind: 'drop', text: 'มือหาย ของหลุดมือ' } : { kind: 'release', text: 'ปล่อยแล้ว' };
        if (c) {
          measure(frame.timestampMs, 0);
          cue(c.kind, c.text, slot);
        }
      } else if (key === 'fist_hold:start') {
        if (held.Left || held.Right || menuMove || anyBusy()) {
          counts.ignoredHoldWhileHolding += 1;
          continue; // the other hand holds something
        }
        setMenu(!menuOpen);
        measure(frame.timestampMs, 0);
        cue(menuOpen ? 'menu_open' : 'menu_close', menuOpen ? 'เปิดเมนู' : 'ปิดเมนู', slot);
      }
    }
    if (zoom) {
      const gap = scene.handsGap?.();
      if (gap) {
        const [lo, hi] = zoom.id ? ZOOM_RANGE.box : ZOOM_RANGE.view;
        const k = Math.min(hi, Math.max(lo, (zoom.base * gap) / zoom.gap));
        if (zoom.id) scene.setTargetScale?.(zoom.id, k);
        else scene.setZoom?.(k);
      }
    }
    for (const slot of /** @type {Slot[]} */ (['Left', 'Right'])) watchPoke(slot, frame.timestampMs, cue);
    return cues;
  }

  return {
    handle,
    /** Call once per frame, after handle(): remembers what each hand points at. @param {number} ts */
    watchAim(ts) {
      for (const s of /** @type {Slot[]} */ (['Left', 'Right'])) {
        const h = scene.hoverOf(s);
        const direct = !!scene.isDirect?.(s);
        const last = aimed[s];
        if (last?.direct && !direct && ts - last.ts <= DIRECT_MEMORY_MS) continue;
        if (h && h.kind !== 'model' && !(h.kind === 'menu' && (h.id === 'bar' || h.id === 'move'))) aimed[s] = { hover: h, ts, direct };
      }
    },
    /** Drop everything without counting it as a loss (engine replaced, tracking reset, camera stopped). */
    releaseAll() {
      dropMenu();
      for (const e of entries) e.level.stopAll();
      pinching.Left = pinching.Right = null;
      zoom = null;
      for (const s of /** @type {Slot[]} */ (['Left', 'Right'])) {
        pokeReset(s);
        const id = held[s];
        if (id) scene.release(id);
        held[s] = null;
      }
    },
    closeMenu() {
      if (menuOpen) setMenu(false);
    },
    getState: () => ({
      held: { ...held },
      menuOpen,
      ...(menuMove ? { menuMovedBy: menuMove } : {}),
      // the open level, else the first one (the anatomy level when it is the only one)
      ...(entries.length ? { level: (current() ?? entries[0].level).getState(), levels: Object.fromEntries(entries.map((e) => [e.id, e.level.getState()])) } : {}),
    }),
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

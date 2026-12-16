// ด่านเครือข่าย: เสียบสาย LAN (ขั้น 29). What the hands do in the level, over the rules (network-game.js) and the 3D
// stage (src/adapters/network-stage.js, loaded lazily on the first enter):
//   pinch held (anywhere)          -> take the plug: it flies to the fingers and follows them over the front of the switch
//                                     (ขั้น 30; it used to need the pinch right on the small plug, which was hard)
//   plug reaches the asked port    -> it goes in by itself: the ring turns green, "PORT CONNECTED +100 XP"
//   plug reaches another port      -> red flash, no points; the plug stays in the hand
//   fingers open                   -> close to the asked port: it goes in. Elsewhere the plug waits a moment where it is
//                                     (a pinch that flickers open can take it again), then goes back to where it hangs
//   short pinch on a port          -> its number and VLAN; on the plug: how to take it
//   buttons                        -> new round, leave the level
// Used by src/ui/vr-controller.js (option `levels`). Pure logic, tested in node with a fake stage.

import { createNetworkGame, formatClock, vlanOfPort, XP_PER_PORT } from './network-game.js';

/** @typedef {'Left'|'Right'} Slot */
/** @typedef {{kind: string, id: string} | null} Hover */
/** @typedef {{kind: 'shoot'|'miss'|'grab'|'release'|'menu_pick'|'menu_open'|'menu_close', text: string}} LevelCue */
/**
 * @typedef {Object} NetStage  what this file needs from the 3D stage (network-stage.js)
 * @property {(lines: {text: string, done?: boolean, now?: boolean, color?: string}[], title: string) => void} setObjective
 * @property {(fn: () => {clock: string, xp: number}) => void} setHud
 * @property {(port: number | null, color?: string) => void} setTarget  ring + label on the asked port
 * @property {(port: number) => void} connect  a cable stays in that port (animated)
 * @property {(port: number) => void} flashWrong
 * @property {(text: string, sub: string, ok: boolean) => void} banner
 * @property {(slot: Slot) => boolean} beginHold  take the free plug with this hand
 * @property {(slot: Slot) => boolean} endHold  the plug goes back
 * @property {() => void} letGo
 * @property {(fn: (port: number, overMs: number) => boolean | undefined) => void} onReach  the held plug is over a port: true = it goes in, false = no, undefined = not yet
 * @property {() => void} reset  all cables out, a new plug hangs ready
 * @property {(on: boolean) => void} [setPlugReady]  a free plug is there to take
 */

export const NET_MENU_IDS = Object.freeze(['net_reset', 'net_exit']);
/** The plug stays over a port that is not the asked one this long before it counts as a wrong try. */
export const WRONG_AFTER_MS = 350;

/**
 * @param {Object} o
 * @param {{setLevel: (stage: any) => void}} o.scene
 * @param {() => Promise<NetStage>} o.load  builds the stage (dynamic import); called once
 * @param {(cue: LevelCue) => void} [o.onCue]  sound + toast for what happens without a pinch event (the plug goes in)
 * @param {(on: boolean) => void} [o.onActive]
 * @param {() => number} [o.now]
 */
export function createNetworkLevel({ scene, load, onCue = () => {}, onActive = () => {}, now }) {
  /** @type {NetStage | null} */
  let stage = null;
  /** @type {Promise<NetStage> | null} */
  let loading = null;
  let active = false;
  const game = createNetworkGame(now ? { now } : {});
  /** The hand that holds the plug. @type {Slot | null} */
  let holder = null;

  function refresh() {
    if (!stage) return;
    const st = game.getState();
    const cur = game.current();
    const lines = game.tasks().map((t, i) => ({
      text: `เสียบสาย Port ${t.port} → ${t.vlan}`,
      done: i < st.index,
      now: i === st.index,
      color: t.color,
    }));
    stage.setObjective(lines, st.done ? `ภารกิจสำเร็จ  ${formatClock(game.elapsed())}` : `ภารกิจ ${Math.min(st.index + 1, st.total)}/${st.total}`);
    stage.setTarget(cur ? cur.port : null, cur?.color);
    stage.setPlugReady?.(!!cur);
  }

  /**
   * The held plug is over a port. The asked one takes it at once; another one counts as a try only after the plug stayed
   * there WRONG_AFTER_MS (passing over ports on the way to the asked one is not a mistake).
   * @param {number} port @param {number} [overMs] @returns {boolean | undefined}
   */
  function reach(port, overMs = Infinity) {
    const cur = game.current();
    if (cur && port !== cur.port && !game.isConnected(port) && overMs < WRONG_AFTER_MS) return undefined;
    const r = game.plug(port);
    if (r.ok) {
      holder = null;
      stage?.connect(port);
      stage?.banner('PORT CONNECTED', `+${r.xp} XP`, true);
      refresh();
      const end = r.done ? `  ครบทุกพอร์ต! เวลา ${formatClock(game.elapsed())} ได้ ${game.getState().xp} XP` : '';
      onCue({ kind: 'shoot', text: `เชื่อม Port ${port} (${r.task.vlan}) แล้ว +${r.xp} XP${end}` });
      return true;
    }
    if (r.reason === 'wrong' && r.asked) {
      stage?.flashWrong(port);
      onCue({ kind: 'miss', text: `ผิดพอร์ต: Port ${port} เป็น ${vlanOfPort(port)} ต้องเสียบ Port ${r.asked.port}` });
    }
    return false;
  }

  function stopAll() {
    if (!holder) return false;
    holder = null;
    stage?.letGo();
    return true;
  }

  function exit() {
    if (!active) return;
    stopAll();
    active = false;
    scene.setLevel(null);
    onActive(false);
  }

  return {
    id: 'network',
    isActive: () => active,
    isLoading: () => !!loading && !stage,
    async enter() {
      if (active) return;
      if (!stage) {
        loading = loading ?? load();
        try {
          stage = await loading;
        } catch (e) {
          loading = null;
          throw e;
        }
        stage.onReach(reach);
        stage.setHud(() => ({ clock: formatClock(game.elapsed()), xp: game.getState().xp }));
      }
      active = true;
      holder = null;
      game.reset();
      stage.reset();
      refresh();
      scene.setLevel(stage);
      onActive(true);
    },
    exit,
    menuItems: () => [
      { id: 'net_reset', label: 'เริ่มรอบใหม่' },
      { id: 'net_exit', label: 'ออกจากด่าน' },
    ],
    /** @param {string} id @returns {LevelCue | null} */
    menu(id) {
      if (!active || !stage) return null;
      if (id === 'net_reset') {
        stopAll();
        game.reset();
        stage.reset();
        refresh();
        return { kind: 'menu_pick', text: 'เริ่มรอบใหม่: หยิกค้างไว้ สายจะลอยมาที่นิ้ว แล้วพาไปที่พอร์ตที่มีวงแหวน' };
      }
      if (id === 'net_exit') {
        exit();
        return { kind: 'menu_close', text: 'ออกจากด่านแล้ว' };
      }
      return null;
    },
    /** Short pinch. @param {Hover} h @returns {LevelCue} */
    tap(h) {
      if (h?.kind === 'plug') return { kind: 'menu_pick', text: 'หยิกค้างไว้ครู่หนึ่งเพื่อหยิบสาย' };
      if (h?.kind === 'port') {
        const port = Number(h.id.replace(/^p/, ''));
        const state = game.isConnected(port) ? 'เชื่อมแล้ว' : 'ว่าง';
        return { kind: 'menu_pick', text: `Port ${port} · ${vlanOfPort(port)} · ${state}` };
      }
      const cur = game.current();
      return { kind: 'miss', text: cur ? `หยิกค้างไว้ครู่หนึ่ง (ตรงไหนก็ได้) สายจะลอยมาที่นิ้ว แล้วพาไปเสียบ Port ${cur.port}` : 'ครบทุกพอร์ตแล้ว กด เริ่มรอบใหม่ เพื่อเล่นอีกครั้ง' };
    },
    /** @param {Slot} slot @param {Hover} h @returns {LevelCue | null} */
    holdStart(slot, h) {
      // ขั้น 30: a held pinch anywhere (the menu bar is handled before this) takes the plug: it flies to the fingers.
      // Aiming a pinch at a small plug low in the view was the hard part, so it is not asked for.
      if (!active || !stage || holder) return null;
      const cur = game.current();
      if (!cur || !stage.beginHold(slot)) return null;
      holder = slot;
      game.start();
      return { kind: 'grab', text: `หยิบสายแล้ว${h?.kind === 'plug' ? '' : ' (สายลอยมาที่นิ้ว)'} พาไปเสียบ Port ${cur.port} (${cur.vlan})` };
    },
    /** @param {Slot} slot */
    holdEnd(slot) {
      if (holder !== slot || !stage) return false;
      holder = null;
      const before = game.getState().index;
      stage.endHold(slot);
      // the plug went in as the fingers opened: its own cue (+XP) already played, no "let go" cue over it
      return game.getState().index === before;
    },
    isBusy: () => !!holder,
    stopAll,
    getState: () => ({ active, loaded: !!stage, holder, xpPerPort: XP_PER_PORT, ...game.getState(), clock: formatClock(game.elapsed()) }),
    getStage: () => stage,
  };
}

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
// ด่านซ่อมเน็ต (missions 1–5, spec docs/superpowers/specs/2026-12-17-network-fix-missions-design.md): the plug round is
// mission 0; "ภารกิจถัดไป" walks 0 -> 1 … 5 -> 0. In a mission:
//   ส่งแพ็กเก็ต                   -> the packet ball walks the trace and stops red where the network is broken (free, any time)
//   short pinch on a device        -> the "inside the device" card: why the packet stopped there, or its settings
//   pinch held, carry, open        -> a card / tag / rule goes onto a device, port or row: one repair (net-sim applyAction)
//   คำใบ้                          -> the mission's hint; that run loses its time star
// Used by src/ui/vr-controller.js (option `levels`). Pure logic, tested in node with a fake stage.

import { createNetworkGame, formatClock, vlanOfPort, VLANS, XP_PER_PORT } from './network-game.js';
import { MISSIONS, REASON_TEXT, insideText } from './net-missions.js';
import { createMissionRun, createProgressStore } from './net-progress.js';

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
 * @property {(m: import('./net-missions.js').Mission | null, state: import('./net-sim.js').NetState | null) => void} showMission  null = the plug round
 * @property {(state: import('./net-sim.js').NetState) => void} setNetState  draw the network again after a repair
 * @property {(hops: import('./net-sim.js').Hop[], stop?: {device: string}) => void} playPacket  again = the running one stops, a new one starts
 * @property {(deviceId: string, text: string) => void} showInside
 * @property {(stars: number, best: number | null) => void} setStars
 * @property {(items: Pickable[]) => void} setPickables  what the hands can carry in this mission
 * @property {(slot: Slot, itemId: string) => boolean} beginCarry  the item flies to the fingers
 * @property {(fn: (itemId: string, target: DropTarget | null) => import('./net-sim.js').FixAction | null) => void} onDrop
 *   the fingers opened while carrying: an action back = the item stays there, null = it goes back
 */
/** @typedef {{id: string, kind: 'cable'|'gateway_card'|'vlan_tag'|'acl_rule', label: string, color?: string}} Pickable */
/** @typedef {{device: string, port?: string|number, index?: number}} DropTarget */

export const NET_MENU_IDS = Object.freeze(['net_send', 'net_hint', 'net_reset', 'net_next', 'net_exit']);
/** The plug stays over a port that is not the asked one this long before it counts as a wrong try. */
export const WRONG_AFTER_MS = 350;

/**
 * @param {Object} o
 * @param {{setLevel: (stage: any) => void}} o.scene
 * @param {() => Promise<NetStage>} o.load  builds the stage (dynamic import); called once
 * @param {(cue: LevelCue) => void} [o.onCue]  sound + toast for what happens without a pinch event (the plug goes in)
 * @param {(on: boolean) => void} [o.onActive]
 * @param {() => number} [o.now]
 * @param {Pick<Storage,'getItem'|'setItem'> | null} [o.storage]  where the best stars of each mission are kept
 */
export function createNetworkLevel({ scene, load, onCue = () => {}, onActive = () => {}, now, storage = null }) {
  /** @type {NetStage | null} */
  let stage = null;
  /** @type {Promise<NetStage> | null} */
  let loading = null;
  let active = false;
  const game = createNetworkGame(now ? { now } : {});
  /** The hand that holds the plug. @type {Slot | null} */
  let holder = null;
  const store = createProgressStore(storage);
  /** 0 = the plug round, 1..MISSIONS.length = a repair mission */
  let mission = 0;
  /** @type {ReturnType<typeof createMissionRun> | null} */
  let run = null;
  /** The last packet sent, for the "inside" card. @type {import('./net-sim.js').TraceResult | null} */
  let lastTrace = null;
  /** @type {Map<string, {kind: Pickable['kind'], value: any} & Pickable>} */
  const items = new Map();
  /** The carried item went in when the fingers opened. */
  let dropped = false;
  const m = () => MISSIONS[mission - 1];

  /** What the hands can carry, from what the mission lets them repair. @returns {Pickable[]} */
  function pickables() {
    items.clear();
    const f = m().fixables;
    const st = /** @type {any} */ (/** @type {any} */ (run).state());
    for (const id of f.plug ?? []) items.set(`cable:${id}`, { id: `cable:${id}`, kind: 'cable', label: `สาย ${id}`, value: id });
    if (f.set_access_vlan) {
      for (const v of [10, 20, 30]) {
        const label = `VLAN ${v}`;
        items.set(`vlan:${v}`, { id: `vlan:${v}`, kind: 'vlan_tag', label, color: /** @type {any} */ (VLANS)[label], value: v });
      }
    }
    for (const id of f.move_acl ?? []) {
      st.devices[id].acl.forEach((/** @type {any} */ r, /** @type {number} */ i) =>
        items.set(`acl:${id}:${i}`, { id: `acl:${id}:${i}`, kind: 'acl_rule', label: `${r.action} ${r.src}`, value: { device: id, index: i } }),
      );
    }
    if (f.set_gateway) {
      const ips = new Set();
      for (const d of Object.values(st.devices)) if (/** @type {any} */ (d).kind === 'router') for (const i of Object.values(/** @type {any} */ (d).ifaces)) ips.add(/** @type {any} */ (i).ip);
      for (const id of f.set_gateway) ips.add(st.devices[id].gateway);
      for (const ip of [...ips].sort()) items.set(`gw:${ip}`, { id: `gw:${ip}`, kind: 'gateway_card', label: `Gateway ${ip}`, value: ip });
    }
    return [...items.values()].map(({ id, kind, label, color }) => ({ id, kind, label, ...(color ? { color } : {}) }));
  }

  function refreshMission() {
    if (!stage || !run) return;
    const r = run.getState();
    const lines = [...m().story.split('\n').map((text) => ({ text })), { text: `เป้าหมาย: ${m().goal}`, now: !r.passed, done: r.passed }];
    stage.setObjective(lines, `ภารกิจ ${mission}/${MISSIONS.length} · ${m().title}`);
  }

  /** Show the current mission from its start (the plug round for 0). */
  function openMission() {
    if (!stage) return;
    stopAll();
    lastTrace = null;
    if (mission === 0) {
      run = null;
      game.reset();
      stage.reset();
      stage.showMission(null, null);
      refresh();
      return;
    }
    run = createMissionRun(m(), now ? { now } : {});
    stage.showMission(m(), run.state());
    stage.setPickables(pickables());
    stage.setStars(0, store.get(m().id)?.bestStars ?? null);
    refreshMission();
  }

  /**
   * One repair from the hands, and what to tell the player.
   * @param {import('./net-sim.js').FixAction} a @returns {{changed: boolean, cue: LevelCue}}
   */
  function act(a) {
    if (!run || !stage) return { changed: false, cue: { kind: 'miss', text: '' } };
    const r = run.act(a);
    if (!r.changed) return { changed: false, cue: { kind: 'miss', text: r.ok ? 'ค่าเดิม ไม่มีอะไรเปลี่ยน' : 'ตรงนั้นแก้ไม่ได้ ของกลับที่เดิม' } };
    lastTrace = null;
    stage.setNetState(run.state());
    stage.setPickables(pickables());
    if (r.passed) {
      const s = run.getState();
      store.record(m().id, s.stars, s.elapsedMs);
      stage.banner('ซ่อมสำเร็จ', '★'.repeat(s.stars), true);
      stage.setStars(s.stars, store.get(m().id)?.bestStars ?? s.stars);
      refreshMission();
      return { changed: true, cue: { kind: 'shoot', text: `ซ่อมสำเร็จ ได้ ${s.stars} ดาว เวลา ${formatClock(s.elapsedMs)}` } };
    }
    refreshMission();
    return { changed: true, cue: { kind: 'menu_pick', text: 'เปลี่ยนแล้ว กด ส่งแพ็กเก็ต เพื่อลองดู' } };
  }

  /** The stage asks what a dropped item does on a target. @param {string} itemId @param {DropTarget | null} target */
  function drop(itemId, target) {
    const it = items.get(itemId);
    dropped = false;
    if (!it || !target) return null;
    /** @type {import('./net-sim.js').FixAction | null} */
    let a = null;
    if (it.kind === 'gateway_card') a = { type: 'set_gateway', device: target.device, gateway: it.value };
    if (it.kind === 'cable' && target.port !== undefined) a = { type: 'plug', device: it.value, port: 'eth0', toDevice: target.device, toPort: target.port };
    if (it.kind === 'vlan_tag' && target.port !== undefined) a = { type: 'set_access_vlan', device: target.device, port: Number(target.port), vlan: it.value };
    if (it.kind === 'acl_rule' && target.index !== undefined && target.device === it.value.device) a = { type: 'move_acl', device: target.device, from: it.value.index, to: target.index };
    if (!a) return null;
    const r = act(a);
    onCue(r.cue); // the drop comes from the stage, not from a pinch event: the cue goes out here
    if (!r.changed) return null;
    dropped = true;
    return a;
  }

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
        stage.onDrop(drop);
        stage.setHud(() => ({ clock: formatClock(run ? run.getState().elapsedMs : game.elapsed()), xp: game.getState().xp }));
      }
      active = true;
      holder = null;
      openMission();
      scene.setLevel(stage);
      onActive(true);
    },
    exit,
    menuItems: () => [
      ...(mission
        ? [
            { id: 'net_send', label: 'ส่งแพ็กเก็ต' },
            { id: 'net_hint', label: 'คำใบ้' },
            { id: 'net_reset', label: 'เริ่มภารกิจใหม่' },
          ]
        : [{ id: 'net_reset', label: 'เริ่มรอบใหม่' }]),
      { id: 'net_next', label: 'ภารกิจถัดไป' },
      { id: 'net_exit', label: 'ออกจากด่าน' },
    ],
    /** @param {string} id @returns {LevelCue | null} */
    menu(id) {
      if (!active || !stage) return null;
      if (id === 'net_next') {
        mission = (mission + 1) % (MISSIONS.length + 1);
        openMission();
        return { kind: 'menu_pick', text: mission ? `ภารกิจ ${mission}: ${m().title} · ${m().goal}` : 'ฝึกเสียบสาย: หยิกค้างไว้ สายจะลอยมาที่นิ้ว' };
      }
      if (run && id === 'net_reset') {
        openMission();
        return { kind: 'menu_pick', text: `เริ่มภารกิจใหม่: ${m().goal}` };
      }
      if (run && id === 'net_send') {
        const t = run.send();
        lastTrace = t;
        stage.playPacket(t.hops, t.ok ? undefined : t.stop);
        if (t.ok) return { kind: 'shoot', text: 'แพ็กเก็ตถึงปลายทางแล้ว' };
        return { kind: 'miss', text: `แพ็กเก็ตหยุดที่ ${t.stop.device} หยิกสั้นที่อุปกรณ์นั้นเพื่อดูข้างใน` };
      }
      if (run && id === 'net_hint') return { kind: 'menu_pick', text: `คำใบ้: ${run.useHint()}` };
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
      if (run && stage && h?.kind === 'device') {
        const text = insideText(run.state(), h.id, lastTrace && !lastTrace.ok ? lastTrace.stop : undefined);
        stage.showInside(h.id, text);
        return { kind: 'menu_pick', text };
      }
      if (run && h?.kind === 'chip') {
        // id = device:port:vlan
        const [device, port, vlan] = h.id.split(':');
        return act({ type: 'toggle_trunk_vlan', device, port: Number(port), vlan: Number(vlan) }).cue;
      }
      if (run && h?.kind === 'rule') {
        // id = device:index
        const [device, index] = h.id.split(':');
        return act({ type: 'flip_acl', device, index: Number(index) }).cue;
      }
      if (run) return { kind: 'miss', text: 'กด ส่งแพ็กเก็ต ในเมนู ดูว่าหยุดที่ไหน แล้วหยิกสั้นที่อุปกรณ์นั้น' };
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
      if (run) {
        if (run.getState().passed) return null;
        const first = items.keys().next().value;
        const id = h?.kind === 'pickable' && items.has(h.id) ? h.id : first;
        if (!id) return { kind: 'miss', text: 'ภารกิจนี้ซ่อมด้วยการหยิกสั้น ไม่มีของให้หยิบ' };
        if (!stage.beginCarry(slot, id)) return null;
        holder = slot;
        return { kind: 'grab', text: `หยิบ ${/** @type {any} */ (items.get(id)).label} แล้ว พาไปวางที่เป้าหมาย` };
      }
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
      if (run) {
        dropped = false;
        stage.endHold(slot);
        return !dropped; // went in: its own cue already played
      }
      const before = game.getState().index;
      stage.endHold(slot);
      // the plug went in as the fingers opened: its own cue (+XP) already played, no "let go" cue over it
      return game.getState().index === before;
    },
    isBusy: () => !!holder,
    stopAll,
    getState: () => ({ active, loaded: !!stage, holder, xpPerPort: XP_PER_PORT, ...game.getState(), clock: formatClock(game.elapsed()), mission, run: run?.getState() ?? null }),
    getStage: () => stage,
  };
}

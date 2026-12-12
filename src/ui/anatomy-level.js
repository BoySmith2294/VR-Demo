// ด่านกายวิภาค: โครงกระดูก (ขั้น 22). What the hands do in the level, over the game rules (anatomy-game.js)
// and the 3D stage (src/adapters/anatomy-stage.js, loaded lazily on the first enter):
//   point at a bone       -> it lights up and its name floats above it (stage, from the scene's hover)
//   pinch a bone          -> select it: the panel shows its name, latin name, group, side
//                            in "หาให้เจอ": the pinch is the answer
//   fist on a bone/stand  -> turn the skeleton with the hand (left/right); open palm or opening the fist stops
//   menu bar buttons      -> group filter, reset angle, quiz on/off, leave the level
// Used by src/ui/vr-controller.js (option `level`). Pure logic, tested in node with a fake stage.

import { createAnatomyGame, GROUP_LABELS } from './anatomy-game.js';

/** @typedef {'Left'|'Right'} Slot */
/** @typedef {{kind: string, id: string} | null} Hover */
/** @typedef {{kind: 'shoot'|'miss'|'grab'|'release'|'menu_pick'|'menu_open'|'menu_close', text: string}} LevelCue */
/**
 * @typedef {Object} LevelStage  what this file needs from the 3D stage (anatomy-stage.js)
 * @property {import('./anatomy-game.js').Bone[]} bones
 * @property {(fn: (id: string) => boolean) => void} setShown
 * @property {(id: string | null) => void} setSelected
 * @property {(ids: string[], color: 'ok'|'wrong'|'reveal', ms?: number) => void} flash
 * @property {(lines: {text: string, size?: number, color?: string, weight?: number, italic?: boolean}[]) => void} setPanel
 * @property {(slot: Slot) => boolean} beginTurn
 * @property {(slot: Slot) => boolean} endTurn
 * @property {() => void} resetAngle
 */
/**
 * @typedef {Object} LevelScene  the VR scene part (src/adapters/vr-scene.js)
 * @property {(stage: any) => void} setLevel  stage = show it (and hide the targets), null = back to the targets
 */

export const LEVEL_MENU_IDS = Object.freeze(['anat_group', 'anat_reset', 'anat_quiz', 'anat_exit']);
const SIDE = { left: 'ซ้ายของร่าง', right: 'ขวาของร่าง' };

/**
 * @param {Object} o
 * @param {LevelScene} o.scene
 * @param {() => Promise<LevelStage>} o.load  builds the stage (dynamic import + model fetch); called once
 * @param {(on: boolean) => void} [o.onActive]  page side (credit line under the view)
 * @param {number} [o.seed]
 */
export function createAnatomyLevel({ scene, load, onActive = () => {}, seed }) {
  /** @type {LevelStage | null} */
  let stage = null;
  /** @type {ReturnType<typeof createAnatomyGame> | null} */
  let game = null;
  /** @type {Promise<LevelStage> | null} */
  let loading = null;
  let active = false;
  /** @type {Slot | null} */
  let turning = null;

  function refreshPanel() {
    if (!stage || !game) return;
    const q = game.getQuiz();
    const sel = game.getSelected();
    /** @type {{text: string, size?: number, color?: string, weight?: number, italic?: boolean}[]} */
    let lines;
    if (q && !q.done) {
      lines = [
        { text: `หาให้เจอ  ข้อ ${q.number}/${q.total}   คะแนน ${q.score}`, size: 34, color: '#93c5fd' },
        { text: /** @type {string} */ (q.asked), size: 62, weight: 750, color: '#fde68a' },
        { text: 'ชี้ที่กระดูกชิ้นนี้แล้วหยิก (ข้างไหนก็ได้)', size: 32, color: '#cbd5e1' },
      ];
    } else if (q && q.done) {
      lines = [
        { text: 'จบรอบ หาให้เจอ', size: 40, color: '#93c5fd' },
        { text: `ได้ ${q.score} / ${q.total}`, size: 72, weight: 750, color: '#fde68a' },
        { text: 'กดปุ่ม หาให้เจอ บนแถบเมนูเพื่อเล่นอีกครั้ง', size: 30, color: '#cbd5e1' },
      ];
    } else if (sel) {
      lines = [
        { text: sel.name, size: 58, weight: 750, color: '#fde68a' },
        ...(sel.latin ? [{ text: sel.latin, size: 38, italic: true, color: '#e2e8f0' }] : []),
        { text: `กลุ่ม: ${GROUP_LABELS[/** @type {keyof typeof GROUP_LABELS} */ (sel.group)] ?? sel.group}${sel.side ? `   ข้าง: ${SIDE[/** @type {'left'|'right'} */ (sel.side)] ?? sel.side}` : ''}`, size: 32, color: '#cbd5e1' },
      ];
    } else {
      lines = [
        { text: 'ด่านกายวิภาค: โครงกระดูก', size: 46, weight: 750, color: '#f8fafc' },
        { text: `แสดง: ${game.groupLabel()}`, size: 32, color: '#93c5fd' },
        { text: 'ชี้ = ดูชื่อ   หยิก = เลือก   กำที่แท่น/โครง แล้วขยับมือซ้ายขวา = หมุน   แบมือ = ปล่อย', size: 30, color: '#cbd5e1' },
      ];
    }
    stage.setPanel(lines);
  }

  function stopTurn() {
    if (!turning || !stage) return false;
    stage.endTurn(turning);
    turning = null;
    return true;
  }

  function exit() {
    if (!active) return;
    stopTurn();
    active = false;
    game?.reset();
    scene.setLevel(null);
    onActive(false);
  }

  return {
    isActive: () => active,
    isLoading: () => !!loading && !stage,
    /**
     * Load (first time only) and show the level. Resolves when it is on screen.
     * @returns {Promise<void>}
     */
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
        game = createAnatomyGame(stage.bones, { seed });
      }
      active = true;
      const g = /** @type {NonNullable<typeof game>} */ (game);
      g.reset();
      stage.setShown((id) => g.isVisible(id));
      stage.setSelected(null);
      stage.resetAngle();
      refreshPanel();
      scene.setLevel(stage);
      onActive(true);
    },
    exit,
    /** Level buttons for the menu bar (between "face forward" and "close"). */
    menuItems() {
      const q = game?.getQuiz();
      return [
        { id: 'anat_group', label: `แสดง: ${game?.groupLabel() ?? GROUP_LABELS.all} (กดเพื่อเปลี่ยน)` },
        { id: 'anat_reset', label: 'รีเซ็ตมุม' },
        { id: 'anat_quiz', label: q && !q.done ? 'เลิกเล่น หาให้เจอ' : 'หาให้เจอ', off: !!(q && !q.done) },
        { id: 'anat_exit', label: 'ออกจากด่าน' },
      ];
    },
    /**
     * A level button was pinched. null = not a level button.
     * @param {string} id @returns {LevelCue | null}
     */
    menu(id) {
      if (!active || !stage || !game) return null;
      const g = game;
      const st = stage;
      if (id === 'anat_group') {
        g.nextGroup();
        st.setShown((x) => g.isVisible(x));
        st.setSelected(g.getSelected()?.id ?? null);
        refreshPanel();
        return { kind: 'menu_pick', text: `แสดง: ${g.groupLabel()}` };
      }
      if (id === 'anat_reset') {
        stopTurn();
        st.resetAngle();
        return { kind: 'menu_pick', text: 'รีเซ็ตมุมแล้ว' };
      }
      if (id === 'anat_quiz') {
        const q = g.getQuiz();
        if (q && !q.done) {
          g.stopQuiz();
          refreshPanel();
          return { kind: 'menu_pick', text: 'เลิกเล่นแล้ว' };
        }
        if (!g.startQuiz()) return { kind: 'miss', text: 'กลุ่มนี้ไม่มีกระดูกให้ถาม ลองเปลี่ยนกลุ่ม' };
        st.setSelected(null);
        refreshPanel();
        return { kind: 'menu_pick', text: `หาให้เจอ: ${g.question()}` };
      }
      if (id === 'anat_exit') {
        exit();
        return { kind: 'menu_close', text: 'ออกจากด่านแล้ว' };
      }
      return null;
    },
    /**
     * Pinch off the menu bar while in the level.
     * @param {Hover} h @returns {LevelCue}
     */
    pinch(h) {
      if (!stage || !game || h?.kind !== 'bone') return { kind: 'miss', text: 'ชี้ที่กระดูกแล้วหยิก' };
      const g = game;
      const st = stage;
      if (g.getQuiz() && !g.getQuiz()?.done) {
        const r = /** @type {NonNullable<ReturnType<typeof g.answer>>} */ (g.answer(h.id));
        if (r.ok) st.flash([h.id], 'ok');
        else {
          st.flash([h.id], 'wrong');
          if (r.revealed) st.flash(r.revealed, 'reveal', 1800);
        }
        refreshPanel();
        const q = /** @type {NonNullable<ReturnType<typeof g.getQuiz>>} */ (g.getQuiz());
        const end = r.done ? `  จบรอบ ได้ ${q.score}/${q.total}` : '';
        if (r.ok) return { kind: 'shoot', text: `ถูก! ${r.bone.name}${end}` };
        if (r.revealed) return { kind: 'miss', text: `เฉลย: ${r.asked} (สีเขียว)${end}` };
        return { kind: 'miss', text: `ยังไม่ใช่ ชิ้นนี้คือ ${r.bone.name}` };
      }
      const b = g.select(h.id);
      st.setSelected(b);
      refreshPanel();
      return { kind: 'menu_pick', text: b ? `เลือก ${g.getSelected()?.name}` : 'ชี้ที่กระดูกแล้วหยิก' };
    },
    /**
     * Fist on a bone or the stand: turn with this hand.
     * @param {Slot} slot @param {Hover} h
     */
    turnStart(slot, h) {
      if (!active || !stage || turning || (h?.kind !== 'bone' && h?.kind !== 'stand')) return false;
      if (!stage.beginTurn(slot)) return false;
      turning = slot;
      return true;
    },
    /** @param {Slot} slot */
    turnEnd(slot) {
      return turning === slot && stopTurn();
    },
    isTurning: () => !!turning,
    stopTurn,
    getState() {
      return {
        active,
        loaded: !!stage,
        turning,
        group: game?.getGroup() ?? 'all',
        selected: game?.getSelected()?.id ?? null,
        quiz: game?.getQuiz() ?? null,
      };
    },
    /** The loaded stage (DEV evidence: bone positions). */
    getStage: () => stage,
  };
}

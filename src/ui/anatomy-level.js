// ด่านกายวิภาค: โครงกระดูก (ขั้น 22). What the hands do in the level, over the game rules (anatomy-game.js)
// and the 3D stage (src/adapters/anatomy-stage.js, loaded lazily on the first enter):
//   point at a bone       -> it lights up and its name floats above it (stage, from the scene's hover)
//   short pinch on a bone -> select it: the panel shows its details (all from the model file, or measured on it)
//                            in "หาให้เจอ": the pinch is the answer (a held pinch never is)
//   pinch held on the model (also in the gaps between the bones) -> hold it: hand left/right = slide, down = closer, up = farther; open fingers = let go
//   pinch held beside it  -> turn the skeleton (left/right); while the other hand holds a bone: turn that bone
//   pinch held with both hands -> apart/together = bigger/smaller, both up/down = raise/lower
//   "แยกส่วน" button       -> exploded view; a pinch held on a bone then pulls out that bone (on the stand = all)
//   "เข้าใกล้" / "ถอยออก"  -> the model comes closer / goes away one step per press, no hold and no drag
//   other buttons         -> group filter, reset, quiz on/off, leave the level
// Used by src/ui/vr-controller.js (option `level`). Pure logic, tested in node with a fake stage.

import { createAnatomyGame, GROUP_LABELS, KIND_LABELS } from './anatomy-game.js';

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
 * @property {number} [modelHeight]
 * @property {(slot: Slot, id: string | null, at?: any) => 'move'|'zoom'|'piece'|null} beginHold
 * @property {(slot: Slot) => boolean} endHold
 * @property {(slot: Slot) => boolean} beginDrag
 * @property {(slot: Slot) => boolean} endDrag
 * @property {() => void} letGo
 * @property {(on: boolean, animate?: boolean) => void} setSplit
 * @property {(animate?: boolean) => void} resetModel
 * @property {(ratio: number) => boolean} stepDistance
 * @property {() => Record<string, any>} getHandling
 */
/**
 * @typedef {Object} LevelScene  the VR scene part (src/adapters/vr-scene.js)
 * @property {(stage: any) => void} setLevel  stage = show it (and hide the targets), null = back to the targets
 * @property {(slot: Slot) => any} [hitPointOf]  world point the hand's ray hits
 */

export const LEVEL_MENU_IDS = Object.freeze(['anat_near', 'anat_far', 'anat_group', 'anat_split', 'anat_reset', 'anat_quiz', 'anat_exit']);
/** One press of "เข้าใกล้": the distance times this ("ถอยออก" the other way). From the start 4 presses reach the nearest. */
const STEP = 0.7;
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
  let split = false;
  /** What each pinching hand does. @type {Record<Slot, 'move'|'zoom'|'piece'|'turn'|null>} */
  const holding = { Left: null, Right: null };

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
        { text: 'หยิกตรงกระดูกชิ้นนี้ (ข้างไหนก็ได้)', size: 32, color: '#cbd5e1' },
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
        { text: `กลุ่ม: ${GROUP_LABELS[/** @type {keyof typeof GROUP_LABELS} */ (sel.group)] ?? sel.group}${sel.side ? `   ข้าง: ${SIDE[/** @type {'left'|'right'} */ (sel.side)] ?? sel.side}` : ''}`, size: 36, color: '#cbd5e1' },
        ...details(sel),
      ];
    } else {
      lines = [
        { text: 'ด่านกายวิภาค: โครงกระดูก', size: 46, weight: 750, color: '#f8fafc' },
        { text: `แสดง: ${game.groupLabel()}`, size: 32, color: '#93c5fd' },
        ...[
          split ? 'หยิกค้างที่กระดูก = ดึงออกมา   ที่แท่น = เลื่อน' : 'หยิกสั้น = รายละเอียด   หยิกค้างที่โครง = จับ',
          'ปุ่ม + / − บนแถบ = เข้าใกล้ / ถอยออก',
          'จับแล้วลากลง = เข้าใกล้   ลากขึ้น = ออกห่าง',
          'หยิกค้างที่ว่างแล้วลาก = หมุน',
          'หยิกค้างสองมือแล้วแยกมือ = ขยาย',
        ].map((text) => ({ text, size: 36, color: '#cbd5e1' })),
      ];
    }
    stage.setPanel(lines);
  }

  /** More about a bone: only what the model file says or what is measured on the model. */
  function details(/** @type {import('./anatomy-game.js').Bone} */ b) {
    const cm = b.size * 100;
    const tall = stage?.modelHeight;
    const rows = [
      `ชนิด: ${KIND_LABELS[/** @type {keyof typeof KIND_LABELS} */ (b.kind)] ?? b.kind}   ยาวสุดราว ${cm >= 10 ? cm.toFixed(0) : cm.toFixed(1)} ซม.${tall ? ` (ร่างสูง ${tall.toFixed(2)} ม.)` : ''}`,
    ];
    if (b.part) rows.push(`หมวด: ${b.part} (${game?.countPart(b.part)} ชิ้น)`);
    return rows.map((text) => ({ text, size: 36, color: '#cbd5e1' }));
  }

  /** Let go of everything, at once. */
  function stopAll() {
    const had = !!(holding.Left || holding.Right);
    holding.Left = holding.Right = null;
    if (had) stage?.letGo();
    return had;
  }

  function exit() {
    if (!active) return;
    stopAll();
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
      split = false;
      stage.setSplit(false, false);
      stage.resetModel(false);
      refreshPanel();
      scene.setLevel(stage);
      onActive(true);
    },
    exit,
    /** Level buttons for the menu bar (between "face forward" and "close"). */
    menuItems() {
      const q = game?.getQuiz();
      return [
        { id: 'anat_near', label: 'เข้าใกล้' },
        { id: 'anat_far', label: 'ถอยออก' },
        { id: 'anat_group', label: `แสดง: ${game?.groupLabel() ?? GROUP_LABELS.all} (กดเพื่อเปลี่ยน)` },
        { id: 'anat_split', label: split ? 'ประกอบกลับ' : 'แยกส่วน', off: split },
        { id: 'anat_reset', label: 'รีเซ็ตโมเดล' },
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
      if (id === 'anat_near' || id === 'anat_far') {
        const near = id === 'anat_near';
        stopAll();
        const moved = st.stepDistance(near ? STEP : 1 / STEP);
        return { kind: 'menu_pick', text: near ? (moved ? 'เข้าใกล้อีกขั้น' : 'ใกล้สุดแล้ว') : moved ? 'ถอยออกอีกขั้น' : 'ไกลสุดแล้ว' };
      }
      if (id === 'anat_reset') {
        stopAll();
        st.resetModel();
        return { kind: 'menu_pick', text: 'โมเดลกลับที่เดิมแล้ว' };
      }
      if (id === 'anat_split') {
        stopAll();
        split = !split;
        st.setSplit(split);
        refreshPanel();
        return { kind: 'menu_pick', text: split ? 'แยกส่วนแล้ว หยิกค้างที่กระดูกเพื่อดึงออกมาดู' : 'ประกอบกลับแล้ว' };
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
     * Short pinch off the menu bar while in the level.
     * @param {Hover} h @returns {LevelCue}
     */
    tap(h) {
      if (h?.kind === 'stand') return { kind: 'menu_pick', text: 'หยิกค้างที่แท่น = จับเลื่อนทั้งโครง' };
      if (!stage || !game || h?.kind !== 'bone') return { kind: 'miss', text: 'หยิกตรงกระดูก หรือชี้แล้วหยิก' };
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
      return { kind: 'menu_pick', text: b ? `เลือก ${g.getSelected()?.name}` : 'หยิกตรงกระดูก หรือชี้แล้วหยิก' };
    },
    /**
     * A pinch that stayed closed. On the skeleton or the stand: take hold of the model, or of that bone in the exploded
     * view. Beside the model: turn. When the other hand already holds or turns the model, both hands hold it.
     * @param {Slot} slot @param {Hover} h @returns {LevelCue | null}
     */
    holdStart(slot, h) {
      if (!active || !stage || !game || holding[slot]) return null;
      const other = slot === 'Left' ? 'Right' : 'Left';
      if (holding[other] === 'turn') {
        stage.endDrag(other);
        holding[other] = stage.beginHold(other, null);
      }
      const joins = holding[other] === 'move';
      const bone = h?.kind === 'bone' ? h.id : null;
      if (!bone && h?.kind !== 'stand' && h?.kind !== 'model' && !joins) {
        if (!stage.beginDrag(slot)) return null;
        holding[slot] = 'turn';
        return { kind: 'grab', text: holding[other] === 'piece' ? 'ลากเพื่อหมุนชิ้นที่ถืออยู่' : 'ลากซ้าย-ขวาเพื่อหมุนโครง' };
      }
      // joining a two-hand hold is about the whole model, also when the ray is on a bone in the exploded view
      const got = stage.beginHold(slot, joins ? null : bone, scene.hitPointOf?.(slot) ?? null);
      if (!got) return null;
      if (got === 'zoom') {
        holding.Left = holding.Right = 'zoom';
        return { kind: 'grab', text: 'จับสองมือ: แยกมือ = ขยาย หุบ = ย่อ ยกมือ = ยกขึ้น' };
      }
      holding[slot] = got;
      if (got === 'move') return { kind: 'grab', text: 'จับโมเดลแล้ว: ลากลง = เข้าใกล้ ลากขึ้น = ออกห่าง' };
      const quiz = game.getQuiz();
      if (!quiz || quiz.done) {
        stage.setSelected(game.select(bone));
        refreshPanel();
      }
      return { kind: 'grab', text: quiz && !quiz.done ? 'ดึงชิ้นนี้ออกมาแล้ว' : `ดึงออกมา: ${game.getSelected()?.name}` };
    },
    /** @param {Slot} slot */
    holdEnd(slot) {
      const was = holding[slot];
      if (!was || !stage) return false;
      holding[slot] = null;
      if (was === 'turn') {
        stage.endDrag(slot);
        return true;
      }
      const other = slot === 'Left' ? 'Right' : 'Left';
      if (holding[other] === 'zoom') holding[other] = 'move';
      stage.endHold(slot);
      return true;
    },
    /** A hand holds or turns something: a long fist of the other hand is then not a menu request. */
    isBusy: () => !!(holding.Left || holding.Right),
    stopAll,
    getState() {
      return {
        active,
        loaded: !!stage,
        split,
        holding: { ...holding },
        group: game?.getGroup() ?? 'all',
        selected: game?.getSelected()?.id ?? null,
        quiz: game?.getQuiz() ?? null,
      };
    },
    /** The loaded stage (DEV evidence: bone positions). */
    getStage: () => stage,
  };
}

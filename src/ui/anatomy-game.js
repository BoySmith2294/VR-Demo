// ด่านกายวิภาค (ขั้น 22): the rules of the skeleton level, pure (no three.js), tested in node.
//   - group filter: ทั้งหมด -> กะโหลก -> กระดูกสันหลัง -> ซี่โครง -> แขน -> เชิงกรานและขา -> ทั้งหมด
//   - select: one bone at a time (card shows its name, latin name and group, as in skeleton.json)
//   - quiz "หาให้เจอ": a short round of QUIZ_LEN bone names; pinch the bone; score = right answers
// Bone names come from the model file only (skeleton.json / glb userData). Nothing is translated here:
// the Thai words below are our own UI labels for the five groups and the menu, not bone names.

/** @typedef {{id: string, name: string, nameBase: string, latin: string, side: string | null, group: string, kind: string, size: number, part?: string}} Bone */
/** @typedef {'skull'|'spine'|'ribcage'|'arm'|'pelvis_leg'} GroupId */

/** Shown in the app while the level is open (license terms of the model, see public/models/anatomy/CREDITS.md). */
export const MODEL_CREDIT = 'Skeleton model: Z-Anatomy (CC BY-SA 4.0), based on BodyParts3D © The Database Center for Life Science (CC BY-SA 2.1 JP). Modified.';

export const GROUPS =/** @type {const} */ (['skull', 'spine', 'ribcage', 'arm', 'pelvis_leg']);
/** Our UI labels for the groups (the group ids come from skeleton.json). */
export const GROUP_LABELS = Object.freeze({
  all: 'ทั้งหมด',
  skull: 'กะโหลก',
  spine: 'กระดูกสันหลัง',
  ribcage: 'ซี่โครง',
  arm: 'แขน',
  pelvis_leg: 'เชิงกรานและขา',
  other: 'อื่น ๆ',
});
/** What a piece is made of (our UI labels for `kind` in skeleton.json). */
export const KIND_LABELS = Object.freeze({ bone: 'กระดูก', cartilage: 'กระดูกอ่อน', tooth: 'ฟัน' });
export const QUIZ_LEN = 5;
/** A quiz bone must be at least this big (metres, longest side of its box at model scale): no tiny phalanges. */
export const QUIZ_MIN_SIZE = 0.035;
/** Wrong answers on one name before it is shown and the round moves on (nobody gets stuck). */
export const MAX_TRIES = 3;

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * @param {Bone[]} bones
 * @param {{seed?: number}} [opts]
 */
export function createAnatomyGame(bones, opts = {}) {
  let seed = opts.seed ?? 7;
  const byId = new Map(bones.map((b) => [b.id, b]));
  /** @type {'all' | GroupId} */
  let group = 'all';
  /** @type {string | null} */
  let selected = null;
  /**
   * @type {{questions: string[], index: number, score: number, answered: number,
   *   wrong: number, last: {ok: boolean, id: string} | null, done: boolean} | null}
   */
  let quiz = null;

  const visible = (/** @type {Bone} */ b) => group === 'all' || b.group === group;

  /** nameBase values the quiz can ask now: real bones, big enough, in the shown group, one per name. */
  function quizPool() {
    const names = new Set();
    for (const b of bones) if (b.kind === 'bone' && b.size >= QUIZ_MIN_SIZE && visible(b)) names.add(b.nameBase);
    return [...names].sort();
  }

  return {
    /** Next group in the cycle (ทั้งหมด -> each group -> ทั้งหมด). Clears a selection that is now hidden. */
    nextGroup() {
      const order = /** @type {const} */ (['all', ...GROUPS]);
      group = order[(order.indexOf(group) + 1) % order.length];
      if (selected && !visible(/** @type {Bone} */ (byId.get(selected)))) selected = null;
      if (quiz && !quiz.done) quiz = null; // the asked bone may be hidden now: stop the round
      return group;
    },
    getGroup: () => group,
    /** How many pieces the file has under the same Z-Anatomy group (`part`). @param {string} part */
    countPart: (part) => bones.filter((b) => b.part === part).length,
    groupLabel: () => GROUP_LABELS[group],
    /** @param {string} id */
    isVisible: (id) => {
      const b = byId.get(id);
      return !!b && visible(b);
    },
    /** @param {string | null} id */
    select(id) {
      selected = id && byId.has(id) && visible(/** @type {Bone} */ (byId.get(id))) ? id : null;
      return selected;
    },
    getSelected: () => (selected ? /** @type {Bone} */ (byId.get(selected)) : null),
    /** Start a round of QUIZ_LEN names from what is shown now. false when nothing can be asked. */
    startQuiz() {
      const pool = quizPool();
      if (!pool.length) return false;
      const rand = rng(seed++);
      const left = pool.slice();
      const questions = [];
      while (questions.length < Math.min(QUIZ_LEN, pool.length)) questions.push(left.splice(Math.floor(rand() * left.length), 1)[0]);
      quiz = { questions, index: 0, score: 0, answered: 0, wrong: 0, last: null, done: false };
      selected = null;
      return true;
    },
    stopQuiz() {
      quiz = null;
    },
    /** The name asked now (as in the file, without the side), or null. */
    question: () => (quiz && !quiz.done ? quiz.questions[quiz.index] : null),
    /**
     * Pinched bone `id` as the answer. Right when its nameBase is the asked name (either side counts).
     * After MAX_TRIES wrong answers the name is given away (`revealed`: ids to show) and the round moves on.
     * @param {string} id
     * @returns {{ok: boolean, bone: Bone, asked: string, done: boolean, revealed: string[] | null} | null}
     */
    answer(id) {
      const b = byId.get(id);
      if (!quiz || quiz.done || !b) return null;
      const asked = quiz.questions[quiz.index];
      const ok = b.nameBase === asked;
      quiz.answered += 1;
      quiz.last = { ok, id };
      /** @type {string[] | null} */
      let revealed = null;
      if (ok) quiz.score += 1;
      else if (++quiz.wrong >= MAX_TRIES) revealed = bones.filter((x) => x.nameBase === asked).map((x) => x.id);
      if (ok || revealed) {
        quiz.wrong = 0;
        quiz.index += 1;
        if (quiz.index >= quiz.questions.length) quiz.done = true;
      }
      return { ok, bone: b, asked, done: quiz.done, revealed };
    },
    /** Skip the asked name (counts as not found). */
    skip() {
      if (!quiz || quiz.done) return;
      quiz.index += 1;
      if (quiz.index >= quiz.questions.length) quiz.done = true;
    },
    getQuiz: () =>
      quiz
        ? { asked: quiz.done ? null : quiz.questions[quiz.index], number: Math.min(quiz.index + 1, quiz.questions.length), total: quiz.questions.length,
            score: quiz.score, answered: quiz.answered, done: quiz.done, last: quiz.last }
        : null,
    quizPool,
    /** Back to the start state (leaving the level). */
    reset() {
      group = 'all';
      selected = null;
      quiz = null;
    },
  };
}

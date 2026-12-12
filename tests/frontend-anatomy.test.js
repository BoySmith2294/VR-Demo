// ขั้น 22: ด่านกายวิภาค (โครงกระดูก). The real model (public/models/anatomy/skeleton.glb) parsed in node with
// three's GLTFLoader (no WebGL), the real VR scene and stage, the level rules and the controller, and a check
// that the model and the loader stay out of the main bundle (lazy: loaded only when the level opens).
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { createVrScene, rayAnchorOf, LEVEL_DIST } from '../src/adapters/vr-scene.js';
import { createAnatomyStage, STAGE } from '../src/adapters/anatomy-stage.js';
import { createAnatomyGame, GROUPS, MAX_TRIES, QUIZ_LEN, QUIZ_MIN_SIZE, MODEL_CREDIT } from '../src/ui/anatomy-game.js';
import { createAnatomyLevel } from '../src/ui/anatomy-level.js';
import { createVrController } from '../src/ui/vr-controller.js';
import { createGestureEngine, deriveConfig, DEFAULT_GESTURE_CONFIG } from '../src/core/gesture/index.js';
import { makeFrame, makeHand, makeHandOutput } from './fixtures/synthetic-hand.js';

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MODEL_DIR = join(APP, 'public/models/anatomy');
const META = JSON.parse(readFileSync(join(MODEL_DIR, 'skeleton.json'), 'utf8'));
const VIEW = { frameWidth: 1280, frameHeight: 720, viewWidth: 1280, viewHeight: 720, fit: /** @type {const} */ ('cover'), previewMirrored: /** @type {const} */ (false) };
const PORTRAIT = { ...VIEW, viewWidth: 390, viewHeight: 844 };
const NONE = { Left: null, Right: null };

/** @type {ArrayBuffer} */
let glb;
async function parseModel() {
  const gltf = await new Promise((res, rej) => new GLTFLoader().parse(glb.slice(0), '', res, rej));
  return /** @type {any} */ (gltf).scene;
}
beforeAll(() => {
  const buf = readFileSync(join(MODEL_DIR, 'skeleton.glb'));
  glb = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
});

function handAt(pose, hand, to, size = 0.16) {
  const lm = makeHand(pose, { hand, size, cx: 0.5, cy: 0.55 });
  const a = rayAnchorOf(lm);
  return lm.map((p) => ({ x: p.x + to.x - a.x, y: p.y + to.y - a.y, z: p.z }));
}

/** Real scene + real stage, the Right hand aimed with the scene's own fixed-point solve. */
async function world(view = VIEW) {
  const s = createVrScene({ now: () => 1000, setTimer: () => 0 });
  s.setViewport(view);
  const stage = createAnatomyStage(await parseModel(), { document: null });
  let t = 1000;
  let pose = 'open';
  /** @type {{x: number, y: number}} */
  let at = { x: 0.5, y: 0.6 };
  const put = (/** @type {{x: number, y: number}} */ to, p = pose) => {
    at = to;
    pose = p;
    t += 33;
    const f = makeFrame(t, { right: makeHandOutput('Right', 'TRACKED', handAt(p, 'Right', to), { trackId: 1, timestampMs: t }) });
    s.updateHands(f, NONE);
    return f;
  };
  const aim = (/** @type {number[]} */ pt, p = pose) => {
    for (let k = 0; k < 3; k++) {
      const [px, py] = s.aimScreen(/** @type {any} */ (pt), 'Right');
      put(/** @type {{x: number, y: number}} */ (s.screenToFrame(px, py)), p);
    }
    return s.hoverOf('Right');
  };
  put(at);
  return { s, stage, aim, put, at: () => at };
}

describe('model from Platform (skeleton.glb + skeleton.json)', () => {
  it('every bone of the json is a bone of the stage, with the same name, group, side and nameBase', async () => {
    const stage = createAnatomyStage(await parseModel(), { document: null });
    expect(stage.bones.length).toBe(META.bones.length);
    expect(stage.bones.length).toBe(263);
    const byId = new Map(stage.bones.map((b) => [b.id, b]));
    for (const m of META.bones) {
      const b = byId.get(m.id);
      expect(b, m.id).toBeTruthy();
      expect(b).toMatchObject({ name: m.name, nameBase: m.nameBase, latin: m.latin, group: m.group, side: m.side, kind: m.kind });
      expect(b?.size).toBeGreaterThan(0);
    }
  });

  it('the skeleton stands on the stand, STAGE.height tall', async () => {
    const stage = createAnatomyStage(await parseModel(), { document: null });
    stage.root.updateMatrixWorld(true);
    const box = new THREE.Box3();
    for (const b of stage.bones) box.expandByPoint(new THREE.Vector3(.../** @type {number[]} */ (stage.boneWorld(b.id))));
    const all = new THREE.Box3();
    stage.root.children.forEach((c) => c.name !== 'stand' && c.type === 'Group' && all.expandByObject(c));
    expect(all.min.y).toBeCloseTo(STAGE.standH, 2);
    expect(all.max.y - all.min.y).toBeCloseTo(STAGE.height, 2);
    expect(Math.abs((all.min.x + all.max.x) / 2)).toBeLessThan(0.05);
  });
});

describe('game rules (pure)', () => {
  const bones = META.bones.map((b) => ({ ...b, size: b.trisOriginal > 2000 ? 0.1 : 0.01 }));

  it('group filter: ทั้งหมด -> 5 groups -> ทั้งหมด; a hidden selection is cleared', () => {
    const g = createAnatomyGame(bones);
    expect(g.getGroup()).toBe('all');
    g.select('femur_l');
    const seen = [];
    for (let i = 0; i < 6; i++) seen.push(g.nextGroup());
    expect(seen).toEqual([...GROUPS, 'all']);
    expect(g.getSelected()).toBe(null); // femur hidden while the skull was shown
    g.nextGroup(); // skull
    expect(g.isVisible('frontal_bone')).toBe(true);
    expect(g.isVisible('femur_l')).toBe(false);
    expect(g.select('femur_l')).toBe(null);
    expect(g.groupLabel()).toBe('กะโหลก');
  });

  it('quiz: QUIZ_LEN names from big real bones of the shown group; either side counts; score counts right answers', () => {
    const g = createAnatomyGame(bones, { seed: 3 });
    expect(g.startQuiz()).toBe(true);
    const q = /** @type {any} */ (g.getQuiz());
    expect(q).toMatchObject({ number: 1, total: QUIZ_LEN, score: 0, done: false });
    const pool = new Set(g.quizPool());
    for (const n of /** @type {string[]} */ (/** @type {any} */ (g).quizPool())) expect(bones.some((b) => b.nameBase === n && b.kind === 'bone' && b.size >= QUIZ_MIN_SIZE)).toBe(true);
    expect(pool.has(/** @type {string} */ (g.question()))).toBe(true);
    // wrong first, then right (a bone of either side with the asked name)
    const asked = /** @type {string} */ (g.question());
    const wrong = /** @type {any} */ (bones.find((b) => b.nameBase !== asked));
    expect(g.answer(wrong.id)).toMatchObject({ ok: false, revealed: null });
    const right = /** @type {any} */ (bones.filter((b) => b.nameBase === asked).at(-1));
    expect(g.answer(right.id)).toMatchObject({ ok: true, done: false });
    expect(g.getQuiz()).toMatchObject({ number: 2, score: 1, answered: 2 });
    // MAX_TRIES wrong answers give the name away and move on
    const asked2 = g.question();
    let r;
    for (let i = 0; i < MAX_TRIES; i++) r = g.answer(/** @type {any} */ (bones.find((b) => b.nameBase !== asked2)).id);
    expect(r?.revealed?.length).toBeGreaterThan(0);
    expect(g.getQuiz()).toMatchObject({ number: 3, score: 1 });
    // finish: answer the rest right
    while (g.question()) g.answer(/** @type {any} */ (bones.find((b) => b.nameBase === g.question())).id);
    expect(g.getQuiz()).toMatchObject({ done: true, score: QUIZ_LEN - 1, total: QUIZ_LEN });
    expect(g.answer('femur_l')).toBe(null);
  });

  it('quiz only asks what is shown; a group change stops a running round', () => {
    const g = createAnatomyGame(bones);
    g.nextGroup(); // skull
    expect(g.quizPool().every((n) => bones.some((b) => b.nameBase === n && b.group === 'skull'))).toBe(true);
    g.startQuiz();
    g.nextGroup();
    expect(g.getQuiz()).toBe(null);
  });

  it('the credit names Z-Anatomy CC BY-SA 4.0 and BodyParts3D CC BY-SA 2.1 JP (license terms)', () => {
    expect(MODEL_CREDIT).toContain('Z-Anatomy (CC BY-SA 4.0)');
    expect(MODEL_CREDIT).toContain('BodyParts3D');
    expect(MODEL_CREDIT).toContain('CC BY-SA 2.1 JP');
    expect(readFileSync(join(APP, 'index.html'), 'utf8')).toContain('id="model-credit"');
  });
});

describe('scene + stage (real three.js, no WebGL)', () => {
  it('the level replaces the boxes, stands in front where the user looks, and the ray finds bones and the stand', async () => {
    const { s, stage, aim } = await world();
    s.setLevel(/** @type {any} */ (stage));
    expect(stage.root.position.toArray().map((v) => +v.toFixed(3))).toEqual([0, 0, -LEVEL_DIST]);
    expect(s.getTargets().length).toBeGreaterThan(0);
    for (const id of ['frontal_bone', 'body_of_sternum', 'femur_r', 'humerus_l']) expect(aim(/** @type {any} */ (stage.boneWorld(id)))).toEqual({ kind: 'bone', id });
    expect(aim(stage.standWorld())).toEqual({ kind: 'stand', id: 'stand' });
    // the boxes are gone from the ray while the level is shown
    for (const t of s.getTargets()) expect(aim(t.world)?.kind).not.toBe('target');
    s.setLevel(null);
    expect(stage.root.parent).toBe(null);
    const back = s.getTargets().filter((t) => t.inFront).map((t) => aim(t.world)).filter((h) => h?.kind === 'target');
    expect(back.length).toBeGreaterThan(0);
  });

  it('a hidden group cannot be hit; the bar (moved low) is still pressable and wins where it is nearer', async () => {
    const { s, stage, aim } = await world();
    s.setMenu(true, [{ id: 'recenter', label: 'a' }, { id: 'anat_group', label: 'b' }, { id: 'anat_reset', label: 'c' }, { id: 'anat_quiz', label: 'd' }, { id: 'anat_exit', label: 'e' }, { id: 'close', label: 'f' }]);
    const before = s.getMenu().bar.world[1];
    s.setLevel(/** @type {any} */ (stage));
    expect(s.getMenu().bar.world[1]).toBeLessThan(before - 0.2);
    for (const it of s.getMenu().items) expect(aim(it.world)).toEqual({ kind: 'menu', id: it.id });
    stage.setShown((id) => id.startsWith('femur'));
    expect(aim(/** @type {any} */ (stage.boneWorld('frontal_bone')))?.kind).not.toBe('bone');
    expect(aim(/** @type {any} */ (stage.boneWorld('femur_l')))).toEqual({ kind: 'bone', id: 'femur_l' });
  });

  it('turning follows the hand across the screen (x only), from where the fist began; reset puts it back', async () => {
    const { s, stage, aim, put, at } = await world();
    s.setLevel(/** @type {any} */ (stage));
    aim(stage.standWorld());
    const x0 = at().x;
    expect(stage.beginTurn('Right')).toBe(true);
    expect(stage.getYaw()).toBe(0);
    put({ x: x0 + 0.125, y: at().y });
    // frame 1280 px wide, cover: 0.125 of the frame = 160 px = 1/8 of the view = 1/8 turn
    expect(stage.getYaw()).toBeCloseTo(Math.PI / 4, 2);
    put({ x: x0 - 0.125, y: at().y });
    expect(stage.getYaw()).toBeCloseTo(-Math.PI / 4, 2);
    expect(stage.endTurn('Right')).toBe(true);
    put({ x: x0 + 0.3, y: at().y });
    expect(stage.getYaw()).toBeCloseTo(-Math.PI / 4, 2); // let go: stays
    stage.resetAngle();
    expect(stage.getYaw()).toBe(0);
  });

  it('portrait phone: the skeleton, the panel above it and the whole (wider) level bar are in view', async () => {
    const { s, stage } = await world(PORTRAIT);
    s.setMenu(true, ['recenter', 'anat_group', 'anat_reset', 'anat_quiz', 'anat_exit', 'close'].map((id) => ({ id, label: id })));
    s.setLevel(/** @type {any} */ (stage));
    s.scene.updateMatrixWorld(true);
    const inView = (/** @type {number[]} */ p) => {
      const v = new THREE.Vector3(...p).project(s.camera);
      return Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1 && v.z < 1;
    };
    for (const id of ['frontal_bone', 'femur_l', 'femur_r', 'humerus_l', 'humerus_r', 'tibia_l']) expect(inView(/** @type {any} */ (stage.boneWorld(id))), id).toBe(true);
    const panel = /** @type {THREE.Mesh} */ (stage.root.children.find((c) => /** @type {any} */ (c).geometry?.parameters?.width === STAGE.panel.widthM));
    const pb = new THREE.Box3().setFromObject(panel);
    for (const x of [pb.min.x, pb.max.x]) for (const y of [pb.min.y, pb.max.y]) expect(inView([x, y, pb.max.z]), `panel ${x},${y}`).toBe(true);
    const m = s.getMenu();
    for (const it of m.items) expect(inView(it.world), it.id).toBe(true);
    const half = m.bar.widthM / 2;
    for (const dx of [-half, half]) expect(inView([m.bar.world[0] + dx, m.bar.world[1], m.bar.world[2]])).toBe(true);
  });
});

describe('level + controller', () => {
  /** Real scene, stage, level and controller; gestures as events with the scene's real hover. */
  async function setup() {
    const w = await world();
    const cues = [];
    let loads = 0;
    const level = createAnatomyLevel({
      scene: w.s,
      load: async () => {
        loads += 1;
        return w.stage;
      },
      seed: 5,
    });
    const c = createVrController({ scene: w.s, startOpen: true, onRecenter: () => {}, level, onCue: (x) => cues.push(x) });
    let ts = 5000;
    const ev = (name, phase) => ({ name, phase, hand: 'Right', trackId: 1 });
    const fire = (...events) => c.handle({ timestampMs: (ts += 33), left: { isObserved: false }, right: { isObserved: true, trackId: 1 } }, events);
    const menuAim = (id) => w.aim(/** @type {any} */ (w.s.getMenu().items.find((i) => i.id === id)).world);
    const enter = async () => {
      menuAim('anatomy');
      fire(ev('pinch', 'start'));
      await new Promise((r) => setTimeout(r, 0));
    };
    return { ...w, level, c, cues, fire, ev, menuAim, enter, loads: () => loads };
  }

  it('the menu gets an "anatomy" button only with a level; entering loads once and shows the level buttons', async () => {
    const t = await setup();
    expect(t.s.getMenu().items.map((i) => i.id)).toEqual(['recenter', 'relayout', 'sound', 'anatomy', 'close']);
    expect(t.menuAim('anatomy')).toEqual({ kind: 'menu', id: 'anatomy' });
    t.fire(t.ev('pinch', 'start'));
    await Promise.resolve();
    await Promise.resolve();
    expect(t.level.isActive()).toBe(true);
    expect(t.loads()).toBe(1);
    expect(t.s.getMenu().items.map((i) => i.id)).toEqual(['recenter', 'anat_group', 'anat_reset', 'anat_quiz', 'anat_exit', 'close']);
    expect(t.cues.map((x) => x.kind)).toEqual(['menu_pick', 'menu_open']);
    expect(t.stage.getPanelText()[0]).toBe('ด่านกายวิภาค: โครงกระดูก');
  });

  it('point = name tag, pinch = card with name/latin/group, fist on the stand + move = turn, open palm = stop', async () => {
    const t = await setup();
    await t.level.enter();
    t.s.setMenu(true, [{ id: 'close', label: 'x' }]);
    expect(t.aim(/** @type {any} */ (t.stage.boneWorld('femur_l')))).toEqual({ kind: 'bone', id: 'femur_l' });
    t.stage.tick(t.s.camera);
    expect(t.stage.getTag()).toBe('femur_l');
    const [cue] = t.fire(t.ev('pinch', 'start'));
    expect(cue).toMatchObject({ kind: 'menu_pick', text: 'เลือก Femur.l' });
    expect(t.stage.getPanelText()).toEqual(['Femur.l', 'Os femoris', 'กลุ่ม: เชิงกรานและขา   ข้าง: ซ้ายของร่าง']);
    expect(t.c.getState().level).toMatchObject({ selected: 'femur_l' });
    // fist on the stand, move the hand right: the skeleton turns; open palm stops it
    t.aim(t.stage.standWorld(), 'fist');
    t.fire(t.ev('fist', 'start'));
    expect(t.level.isTurning()).toBe(true);
    t.fire(t.ev('fist_hold', 'start')); // a long fist while turning is not a menu toggle
    expect(t.c.getState().menuOpen).toBe(true);
    t.put({ x: t.at().x + 0.1, y: t.at().y }, 'fist');
    const yaw = t.stage.getYaw();
    expect(yaw).toBeGreaterThan(0.5);
    t.fire(t.ev('open_palm', 'start'));
    expect(t.level.isTurning()).toBe(false);
    t.put({ x: t.at().x + 0.1, y: t.at().y }, 'open');
    expect(t.stage.getYaw()).toBe(yaw);
  });

  it('quiz: pinch the asked bone = right, score shows on the panel; group / reset / exit buttons', async () => {
    const t = await setup();
    await t.enter();
    expect(t.menuAim('anat_quiz')).toEqual({ kind: 'menu', id: 'anat_quiz' });
    t.fire(t.ev('pinch', 'start'));
    const asked = /** @type {string} */ (t.level.getState().quiz?.asked);
    expect(asked).toBeTruthy();
    expect(t.s.getMenu().items.find((i) => i.id === 'anat_quiz')?.label).toBe('เลิกเล่น หาให้เจอ');
    // find a bone with that name the ray can reach (one side or the other); a bone hidden behind another
    // (C3 behind the jaw) is found by turning the skeleton a quarter at a time, as a player would
    const ids = t.stage.bones.filter((b) => b.nameBase === asked).map((b) => b.id);
    const reach = () => ids.find((x) => t.aim(/** @type {any} */ (t.stage.boneWorld(x)))?.id === x);
    let id = reach();
    for (let k = 0; !id && k < 4; k++) {
      t.put({ x: 0.4, y: 0.6 });
      t.stage.beginTurn('Right');
      t.put({ x: 0.4 + 0.25, y: 0.6 });
      t.stage.endTurn('Right');
      id = reach();
    }
    expect(id, asked).toBeTruthy();
    const [cue] = t.fire(t.ev('pinch', 'start'));
    expect(cue.kind).toBe('shoot');
    expect(t.level.getState().quiz).toMatchObject({ score: 1, number: 2 });
    expect(t.stage.getPanelText()[0]).toBe(`หาให้เจอ  ข้อ 2/${QUIZ_LEN}   คะแนน 1`);
    // group button: shows one group, stops the round
    t.menuAim('anat_group');
    t.fire(t.ev('pinch', 'start'));
    expect(t.level.getState()).toMatchObject({ group: 'skull', quiz: null });
    // reset angle
    t.stage.beginTurn('Right');
    t.put({ x: t.at().x + 0.1, y: t.at().y });
    t.stage.endTurn('Right');
    t.menuAim('anat_reset');
    t.fire(t.ev('pinch', 'start'));
    expect(t.stage.getYaw()).toBe(0);
    // exit: boxes and the normal buttons are back
    t.menuAim('anat_exit');
    t.fire(t.ev('pinch', 'start'));
    expect(t.level.isActive()).toBe(false);
    expect(t.s.getLevel()).toBe(null);
    expect(t.s.getMenu().items.map((i) => i.id)).toEqual(['recenter', 'relayout', 'sound', 'anatomy', 'close']);
  });

  it('a failed load says so and can be tried again', async () => {
    const s = createVrScene({ now: () => 1000, setTimer: () => 0 });
    const cues = [];
    let n = 0;
    const level = createAnatomyLevel({ scene: s, load: () => (++n === 1 ? Promise.reject(new Error('net')) : Promise.resolve(/** @type {any} */ ({ bones: [], setShown() {}, setSelected() {}, setPanel() {}, resetAngle() {}, root: new THREE.Group(), setPortrait() {}, pick: () => null, update() {}, tick: () => false }))) });
    const c = createVrController({ scene: /** @type {any} */ ({ hoverOf: () => ({ kind: 'menu', id: 'anatomy' }), setMenu() {}, shoot: () => false, grab: () => false, release: () => false, relayout() {} }), startOpen: true, level, onCue: (x) => cues.push(x) });
    const orig = console.error;
    console.error = () => {};
    c.handle({ timestampMs: 1, left: {}, right: { isObserved: true } }, [{ name: 'pinch', phase: 'start', hand: 'Right', trackId: 1 }]);
    await new Promise((r) => setTimeout(r, 0));
    console.error = orig;
    expect(cues.at(-1)).toMatchObject({ kind: 'miss', text: 'โหลดด่านไม่สำเร็จ ลองใหม่อีกครั้ง' });
    expect(level.isActive()).toBe(false);
    await level.enter();
    expect(level.isActive()).toBe(true);
  });

  it('real gesture engine: fist on the stand turns the skeleton with the hand, open palm lets go', async () => {
    const t = await setup();
    await t.level.enter();
    t.s.setMenu(false);
    t.aim(t.stage.standWorld());
    const start = t.at();
    const engine = createGestureEngine(deriveConfig(DEFAULT_GESTURE_CONFIG, null));
    let ts = 20000;
    const hold = (pose, ms, dx = 0) => {
      for (let k = 0; k * 33 < ms; k++) {
        ts += 33;
        const to = { x: start.x + dx * Math.min(1, (k * 33) / ms), y: start.y };
        const f = makeFrame(ts, { right: makeHandOutput('Right', 'TRACKED', handAt(pose, 'Right', to), { trackId: 1, timestampMs: ts }) });
        t.s.updateHands(f, engine.getActive());
        const evs = engine.update(f);
        t.s.updateHands(f, engine.getActive());
        t.c.handle(f, evs, { confirmDelayMs: engine.getMetrics().lastConfirmDelayMs ?? 0 });
      }
    };
    hold('open', 400);
    expect(t.s.hoverOf('Right')).toEqual({ kind: 'stand', id: 'stand' });
    hold('fist', 300);
    expect(t.level.isTurning()).toBe(true);
    hold('fist', 600, 0.1);
    expect(t.stage.getYaw()).toBeGreaterThan(0.5);
    hold('open', 400, 0.1);
    expect(t.level.isTurning()).toBe(false);
  });
});

describe('lazy: the model and its loader are not in the main bundle', () => {
  it('nothing reachable by static import from src/main.js imports anatomy-stage.js or GLTFLoader', () => {
    const seen = new Set();
    const bad = [];
    const walk = (/** @type {string} */ file) => {
      if (seen.has(file)) return;
      seen.add(file);
      const src = readFileSync(file, 'utf8');
      for (const m of src.matchAll(/^\s*import\s+(?:[^'"()]*?\s+from\s+)?['"]([^'"]+)['"]/gm)) {
        const spec = m[1];
        if (/GLTFLoader|anatomy-stage|\.glb$/.test(spec)) bad.push(`${file}: ${spec}`);
        if (spec.startsWith('.')) walk(resolve(dirname(file), spec));
      }
    };
    walk(join(APP, 'src/main.js'));
    expect(seen.has(join(APP, 'src/ui/anatomy-level.js'))).toBe(true);
    expect(bad).toEqual([]);
    expect(readFileSync(join(APP, 'src/main.js'), 'utf8')).toMatch(/import\('\.\/adapters\/anatomy-stage\.js'\)/);
  });
});

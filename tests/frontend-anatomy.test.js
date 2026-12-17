// ขั้น 22-23: ด่านกายวิภาค (โครงกระดูก). The real model (public/models/anatomy/skeleton.glb) parsed in node with
// three's GLTFLoader (no WebGL), the real VR scene and stage, the level rules and the controller, and a check
// that the model and the loader stay out of the main bundle (lazy: loaded only when the level opens).
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { createVrScene, rayAnchorOf, LEVEL_DIST } from '../src/adapters/vr-scene.js';
import { createAnatomyStage, DRAG_DEADZONE, STAGE } from '../src/adapters/anatomy-stage.js';
import { createAnatomyGame, GROUPS, MAX_TRIES, QUIZ_LEN, QUIZ_MIN_SIZE, MODEL_CREDIT } from '../src/ui/anatomy-game.js';
import { createAnatomyLevel } from '../src/ui/anatomy-level.js';
import { createVrController, PINCH_HOLD_MS } from '../src/ui/vr-controller.js';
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
  const clock = { t: 0 }; // the stage's own clock: flights of bones, pulling
  const stage = createAnatomyStage(await parseModel(), { document: null, meta: META, now: () => clock.t });
  let t = 1000;
  let pose = 'open';
  /** @type {{x: number, y: number}} */
  let at = { x: 0.5, y: 0.6 };
  /** The left hand, when a test puts one in. @type {{x: number, y: number} | null} */
  let left = null;
  const put = (/** @type {{x: number, y: number}} */ to, p = pose, /** @type {{x: number, y: number} | null} */ l = left) => {
    at = to;
    pose = p;
    left = l;
    t += 33;
    const f = makeFrame(t, {
      right: makeHandOutput('Right', 'TRACKED', handAt(p, 'Right', to), { trackId: 1, timestampMs: t }),
      ...(l ? { left: makeHandOutput('Left', 'TRACKED', handAt(p, 'Left', l), { trackId: 2, timestampMs: t }) } : {}),
    });
    s.updateHands(f, NONE);
    return f;
  };
  /** Put the fingertips (where they meet in a pinch) over a world point, on screen. */
  const aim = (/** @type {number[]} */ pt, p = pose) => {
    put(at, p);
    for (let k = 0; k < 4; k++) {
      const c = /** @type {any} */ (s.getCursors()).Right;
      const goal = s.worldToScreen(pt);
      put(/** @type {{x: number, y: number}} */ (s.screenToFrame(c.screen[0] + goal[0] - c.pinchAt[0], c.screen[1] + goal[1] - c.pinchAt[1])), p);
    }
    return s.hoverOf('Right');
  };
  put(at);
  /** Let time pass for the stage and draw a frame's worth of it. */
  const wait = (/** @type {number} */ ms) => {
    clock.t += ms;
    stage.tick(s.camera);
  };
  return { s, stage, aim, put, wait, at: () => at };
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
    stage.root.children.forEach((c) => c.type === 'Group' && c.children.forEach((x) => x.type === 'Group' && all.expandByObject(x)));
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

  it('a hidden group cannot be hit; the bar (moved low) is still pressable and always wins', async () => {
    const { s, stage, aim } = await world();
    s.setMenu(true, [{ id: 'recenter', label: 'a' }, { id: 'anat_near', label: '+' }, { id: 'anat_far', label: '-' }, { id: 'anat_group', label: 'b' }, { id: 'anat_split', label: 'c2' }, { id: 'anat_reset', label: 'c' }, { id: 'anat_quiz', label: 'd' }, { id: 'anat_exit', label: 'e' }, { id: 'close', label: 'f' }]);
    const before = s.getMenu().bar.world[1];
    s.setLevel(/** @type {any} */ (stage));
    expect(s.getMenu().bar.world[1]).toBeLessThan(before - 0.2);
    for (const it of s.getMenu().items) expect(aim(it.world)).toEqual({ kind: 'menu', id: it.id });
    stage.setShown((id) => id.startsWith('femur'));
    expect(aim(/** @type {any} */ (stage.boneWorld('frontal_bone')))?.kind).not.toBe('bone');
    expect(aim(/** @type {any} */ (stage.boneWorld('femur_l')))).toEqual({ kind: 'bone', id: 'femur_l' });
  });

  it('pinch and drag turns the skeleton (x only) once the hand left the dead zone; reset puts it back', async () => {
    const { s, stage, aim, put, at } = await world();
    s.setLevel(/** @type {any} */ (stage));
    aim(stage.standWorld());
    const x0 = at().x;
    expect(stage.beginDrag('Right')).toBe(true);
    put({ x: x0 + DRAG_DEADZONE * 0.8, y: at().y }); // a hand that shakes a little: nothing turns
    expect(stage.getYaw()).toBe(0);
    put({ x: x0 + 0.05, y: at().y }); // past it: the turn starts here, with no jump
    expect(stage.getYaw()).toBe(0);
    put({ x: x0 + 0.05 + 0.125, y: at().y });
    // frame 1280 px wide, cover: 0.125 of the frame = 160 px = 1/8 of the view = 1/8 turn
    expect(stage.getYaw()).toBeCloseTo(Math.PI / 4, 2);
    put({ x: x0 + 0.05 - 0.125, y: at().y });
    expect(stage.getYaw()).toBeCloseTo(-Math.PI / 4, 2);
    expect(stage.endDrag('Right')).toBe(true);
    put({ x: x0 + 0.3, y: at().y });
    expect(stage.getYaw()).toBeCloseTo(-Math.PI / 4, 2); // let go: stays
    stage.resetModel();
    expect(stage.getYaw()).toBe(0);
    stage.beginDrag('Right');
    expect(stage.endDrag('Right')).toBe(false); // a plain pinch turned nothing
  });

  it('one closed hand slides the model: it stays under the hand sideways, down = closer, up = farther, within limits', async () => {
    const { s, stage, aim, put, at } = await world();
    s.setLevel(/** @type {any} */ (stage));
    expect([STAGE.eye.dist, STAGE.eye.h]).toEqual([LEVEL_DIST, s.camera.position.y]); // the stage's idea of where the eye is
    const screenX = () => {
      const v = new THREE.Vector3(.../** @type {number[]} */ (stage.standWorld())).project(s.camera);
      return ((v.x + 1) / 2) * 1280;
    };
    aim(/** @type {any} */ (stage.boneWorld('body_of_sternum')));
    const p = at();
    const sx = screenX();
    expect(stage.beginHold('Right', 'body_of_sternum')).toBe('move');
    put(p, 'fist');
    expect(stage.getHandling().distance).toBeCloseTo(LEVEL_DIST, 5); // taking hold moves nothing
    put({ x: p.x + 0.1, y: p.y }, 'fist');
    expect(screenX() - sx).toBeGreaterThan(110); // hand moved 128 px
    expect(screenX() - sx).toBeLessThan(170);
    put({ x: p.x, y: p.y + 0.2 }, 'fist');
    const near = stage.getHandling().distance;
    expect(near).toBeLessThan(LEVEL_DIST * 0.6);
    put({ x: p.x, y: p.y - 0.15 }, 'fist');
    expect(stage.getHandling().distance).toBeGreaterThan(LEVEL_DIST * 1.4);
    put({ x: p.x, y: p.y + 3 }, 'fist');
    expect(stage.getHandling().distance).toBeCloseTo(STAGE.near, 5);
    put({ x: p.x, y: p.y - 3 }, 'fist');
    expect(stage.getHandling().distance).toBeCloseTo(STAGE.far, 5);
    put({ x: p.x, y: p.y + 0.2 }, 'fist');
    stage.endHold('Right');
    put({ x: p.x + 0.2, y: p.y });
    expect(stage.getHandling().distance).toBeCloseTo(near, 5); // let go: stays
    // pulled close, the bar can still be pressed and the info panel is still in view
    s.setMenu(true, ['recenter', 'anat_near', 'anat_far', 'anat_group', 'anat_split', 'anat_reset', 'anat_quiz', 'anat_exit', 'close'].map((id) => ({ id, label: id })));
    for (const it of s.getMenu().items) expect(aim(it.world)).toEqual({ kind: 'menu', id: it.id });
    const panel = /** @type {THREE.Mesh} */ (stage.root.children.find((c) => /** @type {any} */ (c).geometry?.parameters?.width === STAGE.panel.widthM));
    const pb = new THREE.Box3().setFromObject(panel);
    for (const x of [pb.min.x, pb.max.x]) expect(Math.abs(new THREE.Vector3(x, 1.2, pb.min.z).project(s.camera).x)).toBeLessThanOrEqual(1);
    stage.resetModel();
    expect(stage.getHandling()).toMatchObject({ position: [0, 0, 0], scale: 1 });
  });

  it('two closed hands: apart = bigger, the place between the hands stays; opening one goes on with the other', async () => {
    const { s, stage, put } = await world();
    s.setLevel(/** @type {any} */ (stage));
    put({ x: 0.6, y: 0.5 }, 'fist', { x: 0.4, y: 0.5 });
    expect(stage.beginHold('Right', null)).toBe('move');
    const y = /** @type {number[]} */ (stage.boneWorld('body_of_sternum'))[1];
    expect(stage.beginHold('Left', null, new THREE.Vector3(0, y, -2))).toBe('zoom');
    put({ x: 0.7, y: 0.5 }, 'fist', { x: 0.3, y: 0.5 });
    expect(stage.getHandling().scale).toBeCloseTo(2, 2);
    expect(/** @type {number[]} */ (stage.boneWorld('body_of_sternum'))[1]).toBeCloseTo(y, 2);
    put({ x: 0.7, y: 0.3 }, 'fist', { x: 0.3, y: 0.3 }); // both up: the model goes up
    expect(/** @type {number[]} */ (stage.boneWorld('body_of_sternum'))[1]).toBeGreaterThan(y + 0.2);
    put({ x: 0.99, y: 0.5 }, 'fist', { x: 0.01, y: 0.5 });
    expect(stage.getHandling().scale).toBeLessThanOrEqual(STAGE.maxScale);
    const big = stage.getHandling().scale;
    const d = stage.getHandling().distance;
    stage.endHold('Left');
    put({ x: 0.99, y: 0.5 }, 'fist', { x: 0.2, y: 0.5 });
    expect(stage.getHandling()).toMatchObject({ scale: big, holds: { Left: null, Right: 'move' } });
    expect(stage.getHandling().distance).toBeCloseTo(d, 5);
  });

  it('exploded view: same height on the stand, every bone moved apart, put together again exactly', async () => {
    const { s, stage, wait } = await world();
    s.setLevel(/** @type {any} */ (stage));
    const all = () => new Map(stage.bones.map((b) => [b.id, new THREE.Vector3(.../** @type {number[]} */ (stage.boneWorld(b.id)))]));
    const before = all();
    stage.setSplit(true);
    wait(STAGE.splitMs / 2);
    const mid = all();
    wait(STAGE.splitMs);
    const after = all();
    expect(after.get('frontal_bone')?.distanceTo(/** @type {any} */ (mid.get('frontal_bone')))).toBeGreaterThan(0.005); // they travel, not jump
    const gap = (/** @type {typeof before} */ m, /** @type {string} */ a, /** @type {string} */ b) => /** @type {any} */ (m.get(a)).distanceTo(m.get(b));
    // the exploded skeleton is drawn smaller to keep its height, so compare distances at bone size
    let shrink = 1;
    stage.root.traverse((o) => o.name === 'femur_l' && (shrink = o.getWorldScale(new THREE.Vector3()).x / (STAGE.height / stage.modelHeight)));
    expect(shrink).toBeLessThan(1);
    for (const [a, b] of [['frontal_bone', 'mandible'], ['femur_l', 'femur_r'], ['femur_l', 'tibia_l'], ['frontal_bone', 'occipital_bone']]) expect(gap(after, a, b) / shrink, `${a} ${b}`).toBeGreaterThan(gap(before, a, b) * 1.15);
    const box = new THREE.Box3();
    stage.root.traverse((o) => o.userData.boneId && box.expandByObject(o));
    expect(box.min.y).toBeCloseTo(STAGE.standH, 2);
    expect(box.max.y - box.min.y).toBeCloseTo(STAGE.height, 2);
    stage.setSplit(false);
    wait(STAGE.splitMs + 1);
    for (const [id, p] of all()) expect(p.distanceTo(/** @type {any} */ (before.get(id))), id).toBeLessThan(1e-6);
  });

  it('exploded view: a hold pulls out just that bone, it comes to the hand and stays there; the other hand turns it; reset puts it back', async () => {
    const { s, stage, aim, put, wait, at } = await world();
    s.setLevel(/** @type {any} */ (stage));
    stage.setSplit(true);
    wait(STAGE.splitMs + 1);
    const home = new THREE.Vector3(.../** @type {number[]} */ (stage.boneWorld('femur_l')));
    const other = stage.boneWorld('femur_r');
    expect(aim(/** @type {any} */ (home.toArray()))).toEqual({ kind: 'bone', id: 'femur_l' });
    expect(stage.beginHold('Right', 'femur_l')).toBe('piece');
    put(at(), 'fist');
    expect(home.distanceTo(new THREE.Vector3(.../** @type {number[]} */ (stage.boneWorld('femur_l'))))).toBeLessThan(0.01); // no jump
    wait(STAGE.pullMs);
    put({ x: at().x + 0.1, y: at().y - 0.1 }, 'fist');
    const c = /** @type {any} */ (s.getCursors()).Right.ray;
    const ray = new THREE.Ray(new THREE.Vector3(...c.origin), new THREE.Vector3(...c.direction));
    const held = new THREE.Vector3(.../** @type {number[]} */ (stage.boneWorld('femur_l')));
    expect(ray.distanceToPoint(held)).toBeLessThan(0.01);
    expect(held.distanceTo(ray.origin)).toBeLessThan(1.11);
    expect(stage.boneWorld('femur_r')).toEqual(other); // nothing else moved
    stage.endHold('Right');
    put({ x: 0.5, y: 0.9 }, 'open');
    expect(new THREE.Vector3(.../** @type {number[]} */ (stage.boneWorld('femur_l'))).distanceTo(held)).toBeLessThan(1e-6);
    expect(stage.getHandling().pulled).toEqual(['femur_l']);
    // while the left hand holds it, the right one turns it about its own middle, not the skeleton
    put({ x: 0.5, y: 0.9 }, 'pinch', { x: 0.3, y: 0.7 });
    stage.beginHold('Left', 'femur_l');
    wait(STAGE.pullMs);
    put({ x: 0.5, y: 0.9 });
    held.fromArray(/** @type {number[]} */ (stage.boneWorld('femur_l')));
    expect(stage.beginDrag('Right')).toBe(true);
    put({ x: 0.6, y: 0.9 });
    put({ x: 0.7, y: 0.8 });
    expect(stage.getHandling().turning).toBe('femur_l');
    expect(stage.getYaw()).toBe(0);
    stage.endDrag('Right');
    stage.endHold('Left');
    let q = new THREE.Quaternion();
    stage.root.traverse((o) => o.name === 'femur_l' && (q = o.quaternion.clone()));
    expect(2 * Math.acos(Math.min(1, Math.abs(q.w)))).toBeGreaterThan(0.5);
    expect(new THREE.Vector3(.../** @type {number[]} */ (stage.boneWorld('femur_l'))).distanceTo(held)).toBeLessThan(1e-6);
    stage.resetModel();
    wait(STAGE.splitMs + 1);
    expect(new THREE.Vector3(.../** @type {number[]} */ (stage.boneWorld('femur_l'))).distanceTo(home)).toBeLessThan(1e-6);
    expect(stage.getHandling()).toMatchObject({ split: true, pulled: [] });
  });

  it('portrait phone: the skeleton, the panel above it and the whole (wider) level bar are in view', async () => {
    const { s, stage } = await world(PORTRAIT);
    s.setMenu(true, ['recenter', 'anat_near', 'anat_far', 'anat_group', 'anat_split', 'anat_reset', 'anat_quiz', 'anat_exit', 'close'].map((id) => ({ id, label: id })));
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
    // the exploded skeleton fits a phone too
    stage.setSplit(true, false);
    const box = new THREE.Box3();
    stage.root.traverse((o) => o.userData.boneId && box.expandByObject(o));
    for (const x of [box.min.x, box.max.x]) expect(inView([x, 1, (box.min.z + box.max.z) / 2]), `exploded ${x}`).toBe(true);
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
    const step = (ms, events) => c.handle({ timestampMs: (ts += ms), left: { isObserved: true, trackId: 2 }, right: { isObserved: true, trackId: 1 } }, events);
    const fire = (...events) => step(33, events);
    const end = (/** @type {'Left'|'Right'} */ hand = 'Right') => fire({ name: 'pinch', phase: 'end', hand, trackId: hand === 'Left' ? 2 : 1 });
    /** Close the fingers and open them at once. */
    const tap = () => [...fire(ev('pinch', 'start')), ...end()];
    /** Close the fingers and keep them closed until end(). */
    const hold = (/** @type {'Left'|'Right'} */ hand = 'Right') => [...fire({ name: 'pinch', phase: 'start', hand, trackId: hand === 'Left' ? 2 : 1 }), ...step(PINCH_HOLD_MS, [])];
    const menuAim = (id) => w.aim(/** @type {any} */ (w.s.getMenu().items.find((i) => i.id === id)).world);
    const enter = async () => {
      menuAim('anatomy');
      fire(ev('pinch', 'start'));
      await new Promise((r) => setTimeout(r, 0));
    };
    return { ...w, level, c, cues, fire, ev, tap, hold, end, menuAim, enter, loads: () => loads };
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
    expect(t.s.getMenu().items.map((i) => i.id)).toEqual(['recenter', 'anat_near', 'anat_far', 'anat_group', 'anat_split', 'anat_reset', 'anat_quiz', 'anat_exit', 'close']);
    expect(t.cues.map((x) => x.kind)).toEqual(['menu_pick', 'menu_open']);
    expect(t.stage.getPanelText()[0]).toBe('ด่านกายวิภาค: โครงกระดูก');
  });

  it('point = name tag, short pinch = card with name/latin/group, held pinch + hand down = closer, open = let go; a fist only closes the bar', async () => {
    const t = await setup();
    await t.level.enter();
    expect(t.aim(/** @type {any} */ (t.stage.boneWorld('femur_l')))).toEqual({ kind: 'bone', id: 'femur_l' });
    t.stage.tick(t.s.camera);
    expect(t.stage.getTag()).toBe('femur_l');
    expect(t.tap()).toMatchObject([{ kind: 'menu_pick', text: 'เลือก Femur.l' }]);
    expect(t.stage.getPanelText()).toEqual(['Femur.l', 'Os femoris', 'กลุ่ม: เชิงกรานและขา   ข้าง: ซ้ายของร่าง', expect.stringMatching(/^ชนิด: กระดูก   ยาวสุดราว \d+ ซม\. \(ร่างสูง 1\.70 ม\.\)$/), 'หมวด: Bones of free part of lower limb (8 ชิ้น)']);
    expect(t.c.getState().level).toMatchObject({ selected: 'femur_l' });
    expect(t.stage.getHandling()).toMatchObject({ position: [0, 0, 0], scale: 1 });
    // held on a bone, hand down: the whole model comes closer and the card stays; opening lets go
    t.aim(/** @type {any} */ (t.stage.boneWorld('body_of_sternum')));
    expect(t.hold()).toMatchObject([{ kind: 'grab' }]);
    expect(t.level.getState()).toMatchObject({ selected: 'femur_l', holding: { Right: 'move' } });
    t.fire({ ...t.ev('fist_hold', 'start'), hand: 'Left', trackId: 2 }); // the other hand's fist leaves the bar alone meanwhile
    expect(t.c.getState().menuOpen).toBe(true);
    t.put({ x: t.at().x, y: t.at().y + 0.1 }, 'pinch');
    const d = t.stage.getHandling().distance;
    expect(d).toBeLessThan(LEVEL_DIST * 0.85);
    expect(t.stage.getYaw()).toBe(0);
    expect(t.end()).toMatchObject([{ kind: 'release', text: 'ปล่อยแล้ว' }]);
    expect(t.level.isBusy()).toBe(false);
    t.put({ x: t.at().x, y: t.at().y - 0.2 }, 'open');
    expect(t.stage.getHandling().distance).toBe(d);
    // a fist on the model does not hold it: it closes the bar
    t.aim(/** @type {any} */ (t.stage.boneWorld('body_of_sternum')), 'fist');
    t.fire(t.ev('fist', 'start'));
    expect(t.level.isBusy()).toBe(false);
    t.fire(t.ev('fist_hold', 'start'));
    expect(t.c.getState().menuOpen).toBe(false);
  });

  it('a pinch held beside the model turns it; when the other hand pinches too, both hands hold it (zoom)', async () => {
    const t = await setup();
    await t.level.enter();
    t.put({ x: 0.85, y: 0.5 }, 'pinch', { x: 0.15, y: 0.5 });
    expect(t.s.hoverOf('Right')).toBe(null);
    expect(t.hold()).toMatchObject([{ kind: 'grab', text: 'ลากซ้าย-ขวาเพื่อหมุนโครง' }]);
    t.put({ x: 0.8, y: 0.5 });
    t.put({ x: 0.7, y: 0.5 });
    const yaw = t.stage.getYaw();
    expect(yaw).toBeLessThan(-0.5);
    expect(t.stage.getHandling().position).toEqual([0, 0, 0]);
    expect(t.hold('Left')).toMatchObject([{ kind: 'grab', text: expect.stringContaining('จับสองมือ') }]);
    expect(t.level.getState().holding).toEqual({ Left: 'zoom', Right: 'zoom' });
    t.put({ x: 0.8, y: 0.5 }, 'pinch', { x: 0.1, y: 0.5 });
    expect(t.stage.getHandling().scale).toBeGreaterThan(1.2);
    expect(t.stage.getYaw()).toBe(yaw);
    t.end('Left');
    expect(t.level.getState().holding).toEqual({ Left: null, Right: 'move' });
    t.end();
    expect(t.level.isBusy()).toBe(false);
  });

  it('ขั้น 26: "เข้าใกล้" / "ถอยออก" glide the model one step per press, with no hold, down to the nearest and out to the farthest', async () => {
    const t = await setup();
    await t.level.enter();
    t.s.setMenu(true, t.level.menuItems());
    const press = (/** @type {string} */ id) => {
      expect(t.menuAim(id)).toEqual({ kind: 'menu', id });
      const cue = t.tap()[0].text;
      t.wait(1000);
      return cue;
    };
    const dist = () => t.stage.getHandling().distance;
    t.menuAim('anat_near');
    t.tap();
    expect(dist()).toBe(LEVEL_DIST); // it glides, it does not jump
    t.wait(200);
    expect(dist()).toBeLessThan(LEVEL_DIST);
    expect(dist()).toBeGreaterThan(LEVEL_DIST * 0.7);
    t.wait(1000);
    expect(dist()).toBeCloseTo(LEVEL_DIST * 0.7, 5);
    expect(t.stage.tick(t.s.camera)).toBe(false); // standing still again: no more drawing for it
    const cues = [];
    for (let k = 0; k < 4; k++) cues.push(press('anat_near'));
    expect(cues).toEqual(['เข้าใกล้อีกขั้น', 'เข้าใกล้อีกขั้น', 'เข้าใกล้อีกขั้น', 'ใกล้สุดแล้ว']);
    expect(dist()).toBeCloseTo(STAGE.near, 5);
    expect(t.stage.getHandling().position[0]).toBeCloseTo(0, 5);
    let last = '';
    for (let k = 0; k < 9 && last !== 'ไกลสุดแล้ว'; k++) last = press('anat_far');
    expect(last).toBe('ไกลสุดแล้ว');
    expect(dist()).toBeCloseTo(STAGE.far, 5);
    // two quick presses add up; reset on the way wins
    press('anat_reset');
    t.menuAim('anat_near');
    t.tap();
    t.wait(100);
    t.tap();
    t.wait(1000);
    expect(dist()).toBeCloseTo(LEVEL_DIST * 0.49, 5);
    t.tap();
    t.wait(100);
    press('anat_reset');
    expect(t.stage.getHandling().position).toEqual([0, 0, 0]);
  });

  it('ขั้น 26: a pinch held in a gap between the bones (or just beside them) holds the model; a short one there selects nothing', async () => {
    const t = await setup();
    await t.level.enter();
    t.s.setMenu(false); // the bar hangs in front of the knees
    const [lx, ly, lz] = /** @type {number[]} */ (t.stage.boneWorld('femur_l'));
    const [rx] = /** @type {number[]} */ (t.stage.boneWorld('femur_r'));
    // a finger's width beside a bone still means that bone
    expect(t.aim([(lx + rx) / 2, ly - 0.1, lz])).toMatchObject({ kind: 'bone' });
    const [sx, sy, sz] = /** @type {number[]} */ (t.stage.boneWorld('frontal_bone'));
    const gap = [sx + 0.17, sy, sz]; // beside the head
    expect(t.aim(gap)).toEqual({ kind: 'model', id: 'model' });
    expect(t.tap()).toMatchObject([{ kind: 'miss' }]);
    t.aim(gap);
    expect(t.hold()).toMatchObject([{ kind: 'grab', text: expect.stringContaining('จับโมเดลแล้ว') }]);
    t.put({ x: t.at().x, y: t.at().y + 0.1 }, 'pinch');
    expect(t.stage.getHandling().distance).toBeLessThan(LEVEL_DIST * 0.85);
    expect(t.stage.getYaw()).toBe(0);
    t.end();
    t.stage.resetModel();
    // the sides stay free for turning
    expect(t.aim([1, 1.2, -LEVEL_DIST])).toBe(null);
    // closing the fingers pushed the ray off a thin bone into the gap: the bone still counts
    t.aim(/** @type {any} */ (t.stage.boneWorld('femur_l')));
    t.c.watchAim(50000);
    t.aim(gap);
    t.c.watchAim(50033);
    const seen = { isObserved: true, trackId: 1 };
    t.c.handle({ timestampMs: 50066, left: seen, right: seen }, [t.ev('pinch', 'start')]);
    t.c.handle({ timestampMs: 50099, left: seen, right: seen }, [t.ev('pinch', 'end')]);
    expect(t.level.getState().selected).toBe('femur_l');
  });

  it('split button: pulls bones apart, a pinch held on a bone takes that bone and shows its card, the other hand turns it; the button puts it back', async () => {
    const t = await setup();
    await t.enter();
    t.menuAim('anat_split');
    expect(t.fire(t.ev('pinch', 'start'))[0].text).toContain('แยกส่วนแล้ว');
    expect(t.s.getMenu().items.find((i) => i.id === 'anat_split')?.label).toBe('ประกอบกลับ');
    t.fire(t.ev('pinch', 'end'));
    t.wait(STAGE.splitMs + 1);
    expect(t.aim(/** @type {any} */ (t.stage.boneWorld('femur_r')))).toEqual({ kind: 'bone', id: 'femur_r' });
    expect(t.hold()).toMatchObject([{ kind: 'grab', text: 'ดึงออกมา: Femur.r' }]);
    expect(t.stage.getPanelText()[0]).toBe('Femur.r');
    expect(t.level.getState()).toMatchObject({ split: true, selected: 'femur_r', holding: { Right: 'piece' } });
    expect(t.stage.getHandling().distance).toBeCloseTo(LEVEL_DIST, 5); // the rest stays
    t.put(t.at(), 'pinch', { x: 0.1, y: 0.4 });
    expect(t.hold('Left')).toMatchObject([{ kind: 'grab', text: 'ลากเพื่อหมุนชิ้นที่ถืออยู่' }]);
    t.put(t.at(), 'pinch', { x: 0.2, y: 0.4 });
    expect(t.stage.getHandling().turning).toBe('femur_r');
    t.end('Left');
    t.end();
    t.put(t.at(), 'open', null);
    expect(t.stage.getHandling()).toMatchObject({ pulled: ['femur_r'], holds: { Right: null } });
    t.menuAim('anat_split');
    t.fire(t.ev('pinch', 'start'));
    t.wait(STAGE.splitMs + 1);
    expect(t.stage.getHandling()).toMatchObject({ split: false, pulled: [] });
    // leaving and coming back starts whole
    t.fire(t.ev('pinch', 'end'));
    t.menuAim('anat_split');
    t.fire(t.ev('pinch', 'start'));
    t.level.exit();
    await t.level.enter();
    expect(t.stage.getHandling()).toMatchObject({ split: false, pulled: [], position: [0, 0, 0], scale: 1 });
  });

  it('camera stopped or engine replaced while holding: everything is let go', async () => {
    const t = await setup();
    await t.enter();
    t.end();
    t.aim(t.stage.standWorld(), 'pinch');
    t.hold();
    expect(t.stage.getHandling().holds.Right).toBe('move');
    t.c.releaseAll();
    expect(t.level.isBusy()).toBe(false);
    expect(t.stage.getHandling().holds).toEqual({ Left: null, Right: null });
  });

  it('quiz: a held pinch is no answer; a short one on the asked bone = right, score shows on the panel; group / reset / exit buttons', async () => {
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
      t.stage.beginDrag('Right');
      t.put({ x: 0.45, y: 0.6 });
      t.put({ x: 0.45 + 0.25, y: 0.6 });
      t.stage.endDrag('Right');
      id = reach();
    }
    expect(id, asked).toBeTruthy();
    t.hold();
    t.end();
    expect(t.level.getState().quiz).toMatchObject({ score: 0, number: 1 });
    expect(t.tap()).toMatchObject([{ kind: 'shoot' }]);
    expect(t.level.getState().quiz).toMatchObject({ score: 1, number: 2 });
    expect(t.stage.getPanelText()[0]).toBe(`หาให้เจอ  ข้อ 2/${QUIZ_LEN}   คะแนน 1`);
    // group button: shows one group, stops the round
    t.menuAim('anat_group');
    t.fire(t.ev('pinch', 'start'));
    expect(t.level.getState()).toMatchObject({ group: 'skull', quiz: null });
    // reset angle
    t.stage.beginDrag('Right');
    t.put({ x: t.at().x + 0.1, y: t.at().y });
    t.put({ x: t.at().x + 0.1, y: t.at().y });
    t.stage.endDrag('Right');
    expect(t.stage.getYaw()).not.toBe(0);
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
    const level = createAnatomyLevel({ scene: s, load: () => (++n === 1 ? Promise.reject(new Error('net')) : Promise.resolve(/** @type {any} */ ({ bones: [], setShown() {}, setSelected() {}, setPanel() {}, resetModel() {}, setSplit() {}, root: new THREE.Group(), setPortrait() {}, pick: () => null, update() {}, tick: () => false }))) });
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

  it('real gesture engine: a held pinch on the stand pulls the model closer, opening lets go; beside it, it turns', async () => {
    const t = await setup();
    await t.level.enter();
    t.s.setMenu(false);
    t.aim(t.stage.standWorld());
    const start = t.at();
    const engine = createGestureEngine(deriveConfig(DEFAULT_GESTURE_CONFIG, null));
    let ts = 20000;
    const hold = (pose, ms, dx = 0, dy = 0) => {
      for (let k = 0; k * 33 < ms; k++) {
        ts += 33;
        const u = Math.min(1, (k * 33) / ms);
        const to = { x: start.x + dx * u, y: start.y + dy * u };
        const f = makeFrame(ts, { right: makeHandOutput('Right', 'TRACKED', handAt(pose, 'Right', to), { trackId: 1, timestampMs: ts }) });
        t.s.updateHands(f, engine.getActive());
        const evs = engine.update(f);
        t.s.updateHands(f, engine.getActive());
        t.c.handle(f, evs, { confirmDelayMs: engine.getMetrics().lastConfirmDelayMs ?? 0 });
      }
    };
    hold('open', 400);
    expect(t.s.hoverOf('Right')).toEqual({ kind: 'stand', id: 'stand' });
    hold('pinch', 600);
    expect(t.level.getState().holding.Right).toBe('move');
    hold('pinch', 600, 0, 0.12);
    const d = t.stage.getHandling().distance;
    expect(d).toBeLessThan(LEVEL_DIST * 0.8);
    start.y += 0.12;
    hold('open', 400);
    expect(t.level.isBusy()).toBe(false);
    expect(t.stage.getHandling().distance).toBeCloseTo(d, 1);
    expect(t.stage.getYaw()).toBe(0);
    Object.assign(start, { x: 0.75, y: 0.5 });
    hold('open', 200);
    hold('pinch', 600);
    expect(t.level.getState().holding.Right).toBe('turn');
    hold('pinch', 600, 0.15);
    expect(t.stage.getYaw()).toBeGreaterThan(0.5);
    start.x += 0.15;
    hold('open', 400);
    expect(t.level.isBusy()).toBe(false);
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

describe('walking up to the skeleton (simulated 6DoF, src/ui/move-control.js)', () => {
  it('the level gives a column around the model; walking straight at it stops just outside', async () => {
    const { MOVE, stepPosition } = await import('../src/ui/move-control.js');
    const s = createVrScene({ now: () => 1000, setTimer: () => 0 });
    s.setViewport(VIEW);
    const stage = createAnatomyStage(await parseModel(), { document: null });
    s.setLevel(stage);
    const [col] = /** @type {any[]} */ (s.getObstacles());
    expect(col.kind).toBe('column');
    expect(col.c[1]).toBeCloseTo(-LEVEL_DIST, 5); // the stage stands LEVEL_DIST in front of home
    expect(col.y1).toBeGreaterThan(MOVE.home[1]); // taller than the eye: walking into it is blocked, not stepped over
    /** @type {[number, number, number]} */
    let p = [...MOVE.home];
    for (let i = 0; i < 100; i++) p = stepPosition(p, { forward: 1 }, 0, 0.05, s.getObstacles());
    expect(Math.hypot(p[0] - col.c[0], p[2] - col.c[1])).toBeCloseTo(col.r + MOVE.pad, 5);
    expect(-p[2]).toBeGreaterThan(1); // got well over a metre closer than where the level opened
  });
});

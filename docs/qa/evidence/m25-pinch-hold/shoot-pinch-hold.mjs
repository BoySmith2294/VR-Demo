// ขั้น 25 evidence: a held pinch grabs, a short pinch shoots/selects, a fist only opens and closes the menu. DEV server,
// synthetic hands as raw detections through __ht.feedDetections (owner gate -> real tracker -> gesture engine -> scene)
// at ~15 fps, every 9th frame missed. Headless Chrome. Not a real hand, not a real phone.
// usage: node shoot-pinch-hold.mjs <devUrl> <outDir>
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [devUrl, outDir] = process.argv.slice(2);
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9389;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(join(tmpdir(), 'm25-'));
const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmp, 'profile')}`, '--headless=new',
  '--no-first-run', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--ignore-certificate-errors', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost',
  '--window-size=1280,800', 'about:blank',
], { stdio: 'ignore' });
const R = { chromePid: chrome.pid, shots: [], checks: {} };
try {
  let v;
  for (let i = 0; i < 50 && !v; i++) {
    await sleep(200);
    v = await fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.json()).catch(() => null);
  }
  const ws = new WebSocket(v.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let seq = 0;
  const P = new Map();
  const pageErrors = [];
  const requests = [];
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id) {
      const p = P.get(m.id);
      P.delete(m.id);
      m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
    } else if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    else if (m.method === 'Network.requestWillBeSent') requests.push({ url: m.params.request.url, t: Date.now() });
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++seq;
    P.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId: S } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Runtime.enable', {}, S);
  await send('Page.enable', {}, S);
  await send('Network.enable', {}, S);
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, S);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const shot = async (name) => {
    await sleep(150);
    const { data } = await send('Page.captureScreenshot', { format: 'png' }, S);
    writeFileSync(join(outDir, name), Buffer.from(data, 'base64'));
    R.shots.push(name);
  };
  const boot = async () => {
    for (let i = 0; i < 300; i++) {
      if (await ev(`!!(window.__ht && __ht.vr && __ht.vr.anatomy)`).catch(() => false)) break;
      await sleep(200);
    }
    await ev(`(async () => {
      const fx = await import('/tests/fixtures/synthetic-hand.js');
      const { computePalmCenter } = await import('/src/core/contract/index.js');
      document.getElementById('empty').hidden = true;
      const D = (a, b) => Math.hypot((a.x - b.x) * 16 / 9, a.y - b.y);
      const shape = (pose) => {
        const lm = fx.makeHand(pose === 'pinch' ? 'pinch' : pose, { hand: 'Right', size: 0.16, cx: 0.5, cy: 0.55, ...(pose === 'pinch' ? { pinchGap: 0 } : {}) });
        if (pose === 'pinch') { // fingertip points of a real touching pinch: 0.28 palm widths apart
          const palm = Math.max(D(lm[5], lm[17]), 0.7 * D(lm[0], lm[9]));
          lm[4] = { ...lm[8], y: lm[8].y + 0.28 * palm };
        }
        return lm;
      };
      const shapes = { open: shape('open'), pinch: shape('pinch'), fist: shape('fist') };
      let id = 1, n = 0;
      window.__pos = { x: 0.62, y: 0.68 };
      window.__clean = false;
      window.__missNow = false;
      window.__left = null; // (k) => ({pose, x, y}) while a left hand is in view
      window.__feed = async (pose, where, frames) => {
        for (let k = 1; k <= frames; k++) {
          const to = typeof where === 'function' ? where(k / frames) : where;
          if (to) window.__pos = to;
          const hands = [['Right', pose, __pos]];
          const l = window.__left?.(k / frames);
          if (l) hands.push(['Left', l.pose, l]);
          const j = () => (Math.random() - 0.5) * 0.003;
          const place = (side, ps, to) => {
            const lm = shapes[ps].map((p) => (side === 'Left' ? { ...p, x: 1 - p.x } : p));
            const ax = 0.7 * lm[5].x + 0.3 * lm[0].x, ay = 0.7 * lm[5].y + 0.3 * lm[0].y;
            return lm.map((p) => ({ x: p.x + to.x - ax + j(), y: p.y + to.y - ay + j(), z: p.z }));
          };
          const ts = performance.now();
          n++;
          const miss = window.__missNow || (!window.__clean && n % 9 === 0);
          const dets = miss ? [] : hands.map(([side, ps, to], i) => {
            const landmarks = place(side, ps, to);
            return { sourceIndex: i, landmarks, worldLandmarks: null, handedness: side, handednessScore: 0.95, wrist: landmarks[0], palmCenter: computePalmCenter(landmarks) };
          });
          __ht.feedDetections(dets, { frameId: id++, timestampMs: ts, sourceTimeMs: ts, sourceTimeKind: 'callback', frameWidth: 1280, frameHeight: 720 });
          await new Promise((res) => setTimeout(res, 66));
        }
      };
      window.__aimAt = async (kind, what) => {
        for (let k = 0; k < 4; k++) {
          const a = __ht.vr.aimFrame(kind, what, 'Right');
          if (!a) return null;
          await __feed('open', a, 5);
        }
        if (!__ht.vr.getCursors().Right?.hover) await __feed('open', null, 1); // the last frame was a missed one
        return __ht.vr.getCursors().Right?.hover ?? null;
      };
    })()`);
  };
  const C = R.checks;
  await send('Page.navigate', { url: devUrl }, S);
  await boot();
  await ev(`__feed('open', null, 8)`);
  const stats = () => ev(`(() => { const s = __ht.vr.getStats(); return { shoot: s.shoot, grab: s.grab, release: s.release, miss: s.miss, dropsByLoss: s.dropsByLoss, menuPicks: s.menuPicks, menuMoves: s.menuMoves, pinchStarts: __ht.getGestureMetrics().starts.pinch, menuToggles: s.menuToggles, p50: s.latencyP50 }; })()`);
  /** aim at any box that the ray reaches (boxes float and respawn; some are behind the menu bar or off screen) */
  const aimAtBox = async () => {
    for (let round = 0; round < 8; round++) {
      const ids = await ev(`__ht.vr.getTargets().map((t) => t.id)`);
      for (const id of ids) {
        const a = await ev(`__ht.vr.aimFrame('target', ${JSON.stringify(id)}, 'Right')`);
        if (!a || a.x < 0.15 || a.x > 0.85 || a.y < 0.2 || a.y > 0.95) continue;
        const h = await ev(`__aimAt('target', ${JSON.stringify(id)})`);
        if (h?.kind === 'target') return true; // boxes overlap: any box under the ray will do
      }
      // carried boxes can end up behind the menu bar: lay them out again
      if ((await ev(`__aimAt('menu', 'relayout')`))?.id === 'relayout') await ev(`__feed('pinch', null, 4)`);
      await ev(`__feed('open', null, 6)`);
    }
    throw new Error('no box to aim at');
  };
  const state = () => ev(`(() => { const s = __ht.vr.getState(); return { held: s.held.Right ?? null, menuOpen: s.menuOpen }; })()`);
  // 1) 20 short pinches (~0.27 s): one shot each, never a grab
  C.tap = { shots: 0, grabs: 0, menuHandle: 0, perTry: [] };
  for (let i = 0; i < 20; i++) {
    await aimAtBox();
    const b = await stats();
    await ev(`__feed('pinch', null, 4)`);
    await ev(`__feed('open', null, 6)`);
    const a = await stats();
    C.tap.shots += a.shoot - b.shoot; C.tap.grabs += a.grab - b.grab; C.tap.menuHandle += a.menuMoves - b.menuMoves; C.tap.perTry.push(a.shoot - b.shoot);
    await sleep(700);
  }
  // 2) 10 held pinches, ~2.5 s, hand moving, frames missed: one grab, one release, no shot, menu untouched
  C.hold = [];
  for (let i = 0; i < 10; i++) {
    await aimAtBox();
    const b = await stats();
    const p = await ev(`__pos`);
    await ev(`__feed('pinch', null, 12)`);
    const id = (await state()).held;
    const at = (x) => ev(`__ht.vr.getTargets().find((t) => t.id === ${JSON.stringify(id)})?.world`);
    const w0 = await at();
    await ev(`__feed('pinch', (k) => ({ x: ${p.x} + (${p.x} > 0.5 ? -1 : 1) * 0.15 * k, y: ${p.y} - 0.08 * k }), 24)`);
    const w1 = await at();
    if (i === 0) await Promise.all([shot('f1-pinch-hold-carries-box.png'), ev(`__feed('pinch', null, 12)`)]);
    const mid = await state();
    await ev(`__feed('open', null, 6)`);
    const a = await stats();
    C.hold.push({ grab: a.grab - b.grab, release: a.release - b.release, shot: a.shoot - b.shoot, heldAtEnd: !!mid.held, movedM: w0 && w1 ? +Math.hypot(...w0.map((v, k) => v - w1[k])).toFixed(2) : null, lost: a.dropsByLoss - b.dropsByLoss, menuToggles: a.menuToggles - b.menuToggles });
    await sleep(400);
  }
  // 3) a fist held while it points at a box: only the menu changes
  C.fist = [];
  for (let i = 0; i < 4; i++) {
    await aimAtBox();
    const b = { ...(await stats()), ...(await state()) };
    await ev(`__feed('fist', null, 14)`);
    const a = { ...(await stats()), ...(await state()) };
    if (i === 0) await Promise.all([shot('f2-fist-on-box-closes-menu.png'), ev(`__feed('fist', null, 12)`)]);
    await ev(`__feed('open', null, 8)`);
    C.fist.push({ menuBefore: b.menuOpen, menuAfter: a.menuOpen, grab: a.grab - b.grab, shot: a.shoot - b.shoot });
  }
  // 4) anatomy
  if (!(await state()).menuOpen) await ev(`__feed('fist', { x: 0.8, y: 0.9 }, 14)`).then(() => ev(`__feed('open', null, 6)`));
  const press = async (id) => {
    const h = await ev(`__aimAt('menu', '${id}')`);
    await ev(`__feed('pinch', null, 4)`);
    await ev(`__feed('open', null, 6)`);
    return h?.id === id;
  };
  C.enter = await press('anatomy');
  for (let i = 0; i < 100 && !(await ev(`!!__ht.vr.anatomy.handling()`)); i++) await sleep(100);
  await ev(`__feed('open', { x: 0.78, y: 0.85 }, 4)`);
  await sleep(1800);
  await shot('f3-anatomy-help.png');
  const H = () => ev(`(() => { const h = __ht.vr.anatomy.handling(); return { holds: h.holds, turning: h.turning, pulled: h.pulled, scale: +h.scale.toFixed(2), distance: +h.distance.toFixed(2), position: h.position.map((v) => +v.toFixed(2)), yaw: +__ht.vr.anatomy.yaw().toFixed(2) }; })()`);
  const A = () => ev(`(() => { const s = __ht.vr.anatomy.getState(); return { selected: s.selected, holding: s.holding, quiz: s.quiz && { number: s.quiz.number, score: s.quiz.score, answered: s.quiz.answered } }; })()`);
  const K = (C.anatomy = {});
  await ev(`__aimAt('bone', 'femur_l')`);
  await ev(`__feed('pinch', null, 4)`);
  await ev(`__feed('open', null, 6)`);
  K.tapSelects = { ...(await A()), ...(await H()) };
  await ev(`__aimAt('bone', 'body_of_sternum')`);
  let p = await ev(`__pos`);
  await ev(`__feed('pinch', null, 9)`);
  await ev(`__feed('pinch', (k) => ({ x: ${p.x} - 0.12 * k, y: ${p.y} + 0.18 * k }), 18)`);
  K.heldCloser = { ...(await A()), ...(await H()) };
  await Promise.all([shot('f4-skeleton-held-closer.png'), ev(`__feed('pinch', null, 12)`)]);
  await ev(`__feed('open', null, 8)`);
  K.released = await H();
  K.reset = await press('anat_reset');
  // beside the skeleton: turn
  await ev(`__feed('open', { x: 0.88, y: 0.45 }, 8)`);
  K.besideHover = await ev(`__ht.vr.getCursors().Right?.hover ?? null`);
  await ev(`__feed('pinch', null, 9)`);
  await ev(`__feed('pinch', (k) => ({ x: 0.88 - 0.14 * k, y: 0.45 }), 16)`);
  K.turned = { ...(await A()), ...(await H()) };
  await Promise.all([shot('f5-turn-beside.png'), ev(`__feed('pinch', null, 12)`)]);
  // the left hand joins: zoom
  await ev(`(window.__left = () => ({ pose: 'open', x: 0.25, y: 0.45 }), __feed('pinch', null, 8))`);
  await ev(`(window.__left = () => ({ pose: 'pinch', x: 0.25, y: 0.45 }), __feed('pinch', null, 10))`);
  K.twoHands = (await A()).holding;
  await ev(`(window.__left = (k) => ({ pose: 'pinch', x: 0.25 - 0.1 * k, y: 0.45 }), __feed('pinch', (k) => ({ x: 0.74 + 0.1 * k, y: 0.45 }), 16))`);
  K.zoomed = await H();
  await ev(`window.__left = () => ({ pose: 'pinch', x: 0.15, y: 0.45 })`);
  await Promise.all([shot('f6-two-hands-bigger.png'), ev(`__feed('pinch', null, 12)`)]);
  await ev(`(window.__left = () => ({ pose: 'open', x: 0.15, y: 0.45 }), __feed('open', null, 8))`);
  await ev(`(window.__left = null, __feed('open', null, 14))`);
  K.bothOpen = (await A()).holding;
  await press('anat_reset');
  // exploded view: pull a bone out, the other hand turns it
  K.split = await press('anat_split');
  await sleep(1200);
  await ev(`__aimAt('bone', 'femur_l')`);
  p = await ev(`__pos`);
  await ev(`__feed('pinch', null, 9)`);
  await ev(`__feed('pinch', (k) => ({ x: ${p.x} + 0.08 * k, y: ${p.y} - 0.1 * k }), 14)`);
  K.piece = { ...(await A()), ...(await H()) };
  await ev(`(window.__left = () => ({ pose: 'open', x: 0.12, y: 0.4 }), __feed('pinch', null, 8))`);
  await ev(`(window.__left = () => ({ pose: 'pinch', x: 0.12, y: 0.4 }), __feed('pinch', null, 10))`);
  await ev(`(window.__left = (k) => ({ pose: 'pinch', x: 0.12 + 0.12 * k, y: 0.4 }), __feed('pinch', null, 14))`);
  K.pieceTurning = { ...(await A()), ...(await H()) };
  await ev(`window.__left = () => ({ pose: 'pinch', x: 0.24, y: 0.4 })`);
  await Promise.all([shot('f7-bone-held-and-turned.png'), ev(`__feed('pinch', null, 12)`)]);
  await ev(`(window.__left = () => ({ pose: 'open', x: 0.24, y: 0.4 }), __feed('open', null, 8))`);
  await ev(`(window.__left = null, __feed('open', null, 14))`);
  await press('anat_split');
  await sleep(1200);
  // quiz: a held pinch is no answer
  K.quizPressed = await press('anat_quiz');
  await ev(`__aimAt('bone', 'body_of_sternum')`);
  const q0 = (await A()).quiz;
  await ev(`__feed('pinch', null, 14)`);
  await ev(`__feed('open', null, 6)`);
  K.quizHeld = { before: q0, after: (await A()).quiz };
  // a fist on the skeleton closes the bar and holds nothing
  await ev(`__aimAt('bone', 'body_of_sternum')`);
  const m0 = (await state()).menuOpen;
  await ev(`__feed('fist', null, 14)`);
  K.fistOnModel = { menuBefore: m0, menuAfter: (await state()).menuOpen, holding: (await A()).holding };
  await ev(`__feed('open', null, 6)`);
  C.gestureErrors = await ev(`__ht.getGestureErrors()`);
  R.offOrigin = [...new Set(requests.map((r) => new URL(r.url).origin))].filter((o) => !o.includes('localhost') && !o.startsWith('data:'));
  R.pageErrors = pageErrors;
} catch (e) {
  R.error = String(e.stack ?? e);
} finally {
  writeFileSync(join(outDir, 'result.json'), JSON.stringify(R, null, 2));
  console.log(JSON.stringify(R, null, 1));
  chrome.kill();
}

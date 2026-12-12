// ขั้น 24 evidence: commands trigger every time. DEV server, synthetic hands as raw detections through
// __ht.feedDetections (owner gate -> real tracker -> gesture engine -> scene) at ~15 fps, with a left/right score of
// 0.55 on every 3rd frame and every 9th frame missed. Headless Chrome. Not a real hand, not a real phone.
// usage: node shoot-gestures.mjs <devUrl> <outDir>
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [devUrl, outDir] = process.argv.slice(2);
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9388;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(join(tmpdir(), 'm24-'));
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
      window.__feed = async (pose, where, frames) => {
        for (let k = 1; k <= frames; k++) {
          const to = typeof where === 'function' ? where(k / frames) : where;
          if (to) window.__pos = to;
          const lm = shapes[pose];
          const ax = 0.7 * lm[5].x + 0.3 * lm[0].x, ay = 0.7 * lm[5].y + 0.3 * lm[0].y;
          const j = () => (Math.random() - 0.5) * 0.003;
          const landmarks = lm.map((p) => ({ x: p.x + __pos.x - ax + j(), y: p.y + __pos.y - ay + j(), z: p.z }));
          const ts = performance.now();
          n++;
          const miss = window.__missNow || (!window.__clean && n % 9 === 0);
          const dets = miss ? [] : [{ sourceIndex: 0, landmarks, worldLandmarks: null, handedness: 'Right', handednessScore: !window.__clean && n % 3 === 0 ? 0.55 : 0.95, wrist: landmarks[0], palmCenter: computePalmCenter(landmarks) }];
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
      await ev(`__feed('open', null, 5)`);
    }
    return false;
  };
  // 1) 20 pinches at boxes: each must start exactly once; it shoots, or moves the menu bar when its handle covers the box
  C.pinch = { tries: 0, hovered: 0, pinchStarts: 0, shots: 0, menuHandle: 0, perTry: [] };
  for (let i = 0; i < 20; i++) {
    const hover = await aimAtBox();
    const b = await stats();
    await ev(`__feed('pinch', null, 7)`);
    if (i === 0) await shot('e1-pinch-shoots.png');
    await ev(`__feed('open', null, 6)`);
    const a = await stats();
    const got = a.pinchStarts - b.pinchStarts;
    C.pinch.tries++; C.pinch.hovered += hover ? 1 : 0; C.pinch.pinchStarts += got; C.pinch.shots += a.shoot - b.shoot; C.pinch.menuHandle += a.menuMoves - b.menuMoves; C.pinch.perTry.push(got);
    await sleep(700);
  }
  // 2) 10 grabs, each held 2 s while frames are missed, then opened: one grab, one release, no loss
  C.grab = { tries: 0, perTry: [] };
  for (let i = 0; i < 10; i++) {
    const hover = await aimAtBox();
    const b = await stats();
    const p = await ev(`__pos`);
    await ev(`__feed('fist', null, 6)`);
    await ev(`__feed('fist', (k) => ({ x: ${p.x} + 0.06 * Math.sin(k * 6.28), y: ${p.y} }), 24)`);
    const held = await ev(`__ht.vr.getState().held.Right ?? null`);
    if (i === 0) await Promise.all([shot('e2-fist-holds-through-misses.png'), ev(`__feed('fist', null, 12)`)]); // frames go on meanwhile
    await ev(`__feed('open', null, 6)`);
    const a = await stats();
    C.grab.tries++; C.grab.perTry.push({ hover, grab: a.grab - b.grab, release: a.release - b.release, held: !!held, lost: a.dropsByLoss - b.dropsByLoss });
  }
  // 3) menu buttons: 6 presses of the sound button, each must switch it once
  C.menu = [];
  for (let i = 0; i < 6; i++) {
    await ev(`__aimAt('menu', 'sound')`);
    const b = (await stats()).menuPicks;
    await ev(`__feed('pinch', null, 7)`);
    await ev(`__feed('open', null, 6)`);
    C.menu.push((await stats()).menuPicks - b);
  }
  // 4) anatomy: the skeleton held through a gap of two frames must not jump
  await ev(`__aimAt('menu', 'anatomy')`);
  await ev(`__feed('pinch', null, 7)`);
  await ev(`__feed('open', null, 6)`);
  for (let i = 0; i < 100 && !(await ev(`__ht.vr.anatomy.getState().active`)); i++) await sleep(100);
  await sleep(1500);
  const H = () => ev(`(() => { const h = __ht.vr.anatomy.handling(); return { holds: h.holds, position: h.position.map((v) => +v.toFixed(3)) }; })()`);
  await ev(`__aimAt('bone', 'body_of_sternum')`);
  await ev(`(window.__clean = true, __feed('fist', null, 6))`);
  const p = await ev(`__pos`);
  await ev(`__feed('fist', (k) => ({ x: ${p.x} - 0.1 * k, y: ${p.y} }), 12)`);
  await ev(`__feed('fist', null, 8)`);
  const before = await H();
  await ev(`(window.__missNow = true, __feed('fist', null, 2))`);
  const during = await H();
  await ev(`(window.__missNow = false, __feed('fist', null, 8))`);
  const after = await H();
  C.anatomyGap = { before, during, after };
  await shot('e3-skeleton-held-after-gap.png');
  await ev(`__feed('open', null, 8)`);
  C.anatomyReleased = await H();
  C.gestureErrors = await ev(`__ht.getGestureErrors()`);
  // 5) camera on (Chrome's fake camera, no hand in it): the engine runs while calibration is waiting
  await send('Page.reload', {}, S);
  await sleep(500);
  await boot();
  await ev(`(__ht.allowNonRear(), void __ht.start())`);
  for (let i = 0; i < 150; i++) {
    if ((await ev(`__ht.getCalibration().phase`)) === 'waiting') break;
    await sleep(200);
  }
  C.calibrating = await ev(`({ phase: __ht.getCalibration().phase, active: __ht.getActiveGestures(), errors: __ht.getGestureErrors() })`);
  await ev(`__ht.stop()`);
  R.offOrigin = [...new Set(requests.map((r) => new URL(r.url).origin))].filter((o) => !o.includes('localhost') && !o.startsWith('data:'));
  R.pageErrors = pageErrors;
} catch (e) {
  R.error = String(e.stack ?? e);
} finally {
  writeFileSync(join(outDir, 'result.json'), JSON.stringify(R, null, 2));
  console.log(JSON.stringify(R, null, 1));
  chrome.kill();
}

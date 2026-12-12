// ขั้น 26 evidence: closer/farther buttons, a held pinch between the bones holds the model, beside it still turns, portrait. DEV server,
// synthetic hands as raw detections through __ht.feedDetections (owner gate -> real tracker -> gesture engine -> scene)
// at ~15 fps, every 9th frame missed. Headless Chrome. Not a real hand, not a real phone.
// usage: node shoot-near-buttons.mjs <devUrl> <outDir>
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [devUrl, outDir] = process.argv.slice(2);
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9389;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(join(tmpdir(), 'm26-'));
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
  const state = () => ev(`(() => { const s = __ht.vr.getState(); return { held: s.held.Right ?? null, menuOpen: s.menuOpen }; })()`);
  const press = async (id) => {
    const h = await ev(`__aimAt('menu', '${id}')`);
    await ev(`__feed('pinch', null, 4)`);
    await ev(`__feed('open', null, 6)`);
    return h?.id === id;
  };
  const H = () => ev(`(() => { const h = __ht.vr.anatomy.handling(); return { holds: h.holds, turning: h.turning, pulled: h.pulled, scale: +h.scale.toFixed(2), distance: +h.distance.toFixed(2), position: h.position.map((v) => +v.toFixed(2)), yaw: +__ht.vr.anatomy.yaw().toFixed(2) }; })()`);
  const A = () => ev(`(() => { const s = __ht.vr.anatomy.getState(); return { selected: s.selected, holding: s.holding, quiz: s.quiz && { number: s.quiz.number, score: s.quiz.score, answered: s.quiz.answered } }; })()`);

  const dist = async () => (await H()).distance;
  const enter = async () => {
    const ok = await press('anatomy');
    for (let i = 0; i < 100 && !(await ev(`!!__ht.vr.anatomy.handling()`)); i++) await sleep(100);
    await ev(`__feed('open', { x: 0.78, y: 0.85 }, 4)`);
    await sleep(1800);
    return ok;
  };
  /** each press: was the button under the ray, and the distance after the glide */
  const steps = async (id, n) => {
    const out = [];
    for (let i = 0; i < n; i++) {
      const hit = await press(id);
      await sleep(600);
      await ev(`__feed('open', null, 2)`);
      out.push({ hit, distance: await dist() });
    }
    return out;
  };
  C.enter = await enter();
  await shot('g1-start-landscape.png');
  C.near = await steps('anat_near', 5);
  await shot('g2-nearest.png');
  C.far = await steps('anat_far', 3);
  await shot('g3-away-again.png');
  C.reset = await press('anat_reset');
  // pinch held and pulled down, aimed at points all over the skeleton on purpose NOT at a bone
  C.pull = [];
  for (const [x, y] of [[0.47, 0.5], [0.5, 0.5], [0.53, 0.5], [0.46, 0.42], [0.54, 0.42], [0.45, 0.55], [0.55, 0.55], [0.48, 0.46], [0.52, 0.46], [0.5, 0.38]]) {
    await ev(`__feed('open', { x: ${x}, y: ${y} + 0.12 }, 8)`);
    const hover = await ev(`__ht.vr.getCursors().Right?.hover ?? null`);
    await ev(`__feed('pinch', null, 9)`);
    const holding = (await A()).holding.Right;
    await ev(`__feed('pinch', (k) => ({ x: ${x}, y: ${y} + 0.12 + 0.12 * k }), 12)`);
    const d = await dist();
    if (C.pull.length === 1) await Promise.all([shot('g4-gap-held-closer.png'), ev(`__feed('pinch', null, 12)`)]);
    await ev(`__feed('open', null, 8)`);
    C.pull.push({ x, y, hover, holding, distance: d });
    await press('anat_reset');
    await ev(`__feed('open', { x: 0.8, y: 0.6 }, 4)`);
  }
  // beside: still turns
  await ev(`__feed('open', { x: 0.88, y: 0.45 }, 8)`);
  await ev(`__feed('pinch', null, 9)`);
  await ev(`__feed('pinch', (k) => ({ x: 0.88 - 0.14 * k, y: 0.45 }), 16)`);
  C.beside = { holding: (await A()).holding.Right, ...(await H()) };
  await ev(`__feed('open', null, 8)`);
  // portrait phone
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, S);
  await send('Page.reload', {}, S);
  await sleep(1500);
  await boot();
  await ev(`__feed('open', null, 8)`);
  C.portraitEnter = await enter();
  await ev(`__feed('open', { x: 0.5, y: 0.9 }, 4)`);
  await shot('g5-portrait.png');
  C.portraitNear = await steps('anat_near', 2);
  await shot('g6-portrait-near.png');
  C.portraitFar = await steps('anat_far', 2);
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

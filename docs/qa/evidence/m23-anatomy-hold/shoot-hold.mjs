// ขั้น 23 evidence: จับ เลื่อน ดึงเข้าใกล้ ขยาย แยกส่วน. DEV server, camera off, synthetic hands through __ht.feed and the
// real gesture engine. Headless Chrome. Not a real hand, not a real phone.
// usage: node shoot-hold.mjs <devUrl> <outDir>
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [devUrl, outDir] = process.argv.slice(2);
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9387;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(join(tmpdir(), 'm23-'));
const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmp, 'profile')}`, '--headless=new',
  '--no-first-run', '--ignore-certificate-errors', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost',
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
      document.getElementById('empty').hidden = true;
      let frameId = 1;
      const at = (pose, nx, ny, hand = 'Right') => {
        const lm = fx.makeHand(pose, { hand, size: 0.16, cx: 0.5, cy: 0.55 });
        const ax = 0.7 * lm[5].x + 0.3 * lm[0].x, ay = 0.7 * lm[5].y + 0.3 * lm[0].y;
        return lm.map((p) => ({ x: p.x + nx - ax, y: p.y + ny - ay, z: p.z }));
      };
      window.__pos = { x: 0.62, y: 0.68 };
      window.__left = null; // (k) => ({pose, x, y}) while a left hand is in view
      window.__feed = async (pose, where, ms) => {
        const t0 = performance.now();
        for (;;) {
          const k = Math.min(1, (performance.now() - t0) / ms);
          const p = typeof where === 'function' ? where(k) : where ?? window.__pos;
          if (p) window.__pos = p;
          const ts = performance.now();
          const right = fx.makeHandOutput('Right', 'TRACKED', at(pose, window.__pos.x, window.__pos.y), { trackId: 1, timestampMs: ts });
          const l = window.__left?.(k);
          const left = l ? fx.makeHandOutput('Left', 'TRACKED', at(l.pose, l.x, l.y, 'Left'), { trackId: 2, timestampMs: ts }) : undefined;
          __ht.feed(fx.makeFrame(ts, { right, ...(left ? { left } : {}), frameId: frameId++ }));
          if (k >= 1) break;
          await new Promise((res) => setTimeout(res, 33));
        }
      };
      /** aim the open hand's ray at a thing (the solve depends on where the hand is, so repeat) */
      window.__aimAt = async (kind, id) => {
        for (let k = 0; k < 4; k++) {
          const a = __ht.vr.aimFrame(kind, id, 'Right');
          if (!a) return null;
          await __feed('open', a, 200);
        }
        return __ht.vr.getCursors().Right.hover;
      };
    })()`);
  };
  const A = () => ev(`__ht.vr.anatomy.getState()`);
  await send('Page.navigate', { url: devUrl }, S);
  await boot();
  await ev(`__feed('open', null, 400)`);
  const H = () => ev(`(() => { const h = __ht.vr.anatomy.handling(); return { ...h, distance: +h.distance.toFixed(3), scale: +h.scale.toFixed(3), position: h.position.map((v) => +v.toFixed(3)) }; })()`);
  const press = async (id) => {
    const hover = await ev(`__aimAt('menu', '${id}')`);
    await ev(`__feed('pinch', null, 350)`);
    await ev(`__feed('open', null, 350)`);
    return hover?.id === id;
  };
  const enter = async () => {
    await press('anatomy');
    for (let i = 0; i < 100 && !(await A()).active; i++) await sleep(100);
  };
  const drag = async (pose, dx, dy, ms = 800) => {
    const p = await ev(`__pos`);
    await ev(`__feed('${pose}', (k) => ({ x: ${p.x} + ${dx} * k, y: ${p.y} + ${dy} * k }), ${ms})`);
  };
  const open = () => ev(`__feed('open', null, 400)`);
  const C = R.checks;
  await enter();
  C.menu = await ev(`__ht.vr.getMenu().items.map((i) => i.id)`);
  C.hint = await ev(`__ht.vr.anatomy.panel()`);
  await ev(`__feed('open', { x: 0.75, y: 0.85 }, 300)`);
  await sleep(1800);
  await shot('b1-entered.png');
  // details
  C.pointFemur = await ev(`__aimAt('bone', 'femur_l')`);
  await ev(`__feed('pinch', null, 350)`);
  C.card = await ev(`__ht.vr.anatomy.panel()`);
  // the same pinch, dragged: turn
  await drag('pinch', 0.14, 0);
  C.turnedByPinchDrag = await ev(`__ht.vr.anatomy.yaw()`);
  await sleep(1800);
  await shot('b2-card-and-turn.png');
  await open();
  C.resetPressed = await press('anat_reset');
  // one hand: slide sideways, then closer
  C.pointChest = await ev(`__aimAt('bone', 'body_of_sternum')`);
  await ev(`__feed('fist', null, 400)`);
  C.holdOne = (await H()).holds;
  await drag('fist', -0.15, 0);
  C.slid = await H();
  await shot('b3-slide.png');
  await drag('fist', 0.1, 0.28);
  C.closer = await H();
  await shot('b4-closer.png');
  await open();
  C.afterOpen = await H();
  C.menuOpenStill = await ev(`__ht.vr.getMenu().open`);
  C.pinchWhenNear = await ev(`__aimAt('bone', 'humerus_l')`);
  C.resetPressedWhenNear = await press('anat_reset');
  C.afterReset = await H();
  // two hands: bigger
  await ev(`__aimAt('bone', 'body_of_sternum')`);
  await ev(`__feed('fist', null, 400)`);
  const p2 = await ev(`__pos`);
  await ev(`(window.__left = () => ({ pose: 'open', x: ${p2.x} - 0.15, y: ${p2.y} }), __feed('fist', null, 300))`);
  await ev(`(window.__left = () => ({ pose: 'fist', x: ${p2.x} - 0.15, y: ${p2.y} }), __feed('fist', null, 400))`);
  C.twoHands = (await H()).holds;
  await ev(`(window.__left = (k) => ({ pose: 'fist', x: ${p2.x} - 0.15 - 0.1 * k, y: ${p2.y} }), __feed('fist', (k) => ({ x: ${p2.x} + 0.1 * k, y: ${p2.y} }), 900))`);
  C.zoomed = await H();
  await shot('b5-two-hands-bigger.png');
  await ev(`(window.__left = () => ({ pose: 'open', x: ${p2.x} - 0.25, y: ${p2.y} }), __feed('open', null, 400))`);
  await ev(`(window.__left = null, __feed('open', null, 600))`);
  C.afterTwoOpen = await H();
  await press('anat_reset');
  // exploded view
  C.splitPressed = await press('anat_split');
  await ev(`__feed('open', { x: 0.75, y: 0.85 }, 800)`);
  await sleep(1800);
  await shot('b6-split.png');
  C.pointFemurSplit = await ev(`__aimAt('bone', 'femur_l')`);
  await ev(`__feed('fist', null, 700)`);
  C.pieceHeld = { handling: await H(), panel: await ev(`__ht.vr.anatomy.panel()`) };
  await drag('fist', -0.12, -0.12);
  await sleep(1800);
  await shot('b7-piece-in-hand.png');
  await open();
  C.pieceLeft = await H();
  C.pointPiece = await ev(`__aimAt('bone', 'femur_l')`);
  await ev(`__feed('pinch', null, 350)`);
  await drag('pinch', 0.15, 0.05);
  C.pieceTurning = (await H()).turning;
  await shot('b8-piece-turned.png');
  await open();
  C.pointSkull = await ev(`__aimAt('bone', 'frontal_bone')`);
  await ev(`__feed('fist', null, 700)`);
  await drag('fist', 0.06, 0.1);
  await open();
  C.twoPieces = (await H()).pulled;
  await shot('b9-two-pieces.png');
  C.joinPressed = await press('anat_split');
  await ev(`__feed('open', { x: 0.75, y: 0.85 }, 800)`);
  C.joined = await H();
  C.quizPressed = await press('anat_quiz');
  C.quiz = (await A()).quiz;
  C.exitPressed = await press('anat_exit');
  C.afterExit = { active: (await A()).active, menu: await ev(`__ht.vr.getMenu().items.map((i) => i.id)`) };
  // phone portrait
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, S);
  await send('Page.reload', {}, S);
  await sleep(500);
  await boot();
  await ev(`__feed('open', { x: 0.6, y: 0.7 }, 400)`);
  await enter();
  await ev(`__feed('open', { x: 0.6, y: 0.9 }, 400)`);
  C.portraitMenu = await ev(`__ht.vr.getMenu().items.map((i) => ({ id: i.id, x: Math.round(i.screen[0]), y: Math.round(i.screen[1]) }))`);
  C.portraitSplitPressed = await press('anat_split');
  await ev(`__feed('open', { x: 0.6, y: 0.9 }, 800)`);
  await sleep(1800);
  await shot('c1-portrait-split.png');
  C.portraitPoint = await ev(`__aimAt('bone', 'femur_l')`);
  await ev(`__feed('fist', null, 700)`);
  C.portraitPiece = await H();
  await sleep(1800);
  await shot('c2-portrait-piece.png');
  await open();
  await press('anat_split');
  await ev(`__feed('open', null, 800)`);
  await ev(`__aimAt('bone', 'body_of_sternum')`);
  await ev(`__feed('fist', null, 400)`);
  await drag('fist', 0, 0.2);
  await open();
  C.portraitCloser = await H();
  await sleep(1800);
  await shot('c3-portrait-closer.png');
  C.portraitResetPressed = await press('anat_reset');
  C.portraitAfterReset = await H();
  R.offOrigin = [...new Set(requests.map((r) => new URL(r.url).origin))].filter((o) => !o.includes('localhost') && !o.startsWith('data:'));
  R.pageErrors = pageErrors;
} catch (e) {
  R.error = String(e.stack ?? e);
} finally {
  writeFileSync(join(outDir, 'result.json'), JSON.stringify(R, null, 2));
  console.log(JSON.stringify(R, null, 1));
  chrome.kill();
}

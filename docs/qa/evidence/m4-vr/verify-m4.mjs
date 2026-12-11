// PLAN-VR M4 evidence, two parts:
//  A) DEV server, camera off: synthetic TrackingFrames (tests/fixtures/synthetic-hand.js, owner Data) go
//     through __ht.feed -> output.publish -> gesture engine -> controller -> AR scene. 5 command cases,
//     latency p50/p95, screenshots. A still fake camera cannot make gestures; that is why this hook exists.
//  B) Production preview + Chrome fake camera (still JPEG): scene up, hand TRACKED, pageErrors 0,
//     B3 (WEBGL_lose_context) -> renderer rebuilt on a fresh canvas, scene drawn again.
// DESKTOP headless Chrome only. Not a phone, not a real hand, not a real USB camera.
// usage: node verify-m4.mjs <devUrl> <previewUrl> <outDir>
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [devUrl, previewUrl, outDir] = process.argv.slice(2);
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9364;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(join(tmpdir(), 'm4-'));
const mjpeg = join(tmp, 'hands.mjpeg');
copyFileSync(fileURLToPath(new URL('../../../../../verify-frontend/hands.jpg', import.meta.url)), mjpeg);

const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmp, 'profile')}`,
  '--headless=new', '--no-first-run', '--no-default-browser-check', '--ignore-certificate-errors',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost',
  '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
  `--use-file-for-fake-video-capture=${mjpeg}`, '--window-size=1280,800',
  '--autoplay-policy=no-user-gesture-required', // part A has no real click to unlock WebAudio
  'about:blank',
], { stdio: 'ignore' });

const results = { chromePid: chrome.pid };
try {
  let version;
  for (let i = 0; i < 50 && !version; i++) {
    await sleep(200);
    version = await fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.json()).catch(() => null);
  }
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let seq = 0;
  const pending = new Map();
  let pageErrors = [];
  let consoleErrors = [];
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
    } else if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      pageErrors.push(d.exception?.description ?? d.text);
    } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      consoleErrors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
    }
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Runtime.enable', {}, sessionId);
  await send('Page.enable', {}, sessionId);
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const waitFor = async (expr, ms = 30000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await ev(expr).catch(() => false)) return true;
      await sleep(200);
    }
    return false;
  };
  const shot = async (name) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
    writeFileSync(join(outDir, name), Buffer.from(data, 'base64'));
    return name;
  };

  // ───────────── A) DEV + synthetic frames ─────────────
  const devPage = `${devUrl}${devUrl.includes('?') ? '&' : '?'}debug=1`;
  await send('Page.navigate', { url: devPage }, sessionId);
  const A = { url: devPage };
  A.ready = await waitFor(`!!window.__ht && !!window.__ht.vr`, 60000);
  await ev(`(async () => {
    window.__fx = await import('/tests/fixtures/synthetic-hand.js');
    document.getElementById('empty').hidden = true;
    __ht.unlockSound();
    const fx = window.__fx;
    let frameId = 1;
    const W = () => document.getElementById('stage').getBoundingClientRect();
    /** Landmarks of 'pose' shifted so the thumb-index midpoint (the cursor) is at frame point (nx, ny). */
    const handAt = (pose, nx, ny) => {
      const lm = fx.makeHand(pose, { hand: 'Right', cx: 0.5, cy: 0.55 });
      const mx = (lm[4].x + lm[8].x) / 2, my = (lm[4].y + lm[8].y) / 2;
      return lm.map((p) => ({ x: p.x + nx - mx, y: p.y + ny - my, z: p.z }));
    };
    /** Real-time feed at ~30 fps: pose null = hand gone. 'to' moves the hand linearly. */
    window.__feed = async (pose, at, ms, to = null) => {
      const t0 = performance.now();
      for (;;) {
        const k = Math.min(1, (performance.now() - t0) / ms);
        const nx = to ? at[0] + (to[0] - at[0]) * k : at[0];
        const ny = to ? at[1] + (to[1] - at[1]) * k : at[1];
        const ts = performance.now();
        const right = pose ? fx.makeHandOutput('Right', 'TRACKED', handAt(pose, nx, ny), { trackId: 1, timestampMs: ts }) : undefined;
        __ht.feed(fx.makeFrame(ts, { right, frameId: frameId++ }));
        if (k >= 1) break;
        await new Promise((r) => setTimeout(r, 33));
      }
    };
    window.__targetFrame = (id) => {
      const t = __ht.vr.getTargets().find((x) => x.id === id);
      const f = __ht.vr.screenToFrame(t.screen[0], t.screen[1]);
      return [f.x, f.y];
    };
    window.__menuFrame = (id) => {
      const it = __ht.vr.getMenu().items.find((x) => x.id === id);
      const f = __ht.vr.screenToFrame(it.screen[0], it.screen[1]);
      return [f.x, f.y];
    };
    /** A frame point whose cursor hovers nothing (for the menu gesture). */
    window.__emptyFrame = () => {
      const r = W();
      const ts = __ht.vr.getTargets();
      let best = null, bestD = -1;
      for (let gx = 0.12; gx <= 0.88; gx += 0.04) for (let gy = 0.25; gy <= 0.8; gy += 0.05) {
        const d = Math.min(...ts.map((t) => Math.hypot(t.screen[0] - gx * r.width, t.screen[1] - gy * r.height)));
        if (d > bestD) { bestD = d; best = [gx, gy]; }
      }
      const f = __ht.vr.screenToFrame(best[0] * r.width, best[1] * r.height);
      return [f.x, f.y];
    };
    return true;
  })()`);
  const stats = () => ev(`__ht.vr.getStats()`);
  const state = () => ev(`__ht.vr.getState()`);
  const targets = () => ev(`__ht.vr.getTargets()`);
  const note = () => ev(`(() => { const n = document.querySelector('.cmd-note'); return n && !n.hidden ? { text: n.textContent, kind: n.dataset.kind } : null; })()`);
  const cases = [];
  const errorsBefore = () => ev(`__ht.getGestureErrors() + __ht.getPublishErrors()`);

  // mirror check: the same frame point lands on the other half of the screen when the preview is mirrored
  {
    const mirror = {};
    await ev(`__feed('open', [0.3, 0.5], 100)`);
    mirror.unmirroredX = (await ev(`__ht.vr.getCursors().Right.screen`))?.[0];
    await ev(`__ht.vr.setMirrored(true)`);
    await ev(`__feed('open', [0.3, 0.5], 100)`);
    mirror.mirroredX = (await ev(`__ht.vr.getCursors().Right.screen`))?.[0];
    mirror.viewWidth = await ev(`document.getElementById('stage').getBoundingClientRect().width`);
    mirror.ok = mirror.unmirroredX < mirror.viewWidth / 2 && mirror.mirroredX > mirror.viewWidth / 2 && Math.abs(mirror.unmirroredX + mirror.mirroredX - mirror.viewWidth) < 2;
    // the rest runs mirrored, like a USB webcam: every target is found through screenToFrame
    A.mirror = mirror;
  }

  // 1) shoot a target
  {
    const c = { name: '1. หยิกที่เป้า = ยิงโดน' };
    const s0 = await stats();
    const t0 = (await targets()).find((t) => t.id === 't0');
    await ev(`__feed('open', __targetFrame('t0'), 400)`);
    c.hoverBefore = await ev(`__ht.vr.getCursors().Right.hover`);
    await ev(`__feed('pinch', __targetFrame('t0'), 150)`);
    c.note = await note();
    c.screenshot = await shot('a1-shoot.png');
    await ev(`__feed('pinch', __targetFrame('t0'), 250)`);
    await ev(`__feed('open', __targetFrame('t0'), 400)`);
    const s1 = await stats();
    const t1 = (await targets()).find((t) => t.id === 't0');
    c.hitsBefore = t0.hits;
    c.hitsAfter = t1.hits;
    c.respawnedPx = Math.round(Math.hypot(t1.screen[0] - t0.screen[0], t1.screen[1] - t0.screen[1]));
    c.shootDelta = s1.shoot - s0.shoot;
    c.pass = c.hoverBefore?.id === 't0' && c.shootDelta === 1 && c.hitsAfter === c.hitsBefore + 1;
    cases.push(c);
  }

  // 2) grab, drag, release
  {
    const c = { name: '2. กำ = หยิบ ลาก แล้วแบมือ = ปล่อย' };
    const s0 = await stats();
    const before = (await targets()).find((t) => t.id === 't1');
    const from = await ev(`__targetFrame('t1')`);
    const to = [from[0] > 0.5 ? from[0] - 0.22 : from[0] + 0.22, from[1] > 0.5 ? from[1] - 0.12 : from[1] + 0.12];
    await ev(`__feed('open', ${JSON.stringify(from)}, 400)`);
    await ev(`__feed('fist', ${JSON.stringify(from)}, 200)`);
    c.heldAfterFist = (await state()).held.Right;
    await ev(`__feed('fist', ${JSON.stringify(from)}, 250, ${JSON.stringify(to)})`);
    c.screenshot = await shot('a2-drag.png');
    await ev(`__feed('fist', ${JSON.stringify(to)}, 100)`);
    await ev(`__feed('open', ${JSON.stringify(to)}, 300)`);
    const after = (await targets()).find((t) => t.id === 't1');
    const s1 = await stats();
    c.heldAfterRelease = (await state()).held.Right;
    c.movedPx = Math.round(Math.hypot(after.screen[0] - before.screen[0], after.screen[1] - before.screen[1]));
    c.worldBefore = before.world.map((v) => +v.toFixed(3));
    c.worldAfter = after.world.map((v) => +v.toFixed(3));
    c.grabDelta = s1.grab - s0.grab;
    c.releaseDelta = s1.release - s0.release;
    c.pass = c.heldAfterFist === 't1' && c.heldAfterRelease === null && c.movedPx > 80 && c.grabDelta === 1 && c.releaseDelta === 1;
    cases.push(c);
  }

  // 3) fist_hold opens the menu, pinch picks items
  {
    const c = { name: '3. กำค้าง = เปิดเมนู, หยิกเลือกเมนู' };
    const spot = await ev(`__emptyFrame()`);
    await ev(`__feed('open', ${JSON.stringify(spot)}, 400)`);
    c.hoverAtSpot = await ev(`__ht.vr.getCursors().Right.hover`);
    await ev(`__feed('fist', ${JSON.stringify(spot)}, 900)`);
    c.menuAfterHold = (await ev(`__ht.vr.getMenu()`)).open;
    c.noteOpen = await note();
    await ev(`__feed('open', ${JSON.stringify(spot)}, 300)`);
    await ev(`__feed('open', __menuFrame('sound'), 300)`);
    c.hoverOnItem = await ev(`__ht.vr.getCursors().Right.hover`);
    c.screenshot = await shot('a3-menu.png');
    const sound0 = await ev(`__ht.getSound().on`);
    await ev(`__feed('pinch', __menuFrame('sound'), 300)`);
    c.soundToggled = sound0 !== (await ev(`__ht.getSound().on`));
    c.labelsAfterSound = (await ev(`__ht.vr.getMenu()`)).items.map((i) => i.label);
    await ev(`__feed('open', __menuFrame('close'), 400)`);
    await ev(`__feed('pinch', __menuFrame('close'), 300)`);
    c.menuAfterClose = (await ev(`__ht.vr.getMenu()`)).open;
    await ev(`__feed('open', ${JSON.stringify(spot)}, 400)`);
    await ev(`__ht.getSound().on || void 0`);
    // turn sound back on for the rest of the run
    if (!(await ev(`__ht.getSound().on`))) {
      await ev(`__feed('fist', ${JSON.stringify(spot)}, 900)`);
      await ev(`__feed('open', __menuFrame('sound'), 400)`);
      await ev(`__feed('pinch', __menuFrame('sound'), 300)`);
      await ev(`__feed('open', __menuFrame('close'), 400)`);
      await ev(`__feed('pinch', __menuFrame('close'), 300)`);
      await ev(`__feed('open', ${JSON.stringify(spot)}, 400)`);
    }
    c.pass = c.hoverAtSpot === null && c.menuAfterHold === true && c.hoverOnItem?.id === 'sound' && c.soundToggled && c.menuAfterClose === false;
    cases.push(c);
  }

  // 4) fist_hold while holding does not open the menu
  {
    const c = { name: '4. กำค้างขณะถือของ = ไม่เปิดเมนู' };
    const s0 = await stats();
    const at = await ev(`__targetFrame('t2')`);
    await ev(`__feed('open', ${JSON.stringify(at)}, 400)`);
    await ev(`__feed('fist', ${JSON.stringify(at)}, 1500)`);
    c.heldDuringHold = (await state()).held.Right;
    c.activeDuringHold = await ev(`__ht.getActiveGestures().Right`);
    c.menuOpen = (await ev(`__ht.vr.getMenu()`)).open;
    c.screenshot = await shot('a4-hold-while-holding.png');
    await ev(`__feed('open', ${JSON.stringify(at)}, 400)`);
    const s1 = await stats();
    c.ignoredDelta = s1.ignoredHoldWhileHolding - s0.ignoredHoldWhileHolding;
    c.menuToggleDelta = s1.menuToggles - s0.menuToggles;
    c.pass = c.heldDuringHold === 't2' && c.activeDuringHold?.fistHold === true && c.menuOpen === false && c.ignoredDelta === 1 && c.menuToggleDelta === 0;
    cases.push(c);
  }

  // 5) pinch held for 5 s = one command
  {
    const c = { name: '5. หยิกค้าง 5 วิ = คำสั่งเดียว' };
    const s0 = await stats();
    const m0 = await ev(`__ht.getGestureMetrics()`);
    await ev(`__feed('open', __targetFrame('t3'), 400)`);
    await ev(`__feed('pinch', __targetFrame('t3'), 5000)`);
    await ev(`__feed('open', __targetFrame('t3'), 400)`);
    const s1 = await stats();
    const m1 = await ev(`__ht.getGestureMetrics()`);
    c.commandsDelta = s1.commands - s0.commands;
    c.shootDelta = s1.shoot - s0.shoot + (s1.miss - s0.miss);
    c.pinchStartsDelta = m1.starts.pinch - m0.starts.pinch;
    c.pass = c.commandsDelta === 1 && c.pinchStartsDelta === 1;
    cases.push(c);
  }

  // drop by hand loss (extra): grab, then the hand disappears
  {
    const c = { name: 'extra: มือหายขณะถือ = ของหลุด (นับ)' };
    const s0 = await stats();
    const at = await ev(`__targetFrame('t4')`);
    await ev(`__feed('open', ${JSON.stringify(at)}, 400)`);
    await ev(`__feed('fist', ${JSON.stringify(at)}, 250)`);
    c.held = (await state()).held.Right;
    await ev(`__feed(null, ${JSON.stringify(at)}, 100)`);
    const s1 = await stats();
    c.heldAfterLoss = (await state()).held.Right;
    c.dropsDelta = s1.dropsByLoss - s0.dropsByLoss;
    c.pass = c.held === 't4' && c.heldAfterLoss === null && c.dropsDelta === 1;
    cases.push(c);
  }

  A.cases = cases;
  A.stats = await stats();
  A.latenciesMs = (await ev(`__ht.vr.getLatencies()`)).map((v) => +v.toFixed(1));
  A.gestureMetrics = await ev(`__ht.getGestureMetrics()`);
  A.gestureErrors = await ev(`__ht.getGestureErrors()`);
  A.publishErrors = await ev(`__ht.getPublishErrors()`);
  A.sound = await ev(`__ht.getSound()`);
  A.debugRows = await ev(`Object.fromEntries([...document.querySelectorAll('.metrics dt')].slice(-5).map((d) => [d.textContent, d.nextElementSibling.textContent]))`);
  A.pageErrors = pageErrors;
  A.consoleErrors = consoleErrors;
  results.devSynthetic = A;

  // ───────────── B) production preview + fake camera ─────────────
  pageErrors = [];
  consoleErrors = [];
  const READY = `(() => { const b = document.querySelector('.btn.primary'); return !!b && !b.disabled && document.querySelector('.pill')?.textContent === 'พร้อม'; })()`;
  const LIVE = `document.getElementById('video').srcObject?.getVideoTracks()[0]?.readyState === 'live'`;
  const click = (text) => ev(`(() => { const b = [...document.querySelectorAll('#ui button')].find((x) => x.textContent === ${JSON.stringify(text)} && !x.hidden); if (!b) return false; b.click(); return true; })()`);
  const startCamera = async () => {
    await click('เริ่มกล้อง');
    const opened = await Promise.race([
      waitFor(LIVE, 60000).then(() => 'live'),
      waitFor(`!document.querySelector('.error').hidden`, 60000).then(() => 'refused'),
    ]);
    if (opened === 'refused') {
      await sleep(300);
      await click('เริ่มกล้อง');
      await waitFor(LIVE, 60000);
    }
    return opened;
  };
  const TRACKED = `[...document.querySelectorAll('.hand')].some((h) => h.dataset.state === 'TRACKED')`;
  const canvasInfo = () => ev(`(() => { const c = document.getElementById('three'); const gl = c.getContext('webgl2') || c.getContext('webgl'); return { w: c.width, h: c.height, lost: gl ? gl.isContextLost() : null }; })()`);

  const B = {};
  // user mode: no debug numbers anywhere
  await send('Page.navigate', { url: previewUrl }, sessionId);
  B.userReady = await waitFor(READY, 60000);
  B.userMode = await ev(`({ metricRows: document.querySelectorAll('.metrics dt').length, hasHtHandle: 'window.__ht' in window || !!window.__ht, cmdNote: !!document.querySelector('.cmd-note') })`);
  B.userCanvas = await canvasInfo();
  B.userScreenshot = await shot('b0-user-idle.png');

  const dbg = `${previewUrl}${previewUrl.includes('?') ? '&' : '?'}debug=1`;
  await send('Page.navigate', { url: dbg }, sessionId);
  B.url = dbg;
  B.ready = await waitFor(READY, 60000);
  B.firstStart = await startCamera();
  B.tracked = await waitFor(TRACKED, 20000);
  B.calibrationEnded = await waitFor(`['done','timeout'].includes(document.getElementById('calibration').dataset.phase)`, 15000);
  B.calibrationPhase = await ev(`document.getElementById('calibration').dataset.phase`);
  await sleep(800);
  B.canvasBefore = await canvasInfo();
  B.gestureRows = await ev(`Object.fromEntries([...document.querySelectorAll('.metrics dt')].slice(-5).map((d) => [d.textContent, d.nextElementSibling.textContent]))`);
  B.screenshotBefore = await shot('b1-preview-tracked.png');

  // B3: lose the renderer's context; main rebuilds the stage on a fresh canvas and re-attaches the scene
  await ev(`(() => { const c = document.getElementById('three'); window.__oldThree = c; const gl = c.getContext('webgl2') || c.getContext('webgl'); gl.getExtension('WEBGL_lose_context').loseContext(); return true; })()`);
  B.b3CanvasReplaced = await waitFor(`document.getElementById('three') !== window.__oldThree`, 20000);
  B.b3Recovered = await waitFor(`document.querySelector('.pill')?.textContent.startsWith('กำลังติดตาม')`, 60000);
  B.b3TrackedAgain = await waitFor(TRACKED, 20000);
  await sleep(800);
  B.canvasAfter = await canvasInfo();
  B.statusAfter = await ev(`document.querySelector('.pill')?.textContent`);
  B.delegateAfter = await ev(`[...document.querySelectorAll('.metrics dt')].find((d) => d.textContent === 'Delegate')?.nextElementSibling.textContent`);
  B.renderFpsAfter = await ev(`[...document.querySelectorAll('.metrics dt')].find((d) => d.textContent === 'Render FPS')?.nextElementSibling.textContent`);
  B.screenshotAfter = await shot('b2-after-b3.png');
  await click('หยุดกล้อง');
  await sleep(300);
  B.stoppedTrack = await ev(`document.getElementById('video').srcObject?.getVideoTracks()[0]?.readyState ?? null`);
  B.pageErrors = pageErrors;
  B.consoleErrors = consoleErrors;
  results.preview = B;
  ws.close();
} catch (e) {
  results.failure = String(e?.stack ?? e);
} finally {
  chrome.kill(); // only the Chrome this script started
}
const text = JSON.stringify(results, null, 2);
if (outDir) writeFileSync(join(outDir, 'result.json'), text);
console.log(text);

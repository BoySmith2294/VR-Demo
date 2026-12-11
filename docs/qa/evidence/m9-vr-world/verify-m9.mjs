// ขั้น 9 evidence (VR world + virtual hands, every camera follows the rear-camera rule), three parts:
//  A) DEV server, camera off: synthetic TrackingFrames (tests/fixtures/synthetic-hand.js) for BOTH hands go
//     through __ht.feed -> output.publish -> gesture engine -> controller -> VR world. Commands aimed with
//     the 3D ray (__ht.vr.aimFrame). Screenshots of the world + two virtual hands.
//  P) DEV server + Chrome fake camera picked by id (PICKED, like a USB webcam): never mirrored.
//  B) Production preview + fake camera: one press starts it on a PC (auto retry), camera image hidden in
//     user mode while inference runs, virtual hands drawn, no request leaves the origin, pageErrors 0,
//     B3 (WEBGL_lose_context) -> world and hands back.
// DESKTOP headless Chrome only. Not a phone, not a real hand, not a real USB camera.
// usage: node verify-m9.mjs <devUrl> <previewUrl> <outDir>
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [devUrl, previewUrl, outDir] = process.argv.slice(2);
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9371;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(join(tmpdir(), 'm9-'));
const mjpeg = join(tmp, 'hands.mjpeg');
copyFileSync(fileURLToPath(new URL('../../../../../verify-frontend/hands.jpg', import.meta.url)), mjpeg);

const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmp, 'profile')}`,
  '--headless=new', '--no-first-run', '--no-default-browser-check', '--ignore-certificate-errors',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost',
  '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
  `--use-file-for-fake-video-capture=${mjpeg}`, '--window-size=1280,800',
  '--autoplay-policy=no-user-gesture-required',
  'about:blank',
], { stdio: 'ignore' });

const results = { chromePid: chrome.pid, note: 'วัดบนคอม (headless Chrome, desktop GPU) ไม่ใช่มือถือ ไม่ใช่มือจริง ไม่ใช่กล้อง USB จริง' };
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
  let requests = [];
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
    } else if (m.method === 'Network.requestWillBeSent') {
      requests.push(m.params.request.url);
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
  await send('Network.enable', {}, sessionId);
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
  // the <video> must not be seen in user mode, yet keep playing for MediaPipe
  const VIDEO_SEEN = `(() => {
    const v = document.getElementById('video'), pip = document.getElementById('pip');
    const r = v.getBoundingClientRect(), pr = pip.getBoundingClientRect();
    const cs = getComputedStyle(pip), vs = getComputedStyle(v);
    return { videoRect: [Math.round(r.width), Math.round(r.height)], pipRect: [Math.round(pr.width), Math.round(pr.height)],
      pipOpacity: cs.opacity, pipVisibility: cs.visibility, videoDisplay: vs.display, videoTransform: vs.transform,
      mirroredClass: v.classList.contains('mirrored'), paused: v.paused, readyState: v.readyState, pipShown: pip.classList.contains('show') };
  })()`;

  // ───────────── A) DEV + synthetic frames, both hands ─────────────
  await send('Page.navigate', { url: devUrl }, sessionId);
  const A = { url: devUrl };
  A.ready = await waitFor(`!!window.__ht && !!window.__ht.vr && !!window.__ht.vr.aimFrame`, 60000);
  await ev(`(async () => {
    window.__fx = await import('/tests/fixtures/synthetic-hand.js');
    document.getElementById('empty').hidden = true;
    __ht.unlockSound();
    const fx = window.__fx;
    let frameId = 1;
    /** Landmarks of 'pose' shifted so the ray anchor (0.4*lm2 + 0.4*lm5 + 0.2*lm9) is at frame point (nx, ny). */
    window.__handAt = (pose, hand, nx, ny) => {
      const lm = fx.makeHand(pose, { hand, size: 0.16, cx: 0.5, cy: 0.55 });
      const ax = 0.4 * lm[2].x + 0.4 * lm[5].x + 0.2 * lm[9].x, ay = 0.4 * lm[2].y + 0.4 * lm[5].y + 0.2 * lm[9].y;
      return lm.map((p) => ({ x: p.x + nx - ax, y: p.y + ny - ay, z: p.z }));
    };
    /** The other (left) hand stays in view, relaxed, unless set to null. */
    window.__left = { pose: 'open', at: [0.24, 0.62] };
    /** Real-time feed at ~30 fps for the RIGHT hand. pose null = hand gone. 'to' moves the hand; 'at' may be a function (re-aim each frame). */
    window.__feed = async (pose, at, ms, to = null) => {
      const t0 = performance.now();
      for (;;) {
        const k = Math.min(1, (performance.now() - t0) / ms);
        const a = typeof at === 'function' ? at() : at;
        const nx = to ? a[0] + (to[0] - a[0]) * k : a[0];
        const ny = to ? a[1] + (to[1] - a[1]) * k : a[1];
        const ts = performance.now();
        const right = pose ? fx.makeHandOutput('Right', 'TRACKED', __handAt(pose, 'Right', nx, ny), { trackId: 1, timestampMs: ts }) : undefined;
        const left = __left ? fx.makeHandOutput('Left', 'TRACKED', __handAt(__left.pose, 'Left', __left.at[0], __left.at[1]), { trackId: 2, timestampMs: ts }) : undefined;
        __ht.feed(fx.makeFrame(ts, { left, right, frameId: frameId++ }));
        if (k >= 1) break;
        await new Promise((r) => setTimeout(r, 33));
      }
    };
    /** Frame point that makes the right hand's 3D ray go through a target / menu item. */
    window.__aim = (kind, id) => { const f = __ht.vr.aimFrame(kind, id, 'Right'); return [f.x, f.y]; };
    return true;
  })()`);
  const stats = () => ev(`__ht.vr.getStats()`);
  const state = () => ev(`__ht.vr.getState()`);
  const targets = () => ev(`__ht.vr.getTargets()`);
  const cursors = () => ev(`__ht.vr.getCursors()`);
  const note = () => ev(`(() => { const n = document.querySelector('.cmd-note'); return n && !n.hidden ? { text: n.textContent, kind: n.dataset.kind } : null; })()`);
  const cases = [];
  /** A frame point whose ray hits nothing (floor or sky): tried by feeding. */
  const emptySpot = async () => {
    for (const p of [[0.5, 0.92], [0.35, 0.9], [0.65, 0.9], [0.5, 0.12], [0.2, 0.2], [0.8, 0.2]]) {
      await ev(`__feed('open', ${JSON.stringify(p)}, 150)`);
      if ((await cursors()).Right.hover === null) return p;
    }
    return null;
  };

  // world + two virtual hands (rest pose, then the right one pinching near a box: glow + ray + hit dot)
  await ev(`__feed('open', [0.7, 0.6], 500)`);
  A.handsShown = await ev(`document.getElementById('stage').dataset.vhands`);
  A.worldScreenshot = await shot('a0-world-two-hands.png');
  const aimedT0 = async () => ev(`__aim('target', 't0')`);
  await ev(`__feed('open', () => __aim('target', 't0'), 400)`);
  await ev(`__feed('pinch', () => __aim('target', 't0'), 60)`);
  A.pinchCursor = (await cursors()).Right;
  A.pinchScreenshot = await shot('a0b-pinch-glow-ray.png');
  await ev(`__feed('open', () => __aim('target', 't0'), 500)`);
  A.videoInDev = await ev(VIDEO_SEEN);

  // never mirrored: frame x = 0.3 is on the left half (same rule for a picked USB camera)
  {
    await ev(`__feed('open', [0.3, 0.5], 150)`);
    const sx = (await cursors()).Right.screen?.[0];
    const vw = await ev(`document.getElementById('stage').getBoundingClientRect().width`);
    A.noMirror = { frameX: 0.3, screenX: Math.round(sx), viewWidth: vw, ok: sx < vw / 2 };
  }

  // 1) pinch at a box = shoot
  {
    const c = { name: '1. หยิกที่เป้า = ยิงโดน' };
    const s0 = await stats();
    const t0 = (await targets()).find((t) => t.id === 't0');
    const at = await aimedT0();
    await ev(`__feed('open', ${JSON.stringify(at)}, 400)`);
    c.hoverBefore = (await cursors()).Right.hover;
    await ev(`__feed('pinch', ${JSON.stringify(at)}, 150)`);
    c.note = await note();
    c.screenshot = await shot('a1-shoot.png');
    await ev(`__feed('pinch', ${JSON.stringify(at)}, 250)`);
    await ev(`__feed('open', ${JSON.stringify(at)}, 500)`);
    const s1 = await stats();
    const t1 = (await targets()).find((t) => t.id === 't0');
    c.hitsBefore = t0.hits;
    c.hitsAfter = t1.hits;
    c.respawnedM = +Math.hypot(...t1.world.map((v, i) => v - t0.world[i])).toFixed(2);
    c.shootDelta = s1.shoot - s0.shoot;
    c.pass = c.hoverBefore?.id === 't0' && c.shootDelta === 1 && c.hitsAfter === c.hitsBefore + 1;
    cases.push(c);
  }

  // 2) fist = grab, the box floats with the hand, open = release
  {
    const c = { name: '2. กำ = หยิบลอยตามมือ, แบมือ = ปล่อย' };
    const s0 = await stats();
    const before = (await targets()).find((t) => t.id === 't1');
    const from = await ev(`__aim('target', 't1')`);
    const to = [from[0] > 0.5 ? from[0] - 0.22 : from[0] + 0.22, from[1] > 0.5 ? from[1] - 0.12 : from[1] + 0.12];
    await ev(`__feed('open', ${JSON.stringify(from)}, 400)`);
    c.hoverBefore = (await cursors()).Right.hover;
    await ev(`__feed('fist', ${JSON.stringify(from)}, 200)`);
    c.heldAfterFist = (await state()).held.Right;
    await ev(`__feed('fist', ${JSON.stringify(from)}, 300, ${JSON.stringify(to)})`);
    const mid = (await targets()).find((t) => t.id === 't1');
    c.screenshot = await shot('a2-grab-float.png');
    await ev(`__feed('fist', ${JSON.stringify(to)}, 100)`);
    await ev(`__feed('open', ${JSON.stringify(to)}, 300)`);
    const after = (await targets()).find((t) => t.id === 't1');
    const s1 = await stats();
    c.heldAfterRelease = (await state()).held.Right;
    c.movedWhileHeldM = +Math.hypot(...mid.world.map((v, i) => v - before.world[i])).toFixed(2);
    c.movedScreenPx = Math.round(Math.hypot(after.screen[0] - before.screen[0], after.screen[1] - before.screen[1]));
    c.worldBefore = before.world.map((v) => +v.toFixed(2));
    c.worldWhileHeld = mid.world.map((v) => +v.toFixed(2));
    c.worldAfter = after.world.map((v) => +v.toFixed(2));
    c.grabDelta = s1.grab - s0.grab;
    c.releaseDelta = s1.release - s0.release;
    c.pass = c.heldAfterFist === 't1' && c.heldAfterRelease === null && c.movedWhileHeldM > 0.2 && c.grabDelta === 1 && c.releaseDelta === 1;
    cases.push(c);
  }

  // 3) fist held = menu (3D panels), pinch picks an item
  {
    const c = { name: '3. กำค้าง = เปิดเมนู, หยิกเลือกเมนู' };
    const spot = await emptySpot();
    c.spot = spot;
    c.hoverAtSpot = (await cursors()).Right.hover;
    await ev(`__feed('fist', ${JSON.stringify(spot)}, 900)`);
    c.menuAfterHold = (await ev(`__ht.vr.getMenu()`)).open;
    c.noteOpen = await note();
    await ev(`__feed('open', ${JSON.stringify(spot)}, 300)`);
    await ev(`__feed('open', () => __aim('menu', 'sound'), 400)`);
    c.hoverOnItem = (await cursors()).Right.hover;
    c.screenshot = await shot('a3-menu.png');
    const sound0 = await ev(`__ht.getSound().on`);
    await ev(`__feed('pinch', () => __aim('menu', 'sound'), 300)`);
    c.soundToggled = sound0 !== (await ev(`__ht.getSound().on`));
    await ev(`__feed('open', () => __aim('menu', 'sound'), 300)`);
    if (c.soundToggled) {
      await ev(`__feed('pinch', () => __aim('menu', 'sound'), 300)`); // back on for the rest of the run
      await ev(`__feed('open', () => __aim('menu', 'sound'), 300)`);
    }
    await ev(`__feed('open', () => __aim('menu', 'close'), 400)`);
    await ev(`__feed('pinch', () => __aim('menu', 'close'), 300)`);
    c.menuAfterClose = (await ev(`__ht.vr.getMenu()`)).open;
    await ev(`__feed('open', ${JSON.stringify(spot)}, 400)`);
    c.pass = c.hoverAtSpot === null && c.menuAfterHold === true && c.hoverOnItem?.kind === 'menu' && c.hoverOnItem?.id === 'sound' && c.soundToggled && c.menuAfterClose === false;
    cases.push(c);
  }

  // 4) fist held while holding: no menu
  {
    const c = { name: '4. กำค้างขณะถือของ = ไม่เปิดเมนู' };
    const s0 = await stats();
    const at = await ev(`__aim('target', 't2')`);
    await ev(`__feed('open', ${JSON.stringify(at)}, 400)`);
    await ev(`__feed('fist', ${JSON.stringify(at)}, 1500)`);
    c.heldDuringHold = (await state()).held.Right;
    c.activeDuringHold = await ev(`__ht.getActiveGestures().Right`);
    c.menuOpen = (await ev(`__ht.vr.getMenu()`)).open;
    c.tint = (await cursors()).Right.tint;
    c.screenshot = await shot('a4-hold-while-holding.png');
    await ev(`__feed('open', ${JSON.stringify(at)}, 400)`);
    const s1 = await stats();
    c.ignoredDelta = s1.ignoredHoldWhileHolding - s0.ignoredHoldWhileHolding;
    c.menuToggleDelta = s1.menuToggles - s0.menuToggles;
    c.pass = c.heldDuringHold === 't2' && c.activeDuringHold?.fistHold === true && c.menuOpen === false && c.ignoredDelta === 1 && c.menuToggleDelta === 0;
    cases.push(c);
  }

  // 5) pinch held 5 s = one command
  {
    const c = { name: '5. หยิกค้าง 5 วิ = คำสั่งเดียว' };
    const s0 = await stats();
    const m0 = await ev(`__ht.getGestureMetrics()`);
    const at = await ev(`__aim('target', 't3')`);
    await ev(`__feed('open', ${JSON.stringify(at)}, 400)`);
    await ev(`__feed('pinch', ${JSON.stringify(at)}, 5000)`);
    await ev(`__feed('open', ${JSON.stringify(at)}, 400)`);
    const s1 = await stats();
    const m1 = await ev(`__ht.getGestureMetrics()`);
    c.commandsDelta = s1.commands - s0.commands;
    c.pinchStartsDelta = m1.starts.pinch - m0.starts.pinch;
    c.pass = c.commandsDelta === 1 && c.pinchStartsDelta === 1;
    cases.push(c);
  }

  // extra: hand lost while holding = dropped, and the virtual hand fades out (does not freeze in the air)
  {
    const c = { name: 'extra: มือหายขณะถือ = ของหลุด + มือเสมือนจางหาย' };
    const s0 = await stats();
    const at = await ev(`__aim('target', 't4')`);
    await ev(`__feed('open', ${JSON.stringify(at)}, 400)`);
    await ev(`__feed('fist', ${JSON.stringify(at)}, 250)`);
    c.held = (await state()).held.Right;
    await ev(`__feed(null, ${JSON.stringify(at)}, 100)`);
    c.opacitySoonAfter = (await cursors()).Right.opacity;
    await ev(`__feed(null, ${JSON.stringify(at)}, 600)`);
    c.opacityLater = (await cursors()).Right.opacity;
    c.vhands = await ev(`document.getElementById('stage').dataset.vhands`);
    const s1 = await stats();
    c.heldAfterLoss = (await state()).held.Right;
    c.dropsDelta = s1.dropsByLoss - s0.dropsByLoss;
    c.pass = c.held === 't4' && c.heldAfterLoss === null && c.dropsDelta === 1 && c.opacitySoonAfter < 1 && c.opacityLater === 0 && c.vhands === 'Left';
    cases.push(c);
  }

  A.cases = cases;
  A.stats = await stats();
  A.latenciesMs = (await ev(`__ht.vr.getLatencies()`)).map((v) => +v.toFixed(1));
  A.gestureErrors = await ev(`__ht.getGestureErrors()`);
  A.publishErrors = await ev(`__ht.getPublishErrors()`);
  A.pageErrors = pageErrors;
  A.consoleErrors = consoleErrors;
  results.devSynthetic = A;

  // ───────────── P) DEV + fake camera picked by id (PICKED, like a USB webcam) ─────────────
  pageErrors = [];
  consoleErrors = [];
  const LIVE = `document.getElementById('video').srcObject?.getVideoTracks()[0]?.readyState === 'live'`;
  const P = {};
  await send('Page.navigate', { url: `${devUrl}${devUrl.includes('?') ? '&' : '?'}debug=1` }, sessionId);
  await waitFor(`!!window.__ht && !!window.__ht.delegate`, 60000);
  P.deviceId = await ev(`(async () => { const s = await navigator.mediaDevices.getUserMedia({ video: true }); s.getTracks().forEach((t) => t.stop()); const d = (await navigator.mediaDevices.enumerateDevices()).find((x) => x.kind === 'videoinput'); return d?.deviceId ?? null; })()`);
  await ev(`__ht.selectCamera(${JSON.stringify(P.deviceId)})`);
  await ev(`__ht.start()`);
  P.live = await waitFor(LIVE, 30000);
  P.selected = (await ev(`__ht.getSelectedCamera()`)) === P.deviceId;
  P.visibleHands = await waitFor(`!!document.getElementById('stage').dataset.vhands`, 20000);
  await sleep(1000);
  P.video = await ev(VIDEO_SEEN);
  // each drawn hand: its landmarks' x side in the frame = its side on screen (no flip)
  P.sides = await ev(`(() => {
    const f = __ht.getLatest(), c = __ht.vr.getCursors(), w = document.getElementById('stage').getBoundingClientRect().width;
    return ['Left', 'Right'].filter((s) => c[s].screen).map((s) => {
      const lm = (s === 'Left' ? f.left : f.right).landmarks;
      const ax = 0.4 * lm[2].x + 0.4 * lm[5].x + 0.2 * lm[9].x;
      return { slot: s, frameX: +ax.toFixed(3), screenX: Math.round(c[s].screen[0]), viewWidth: w, sameSide: (ax < 0.5) === (c[s].screen[0] < w / 2) };
    });
  })()`);
  P.screenshot = await shot('p1-picked-camera-debug.png');
  await ev(`__ht.stop()`);
  P.pass = P.live && P.selected && P.video.videoTransform === 'none' && !P.video.mirroredClass && P.sides.length > 0 && P.sides.every((s) => s.sameSide);
  P.pageErrors = pageErrors;
  results.pickedCamera = P;

  // ───────────── B) production preview + fake camera ─────────────
  pageErrors = [];
  consoleErrors = [];
  requests = [];
  const READY = `(() => { const b = document.querySelector('.btn.primary'); return !!b && !b.disabled && document.querySelector('.pill')?.textContent === 'พร้อม'; })()`;
  const click = (text) => ev(`(() => { const b = [...document.querySelectorAll('#ui button')].find((x) => x.textContent === ${JSON.stringify(text)} && !x.hidden); if (!b) return false; b.click(); return true; })()`);
  const VHANDS = `!!document.getElementById('stage').dataset.vhands`;
  const canvasInfo = () => ev(`(() => { const c = document.getElementById('three'); const gl = c.getContext('webgl2') || c.getContext('webgl'); return { w: c.width, h: c.height, lost: gl ? gl.isContextLost() : null }; })()`);
  const origin = new URL(previewUrl).origin;

  const B = {};
  // user mode, one press of Start on a PC: auto mode gets a non-rear camera and uses it without a second press
  await send('Page.navigate', { url: previewUrl }, sessionId);
  B.userReady = await waitFor(READY, 60000);
  B.userMode = await ev(`({ metricRows: document.querySelectorAll('.metrics dt').length, hasHtHandle: !!window.__ht })`);
  await click('เริ่มกล้อง');
  B.onePressLive = await waitFor(LIVE, 30000);
  B.errorShown = await ev(`!document.querySelector('.error').hidden ? document.querySelector('.error').textContent : null`);
  B.userHandsDrawn = await waitFor(VHANDS, 20000);
  await waitFor(`['done','timeout'].includes(document.getElementById('calibration').dataset.phase)`, 15000);
  await sleep(800);
  B.userVhands = await ev(`document.getElementById('stage').dataset.vhands`);
  B.userVideo = await ev(VIDEO_SEEN);
  B.userScreenshot = await shot('b0-user-vr-world-camera.png');
  B.userVideoHidden = B.userVideo.videoRect[0] <= 1 && B.userVideo.videoRect[1] <= 1 && B.userVideo.pipOpacity === '0' && !B.userVideo.paused;
  await click('หยุดกล้อง');
  await sleep(300);

  const dbg = `${previewUrl}${previewUrl.includes('?') ? '&' : '?'}debug=1`;
  await send('Page.navigate', { url: dbg }, sessionId);
  B.url = dbg;
  B.ready = await waitFor(READY, 60000);
  await click('เริ่มกล้อง');
  B.debugLive = await waitFor(LIVE, 30000);
  B.tracked = await waitFor(`[...document.querySelectorAll('.hand')].some((h) => h.dataset.state === 'TRACKED')`, 20000);
  B.handsDrawn = await waitFor(VHANDS, 20000);
  await waitFor(`['done','timeout'].includes(document.getElementById('calibration').dataset.phase)`, 15000);
  await sleep(800);
  B.debugVideo = await ev(VIDEO_SEEN);
  B.canvasBefore = await canvasInfo();
  B.vhandsBefore = await ev(`document.getElementById('stage').dataset.vhands`);
  B.screenshotBefore = await shot('b1-preview-debug-pip.png');

  // B3: lose the renderer's context; main rebuilds the stage on a fresh canvas, world + hands drawn again
  await ev(`(() => { const c = document.getElementById('three'); window.__oldThree = c; const gl = c.getContext('webgl2') || c.getContext('webgl'); gl.getExtension('WEBGL_lose_context').loseContext(); return true; })()`);
  B.b3CanvasReplaced = await waitFor(`document.getElementById('three') !== window.__oldThree`, 20000);
  B.b3Recovered = await waitFor(`document.querySelector('.pill')?.textContent.startsWith('กำลังติดตาม')`, 60000);
  B.b3HandsAgain = await waitFor(VHANDS, 20000);
  await sleep(1000);
  B.canvasAfter = await canvasInfo();
  B.vhandsAfter = await ev(`document.getElementById('stage').dataset.vhands`);
  B.statusAfter = await ev(`document.querySelector('.pill')?.textContent`);
  B.renderFpsAfter = await ev(`[...document.querySelectorAll('.metrics dt')].find((d) => d.textContent === 'Render FPS')?.nextElementSibling.textContent`);
  B.screenshotAfter = await shot('b2-after-b3.png');
  await click('หยุดกล้อง');
  await sleep(300);
  B.stoppedTrack = await ev(`document.getElementById('video').srcObject?.getVideoTracks()[0]?.readyState ?? null`);
  B.requestCount = requests.length;
  B.offOrigin = [...new Set(requests.filter((u) => !u.startsWith('data:') && !u.startsWith('blob:') && new URL(u).origin !== origin))];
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

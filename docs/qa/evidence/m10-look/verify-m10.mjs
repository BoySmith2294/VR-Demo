// ขั้น 10 evidence: world-locked scene + look around (3DoF, turn only, no walking).
//  A) DEV, desktop 1280x800: boxes keep their WORLD position while the view turns by __ht.vr.turn, the
//     on-screen buttons (real mouse clicks), arrow keys + Home (real key events) and a mouse drag on the world.
//     After a turn the hand commands still work (synthetic hand: shoot a box that is now off-centre).
//  M) DEV, emulated Android phone (UA + touch + 412x915) with CDP DeviceOrientation override: turning the
//     "phone" turns the view; recenter.
//  B) Production preview (CSP headers): look buttons work, no request leaves the origin, pageErrors 0.
// Headless desktop Chrome only. Not a real phone gyro, not iOS, not a real hand.
// usage: node verify-m10.mjs <devUrl> <previewUrl> <outDir>
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [devUrl, previewUrl, outDir] = process.argv.slice(2);
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9373;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(join(tmpdir(), 'm10-'));
const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmp, 'profile')}`,
  '--headless=new', '--no-first-run', '--no-default-browser-check', '--ignore-certificate-errors',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost',
  '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--window-size=1280,800',
  'about:blank',
], { stdio: 'ignore' });

const R = { chromePid: chrome.pid, note: 'headless Chrome บนคอม: ไม่ใช่ไจโรมือถือจริง ไม่ใช่ iOS ไม่ใช่มือจริง' };
const close = (a, b, eps = 1e-3) => a.every((v, i) => Math.abs(v - b[i]) < eps);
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
    } else if (m.method === 'Network.requestWillBeSent') requests.push(m.params.request.url);
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
  const openTab = async () => {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    for (const d of ['Runtime', 'Page', 'Network']) await send(`${d}.enable`, {}, sessionId);
    return { targetId, sessionId };
  };
  let S;
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, S);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const waitFor = async (expr, ms = 60000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await ev(expr).catch(() => false)) return true;
      await sleep(200);
    }
    return false;
  };
  const shot = async (name) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' }, S);
    writeFileSync(join(outDir, name), Buffer.from(data, 'base64'));
    return name;
  };
  const look = () => ev(`__ht.vr.getLook()`);
  const tg = () => ev(`__ht.vr.getTargets().map(t => ({ id: t.id, world: t.world, screen: t.screen }))`);
  const mouse = async (type, x, y, buttons = 0) => send('Input.dispatchMouseEvent',
    { type, x, y, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', buttons, clickCount: 1 }, S);
  const click = async (sel) => {
    const [x, y] = await ev(`(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    await mouse('mouseMoved', x, y);
    await mouse('mousePressed', x, y, 1);
    await mouse('mouseReleased', x, y);
    await sleep(100);
  };
  const key = async (k, code) => {
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: code === 'Home' ? 36 : { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 }[code] }, S);
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code }, S);
    await sleep(80);
  };
  const deg = (r) => +(r * 180 / Math.PI).toFixed(1);

  // ───────────── A) desktop ─────────────
  ({ sessionId: S } = await openTab());
  await send('Page.navigate', { url: devUrl }, S);
  const A = { url: devUrl, cases: [] };
  A.ready = await waitFor(`!!window.__ht && !!window.__ht.vr && !!window.__ht.vr.getLook`);
  await ev(`document.getElementById('empty').hidden = true`);
  A.lookUi = await ev(`(() => { const b = [...document.querySelectorAll('.look button')]; return b.map(x => ({ id: x.id, label: x.getAttribute('aria-label'), w: Math.round(x.getBoundingClientRect().width) })); })()`);
  A.modeOnPc = (await look()).mode;
  const t0 = await tg();
  await shot('a0-front.png');

  {
    const c = { name: 'หัน 25° ด้วยโค้ด: กล่องอยู่ที่เดิมในโลก แต่เลื่อนไปทางขวาบนจอ' };
    await ev(`__ht.vr.turn(${25 * Math.PI / 180})`);
    await sleep(100);
    const t1 = await tg();
    c.look = await look();
    c.worldUnchanged = t1.every((t, i) => close(t.world, t0[i].world));
    c.screenDxPx = t1.map((t, i) => Math.round(t.screen[0] - t0[i].screen[0]));
    c.screenshot = await shot('a1-turned-left-25.png');
    c.pass = c.worldUnchanged && c.screenDxPx.every((d) => d > 50);
    A.cases.push(c);
  }
  {
    const c = { name: 'หัน 180°: กล่องอยู่ข้างหลัง ไม่อยู่บนจอ, หันกลับ = ตำแหน่งเดิมทุกพิกเซล' };
    await ev(`__ht.vr.recenter(); __ht.vr.turn(Math.PI)`);
    await sleep(100);
    c.screenshot = await shot('a2-behind-180.png');
    const back = await tg();
    c.worldUnchanged = back.every((t, i) => close(t.world, t0[i].world));
    c.onScreenBehind = await ev(`__ht.vr.getTargets().filter(t => t.inFront && t.screen[0] >= 0 && t.screen[0] <= innerWidth && t.screen[1] >= 0 && t.screen[1] <= innerHeight).length`);
    await ev(`__ht.vr.recenter()`);
    await sleep(100);
    const t2 = await tg();
    c.backToSamePx = t2.every((t, i) => close(t.screen, t0[i].screen, 0.5));
    c.pass = c.worldUnchanged && c.backToSamePx && c.onScreenBehind === 0;
    A.cases.push(c);
  }
  {
    const c = { name: 'ปุ่มบนจอ (คลิกเมาส์จริง): ⟲ = ซ้าย 30°, ⟳ = ขวา 30°, ◎ = กลับหน้า' };
    await click('#look-left');
    c.afterLeft = deg((await look()).yaw);
    await click('#look-right');
    await click('#look-right');
    c.afterRightx2 = deg((await look()).yaw);
    c.screenshot = await shot('a3-button-right-30.png');
    await click('#look-center');
    c.afterCenter = deg((await look()).yaw);
    c.pass = c.afterLeft === 30 && c.afterRightx2 === -30 && c.afterCenter === 0;
    A.cases.push(c);
  }
  {
    const c = { name: 'คีย์บอร์ด: ← → ↑ ↓ และ Home' };
    await ev(`document.activeElement && document.activeElement.blur()`);
    const p0 = (await look()).pitch;
    await key('ArrowLeft', 'ArrowLeft');
    c.afterLeft = deg((await look()).yaw);
    await key('ArrowUp', 'ArrowUp');
    c.pitchUpDeg = deg((await look()).pitch - p0);
    await key('Home', 'Home');
    const l = await look();
    c.afterHome = [deg(l.yaw), deg(l.pitch - p0)];
    c.pass = c.afterLeft === 15 && c.pitchUpDeg === 8 && c.afterHome[0] === 0 && c.afterHome[1] === 0;
    A.cases.push(c);
  }
  {
    const c = { name: 'ลากเมาส์บนฉาก 200px ไปทางขวา = หันซ้าย ~57°' };
    const y = 300;
    await mouse('mouseMoved', 400, y);
    await mouse('mousePressed', 400, y, 1);
    for (let x = 420; x <= 600; x += 20) await mouse('mouseMoved', x, y, 1);
    await mouse('mouseReleased', 600, y);
    await sleep(100);
    c.yawDeg = deg((await look()).yaw);
    c.screenshot = await shot('a4-dragged.png');
    const t3 = await tg();
    c.worldUnchanged = t3.every((t, i) => close(t.world, t0[i].world));
    c.pass = Math.abs(c.yawDeg - 57.3) < 1 && c.worldUnchanged;
    A.cases.push(c);
  }
  {
    const c = { name: 'หลังหัน 20° มือยังยิงกล่องได้ (มือสังเคราะห์ เล็งด้วย ray)' };
    await ev(`__ht.vr.recenter(); __ht.vr.turn(${20 * Math.PI / 180})`);
    await ev(`(async () => {
      const fx = await import('/tests/fixtures/synthetic-hand.js');
      let frameId = 1;
      const handAt = (pose, nx, ny) => {
        const lm = fx.makeHand(pose, { hand: 'Right', size: 0.16, cx: 0.5, cy: 0.55 });
        const ax = 0.4 * lm[2].x + 0.4 * lm[5].x + 0.2 * lm[9].x, ay = 0.4 * lm[2].y + 0.4 * lm[5].y + 0.2 * lm[9].y;
        return lm.map((p) => ({ x: p.x + nx - ax, y: p.y + ny - ay, z: p.z }));
      };
      window.__feed = async (pose, at, ms) => {
        const t0 = performance.now();
        for (;;) {
          const a = typeof at === 'function' ? at() : at, ts = performance.now();
          const right = fx.makeHandOutput('Right', 'TRACKED', handAt(pose, a[0], a[1]), { trackId: 1, timestampMs: ts });
          __ht.feed(fx.makeFrame(ts, { right, frameId: frameId++ }));
          if (performance.now() - t0 >= ms) break;
          await new Promise((r) => setTimeout(r, 33));
        }
      };
      window.__aim = (id) => { const f = __ht.vr.aimFrame('target', id, 'Right'); return [f.x, f.y]; };
    })()`);
    const id = await ev(`(__ht.vr.getTargets().find(t => t.screen[0] > 80 && t.screen[0] < innerWidth - 80 && t.screen[1] > 80 && t.screen[1] < innerHeight - 80) || {}).id`);
    c.target = id;
    const s0 = await ev(`__ht.vr.getStats()`);
    await ev(`__feed('open', () => __aim('${id}'), 500)`);
    c.hover = await ev(`__ht.vr.getCursors().Right.hover`);
    await ev(`__feed('pinch', () => __aim('${id}'), 300)`);
    c.screenshot = await shot('a5-shoot-after-turn.png');
    await ev(`__feed('open', () => __aim('${id}'), 500)`);
    const s1 = await ev(`__ht.vr.getStats()`);
    c.shootDelta = s1.shoot - s0.shoot;
    c.pass = c.hover?.id === id && c.shootDelta === 1;
    A.cases.push(c);
  }
  A.pageErrors = pageErrors;
  R.A = A;

  // ───────────── M) emulated Android phone + orientation override ─────────────
  pageErrors = [];
  ({ sessionId: S } = await openTab());
  await send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36' }, S);
  await send('Emulation.setDeviceMetricsOverride', { width: 412, height: 915, deviceScaleFactor: 2, mobile: true }, S);
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, S);
  const orient = async (alpha, beta, gamma) => {
    await send('DeviceOrientation.setDeviceOrientationOverride', { alpha, beta, gamma }, S);
    await sleep(400);
  };
  await send('Browser.grantPermissions', { permissions: ['sensors'], origin: new URL(devUrl).origin });
  await orient(0, 90, 0); // upright, facing the world's front
  await send('Page.navigate', { url: devUrl }, S);
  const M = { cases: [] };
  M.ready = await waitFor(`!!window.__ht && !!window.__ht.vr && !!window.__ht.vr.getLook`);
  await ev(`document.getElementById('empty').hidden = true`);
  await ev(`window.__doe = { n: 0, last: null }; addEventListener('deviceorientation', (e) => { __doe.n++; __doe.last = [e.alpha, e.beta, e.gamma]; })`);
  await orient(0, 90, 0);
  M.diag = await ev(`({ ua: navigator.userAgent, uaDataMobile: navigator.userAgentData?.mobile ?? null, hasDOE: 'DeviceOrientationEvent' in window, events: __doe })`);
  M.modeBeforeTap = (await look()).mode;
  M.hasRequestPermission = await ev(`typeof DeviceOrientationEvent.requestPermission === 'function'`);
  // first tap on the world (a real touch): asks for the sensor (Chrome/iOS need a user gesture)
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 400 }] }, S);
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }, S);
  await sleep(300);
  await orient(0, 90.5, 0); // a new value so a fresh reading is sent
  await orient(0, 90, 0);
  M.start = await look();
  const m0 = await tg();
  M.screenshotFront = await shot('m0-phone-front.png');
  {
    const c = { name: 'หันมือถือไปทางซ้าย 40° (alpha +40) = มุมมองหันซ้าย 40°, กล่องอยู่ที่เดิม' };
    await orient(40, 90, 0);
    const l = await look();
    c.look = { yaw: deg(l.yaw), pitch: deg(l.pitch), mode: l.mode };
    const m1 = await tg();
    c.worldUnchanged = m1.every((t, i) => close(t.world, m0[i].world));
    c.screenshot = await shot('m1-phone-turned-left-40.png');
    c.pass = l.mode === 'sensor' && Math.abs(c.look.yaw - 40) < 0.5 && c.worldUnchanged;
    M.cases.push(c);
  }
  {
    const c = { name: 'เงยมือถือขึ้น 20° (beta 110) = มองขึ้น 20°' };
    await orient(40, 110, 0);
    c.pitch = deg((await look()).pitch);
    c.pass = Math.abs(c.pitch - 20) < 0.5;
    M.cases.push(c);
  }
  {
    const c = { name: 'กด ◎ ตอนหันอยู่ = ทิศที่มือถือชี้ตอนนี้กลายเป็นด้านหน้า' };
    await click('#look-center');
    c.yaw = deg((await look()).yaw);
    await orient(10, 90, 0);
    c.yawAfterTurnRight30 = deg((await look()).yaw);
    c.pass = c.yaw === 0 && Math.abs(c.yawAfterTurnRight30 + 30) < 0.5;
    M.cases.push(c);
  }
  M.lookButtonsOnPhone = await ev(`[...document.querySelectorAll('.look button')].map(b => { const r = b.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; })`);
  M.pageErrors = pageErrors;
  R.M = M;

  // ───────────── B) production preview ─────────────
  pageErrors = [];
  requests = [];
  ({ sessionId: S } = await openTab());
  await send('Page.navigate', { url: previewUrl }, S);
  const B = { url: previewUrl };
  await waitFor(`!!document.getElementById('look-left') && document.readyState === 'complete'`);
  await sleep(1500);
  B.emptyHint = await ev(`document.querySelector('.empty')?.textContent.includes('มองรอบตัว')`);
  B.screenshotStart = await shot('b0-preview-start.png');
  // read the world-locked effect without __ht: the canvas pixels change after a button press
  // (WebGL canvas has no preserveDrawingBuffer, so compare real screenshots of the world area)
  const px = async () => (await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 80, width: 1000, height: 500, scale: 0.25 } }, S)).data;
  const before = await px();
  await click('#look-left');
  await sleep(200);
  const after = await px();
  B.viewChangedAfterButton = before !== after;
  B.screenshotTurned = await shot('b1-preview-turned.png');
  const origin = new URL(previewUrl).origin;
  B.requests = requests.length;
  B.offOrigin = requests.filter((u) => !u.startsWith(origin) && !u.startsWith('data:') && !u.startsWith('blob:'));
  B.pageErrors = pageErrors;
  B.pass = B.viewChangedAfterButton && B.offOrigin.length === 0 && pageErrors.length === 0;
  R.B = B;
  R.allPass = A.cases.every((c) => c.pass) && M.cases.every((c) => c.pass) && B.pass && A.pageErrors.length === 0 && M.pageErrors.length === 0;
} catch (e) {
  R.error = String(e.stack ?? e);
} finally {
  writeFileSync(join(outDir, 'result.json'), JSON.stringify(R, null, 2));
  console.log(JSON.stringify(R, null, 2));
  chrome.kill();
}

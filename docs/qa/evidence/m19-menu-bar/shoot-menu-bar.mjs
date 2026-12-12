// ขั้น 19 evidence: the menu bar pressed and moved by hand. DEV server, camera off, synthetic hands through
// __ht.feed and the real gesture engine (fist held = open the menu, pinch = press, pinch the handle and move =
// carry, open hand = put down). Headless Chrome, desktop 1280x800 then a phone portrait size. Not a real hand.
// usage: node shoot-menu-bar.mjs <devUrl> <outDir>
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [devUrl, outDir] = process.argv.slice(2);
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9383;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(join(tmpdir(), 'm19-'));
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
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id) {
      const p = P.get(m.id);
      P.delete(m.id);
      m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
    } else if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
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
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, S);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const shot = async (name, clip) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) }, S);
    writeFileSync(join(outDir, name), Buffer.from(data, 'base64'));
    R.shots.push(name);
  };
  const boot = async () => {
    for (let i = 0; i < 300; i++) {
      if (await ev(`!!(window.__ht && __ht.vr && __ht.vr.aimFrame)`).catch(() => false)) break;
      await sleep(200);
    }
    await ev(`(async () => {
      const fx = await import('/tests/fixtures/synthetic-hand.js');
      document.getElementById('empty').hidden = true;
      let frameId = 1;
      // ray anchor = 0.7 index knuckle + 0.3 wrist (RAY_ANCHOR in vr-scene.js)
      const at = (pose, nx, ny) => {
        const lm = fx.makeHand(pose, { hand: 'Right', size: 0.16, cx: 0.5, cy: 0.55 });
        const ax = 0.7 * lm[5].x + 0.3 * lm[0].x, ay = 0.7 * lm[5].y + 0.3 * lm[0].y;
        return lm.map((p) => ({ x: p.x + nx - ax, y: p.y + ny - ay, z: p.z }));
      };
      window.__pos = { x: 0.62, y: 0.68 };
      /** pose for ms; where: frame point, or a function of progress 0..1 */
      window.__feed = async (pose, where, ms) => {
        const t0 = performance.now();
        for (;;) {
          const k = Math.min(1, (performance.now() - t0) / ms);
          const p = typeof where === 'function' ? where(k) : where ?? window.__pos;
          if (p) window.__pos = p;
          const ts = performance.now();
          const right = fx.makeHandOutput('Right', 'TRACKED', at(pose, window.__pos.x, window.__pos.y), { trackId: 1, timestampMs: ts });
          __ht.feed(fx.makeFrame(ts, { right, frameId: frameId++ }));
          if (k >= 1) break;
          await new Promise((res) => setTimeout(res, 33));
        }
      };
      window.__aim = (id) => __ht.vr.aimFrame('menu', id, 'Right');
    })()`);
  };
  const menu = () => ev(`__ht.vr.getMenu()`);
  const around = async (name, m, padX = 60, padTop = 120, padBottom = 90) => {
    const pts = [...m.items, m.handle].map((p) => p.screen);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const x = Math.max(0, Math.min(...xs) - 150 - padX);
    const y = Math.max(0, Math.min(...ys) - padTop);
    await shot(name, { x, y, width: Math.max(...xs) + padX + 40 - x, height: Math.max(...ys) + padBottom - y });
  };

  await send('Page.navigate', { url: devUrl }, S);
  await boot();
  // 1) hold a fist -> menu bar opens in front
  await ev(`__feed('open', null, 500)`);
  await ev(`__feed('fist', null, 1500)`);
  await ev(`__feed('open', null, 500)`);
  let m = await menu();
  R.checks.openedByFistHold = m.open;
  R.checks.items = m.items.map((i) => `${i.id}:${i.label}`);
  await shot('m0-menu-open.png');
  await around('m0z-menu-open-zoom.png', m);
  // 2) aim at the sound button: hover (lifted, white ring, label above)
  await ev(`__feed('open', __aim('sound'), 500)`);
  R.checks.hoverSound = (await ev(`__ht.vr.getCursors().Right.hover`));
  await around('m1-hover-sound.png', await menu());
  // 3) pinch = press: sound off, the icon shows it
  const soundBefore = await ev(`__ht.getSound().on ?? __ht.getSound().enabled ?? null`).catch(() => null);
  await ev(`__feed('pinch', __aim('sound'), 350)`);
  await ev(`__feed('open', __aim('sound'), 400)`);
  m = await menu();
  R.checks.soundLabelAfterPress = m.items.find((i) => i.id === 'sound')?.label;
  R.checks.soundStateBefore = soundBefore;
  await shot('m2-pressed-sound.png');
  await around('m2z-pressed-sound-zoom.png', m);
  await ev(`__feed('pinch', __aim('sound'), 350)`); // back on
  await ev(`__feed('open', __aim('sound'), 400)`);
  // 4) aim at the handle under the bar
  await ev(`__feed('open', __aim('move'), 500)`);
  R.checks.hoverHandle = await ev(`__ht.vr.getCursors().Right.hover`);
  await around('m3-hover-handle.png', await menu());
  // 5) pinch the handle and move the hand up-left: the bar follows
  const before = await menu();
  const a = await ev(`__aim('move')`);
  await ev(`__feed('pinch', ${JSON.stringify(a)}, 300)`);
  R.checks.carrying = (await menu()).moving;
  await ev(`__feed('pinch', (k) => ({ x: ${a.x} - 0.18 * k, y: ${a.y} - 0.16 * k }), 1200)`);
  R.checks.stateWhileCarrying = await ev(`__ht.vr.getState()`);
  await shot('m4-carrying.png');
  // 6) open the hand: put down
  await ev(`__feed('open', null, 500)`);
  const after = await menu();
  R.checks.movedWorld = { before: before.bar.world, after: after.bar.world };
  R.checks.movedScreen = { before: before.bar.screen, after: after.bar.screen };
  R.checks.movingAfterOpen = after.moving;
  await shot('m5-placed.png');
  // 7) move the hand away: the bar stays (world-locked)
  await ev(`__feed('open', { x: 0.75, y: 0.75 }, 500)`);
  R.checks.staysAfterHandMoves = JSON.stringify((await menu()).bar.world) === JSON.stringify(after.bar.world);
  // 8) press a button on the moved bar: relayout closes the menu
  await ev(`__feed('open', __aim('relayout'), 500)`);
  R.checks.hoverRelayoutOnMovedBar = await ev(`__ht.vr.getCursors().Right.hover`);
  await shot('m6-hover-on-moved-bar.png');
  await ev(`__feed('pinch', __aim('relayout'), 350)`);
  await ev(`__feed('open', null, 400)`);
  R.checks.menuOpenAfterRelayout = (await menu()).open;
  R.checks.stats = await ev(`__ht.vr.getStats()`);

  // 9) phone portrait: the whole bar fits
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, S);
  await send('Page.reload', {}, S);
  await sleep(500);
  await boot();
  await ev(`__feed('open', { x: 0.6, y: 0.7 }, 500)`);
  await ev(`__feed('fist', null, 1500)`);
  await ev(`__feed('open', null, 400)`);
  await ev(`__feed('open', __aim('relayout'), 500)`);
  m = await menu();
  R.checks.portrait = { open: m.open, xs: [...m.items, m.handle].map((p) => Math.round(p.screen[0])), hover: await ev(`__ht.vr.getCursors().Right.hover`) };
  await shot('m7-portrait.png');
  R.pageErrors = pageErrors;
} catch (e) {
  R.error = String(e.stack ?? e);
} finally {
  writeFileSync(join(outDir, 'result.json'), JSON.stringify(R, null, 2));
  console.log(JSON.stringify(R, null, 1));
  chrome.kill();
}

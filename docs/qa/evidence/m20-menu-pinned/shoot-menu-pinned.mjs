// ขั้น 20 evidence: the menu bar is open from the start and stays open next to the scene. DEV server, camera
// off, synthetic hands through __ht.feed and the real gesture engine. Headless Chrome. Not a real hand.
// usage: node shoot-menu-pinned.mjs <devUrl> <outDir>
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [devUrl, outDir] = process.argv.slice(2);
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9384;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(join(tmpdir(), 'm20-'));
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
  // 1) no gesture yet: the bar is already open
  let m = await menu();
  R.checks.openAtStart = m.open;
  R.checks.items = m.items.map((i) => `${i.id}:${i.label}`);
  await ev(`__feed('open', null, 400)`);
  await shot('n0-open-at-start.png');
  // 2) next to the open bar, a pinch on a target shoots it
  const targets = await ev(`__ht.vr.getTargets().map((t) => t.id)`);
  const onTarget = async () => {
    for (const id of targets) {
      const a = await ev(`__ht.vr.aimFrame('target', '${id}', 'Right')`);
      (R.checks.aimTried ??= []).push({ id, a });
      if (!a || a.x < 0.05 || a.x > 0.95 || a.y < 0.05 || a.y > 0.95) continue;
      await ev(`__feed('open', ${JSON.stringify(a)}, 400)`);
      const h = await ev(`__ht.vr.getCursors().Right.hover`);
      R.checks.aimTried.at(-1).hover = h;
      if (h?.kind === 'target') return { id: h.id, a };
    }
    return null;
  };
  let t = await onTarget();
  R.checks.targetHover = t?.id ?? null;
  await ev(`__feed('pinch', ${JSON.stringify(t?.a)}, 350)`);
  await ev(`__feed('open', ${JSON.stringify(t?.a)}, 400)`);
  R.checks.afterShoot = { shoot: (await ev(`__ht.vr.getStats()`)).shoot, menuOpen: (await menu()).open };
  await shot('n1-shoot-with-menu-open.png');
  // 3) a fist on a target grabs it, open hand lets go; the bar stays
  t = await onTarget();
  await ev(`__feed('fist', ${JSON.stringify(t?.a)}, 500)`);
  R.checks.heldWhileMenuOpen = (await ev(`__ht.vr.getState()`)).held.Right;
  await shot('n2-grab-with-menu-open.png');
  await ev(`__feed('open', null, 400)`);
  R.checks.afterGrab = { held: (await ev(`__ht.vr.getState()`)).held.Right, menuOpen: (await menu()).open };
  // 4) relayout from the bar: the bar stays open
  await ev(`__feed('open', __aim('relayout'), 500)`);
  await ev(`__feed('pinch', __aim('relayout'), 350)`);
  await ev(`__feed('open', null, 400)`);
  R.checks.openAfterRelayout = (await menu()).open;
  // 5) the bar still moves by its handle
  const a = await ev(`__aim('move')`);
  const before = (await menu()).bar.world;
  await ev(`__feed('open', ${JSON.stringify(a)}, 400)`);
  await ev(`__feed('pinch', ${JSON.stringify(a)}, 300)`);
  await ev(`__feed('pinch', (k) => ({ x: ${a.x} - 0.15 * k, y: ${a.y} - 0.12 * k }), 900)`);
  await ev(`__feed('open', null, 500)`);
  R.checks.moved = { before, after: (await menu()).bar.world, open: (await menu()).open };
  await shot('n3-moved-still-open.png');
  // 6) close button closes; a held fist opens it again
  await ev(`__feed('open', __aim('close'), 500)`);
  await ev(`__feed('pinch', __aim('close'), 350)`);
  await ev(`__feed('open', null, 400)`);
  R.checks.openAfterClose = (await menu()).open;
  await ev(`__feed('open', { x: 0.2, y: 0.9 }, 400)`);
  R.checks.hoverBeforeHold = await ev(`__ht.vr.getCursors().Right.hover`);
  await ev(`__feed('fist', { x: 0.2, y: 0.9 }, 1500)`);
  await ev(`__feed('open', null, 400)`);
  R.checks.openAfterFistHold = (await menu()).open;
  R.checks.stats = await ev(`__ht.vr.getStats()`);
  // 7) phone portrait: open at start too
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, S);
  await send('Page.reload', {}, S);
  await sleep(500);
  await boot();
  await ev(`__feed('open', { x: 0.6, y: 0.7 }, 400)`);
  m = await menu();
  R.checks.portrait = { open: m.open, xs: [...m.items, m.handle].map((p) => Math.round(p.screen[0])) };
  await shot('n4-portrait-open-at-start.png');  R.pageErrors = pageErrors;
} catch (e) {
  R.error = String(e.stack ?? e);
} finally {
  writeFileSync(join(outDir, 'result.json'), JSON.stringify(R, null, 2));
  console.log(JSON.stringify(R, null, 1));
  chrome.kill();
}





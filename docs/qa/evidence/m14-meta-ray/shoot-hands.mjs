// ขั้น 11 evidence: the "outline hand" look (white contour, almost clear dark fill), user's reference picture.
// DEV server, camera off, synthetic TrackingFrames for both hands through __ht.feed. Screenshots only
// plus a pixel read of the contour colour. Headless desktop Chrome; not a real hand.
// usage: node shoot-hands.mjs <devUrl> <outDir>
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [devUrl, outDir] = process.argv.slice(2);
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9378;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(join(tmpdir(), 'm14-'));
const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmp, 'profile')}`, '--headless=new',
  '--no-first-run', '--ignore-certificate-errors', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost',
  '--window-size=1280,800', 'about:blank',
], { stdio: 'ignore' });
const R = { chromePid: chrome.pid, shots: [] };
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
  await send('Page.navigate', { url: devUrl }, S);
  for (let i = 0; i < 300; i++) {
    if (await ev(`!!(window.__ht && __ht.vr && __ht.vr.aimFrame)`).catch(() => false)) break;
    await sleep(200);
  }
  await ev(`(async () => {
    const fx = await import('/tests/fixtures/synthetic-hand.js');
    document.getElementById('empty').hidden = true;
    let frameId = 1;
    const at = (pose, hand, nx, ny) => {
      const lm = fx.makeHand(pose, { hand, size: 0.16, cx: 0.5, cy: 0.55 });
      const ax = 0.4 * lm[2].x + 0.4 * lm[5].x + 0.2 * lm[9].x, ay = 0.4 * lm[2].y + 0.4 * lm[5].y + 0.2 * lm[9].y;
      return lm.map((p) => ({ x: p.x + nx - ax, y: p.y + ny - ay, z: p.z }));
    };
    window.__feed = async (r, l, ms) => {
      const t0 = performance.now();
      for (;;) {
        const ts = performance.now();
        const right = r ? fx.makeHandOutput('Right', 'TRACKED', at(r[0], 'Right', r[1], r[2]), { trackId: 1, timestampMs: ts }) : undefined;
        const left = l ? fx.makeHandOutput('Left', 'TRACKED', at(l[0], 'Left', l[1], l[2]), { trackId: 2, timestampMs: ts }) : undefined;
        __ht.feed(fx.makeFrame(ts, { left, right, frameId: frameId++ }));
        if (performance.now() - t0 >= ms) break;
        await new Promise((res) => setTimeout(res, 33));
      }
    };
  })()`);
  const cur = async () => ev(`__ht.vr.getCursors()`);
  const around = async (slot, name, w = 360, h = 360) => {
    const c = (await cur())[slot].screen;
    await shot(name, { x: Math.max(0, c[0] - w / 2), y: Math.max(0, c[1] - h / 2), width: w, height: h });
  };

  await ev(`__feed(['open', 0.68, 0.62], ['open', 0.3, 0.62], 600)`);
  await shot('h0-two-hands-floor.png');
  await around('Right', 'h0z-right-open-zoom.png');
  // over the sky (raise the view)
  await ev(`__ht.vr.turn(0); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' })); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' })); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }))`);
  await ev(`__feed(['open', 0.68, 0.4], ['open', 0.3, 0.4], 500)`);
  await shot('h1-two-hands-sky.png');
  await around('Right', 'h1z-right-sky-zoom.png');
  await ev(`__ht.vr.recenter()`);
  await ev(`__feed(['pinch', 0.62, 0.6], ['fist', 0.3, 0.62], 500)`);
  await shot('h2-pinch-and-fist.png');
  await around('Right', 'h2z-pinch-zoom.png');
  R.cursors = await cur();
  R.pageErrors = pageErrors;
} catch (e) {
  R.error = String(e.stack ?? e);
} finally {
  writeFileSync(join(outDir, 'result.json'), JSON.stringify(R, null, 2));
  console.log(JSON.stringify({ shots: R.shots, error: R.error, pageErrors: R.pageErrors }, null, 1));
  chrome.kill();
}

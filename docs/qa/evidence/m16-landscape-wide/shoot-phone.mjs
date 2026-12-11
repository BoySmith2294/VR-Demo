// ขั้น 16 evidence: phone portrait vs landscape layout, landscape button visible on an Android phone.
// DEV server, camera off, synthetic TrackingFrames through __ht.feed. Headless Chrome with phone
// emulation (Android UA, touch, 390x844 / 844x390); not a real phone, no real lens.
// usage: node shoot-phone.mjs <devUrl> <outDir>
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [devUrl, outDir] = process.argv.slice(2);
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9380;
const UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(join(tmpdir(), 'm16-'));
const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmp, 'profile')}`, '--headless=new',
  '--no-first-run', '--ignore-certificate-errors', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost',
  'about:blank',
], { stdio: 'ignore' });
const R = { chromePid: chrome.pid, shots: [], layout: {} };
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
  await send('Emulation.setUserAgentOverride', { userAgent: UA, platform: 'Linux armv8l' }, S);
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, S);
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, S);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const shot = async (name) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' }, S);
    writeFileSync(join(outDir, name), Buffer.from(data, 'base64'));
    R.shots.push(name);
  };
  const metrics = (land) => send('Emulation.setDeviceMetricsOverride', {
    width: land ? 844 : 390, height: land ? 390 : 844, deviceScaleFactor: 2, mobile: true,
    screenOrientation: land ? { type: 'landscapePrimary', angle: 90 } : { type: 'portraitPrimary', angle: 0 },
  }, S);
  // visible controls that stick out of the screen or overlap each other
  const layout = () => ev(`(() => {
    const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
    const els = [...document.querySelectorAll('button, .topbar, .card, #empty, .look')].filter((el) => vis(el) && !el.closest('[hidden]'));
    const out = els.filter((el) => { const r = el.getBoundingClientRect(); return r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1; })
      .map((el) => (el.id || el.className) + ' ' + JSON.stringify(el.getBoundingClientRect()));
    const btns = [...document.querySelectorAll('button')].filter((b) => vis(b) && !b.closest('[hidden]'));
    const overlap = [];
    for (let i = 0; i < btns.length; i++) for (let j = i + 1; j < btns.length; j++) {
      const a = btns[i].getBoundingClientRect(), b = btns[j].getBoundingClientRect();
      if (btns[i].contains(btns[j]) || btns[j].contains(btns[i])) continue;
      if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) overlap.push((btns[i].id || btns[i].textContent.trim()) + ' x ' + (btns[j].id || btns[j].textContent.trim()));
    }
    const lb = document.getElementById('landscape');
    return { w: innerWidth, h: innerHeight, landscapeButton: lb && !lb.hidden ? 'shown' : 'hidden', out, overlap,
      autoLabel: [...document.querySelectorAll('option')].map((o) => o.textContent).find((t) => t.includes('อัตโนมัติ')) ?? null };
  })()`);

  await metrics(false);
  await send('Page.navigate', { url: devUrl }, S);
  for (let i = 0; i < 300; i++) {
    if (await ev(`!!(window.__ht && __ht.vr && __ht.vr.aimFrame)`).catch(() => false)) break;
    await sleep(200);
  }
  await sleep(500);
  R.layout.portraitStart = await layout();
  await shot('p0-portrait-start.png');
  await metrics(true);
  await sleep(600);
  R.layout.landscapeStart = await layout();
  await shot('l0-landscape-start.png');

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
  await ev(`__feed(['open', 0.68, 0.6], ['open', 0.3, 0.6], 600)`);
  R.layout.landscapeHands = await layout();
  R.cursorsLandscape = await ev(`__ht.vr.getCursors()`);
  await shot('l1-landscape-two-hands.png');
  await ev(`__feed(['pinch', 0.62, 0.6], ['fist', 0.3, 0.6], 500)`);
  await shot('l2-landscape-pinch-fist.png');
  await metrics(false);
  await sleep(600);
  await ev(`__feed(['open', 0.68, 0.6], ['open', 0.3, 0.6], 600)`);
  R.layout.portraitHands = await layout();
  await shot('p1-portrait-two-hands.png');
  R.lens = await ev(`__ht.getLens ? __ht.getLens() : 'n/a'`);
  R.pageErrors = pageErrors;
} catch (e) {
  R.error = String(e.stack ?? e);
} finally {
  writeFileSync(join(outDir, 'result.json'), JSON.stringify(R, null, 2));
  console.log(JSON.stringify({ shots: R.shots, error: R.error, pageErrors: R.pageErrors, layout: R.layout, lens: R.lens }, null, 1));
  chrome.kill();
}

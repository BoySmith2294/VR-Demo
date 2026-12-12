// ขั้น 18 evidence: iPhone Safari stand-in (iPhone UA, page full screen + orientation lock removed before load):
// the ⛶ button is still shown and a real tap shows the "Add to Home Screen" tip.
// DEV server, camera off, synthetic TrackingFrames through __ht.feed. Headless Chrome with phone
// emulation (Android UA, touch, 390x844 / 844x390); not a real phone, no real lens.
// usage: node shoot-phone.mjs <devUrl> <outDir>
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [devUrl, outDir] = process.argv.slice(2);
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9382;
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(join(tmpdir(), 'm18-'));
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
  await send('Emulation.setUserAgentOverride', { userAgent: UA, platform: 'iPhone' }, S);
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

  await send('Page.addScriptToEvaluateOnNewDocument', { source: 'delete Element.prototype.requestFullscreen; delete Element.prototype.webkitRequestFullscreen; delete Document.prototype.exitFullscreen; if (screen.orientation) { ScreenOrientation.prototype.lock = undefined; }' }, S);
  await metrics(false);
  await send('Page.navigate', { url: devUrl }, S);
  for (let i = 0; i < 300; i++) {
    if (await ev(`!!(window.__ht && __ht.vr && __ht.vr.aimFrame)`).catch(() => false)) break;
    await sleep(200);
  }
  await sleep(500);
  const tap = async (id) => {
    const r = await ev(`(() => { const b = document.getElementById('${id}').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x, y: r.y }] }, S);
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }, S);
    await sleep(700);
  };
  const state = () => ev(`({ full: !!document.fullscreenElement, fsPressed: document.getElementById('fullscreen').getAttribute('aria-pressed'), fsLabel: document.getElementById('fullscreen').getAttribute('aria-label'), landPressed: document.getElementById('landscape').getAttribute('aria-pressed'), fsShown: !document.getElementById('fullscreen').hidden, landShown: !document.getElementById('landscape').hidden, tip: (() => { const t = document.getElementById('fs-tip'); return t && !t.hidden ? t.textContent : null; })() })`);
  R.layout.portrait = await layout();
  R.before = await state();
  await shot('p0-iphone-buttons.png');
  await tap('fullscreen');
  R.afterTap = await state();
  await shot('p1-iphone-tap-tip.png');
  await metrics(true);
  await sleep(600);
  R.layout.landscape = await layout();
  await tap('fullscreen');
  R.landscapeTap = await state();
  await shot('l0-iphone-landscape-tip.png');
  R.pageErrors = pageErrors;} catch (e) {
  R.error = String(e.stack ?? e);
} finally {
  writeFileSync(join(outDir, 'result.json'), JSON.stringify(R, null, 2));
  console.log(JSON.stringify(R, null, 1));
  chrome.kill();
}

// Render cost of the scene layer, same method before and after the ขั้น 9 rewrite.
// DEV server, camera off, two synthetic hands moving, one __ht.feed per animation frame for 6 s, so every
// animation frame renders once. Reads the stage's own RenderMetrics (fps over 2 s, p95 ms of the render call)
// and the page's rAF fps. Runs twice: no throttle, and CPU throttled x4 (a rough stand-in for a phone).
// MEASURED ON THE PC (headless Chrome, its WebGL backend is recorded). Not a phone.
// usage: node bench-render.mjs <devUrl> <label> <outFile>
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [devUrl, label, outFile] = process.argv.slice(2);
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9369;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(join(tmpdir(), 'bench-'));
const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmp, 'profile')}`,
  '--headless=new', '--no-first-run', '--no-default-browser-check', '--ignore-certificate-errors',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--window-size=1280,800', 'about:blank',
], { stdio: 'ignore' });

const results = { label, chromePid: chrome.pid, note: 'วัดบนคอม (headless Chrome), ไม่ใช่มือถือ' };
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
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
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
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  await send('Page.navigate', { url: devUrl }, sessionId);
  for (let i = 0; i < 300; i++) {
    if (await ev(`!!window.__ht`).catch(() => false)) break;
    await sleep(200);
  }
  results.webgl = await ev(`(() => { const gl = document.createElement('canvas').getContext('webgl2'); const x = gl.getExtension('WEBGL_debug_renderer_info'); return x ? gl.getParameter(x.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); })()`);
  results.viewport = await ev(`[innerWidth, innerHeight, devicePixelRatio]`);
  await ev(`(async () => {
    window.__fx = await import('/tests/fixtures/synthetic-hand.js');
    document.getElementById('empty').hidden = true;
    window.__bench = (ms) => new Promise((done) => {
      const fx = window.__fx;
      let frameId = 1, frames = 0;
      const t0 = performance.now();
      const tick = () => {
        const ts = performance.now();
        const k = (ts - t0) / 1000;
        const L = fx.makeHand('open', { hand: 'Left', cx: 0.32 + 0.06 * Math.sin(k * 2), cy: 0.55 + 0.04 * Math.cos(k * 3) });
        const R = fx.makeHand(Math.floor(k) % 2 ? 'pinch' : 'open', { hand: 'Right', cx: 0.68 + 0.06 * Math.cos(k * 2), cy: 0.55 + 0.04 * Math.sin(k * 3) });
        __ht.feed(fx.makeFrame(ts, {
          left: fx.makeHandOutput('Left', 'TRACKED', L, { trackId: 1, timestampMs: ts }),
          right: fx.makeHandOutput('Right', 'TRACKED', R, { trackId: 2, timestampMs: ts }),
          frameId: frameId++,
        }));
        frames += 1;
        if (ts - t0 < ms) requestAnimationFrame(tick);
        else done({ rafFps: +((frames * 1000) / (ts - t0)).toFixed(1), render: __ht.getRenderMetrics() });
      };
      requestAnimationFrame(tick);
    });
    return true;
  })()`);
  await ev(`__bench(1500)`); // warm-up (shader compile)
  const fmt = (r) => ({ rafFps: r.rafFps, renderFps: r.render.renderFps && +r.render.renderFps.toFixed(1), renderMsP95: r.render.renderMsP95 && +r.render.renderMsP95.toFixed(2) });
  results.noThrottle = fmt(await ev(`__bench(6000)`));
  await send('Emulation.setCPUThrottlingRate', { rate: 4 }, sessionId);
  await ev(`__bench(1500)`);
  results.cpuThrottle4x = fmt(await ev(`__bench(6000)`));
  ws.close();
} catch (e) {
  results.failure = String(e?.stack ?? e);
} finally {
  chrome.kill(); // only the Chrome this script started
}
const text = JSON.stringify(results, null, 2);
if (outFile) writeFileSync(outFile, text);
console.log(text);

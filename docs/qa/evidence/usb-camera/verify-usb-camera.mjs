// Frontend check: picking a non-rear camera (PC + USB webcam) on the production preview.
// DESKTOP + Chrome fake camera fed by a still JPEG (hands.jpg), never a phone or a real USB result.
// The fake camera reports no facingMode, like most USB webcams.
// usage: node verify-usb-camera.mjs <previewUrl> <outDir>
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [url, outDir] = process.argv.slice(2);
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9361;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(join(tmpdir(), 'usbcam-'));
const mjpeg = join(tmp, 'hands.mjpeg');
copyFileSync(fileURLToPath(new URL('../../../../../verify-frontend/hands.jpg', import.meta.url)), mjpeg);

const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmp, 'profile')}`,
  '--headless=new', '--no-first-run', '--no-default-browser-check', '--ignore-certificate-errors',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost',
  '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
  `--use-file-for-fake-video-capture=${mjpeg}`, '--window-size=1280,900', 'about:blank',
], { stdio: 'ignore' });

const results = { pid: chrome.pid };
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
  const pageErrors = [];
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
    } else if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails.text);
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
  const ev = async (expr) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId)).result.value;
  const waitFor = async (expr, ms = 30000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await ev(expr)) return true;
      await sleep(250);
    }
    return false;
  };
  const state = () => ev(`(() => {
    const sel = document.querySelector('.cam-select');
    const v = document.getElementById('video');
    const s = v.srcObject;
    return {
      status: document.querySelector('.pill')?.textContent,
      error: document.querySelector('.error')?.hidden ? null : document.querySelector('.error')?.textContent,
      options: sel ? [...sel.options].map((o) => o.textContent) : null,
      selected: sel?.value ? 'device' : 'auto',
      selectDisabled: sel?.disabled,
      mirrored: v.classList.contains('mirrored'),
      track: s ? s.getVideoTracks()[0]?.readyState : null,
      cameraText: [...document.querySelectorAll('.metrics dt')].find((d) => d.textContent === 'กล้อง')?.nextElementSibling?.textContent,
      hands: [...document.querySelectorAll('.hand')].map((h) => h.dataset.state),
    };
  })()`);
  const clickStart = () => ev(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'เริ่มกล้อง').click()`);
  const clickStop = () => ev(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'หยุดกล้อง').click()`);

  await send('Page.navigate', { url }, sessionId);
  results.ready = await waitFor(`(() => { const b = document.querySelector('.btn.primary'); return !!b && !b.disabled && document.querySelector('.pill')?.textContent === 'พร้อม'; })()`, 60000);
  results.beforePermission = await state();

  // 1) Auto mode on a PC: the camera is not confirmed rear -> refused, camera released, picked for retry.
  await clickStart();
  results.refused = await waitFor(`!document.querySelector('.error').hidden`, 60000);
  await sleep(500);
  results.autoAttempt = await state();

  // 2) Start again with the preselected camera: opens, mirrored preview, selector locked.
  await clickStart();
  results.started = await waitFor(`document.getElementById('video').srcObject?.getVideoTracks()[0]?.readyState === 'live'`);
  results.tracked = await waitFor(`[...document.querySelectorAll('.hand')].some((h) => h.dataset.state === 'TRACKED')`, 20000);
  results.running = await state();

  // 3) Stop: light off, selector usable again, choice kept after reload.
  await clickStop();
  await sleep(300);
  results.stopped = await state();
  await send('Page.reload', {}, sessionId);
  await waitFor(`(() => { const b = document.querySelector('.btn.primary'); return !!b && !b.disabled && document.querySelector('.pill')?.textContent === 'พร้อม'; })()`, 60000);
  await sleep(500);
  results.afterReload = await state();
  results.pageErrors = pageErrors;
  ws.close();
} catch (e) {
  results.failure = String(e?.stack ?? e);
} finally {
  chrome.kill(); // only the Chrome this script started
}
const text = JSON.stringify(results, null, 2);
if (outDir) writeFileSync(join(outDir, 'result.json'), text);
console.log(text);

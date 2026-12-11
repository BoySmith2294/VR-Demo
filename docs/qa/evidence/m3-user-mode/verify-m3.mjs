// PLAN-VR M3 frontend check on the production preview: user mode has no tuning controls in the DOM,
// ?debug=1 has the full QA panel, calibration overlay runs after start, Reset keeps the camera on.
// DESKTOP + Chrome fake camera fed by a still JPEG (hands.jpg). Not a phone, not a real USB camera, not a real hand.
// usage: node verify-m3.mjs <previewUrl> <outDir>
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [url, outDir] = process.argv.slice(2);
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9362;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(join(tmpdir(), 'm3-'));
const mjpeg = join(tmp, 'hands.mjpeg');
copyFileSync(fileURLToPath(new URL('../../../../../verify-frontend/hands.jpg', import.meta.url)), mjpeg);

const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmp, 'profile')}`,
  '--headless=new', '--no-first-run', '--no-default-browser-check', '--ignore-certificate-errors',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost',
  '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
  `--use-file-for-fake-video-capture=${mjpeg}`, '--window-size=1280,900', 'about:blank',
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
  const pageErrors = [];
  const consoleErrors = [];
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
  const ev = async (expr) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, sessionId)).result.value;
  const waitFor = async (expr, ms = 30000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await ev(expr)) return true;
      await sleep(200);
    }
    return false;
  };
  const READY = `(() => { const b = document.querySelector('.btn.primary'); return !!b && !b.disabled && document.querySelector('.pill')?.textContent === 'พร้อม'; })()`;
  const LIVE = `document.getElementById('video').srcObject?.getVideoTracks()[0]?.readyState === 'live'`;
  const click = (text) => ev(`(() => { const b = [...document.querySelectorAll('#ui button')].find((x) => x.textContent === ${JSON.stringify(text)} && !x.hidden); if (!b) return false; b.click(); return true; })()`);
  /** Everything a user could tune, counted from the live DOM (not CSS visibility). */
  const inventory = () => ev(`(() => {
    const ui = document.getElementById('ui');
    const inputs = [...document.querySelectorAll('input')];
    const visible = (n) => !!n && !n.hidden && !n.closest('[hidden]');
    return {
      inputs: inputs.length,
      ranges: inputs.filter((i) => i.type === 'range').length,
      checkboxes: inputs.filter((i) => i.type === 'checkbox').length,
      selects: [...document.querySelectorAll('select')].map((s) => s.getAttribute('aria-label')),
      panel: !!document.querySelector('.panel'),
      panelToggle: !!document.querySelector('.panel-toggle'),
      handCards: document.querySelectorAll('.hand').length,
      metricRows: document.querySelectorAll('.metrics dt').length,
      buttonsVisible: [...ui.querySelectorAll('button')].filter(visible).map((b) => b.textContent),
      buttonsAll: [...ui.querySelectorAll('button')].map((b) => b.textContent),
      status: document.querySelector('.pill')?.textContent,
      brand: document.querySelector('.brand .muted')?.textContent,
      emptyText: document.getElementById('empty')?.hidden ? null : document.getElementById('empty')?.textContent.slice(0, 60),
    };
  })()`);
  const calib = () => ev(`(() => {
    const c = document.getElementById('calibration');
    const t = document.querySelector('.toast');
    const bar = c?.querySelector('[role=progressbar]');
    const row = [...document.querySelectorAll('.metrics dt')].find((d) => d.textContent === 'คาลิเบรต');
    return {
      shown: !!c && !c.hidden, phase: c?.dataset.phase ?? null,
      title: c?.querySelector('.calib-title')?.textContent, hint: c?.querySelector('.calib-hint')?.textContent,
      progress: bar ? Number(bar.getAttribute('aria-valuenow')) : null,
      toast: t && !t.hidden ? t.textContent : null,
      debugRow: row?.nextElementSibling?.textContent ?? null,
    };
  })()`);
  const trackInfo = () => ev(`(() => { const t = document.getElementById('video').srcObject?.getVideoTracks()[0]; return t ? { id: t.id, readyState: t.readyState } : null; })()`);
  /** Sample the overlay until calibration ends (done/timeout) or maxMs passes. */
  const watchCalibration = async (maxMs = 14000) => {
    const t0 = Date.now();
    const samples = [];
    let last = '';
    while (Date.now() - t0 < maxMs) {
      const c = await calib();
      const key = `${c.phase}:${c.progress}`;
      if (key !== last) samples.push({ t: Date.now() - t0, phase: c.phase, progress: c.progress, shown: c.shown });
      last = key;
      if (c.phase === 'done' || c.phase === 'timeout') return { endedAfterMs: Date.now() - t0, final: c, samples };
      await sleep(100);
    }
    return { endedAfterMs: null, final: await calib(), samples };
  };
  /** Auto mode refuses the non-rear fake camera once and preselects it; the second Start opens it. */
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

  // ── 1) user mode ──
  const normalUrl = url;
  await send('Page.navigate', { url: normalUrl }, sessionId);
  const normal = { url: normalUrl };
  normal.ready = await waitFor(READY, 60000);
  normal.idle = await inventory();
  normal.calibrationBeforeStart = await calib();
  normal.firstStart = await startCamera();
  normal.trackAfterStart = await trackInfo();
  normal.running = await inventory();
  normal.calibration = await watchCalibration();
  // Reset: tracker + calibration restart, the same camera track stays live.
  normal.resetClicked = await click('รีเซ็ต');
  await sleep(150);
  normal.afterReset = { calib: await calib(), track: await trackInfo() };
  normal.calibrationAfterReset = await watchCalibration();
  normal.trackAfterRecalibration = await trackInfo();
  normal.sameTrackAfterReset = normal.trackAfterStart?.id === normal.trackAfterRecalibration?.id && normal.trackAfterRecalibration?.readyState === 'live';
  await click('หยุดกล้อง');
  await sleep(300);
  normal.stopped = { track: await ev(`document.getElementById('video').srcObject?.getVideoTracks()[0]?.readyState ?? null`), calib: await calib(), ui: await inventory() };
  results.normal = normal;

  // ── 2) ?debug=1 ──
  const debugUrl = `${url}${url.includes('?') ? '&' : '?'}debug=1`;
  await send('Page.navigate', { url: debugUrl }, sessionId);
  const debug = { url: debugUrl };
  debug.ready = await waitFor(READY, 60000);
  debug.idle = await inventory();
  debug.firstStart = await startCamera();
  debug.tracked = await waitFor(`[...document.querySelectorAll('.hand')].some((h) => h.dataset.state === 'TRACKED')`, 20000);
  debug.calibration = await watchCalibration();
  debug.running = await inventory();
  debug.handStates = await ev(`[...document.querySelectorAll('.hand')].map((h) => h.dataset.state)`);
  debug.panelResetClicked = await click('รีเซ็ตการติดตาม');
  await sleep(150);
  debug.afterPanelReset = { calib: await calib(), track: await trackInfo() };
  await click('หยุดกล้อง');
  await sleep(300);
  debug.stoppedTrack = await ev(`document.getElementById('video').srcObject?.getVideoTracks()[0]?.readyState ?? null`);
  results.debug = debug;

  results.pageErrors = pageErrors;
  results.consoleErrors = consoleErrors;
  ws.close();
} catch (e) {
  results.failure = String(e?.stack ?? e);
} finally {
  chrome.kill(); // only the Chrome this script started
}
const text = JSON.stringify(results, null, 2);
if (outDir) writeFileSync(join(outDir, 'result.json'), text);
console.log(text);

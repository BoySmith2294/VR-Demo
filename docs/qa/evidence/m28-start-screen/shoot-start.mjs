// ขั้น 28 evidence: start screen 3 steps, headless Chrome with the fake camera. usage: node shoot-start.mjs <url> <outDir>
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const [url, outDir] = process.argv.slice(2);
const PORT = 9391;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(join(tmpdir(), 'm28-'));
const chrome = spawn('/usr/bin/google-chrome', [`--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmp, 'p')}`, '--headless=new', '--no-sandbox',
  '--no-first-run', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--ignore-certificate-errors', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
  '--window-size=1280,720', 'about:blank'], { stdio: 'ignore' });
const R = { shots: [], checks: {}, pageErrors: [] };
try {
  let v;
  for (let i = 0; i < 50 && !v; i++) { await sleep(200); v = await fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.json()).catch(() => null); }
  const ws = new WebSocket(v.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let seq = 0; const P = new Map();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id) { const p = P.get(m.id); P.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); }
    else if (m.method === 'Runtime.exceptionThrown') R.pageErrors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  });
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = ++seq; P.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId: S } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Runtime.enable', {}, S); await send('Page.enable', {}, S);
  const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, S); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };
  const shot = async (name) => { await sleep(300); const { data } = await send('Page.captureScreenshot', { format: 'png' }, S); writeFileSync(join(outDir, name), Buffer.from(data, 'base64')); R.shots.push(name); };
  const size = (w, h, mobile) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile }, S);
  const waitFor = async (expr, ms = 30000) => { for (let t = 0; t < ms; t += 200) { if (await ev(expr).catch(() => false)) return true; await sleep(200); } return false; };
  const click = (sel) => ev(`(() => { const b = document.querySelector(${JSON.stringify(sel)}); b.click(); return b.textContent; })()`);
  const view = () => ev(`(() => ({ screen: !document.getElementById('start-screen').hidden, title: document.querySelector('.ss-title').textContent, main: document.querySelector('.ss-main').textContent, mainDisabled: document.querySelector('.ss-main').disabled, steps: [...document.querySelectorAll('.ss-steps-panel .ss-step')].map(s => s.dataset.state), calib: !document.getElementById('calibration').hidden, calibSteps: !document.querySelector('.ss-steps-calib').hidden, empty: !document.getElementById('empty').hidden, topStart: getComputedStyle(document.querySelector('.actions .btn.primary')).display }))()`);

  await size(1280, 720, false);
  await send('Page.navigate', { url }, S);
  await waitFor(`!!document.querySelector('.ss-main')`);
  R.checks.s1 = await view(); await shot('c1-step1-level.png');
  await click('.ss-card[data-level="anatomy"]');
  R.checks.picked = await ev(`document.querySelector('.ss-card[data-level="anatomy"]').getAttribute('aria-checked')`);
  await shot('c2-step1-anatomy.png');
  await click('.ss-main');
  R.checks.s2 = await view(); await shot('c3-step2-camera.png');
  R.checks.modelReady = await waitFor(`!document.querySelector('.ss-main').disabled`, 60000);
  R.checks.s2ready = await view(); await shot('c4-step2-ready.png');
  await click('.ss-main');
  R.checks.calibShown = await waitFor(`!document.getElementById('calibration').hidden`, 30000);
  R.checks.s3 = await view(); await shot('c5-step3-calibrate.png');
  await click('.calib-skip');
  R.checks.anatomyActive = await waitFor(`window.__ht?.vr?.anatomy?.getState?.().active === true`, 30000);
  R.checks.game = await view(); await sleep(1500); await shot('c6-in-game.png');
  R.checks.vrState = await ev(`JSON.stringify(window.__ht?.vr?.getState?.() ?? null).slice(0, 300)`).catch((e) => String(e));
  await click('.actions .btn:not(.primary):not(.ghost)'); // หยุดกล้อง
  await sleep(800);
  R.checks.afterStop = await view(); await shot('c7-after-stop.png');
  await size(390, 844, true); await sleep(500); await shot('p1-portrait-step1.png');
  await click('.ss-main'); await shot('p2-portrait-step2.png');
  await size(844, 390, true); await sleep(500); await shot('l1-phone-landscape-step2.png');
  await click('.ss-back'); await shot('l2-phone-landscape-step1.png');
} catch (e) { R.error = String(e?.stack ?? e); }
finally { chrome.kill(); writeFileSync(join(outDir, 'result.json'), JSON.stringify(R, null, 2)); console.log(JSON.stringify(R, null, 2)); process.exit(0); }

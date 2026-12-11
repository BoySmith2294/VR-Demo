// QA desktop E2E (headless Chrome over CDP). Results are DESKTOP + SYNTHETIC VIDEO, never phone results.
// usage: node desktop-e2e.mjs <outDir> <devUrl> <previewUrl>
// External DNS is blocked for the test browser: outbound attempts are recorded, nothing leaves the PC.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [outDir, devUrl, previewUrl] = process.argv.slice(2);
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const HANDS = process.env.QA_HANDS ?? new URL('../../../../../verify-frontend/hands.jpg', import.meta.url);
const PORT = 9347;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = {};
const log = (k, v) => {
  results[k] = v;
  console.log(k, JSON.stringify(v));
};

const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${mkdtempSync(join(tmpdir(), 'qa-chrome-'))}`,
  '--headless=new', '--no-first-run', '--no-default-browser-check',
  '--ignore-certificate-errors', // self-signed cert of our own local dev server, throwaway profile
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost',
  '--use-fake-device-for-media-stream',
  '--enable-gpu', '--window-size=1280,900',
  'about:blank',
], { stdio: 'ignore' });

let version;
for (let i = 0; i < 50 && !version; i++) {
  await sleep(200);
  version = await fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.json()).catch(() => null);
}
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0;
const pending = new Map();
const handlers = [];
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id) {
    const p = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) p.reject(new Error(JSON.stringify(m.error)));
    else p.resolve(m.result);
  } else handlers.forEach((h) => h(m));
});
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });

const handsB64 = readFileSync(HANDS).toString('base64');
// Installed before app code. window.__qa.source: 'device' = Chrome fake camera, 'canvas' = scripted scene.
const initScript = (source) => `
(() => {
  const qa = window.__qa = { source: ${JSON.stringify(source)}, scene: 'two', t: 0, tracks: [] };
  const md = navigator.mediaDevices;
  const real = md.getUserMedia.bind(md);
  const img = new Image();
  img.src = 'data:image/jpeg;base64,${handsB64}';
  const c = document.createElement('canvas');
  c.width = 1280; c.height = 720;
  const g = c.getContext('2d');
  function draw() {
    g.fillStyle = '#bdbec0'; g.fillRect(0, 0, 1280, 720);
    if (!img.complete) return;
    if (qa.scene === 'two') g.drawImage(img, 0, 0, 1280, 720);
    else if (qa.scene === 'one') g.drawImage(img, 0, 0, 640, 720, 0, 0, 640, 720);
    else if (qa.scene === 'cross' || qa.scene === 'crossOverlap') {
      // two half-size hands swap horizontal position over 2 s
      const p = Math.min(1, Math.max(0, (performance.now() - qa.t) / 2000));
      const sameRow = qa.scene === 'crossOverlap';
      g.drawImage(img, 0, 0, 640, 720, 120 + p * 720, sameRow ? 180 : 0, 320, 360);
      g.drawImage(img, 640, 0, 640, 720, 840 - p * 720, sameRow ? 180 : 360, 320, 360);
    }
  }
  setInterval(draw, 33);
  md.getUserMedia = async (cons) => {
    let s;
    if (qa.source === 'device') s = await real(cons);
    else {
      await img.decode(); draw();
      s = c.captureStream(30);
      const tr = s.getVideoTracks()[0];
      const orig = tr.getSettings.bind(tr);
      tr.getSettings = () => ({ ...orig(), facingMode: 'environment', width: 1280, height: 720 });
    }
    qa.tracks.push(...s.getTracks());
    return s;
  };
})();`;

const requests = [];
const consoleLines = [];
async function openPage(url, source) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  handlers.push((m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === 'Network.requestWillBeSent')
      requests.push({ page: url, at: Date.now(), method: m.params.request.method, url: m.params.request.url.slice(0, 200), bytes: m.params.request.postData?.length ?? null });
    if (m.method === 'Network.loadingFailed') consoleLines.push(`netfail ${m.params.errorText} ${m.params.type}`);
    if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type))
      consoleLines.push(`${m.params.type} ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300)}`);
    if (m.method === 'Runtime.exceptionThrown') consoleLines.push(`exception ${m.params.exceptionDetails.exception?.description?.slice(0, 300)}`);
  });
  const s = (method, params) => send(method, params, sessionId);
  await s('Network.enable');
  await s('Runtime.enable');
  await s('Page.enable');
  await s('Page.addScriptToEvaluateOnNewDocument', { source: initScript(source) });
  await s('Page.navigate', { url });
  const ev = async (expression) => {
    const r = await s('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description);
    return r.result.value;
  };
  const waitFor = async (expression, ms = 60000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await ev(expression).catch(() => false)) return true;
      await sleep(200);
    }
    return false;
  };
  const shot = async (name) => {
    const { data } = await s('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(outDir, name), Buffer.from(data, 'base64'));
  };
  await s('Page.bringToFront');
  return { s, ev, waitFor, shot, targetId };
}

const ui = `({
  status: document.querySelector('.topbar .pill')?.textContent,
  error: document.querySelector('.error')?.hidden ? null : document.querySelector('.error')?.textContent,
  left: [...document.querySelectorAll('.hand.left .badge, .hand.left dd')].map(e => e.textContent),
  right: [...document.querySelectorAll('.hand.right .badge, .hand.right dd')].map(e => e.textContent),
  metrics: Object.fromEntries([...document.querySelectorAll('dl.metrics dt')].map(d => [d.textContent, d.nextElementSibling.textContent])),
})`;
const clickText = (t) => `[...document.querySelectorAll('button')].find(b => b.textContent === ${JSON.stringify(t)} && !b.disabled && !b.hidden)?.click() ?? true`;
const ready = `!!document.querySelector('.topbar .btn.primary') && !document.querySelector('.topbar .btn.primary').disabled`;
const trackState = `({ tracks: __qa.tracks.map(t => t.readyState), srcObject: document.querySelector('video').srcObject === null ? null : 'set' })`;

// Per-frame recorder (dev server only: uses window.__ht).
const record = (ms, action = '') => `new Promise((res) => {
  const rows = []; let last = -1; const t0 = performance.now(); ${action}
  const id = setInterval(() => {
    const f = window.__ht.getLatest(); const t = performance.now() - t0;
    if (f && f.timestampMs !== last) {
      last = f.timestampMs;
      const h = (x) => [x.state, x.trackId, x.isObserved ? 1 : 0, x.landmarks?.[0] ? +x.landmarks[0].x.toFixed(2) : null];
      rows.push({ t: Math.round(t), L: h(f.left), R: h(f.right) });
    }
    if (t >= ${ms}) { clearInterval(id); res(rows); }
  }, 5);
})`;
// Collapse consecutive identical (state,id,observed) so transitions are readable.
const transitions = (rows, key) => rows.reduce((a, r) => {
  const v = r[key].slice(0, 3).join('/');
  if (a.at(-1)?.v !== v) a.push({ t: r.t, v, x: r[key][3] });
  return a;
}, []);


try {
  for (const [name, url] of [["dev", devUrl], ["prod", previewUrl]]) {
    const p = await openPage(url, "canvas");
    await p.waitFor(ready);
    const trials = [];
    for (let n = 0; n < 8; n++) {
      await p.ev(clickText("เริ่มกล้อง"));
      await p.waitFor("document.querySelector(\".hand.left .badge\").textContent === \"ติดตามอยู่\"", 30000);
      await sleep(1000 + Math.random() * 400);
      await p.ev(clickText("หยุดกล้อง"));
      await sleep(1500);
      const u = await p.ev(ui);
      const model = name === "dev" ? await p.ev("(() => { const f = window.__ht.getLatest(); return [f.left.state, f.right.state]; })()") : "n/a";
      trials.push({ status: u.status, cardLeft: u.left[0] + " " + u.left[1], cardRight: u.right[0] + " " + u.right[1], pipelineState: model, ...(await p.ev(trackState)) });
      if (n === 0) await p.shot("desktop-after-stop-" + name + ".png");
    }
    log("stop." + name + ".staleCards", trials.filter((t) => t.cardLeft.startsWith("ติดตามอยู่") || t.cardRight.startsWith("ติดตามอยู่")).length + "/" + trials.length);
    log("stop." + name + ".trials", trials);
    await send("Target.closeTarget", { targetId: p.targetId });
  }

  const p = await openPage(devUrl, "canvas");
  await p.waitFor(ready);
  for (const scene of ["cross", "crossOverlap"]) {
    for (let n = 1; n <= 3; n++) {
      await p.ev("__qa.scene=\"" + scene + "\"; __qa.t = performance.now() + 1e9");
      await p.ev("window.__ht.start()");
      await p.waitFor("window.__ht.getLatest()?.left?.isObserved && window.__ht.getLatest()?.right?.isObserved", 15000);
      await sleep(1000);
      const rows = await p.ev(record(3500, "__qa.t = performance.now() + 300;"));
      const pick = (r) => ({ L: r.L, R: r.R });
      log(scene + "#" + n, { start: pick(rows[0]), end: pick(rows.at(-1)), L: transitions(rows, "L").map((x) => x.t + ":" + x.v), R: transitions(rows, "R").map((x) => x.t + ":" + x.v) });
      await p.ev("window.__ht.stop()");
      await sleep(600);
    }
  }
} catch (e) {
  log("harnessError", String(e.stack ?? e));
} finally {
  writeFileSync(join(outDir, "desktop-e2e-followup.json"), JSON.stringify(results, null, 2));
  chrome.kill();
  ws.close();
  process.exit(0);
}

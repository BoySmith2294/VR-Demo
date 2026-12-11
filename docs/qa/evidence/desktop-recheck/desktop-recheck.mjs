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
const initScript = (source, flags = {}) => `
(() => {
  const qa = window.__qa = { source: ${JSON.stringify(source)}, scene: 'two', t: 0, tracks: [], csp: [], gl: [], hold: false, release: null };
  document.addEventListener('securitypolicyviolation', (e) => qa.csp.push(e.effectiveDirective + ' ' + e.blockedURI));
  const freeze = Object.freeze;
  Object.freeze = (o) => { if (o && typeof o === 'object' && 'frameId' in o && 'left' in o && 'metrics' in o) qa.lastFrame = o; return freeze(o); };
  for (const C of [window.HTMLCanvasElement, window.OffscreenCanvas]) {
    const get = C.prototype.getContext;
    C.prototype.getContext = function (type, ...rest) {
      const isWebgl = String(type).startsWith('webgl');
      if (isWebgl && ${!!flags.noGpu} && !this.id) return null; // emulate: no GL for MediaPipe (app canvases have ids)
      const ctx = get.call(this, type, ...rest);
      if (isWebgl && ctx && !this.id) qa.gl.push(ctx);
      return ctx;
    };
  }
  const md = navigator.mediaDevices;
  const real = md.getUserMedia.bind(md);
  const img = new Image();
  img.src = 'data:image/jpeg;base64,${handsB64}';
  const c = qa.canvas = document.createElement('canvas');
  c.width = 1280; c.height = 720;
  const g = c.getContext('2d');
  function draw() {
    g.setTransform(c.width / 1280, 0, 0, c.height / 720, 0, 0);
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
    if (qa.hold) await new Promise((r) => { qa.release = r; });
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
async function openPage(url, source, flags) {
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
  await s('Page.addScriptToEvaluateOnNewDocument', { source: initScript(source, flags) });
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

const origin = new URL(previewUrl).origin;
const cards = `[...document.querySelectorAll('.hand .badge')].map(e => e.textContent)`;
const bothTracked = `${cards}.every(t => t === 'ติดตามอยู่')`;
const live = `window.__ht.getLatest()?.left?.isObserved && window.__ht.getLatest()?.right?.isObserved`;
const frozen = `(() => { const f = __qa.lastFrame; return f ? { frame: Object.isFrozen(f), metrics: Object.isFrozen(f.metrics), landmarks: Object.isFrozen(f.left.landmarks) } : null; })()`;
const hide = `Object.defineProperty(document,'hidden',{configurable:true,get:()=>true}); document.dispatchEvent(new Event('visibilitychange'))`;
const unhide = `delete document.hidden; document.dispatchEvent(new Event('visibilitychange'))`;
const afterStop = async (p) => {
  const u = await p.ev(ui);
  const t = await p.ev(trackState);
  const ok = [u.left, u.right].every((c) => c[0] === 'ไม่พบ' && c[1] === '—') && t.tracks.every((x) => x === 'ended') && t.srcObject === null;
  return { ok, left: u.left, right: u.right, status: u.status, ...t, tracks: [...new Set(t.tracks)] };
};

try {
  log('browser', version.Browser);

  // A. production: permission denied, non-rear refusal
  await send('Browser.setPermission', { permission: { name: 'camera' }, setting: 'denied', origin });
  let p = await openPage(previewUrl, 'device');
  log('A.ready', await p.waitFor(ready));
  await p.ev(clickText('เริ่มกล้อง'));
  await sleep(2000);
  let u = await p.ev(ui);
  log('A.permissionDenied', { status: u.status, error: u.error, ...(await p.ev(trackState)) });
  await p.shot('desktop-permission-denied.png');
  await send('Browser.setPermission', { permission: { name: 'camera' }, setting: 'granted', origin });
  await p.ev(clickText('เริ่มกล้อง'));
  await sleep(3000);
  u = await p.ev(ui);
  log('A.nonRearInProdBuild', { status: u.status, error: u.error, ...(await p.ev(trackState)), devToggle: await p.ev(`document.body.textContent.includes('DEV:')`), htHandle: await p.ev(`typeof window.__ht`) });
  await send('Target.closeTarget', { targetId: p.targetId });

  // B. production: 75 s run, CSP vs telemetry, published frame is deep-frozen, stop
  p = await openPage(previewUrl, 'canvas');
  await p.waitFor(ready);
  const prodStart = Date.now();
  await p.ev(clickText('เริ่มกล้อง'));
  log('B.tracked', await p.waitFor(bothTracked, 30000));
  await sleep(75000);
  log('B.dashboardAfter75s', await p.ev(ui));
  log('B.publishedFrameFrozen', await p.ev(frozen));
  await p.shot('desktop-two-hands-prod.png');
  await p.ev(clickText('หยุดกล้อง'));
  await sleep(1500);
  log('B.afterStop', await afterStop(p));
  log('B.cspViolations', await p.ev('__qa.csp'));
  log('B.externalRequests', requests.filter((r) => /^https?:/.test(r.url) && !r.url.startsWith(origin)).map((r) => ({ method: r.method, url: r.url, secondsAfterStart: Math.round((r.at - prodStart) / 1000) })));
  await send('Target.closeTarget', { targetId: p.targetId });

  // B1. 16 rounds start -> tracked -> stop, on production build and on dev server
  for (const [name, url] of [['prod', previewUrl], ['dev', devUrl]]) {
    p = await openPage(url, 'canvas');
    await p.waitFor(ready);
    const trials = [];
    for (let n = 1; n <= 16; n++) {
      await p.ev(clickText('เริ่มกล้อง'));
      const tracked = await p.waitFor(bothTracked, 30000);
      await sleep(600 + Math.random() * 800);
      const before = await p.ev(cards);
      await p.ev(clickText('หยุดกล้อง'));
      await sleep(1200);
      trials.push({ n, tracked, before, ...(await afterStop(p)) });
      if (n === 16) await p.shot(`desktop-after-stop-${name}.png`);
    }
    log(`B1.${name}`, { rounds: trials.length, trackedBeforeStop: trials.filter((t) => t.tracked && t.before.every((x) => x === 'ติดตามอยู่')).length, cleanAfterStop: trials.filter((t) => t.ok).length, bad: trials.filter((t) => !t.ok) });
    log(`B1.${name}.trials`, trials);
    // other stop paths: tab hidden, track ended by the system, reset-free
    for (const [label, act, undo] of [['hidden', hide, unhide], ['trackEnded', `__qa.tracks.at(-1).stop(); __qa.tracks.at(-1).dispatchEvent(new Event('ended'))`, '']]) {
      const res = [];
      for (let n = 0; n < 4; n++) {
        await p.ev(clickText('เริ่มกล้อง'));
        await p.waitFor(bothTracked, 30000);
        await sleep(600 + Math.random() * 800);
        await p.ev(act);
        await sleep(1200);
        const r = await afterStop(p);
        res.push({ ok: r.ok, error: (await p.ev(ui)).error });
        if (undo) await p.ev(undo);
      }
      log(`B1.${name}.${label}`, { clean: `${res.filter((r) => r.ok).length}/4`, error: res[0].error });
    }
    await send('Target.closeTarget', { targetId: p.targetId });
  }

  // C. dev: per-frame behaviour with scripted scenes
  p = await openPage(devUrl, 'canvas');
  await p.waitFor(ready);
  await p.ev(clickText('เริ่มกล้อง'));
  await p.waitFor(live, 30000);
  await sleep(1500);
  log('C.publishedFrameFrozen(__ht.getLatest)', await p.ev(`(() => { const f = window.__ht.getLatest(); return { frame: Object.isFrozen(f), metrics: Object.isFrozen(f.metrics), landmarks: Object.isFrozen(f.left.landmarks) }; })()`));
  let rows = await p.ev(record(2000));
  log('C.twoHands', { frames: rows.length, L: transitions(rows, 'L'), R: transitions(rows, 'R') });
  rows = await p.ev(record(2500, `__qa.scene='one';`));
  log('C.oneHand', { L: transitions(rows, 'L'), R: transitions(rows, 'R') });
  await p.ev(`__qa.scene='two'`);
  await sleep(1500);
  for (const gap of [200, 1000]) {
    for (let n = 1; n <= 3; n++) {
      rows = await p.ev(record(gap + 1500, `setTimeout(()=>{__qa.scene='blank'; setTimeout(()=>{__qa.scene='two'}, ${gap})}, 300);`));
      log(`C.occlusion${gap}ms#${n}`, { L: transitions(rows, 'L').map((x) => x.t + ':' + x.v), R: transitions(rows, 'R').map((x) => x.t + ':' + x.v) });
      await sleep(800);
    }
  }
  for (const scene of ['cross', 'crossOverlap']) {
    for (let n = 1; n <= 3; n++) {
      await p.ev('window.__ht.stop()');
      await p.ev(`__qa.scene='${scene}'; __qa.t = performance.now() + 1e9`);
      await sleep(400);
      await p.ev('window.__ht.start()');
      await p.waitFor(live, 15000);
      await sleep(1000);
      rows = await p.ev(record(3500, `__qa.t = performance.now() + 300;`));
      const pick = (r) => ({ L: r.L, R: r.R });
      log(`C.${scene}#${n}`, { start: pick(rows[0]), end: pick(rows.at(-1)), L: transitions(rows, 'L').map((x) => x.t + ':' + x.v), R: transitions(rows, 'R').map((x) => x.t + ':' + x.v) });
    }
  }
  await p.ev('window.__ht.stop()');
  await p.ev(`__qa.scene='two'`);

  // E1. S2 / Stop while the permission prompt is still open (getUserMedia held)
  for (const [label, act] of [['hidden', hide], ['stopButton', clickText('หยุดกล้อง')]]) {
    await p.ev(`__qa.hold = true; __qa.release = null`);
    await p.ev(clickText('เริ่มกล้อง'));
    await p.waitFor('!!__qa.release', 10000);
    await p.ev(act);
    await sleep(500);
    await p.ev(`__qa.hold = false; __qa.release()`);
    await sleep(1500);
    u = await p.ev(ui);
    const t = await p.ev(trackState);
    log(`E1.pendingPermission.${label}`, { status: u.status, error: u.error, lastTrack: t.tracks.at(-1), liveTracks: t.tracks.filter((x) => x === 'live').length, srcObject: t.srcObject });
    if (label === 'hidden') await p.ev(unhide);
  }

  // E2. frame size changes while running (rotate emulation)
  await p.ev(clickText('เริ่มกล้อง'));
  await p.waitFor(live, 15000);
  await sleep(1000);
  const ids = `(() => { const f = window.__ht.getLatest(); return { ids: [f.left.trackId, f.right.trackId], states: [f.left.state, f.right.state], size: [f.frameWidth, f.frameHeight] }; })()`;
  const before = await p.ev(ids);
  await p.ev(`__qa.canvas.width = 960; __qa.canvas.height = 540`);
  await sleep(2000);
  u = await p.ev(ui);
  log('E2.resize', { before, after: await p.ev(ids), cameraText: u.metrics['กล้อง'], error: u.error });
  await p.ev(`__qa.canvas.width = 1280; __qa.canvas.height = 720`);
  await sleep(1500);

  // E3. GL context lost while running (runtime GPU failure emulation)
  const delegateBefore = await p.ev(`window.__ht.delegate`);
  const lost = await p.ev(`__qa.gl.filter(g => !g.isContextLost()).map(g => { const x = g.getExtension('WEBGL_lose_context'); x?.loseContext(); return !!x; }).length`);
  await sleep(6000);
  u = await p.ev(ui);
  log('E3.contextLost', { delegateBefore, contextsLost: lost, delegateAfter: await p.ev(`window.__ht.delegate`), status: u.status, error: u.error, left: u.left, right: u.right, delegateText: u.metrics['Delegate'], errors: u.metrics['Reject / ts fix / error'], inferenceFps: u.metrics['Inference FPS'] });
  await p.shot('desktop-gl-context-lost.png');
  await p.ev(clickText('หยุดกล้อง'));
  await sleep(1000);
  await p.ev(clickText('เริ่มกล้อง'));
  const back = await p.waitFor(bothTracked, 15000);
  u = await p.ev(ui);
  log('E3.afterRestart', { trackedAgain: back, status: u.status, error: u.error, left: u.left, delegateText: u.metrics['Delegate'] });
  await send('Target.closeTarget', { targetId: p.targetId });

  // E4. no GPU for MediaPipe at start-up (production build)
  p = await openPage(previewUrl, 'canvas', { noGpu: true });
  const r4 = await p.waitFor(ready, 60000);
  await p.ev(clickText('เริ่มกล้อง'));
  const t4 = await p.waitFor(bothTracked, 30000);
  u = await p.ev(ui);
  log('E4.noGpuAtStartup', { ready: r4, tracked: t4, status: u.status, error: u.error, delegateText: u.metrics['Delegate'], inferenceMs: u.metrics['Inference ms (p50 / p95)'] });
} catch (e) {
  log('harnessError', String(e.stack ?? e));
} finally {
  log('consoleAndNetFailures', [...new Set(consoleLines)].slice(0, 40));
  log('allNonLocalUrls', [...new Set(requests.filter((r) => /^https?:/.test(r.url) && !/^https:\/\/localhost[:/]/.test(r.url)).map((r) => `${r.method} ${r.url}`))]);
  writeFileSync(join(outDir, 'desktop-recheck.json'), JSON.stringify(results, null, 2));
  chrome.kill();
  ws.close();
  process.exit(0);
}

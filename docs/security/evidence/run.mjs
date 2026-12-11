// Security runtime checks against `vite preview` (production dist) over CDP.
// Usage: node run.mjs <chromeExe> <url> <scenario> [waitMs]
// Scenarios:
//   network   : load page only, record every request for waitMs (default 70000, >60s MediaPipe log flush)
//   denied    : camera permission denied -> click start -> read error, check no live tracks
//   nonrear   : fake camera (facingMode unknown) -> click start -> must be rejected, tracks ended
//   lifecycle : spoof facingMode=environment, then: stop button / hidden / pagehide / track ended / hide-during-prompt
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [chrome, url, scenario, waitArg] = process.argv.slice(2);
const port = 9444;
const profile = mkdtempSync(join(tmpdir(), 'ht-sec-'));
const fakeUi = scenario !== 'denied';
const args = [
  `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
  '--use-fake-device-for-media-stream', ...(fakeUi ? ['--use-fake-ui-for-media-stream'] : []),
  // local self-signed cert from @vitejs/plugin-basic-ssl on our own preview server only
  '--ignore-certificate-errors', '--headless=new', '--window-size=1200,800', 'about:blank',
];
const proc = spawn(chrome, args, { stdio: 'ignore' });
import { execFileSync } from 'node:child_process';
const killOwn = () => { try { execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* already gone */ } };
process.stderr.write(`[run] own chrome pid ${proc.pid}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
for (let i = 0; i < 60 && !ws; i++) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = list.find((t) => t.type === 'page');
    if (page) {
      const w = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise((r, j) => { w.addEventListener('open', r); w.addEventListener('error', j); });
      ws = w;
    }
  } catch { /* not up */ }
  if (!ws) await sleep(250);
}
setTimeout(() => { console.log(JSON.stringify({ scenario, timeout: true })); killOwn(); process.exit(2); }, 150000);
let id = 0;
const pending = new Map();
const requests = [];
const consoleLines = [];
let docHeaders = null;
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Network.requestWillBeSent') requests.push({ t: Math.round(performance.now()), method: m.params.request.method, url: m.params.request.url.slice(0, 120), type: m.params.type });
  if (m.method === 'Network.responseReceived' && m.params.type === 'Document') docHeaders = m.params.response.headers;
  if (m.method === 'Network.loadingFailed') requests.push({ t: Math.round(performance.now()), failed: m.params.errorText, blocked: m.params.blockedReason ?? null, id: m.params.requestId });
  if (m.method === 'Runtime.consoleAPICalled') consoleLines.push(`${m.params.type}: ${m.params.args.map((a) => a.value ?? a.description).join(' ').slice(0, 200)}`);
  if (m.method === 'Runtime.exceptionThrown') consoleLines.push(`exception: ${m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text}`);
});
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;

await send('Network.enable');
await send('Runtime.enable');
await send('Page.enable');

// Test hook: record every track the page gets, optionally spoof facingMode and delay getUserMedia.
const spoof = ['lifecycle', 'telemetry', 'csp'].includes(scenario);
const CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self'; img-src 'self' data: blob:; style-src 'self'; media-src 'self' blob: mediastream:; font-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'";
if (scenario === 'csp') {
  await send('Fetch.enable', { patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Response' }] });
  ws.addEventListener('message', async (e) => {
    const m = JSON.parse(e.data);
    if (m.method !== 'Fetch.requestPaused') return;
    const body = (await send('Fetch.getResponseBody', { requestId: m.params.requestId })).result;
    const headers = (m.params.responseHeaders ?? []).concat([{ name: 'Content-Security-Policy', value: CSP }]);
    await send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: m.params.responseStatusCode, responseHeaders: headers, body: body.body });
  });
}
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.method === 'Network.requestWillBeSent' && !m.params.request.url.startsWith('https://localhost')) {
    const pd = m.params.request.postData ?? '';
    requests.push({ crossOriginPost: m.params.request.url, hasPostData: !!m.params.request.hasPostData, postDataChars: pd.length, headers: Object.keys(m.params.request.headers) });
  }
});
await send('Page.addScriptToEvaluateOnNewDocument', { source: `
  window.__sec = { tracks: [], gumDelay: 0, throwRvfc: false };
  { const r = HTMLVideoElement.prototype.requestVideoFrameCallback; HTMLVideoElement.prototype.requestVideoFrameCallback = function (cb) { if (window.__sec.throwRvfc) { window.__sec.throwRvfc = false; throw new Error('injected scheduler failure'); } return r.call(this, cb); }; }
  window.__cspv = [];
  document.addEventListener('securitypolicyviolation', e => window.__cspv.push(e.effectiveDirective + ' ' + e.blockedURI));
  const md = navigator.mediaDevices;
  if (md) {
    const orig = md.getUserMedia.bind(md);
    md.getUserMedia = async (c) => {
      const s = await orig(c);
      if (window.__sec.gumDelay) await new Promise(r => setTimeout(r, window.__sec.gumDelay));
      for (const t of s.getTracks()) window.__sec.tracks.push(t);
      return s;
    };
  }
  ${spoof ? `const g = MediaStreamTrack.prototype.getSettings;
  MediaStreamTrack.prototype.getSettings = function () { return { ...g.call(this), facingMode: 'environment' }; };` : ''}
` });

if (scenario === 'denied') {
  const origin = new URL(url).origin;
  await send('Browser.setPermission', { permission: { name: 'videoCapture' }, setting: 'denied', origin });
}

await send('Page.navigate', { url });
const out = { scenario };
const tracks = () => ev(`window.__sec.tracks.map(t => t.readyState)`);
const errText = () => ev(`document.querySelector('.error')?.textContent ?? null`);
const waitReady = async () => { for (let i = 0; i < 120; i++) { if (await ev(`!!document.querySelector('.btn.primary') && !document.querySelector('.btn.primary').disabled`)) return true; await sleep(250); } return false; };
const clickStart = () => ev(`document.querySelector('.btn.primary').click(), true`);
const clickStop = () => ev(`[...document.querySelectorAll('button')].find(b => b.textContent === 'หยุดกล้อง').click(), true`);

if (scenario === 'telemetry' || scenario === 'csp') {
  // telemetry: camera running (spoofed rear) for waitMs, capture POST body of any cross-origin request.
  // csp: same, but the document response gets the recommended CSP header injected (app files untouched).
  out.ready = await waitReady();
  await clickStart(); await sleep(1500);
  out.tracksAfterStart = await tracks();
  out.status = await ev(`document.querySelector('.pill')?.textContent`);
  await sleep(Number(waitArg ?? 65000));
  out.handsSeenStatus = await ev(`document.querySelector('.pill')?.textContent`);
  out.error = await errText();
  out.cspViolations = await ev(`window.__cspv ?? []`);
} else if (scenario === 'network') {
  await sleep(Number(waitArg ?? 70000));
  out.ready = await ev(`!document.querySelector('.btn.primary').disabled`);
} else {
  out.ready = await waitReady();
  out.devToggle = await ev(`document.body.innerText.includes('DEV:')`);
  out.devHandle = await ev(`typeof window.__ht`);
  if (scenario === 'denied' || scenario === 'nonrear') {
    await clickStart();
    await sleep(2500);
    out.error = await errText();
    out.tracks = await tracks();
    out.videoSrc = await ev(`document.getElementById('video').srcObject === null ? 'null' : 'set'`);
  } else if (scenario === 'lifecycle') {
    // 1. stop button
    await clickStart(); await sleep(2000);
    out.a_afterStart = await tracks();
    await clickStop(); await sleep(300);
    out.a_afterStopButton = await tracks();
    // 2. tab hidden
    await clickStart(); await sleep(2000);
    await ev(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); true`);
    await sleep(300);
    out.b_afterHidden = await tracks();
    await ev(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); document.dispatchEvent(new Event('visibilitychange')); true`);
    await sleep(500);
    out.b_autoRestartedAfterVisible = (await tracks()).filter((s) => s === 'live').length;
    // 3. pagehide
    await clickStart(); await sleep(2000);
    await ev(`window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false })); true`);
    await sleep(300);
    out.c_afterPagehide = await tracks();
    // 4. track ended from outside (device lost / permission revoked)
    await clickStart(); await sleep(2000);
    await ev(`window.__sec.tracks.at(-1).dispatchEvent(new Event('ended')); true`);
    await sleep(300);
    out.d_afterTrackEnded = await tracks();
    out.d_error = await errText();
    out.d_srcObject = await ev(`document.getElementById('video').srcObject === null ? 'null' : 'set'`);
    // 5. tab hidden WHILE getUserMedia is still pending (permission prompt / device open)
    await ev(`window.__sec.gumDelay = 1500; true`);
    await clickStart(); await sleep(300);
    await ev(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); true`);
    await sleep(2500);
    out.e_hiddenDuringPrompt_tracks = await tracks();
    out.e_documentHidden = await ev(`document.hidden`);
    // reset hidden, 6. pagehide during pending getUserMedia
    await ev(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); true`);
    await clickStart(); await sleep(300);
    await ev(`window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false })); true`);
    await sleep(2500);
    out.f_pagehideDuringPrompt_lastTrack = (await tracks()).at(-1);
    out.f_error = await errText();
    // 7. S3: failure right after camera.start() resolved (scheduler.start throws)
    await ev(`window.__sec.gumDelay = 0; window.__sec.throwRvfc = true; true`);
    await clickStart(); await sleep(2500);
    out.g_s3_lastTrack = (await tracks()).at(-1);
    out.g_s3_error = await errText();
    out.g_s3_srcObject = await ev(`document.getElementById('video').srcObject === null ? 'null' : 'set'`);
    out.g_s3_stopButtonVisible = await ev(`![...document.querySelectorAll('button')].find(b => b.textContent === 'หยุดกล้อง').hidden`);
    out.e_stopButtonVisible = await ev(`![...document.querySelectorAll('button')].find(b => b.textContent === 'หยุดกล้อง').hidden`);
  }
}
out.docHeaders = docHeaders && Object.fromEntries(Object.entries(docHeaders).filter(([k]) => /security|policy|options/i.test(k)));
out.requests = requests;
out.console = consoleLines.slice(0, 30);
console.log(JSON.stringify(out, null, 1));
ws.close();
killOwn();
await sleep(500);
try { rmSync(profile, { recursive: true, force: true }); } catch { /* chrome may still hold files */ }
process.exit(0);

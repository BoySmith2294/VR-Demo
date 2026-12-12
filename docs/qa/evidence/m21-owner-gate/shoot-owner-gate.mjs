// ขั้น 21 evidence: other people's hands are kept out. DEV server, camera off, raw detections through
// __ht.feedDetections -> owner gate -> real tracker -> scene. Headless Chrome. Not a real camera.
// usage: node shoot-owner-gate.mjs <devUrl> <outDir>
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [devUrl, outDir] = process.argv.slice(2);
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9385;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(join(tmpdir(), 'm21-'));
const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmp, 'profile')}`, '--headless=new',
  '--no-first-run', '--ignore-certificate-errors', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost',
  '--window-size=1280,800', 'about:blank',
], { stdio: 'ignore' });
const R = { chromePid: chrome.pid, shots: [], checks: {} };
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
  const boot = async () => {
    for (let i = 0; i < 300; i++) {
      if (await ev(`!!(window.__ht && __ht.feedDetections)`).catch(() => false)) break;
      await sleep(200);
    }
    await ev(`(async () => {
      const fx = await import('/tests/fixtures/synthetic-hand.js');
      const { computePalmCenter } = await import('/src/core/contract/index.js');
      document.getElementById('empty').hidden = true;
      const det = (wx, wy, size, hand) => {
        const lm0 = fx.makeHand('open', { hand, size, cx: 0.5, cy: 0.5 });
        const landmarks = lm0.map((p) => ({ x: p.x - lm0[0].x + wx, y: p.y - lm0[0].y + wy, z: p.z }));
        return { sourceIndex: 0, landmarks, worldLandmarks: null, handedness: hand, handednessScore: 0.95, wrist: landmarks[0], palmCenter: computePalmCenter(landmarks) };
      };
      let id = 1;
      /** frames of detections: mine = the user's right hand; others = list of [wx, wy, size, hand] */
      window.__run = async (n, others) => {
        let out;
        for (let k = 0; k < n; k++) {
          const ts = performance.now();
          const dets = [det(0.58, 0.82, 0.12, 'Right'), ...others.map((o) => det(...o))];
          out = __ht.feedDetections(dets, { frameId: id++, timestampMs: ts, sourceTimeMs: ts, sourceTimeKind: 'callback', frameWidth: 1280, frameHeight: 720 });
          await new Promise((r) => setTimeout(r, 33));
        }
        return { right: out.right.isObserved, left: out.left.isObserved, leftState: out.left.state, gate: __ht.getOwnerGate(), visible: __ht.vr.visibleHands() };
      };
    })()`);
  };
  await send('Page.navigate', { url: devUrl }, S);
  await boot();
  // 1) the user's hand alone
  R.checks.alone = await ev(`__run(20, [])`);
  // 2) a person further away puts a hand up (small), and a hand waves in at the top
  R.checks.withStrangers = await ev(`__run(30, [[0.3, 0.5, 0.04, 'Left'], [0.78, 0.14, 0.09, 'Left']])`);
  await shot('o1-strangers-ignored.png');
  // 3) the user's own other hand from below still comes in
  R.checks.ownOtherHand = await ev(`__run(20, [[0.3, 0.5, 0.04, 'Left'], [0.28, 0.85, 0.115, 'Left']])`);
  await shot('o2-own-two-hands.png');
  R.pageErrors = pageErrors;
} catch (e) {
  R.error = String(e.stack ?? e);
} finally {
  writeFileSync(join(outDir, 'result.json'), JSON.stringify(R, null, 2));
  console.log(JSON.stringify(R, null, 1));
  chrome.kill();
}






// ขั้น 22 evidence: ด่านกายวิภาค (โครงกระดูก). DEV server, camera off, synthetic hands through __ht.feed and the
// real gesture engine. Headless Chrome. Not a real hand, not a real phone.
// usage: node shoot-anatomy.mjs <devUrl> <outDir>
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [devUrl, outDir] = process.argv.slice(2);
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9386;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(join(tmpdir(), 'm22-'));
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
  const requests = [];
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id) {
      const p = P.get(m.id);
      P.delete(m.id);
      m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
    } else if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    else if (m.method === 'Network.requestWillBeSent') requests.push({ url: m.params.request.url, t: Date.now() });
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
  await send('Network.enable', {}, S);
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, S);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const shot = async (name) => {
    await sleep(150);
    const { data } = await send('Page.captureScreenshot', { format: 'png' }, S);
    writeFileSync(join(outDir, name), Buffer.from(data, 'base64'));
    R.shots.push(name);
  };
  const boot = async () => {
    for (let i = 0; i < 300; i++) {
      if (await ev(`!!(window.__ht && __ht.vr && __ht.vr.anatomy)`).catch(() => false)) break;
      await sleep(200);
    }
    await ev(`(async () => {
      const fx = await import('/tests/fixtures/synthetic-hand.js');
      document.getElementById('empty').hidden = true;
      let frameId = 1;
      const at = (pose, nx, ny) => {
        const lm = fx.makeHand(pose, { hand: 'Right', size: 0.16, cx: 0.5, cy: 0.55 });
        const ax = 0.7 * lm[5].x + 0.3 * lm[0].x, ay = 0.7 * lm[5].y + 0.3 * lm[0].y;
        return lm.map((p) => ({ x: p.x + nx - ax, y: p.y + ny - ay, z: p.z }));
      };
      window.__pos = { x: 0.62, y: 0.68 };
      window.__feed = async (pose, where, ms) => {
        const t0 = performance.now();
        for (;;) {
          const k = Math.min(1, (performance.now() - t0) / ms);
          const p = typeof where === 'function' ? where(k) : where ?? window.__pos;
          if (p) window.__pos = p;
          const ts = performance.now();
          const right = fx.makeHandOutput('Right', 'TRACKED', at(pose, window.__pos.x, window.__pos.y), { trackId: 1, timestampMs: ts });
          __ht.feed(fx.makeFrame(ts, { right, frameId: frameId++ }));
          if (k >= 1) break;
          await new Promise((res) => setTimeout(res, 33));
        }
      };
      /** aim the open hand's ray at a thing (the solve depends on where the hand is, so repeat) */
      window.__aimAt = async (kind, id) => {
        for (let k = 0; k < 4; k++) {
          const a = __ht.vr.aimFrame(kind, id, 'Right');
          if (!a) return null;
          await __feed('open', a, 200);
        }
        return __ht.vr.getCursors().Right.hover;
      };
    })()`);
  };
  const A = () => ev(`__ht.vr.anatomy.getState()`);
  await send('Page.navigate', { url: devUrl }, S);
  await boot();
  await ev(`__feed('open', null, 400)`);
  R.checks.glbBeforeEnter = requests.filter((r) => /skeleton\.glb|GLTFLoader|anatomy-stage/.test(r.url)).map((r) => r.url);
  R.checks.menuAtStart = await ev(`__ht.vr.getMenu().items.map((i) => i.id)`);
  // 1) enter from the bar
  R.checks.hoverAnatomyButton = await ev(`__aimAt('menu', 'anatomy')`);
  await ev(`__feed('pinch', null, 350)`);
  await ev(`__feed('open', null, 300)`);
  for (let i = 0; i < 100 && !(await A()).active; i++) await sleep(100);
  R.checks.afterEnter = { state: await A(), menu: await ev(`__ht.vr.getMenu().items.map((i) => i.id)`), panel: await ev(`__ht.vr.anatomy.panel()`), credit: await ev(`({ hidden: document.getElementById('model-credit').hidden, text: document.getElementById('model-credit').textContent })`) };
  R.checks.glbAfterEnter = requests.filter((r) => /skeleton\.glb|GLTFLoader|anatomy-stage/.test(r.url)).map((r) => r.url);
  await ev(`__feed('open', { x: 0.75, y: 0.85 }, 300)`);
  await shot('a1-entered.png');
  // 2) point at a bone: highlight + name tag
  R.checks.pointFemur = await ev(`__aimAt('bone', 'femur_l')`);
  R.checks.tag = await ev(`__ht.vr.anatomy.tag()`);
  await shot('a2-point-name.png');
  // 3) pinch: select, card
  await ev(`__feed('pinch', null, 350)`);
  await ev(`__feed('open', null, 300)`);
  R.checks.afterPinch = { selected: (await A()).selected, panel: await ev(`__ht.vr.anatomy.panel()`) };
  await shot('a3-pinch-card.png');
  // 4) fist on the stand, move right: turn; open palm: stop
  R.checks.pointStand = await ev(`__aimAt('stand', 'stand')`);
  const p0 = await ev(`__pos`);
  await ev(`__feed('fist', null, 400)`);
  R.checks.turningAfterFist = (await A()).turning;
  await ev(`__feed('fist', (k) => ({ x: ${p0.x} + 0.12 * k, y: ${p0.y} }), 900)`);
  R.checks.yawWhileTurning = await ev(`__ht.vr.anatomy.yaw()`);
  await shot('a4-fist-turn.png');
  await ev(`__feed('open', null, 400)`);
  const y1 = await ev(`__ht.vr.anatomy.yaw()`);
  await ev(`__feed('open', (k) => ({ x: ${p0.x} + 0.12 - 0.1 * k, y: ${p0.y} }), 500)`);
  R.checks.afterOpenPalm = { turning: (await A()).turning, yawAtRelease: y1, yawAfterMovingOpenHand: await ev(`__ht.vr.anatomy.yaw()`), menuOpen: await ev(`__ht.vr.getMenu().open`) };
  // reset angle from the bar
  await ev(`__aimAt('menu', 'anat_reset')`);
  await ev(`__feed('pinch', null, 350)`);
  await ev(`__feed('open', null, 300)`);
  R.checks.yawAfterReset = await ev(`__ht.vr.anatomy.yaw()`);
  // group button once: skull only (shot), then cycle back to all
  await ev(`__aimAt('menu', 'anat_group')`);
  await ev(`__feed('pinch', null, 350)`);
  await ev(`__feed('open', null, 300)`);
  R.checks.groupAfterOne = (await A()).group;
  await ev(`__feed('open', { x: 0.75, y: 0.85 }, 300)`);
  await shot('a5-group-skull.png');
  for (let i = 0; i < 5; i++) {
    await ev(`__aimAt('menu', 'anat_group')`);
    await ev(`__feed('pinch', null, 350)`);
    await ev(`__feed('open', null, 300)`);
  }
  R.checks.groupBack = (await A()).group;
  // 5) quiz: start, find a bone with the asked name (turning the skeleton if it is hidden behind another), pinch
  await ev(`__aimAt('menu', 'anat_quiz')`);
  await ev(`__feed('pinch', null, 350)`);
  await ev(`__feed('open', null, 300)`);
  const asked = await ev(`__ht.vr.anatomy.question()`);
  R.checks.quizAsked = asked;
  const ids = await ev(`__ht.vr.anatomy.bones().filter((b) => b.nameBase === ${JSON.stringify(asked)}).map((b) => b.id)`);
  let hit = null;
  for (let turn = 0; turn < 4 && !hit; turn++) {
    for (const id of ids) {
      const h = await ev(`__aimAt('bone', ${JSON.stringify(id)})`);
      if (h?.kind === 'bone' && h.id === id) {
        hit = id;
        break;
      }
    }
    if (!hit) {
      // turn a quarter with a fist on the stand
      await ev(`__aimAt('stand', 'stand')`);
      const q = await ev(`__pos`);
      await ev(`__feed('fist', null, 400)`);
      await ev(`__feed('fist', (k) => ({ x: ${q.x} + 0.15 * k, y: ${q.y} }), 700)`);
      await ev(`__feed('open', null, 400)`);
      (R.checks.quizTurns ??= []).push(await ev(`__ht.vr.anatomy.yaw()`));
    }
  }
  R.checks.quizAimed = hit;
  await shot('a6-quiz-aim.png');
  await ev(`__feed('pinch', null, 350)`);
  await ev(`__feed('open', null, 300)`);
  R.checks.afterAnswer = { quiz: (await A()).quiz, panel: await ev(`__ht.vr.anatomy.panel()`) };
  await shot('a7-quiz-correct.png');
  // 6) exit
  await ev(`__aimAt('menu', 'anat_exit')`);
  await ev(`__feed('pinch', null, 350)`);
  await ev(`__feed('open', { x: 0.75, y: 0.85 }, 400)`);
  R.checks.afterExit = { state: await A(), menu: await ev(`__ht.vr.getMenu().items.map((i) => i.id)`), targets: await ev(`__ht.vr.getTargets().length`), credit: await ev(`document.getElementById('model-credit').hidden`) };
  await shot('a8-exited.png');
  // 7) phone portrait: enter and point at a bone
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, S);
  await send('Page.reload', {}, S);
  await sleep(500);
  await boot();
  await ev(`__feed('open', { x: 0.6, y: 0.7 }, 400)`);
  await ev(`__aimAt('menu', 'anatomy')`);
  await ev(`__feed('pinch', null, 350)`);
  await ev(`__feed('open', null, 300)`);
  for (let i = 0; i < 100 && !(await A()).active; i++) await sleep(100);
  R.checks.portraitMenu = await ev(`__ht.vr.getMenu().items.map((i) => ({ id: i.id, x: Math.round(i.screen[0]), y: Math.round(i.screen[1]) }))`);
  R.checks.portraitPoint = await ev(`__aimAt('bone', 'frontal_bone')`);
  R.checks.portraitTag = await ev(`__ht.vr.anatomy.tag()`);
  await ev(`__feed('pinch', null, 350)`);
  await ev(`__feed('open', null, 300)`);
  R.checks.portraitSelected = (await A()).selected;
  await shot('a9-portrait.png');
  R.offOrigin = [...new Set(requests.map((r) => new URL(r.url).origin))].filter((o) => !o.includes('localhost') && !o.startsWith('data:'));
  R.pageErrors = pageErrors;
} catch (e) {
  R.error = String(e.stack ?? e);
} finally {
  writeFileSync(join(outDir, 'result.json'), JSON.stringify(R, null, 2));
  console.log(JSON.stringify(R, null, 1));
  chrome.kill();
}

// ขั้น 27 evidence: a pinch right on a box / bone takes it, the index finger presses menu buttons. DEV server,
// synthetic hands as raw detections through __ht.feedDetections (owner gate -> real tracker -> gesture engine -> scene)
// at ~15 fps, every 9th frame missed. Headless Chrome. Not a real hand, not a real phone.
// usage: node shoot-direct.mjs <devUrl> <outDir>
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [devUrl, outDir] = process.argv.slice(2);
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9389;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(join(tmpdir(), 'm27-'));
const chrome = spawn(CHROME, [
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(tmp, 'profile')}`, '--headless=new',
  '--no-first-run', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--ignore-certificate-errors', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost',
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
      const { computePalmCenter } = await import('/src/core/contract/index.js');
      document.getElementById('empty').hidden = true;
      const D = (a, b) => Math.hypot((a.x - b.x) * 16 / 9, a.y - b.y);
      const shape = (pose) => {
        const lm = fx.makeHand(pose === 'pinch' ? 'pinch' : pose, { hand: 'Right', size: 0.16, cx: 0.5, cy: 0.55, ...(pose === 'pinch' ? { pinchGap: 0 } : {}) });
        if (pose === 'pinch') { // fingertip points of a real touching pinch: 0.28 palm widths apart
          const palm = Math.max(D(lm[5], lm[17]), 0.7 * D(lm[0], lm[9]));
          lm[4] = { ...lm[8], y: lm[8].y + 0.28 * palm };
        }
        return lm;
      };
      const shapes = { open: shape('open'), pinch: shape('pinch'), fist: shape('fist'), point: shape('point') };
      const turn = (lm, deg) => { const t = deg * Math.PI / 180, c = lm[9]; return lm.map((p) => { const x = (p.x - c.x) * 16 / 9, y = p.y - c.y; return { x: c.x + (x * Math.cos(t) - y * Math.sin(t)) * 9 / 16, y: c.y + x * Math.sin(t) + y * Math.cos(t), z: p.z }; }); };
      for (const k of ['open', 'pinch', 'point']) shapes[k + 'Side'] = turn(shapes[k], -60);
      let id = 1, n = 0;
      window.__pos = { x: 0.62, y: 0.68 };
      window.__clean = false;
      window.__missNow = false;
      window.__left = null; // (k) => ({pose, x, y}) while a left hand is in view
      window.__feed = async (pose, where, frames) => {
        for (let k = 1; k <= frames; k++) {
          const to = typeof where === 'function' ? where(k / frames) : where;
          if (to) window.__pos = to;
          const hands = [['Right', pose, __pos]];
          const l = window.__left?.(k / frames);
          if (l) hands.push(['Left', l.pose, l]);
          const j = () => (Math.random() - 0.5) * 0.003;
          const place = (side, ps, to) => {
            const lm = shapes[ps].map((p) => (side === 'Left' ? { ...p, x: 1 - p.x } : p));
            const ax = 0.7 * lm[5].x + 0.3 * lm[0].x, ay = 0.7 * lm[5].y + 0.3 * lm[0].y;
            return lm.map((p) => ({ x: p.x + to.x - ax + j(), y: p.y + to.y - ay + j(), z: p.z }));
          };
          const ts = performance.now();
          n++;
          const miss = window.__missNow || (!window.__clean && n % 9 === 0);
          const dets = miss ? [] : hands.map(([side, ps, to], i) => {
            const landmarks = place(side, ps, to);
            return { sourceIndex: i, landmarks, worldLandmarks: null, handedness: side, handednessScore: 0.95, wrist: landmarks[0], palmCenter: computePalmCenter(landmarks) };
          });
          __ht.feedDetections(dets, { frameId: id++, timestampMs: ts, sourceTimeMs: ts, sourceTimeKind: 'callback', frameWidth: 1280, frameHeight: 720 });
          await new Promise((res) => setTimeout(res, 66));
        }
      };
      // fingertips (part: pinchAt = where they meet, tipAt = index tip) over a thing on screen
      const worldOf = (kind, id) => {
        const v = __ht.vr, m = v.getMenu();
        if (kind === 'menu') return m.items.find((i) => i.id === id)?.world;
        if (kind === 'target') return v.getTargets().find((i) => i.id === id)?.world;
        return v.anatomy.world(kind, id);
      };
      window.__over = async (kind, id, pose, part) => {
        for (let k = 0; k < 4; k++) {
          const w = worldOf(kind, id), c = __ht.vr.getCursors().Right;
          if (!w || !c?.screen) { await __feed(pose, null, 1); continue; }
          const g = __ht.vr.worldToScreen(w);
          await __feed(pose, __ht.vr.screenToFrame(c.screen[0] + g[0] - c[part][0], c.screen[1] + g[1] - c[part][1]), k ? 2 : 3);
        }
        if (!__ht.vr.getCursors().Right?.hover) await __feed(pose, null, 1);
        const c = __ht.vr.getCursors().Right;
        return { hover: c.hover, direct: c.direct, anchorY: window.__pos.y };
      };
      /** where the index tip must go, without going there with a pointing hand: measured with an open one away from it */
      window.__pokeAt = async (id) => {
        await __feed('open', { x: 0.5, y: 0.45 }, 6);
        const g = __ht.vr.worldToScreen(worldOf('menu', id));
        await __feed('point', null, 3);
        let c = __ht.vr.getCursors().Right;
        while (!c?.screen) { await __feed('point', null, 1); c = __ht.vr.getCursors().Right; }
        return __ht.vr.screenToFrame(c.screen[0] + g[0] - c.tipAt[0], c.screen[1] + g[1] - c.tipAt[1]);
      };
    })()`);
  };
  const C = R.checks;
  await send('Page.navigate', { url: devUrl }, S);
  await boot();
  await ev(`__feed('open', null, 8)`);
  const stats = () => ev(`(() => { const s = __ht.vr.getStats(); return { shoot: s.shoot, grab: s.grab, release: s.release, miss: s.miss, dropsByLoss: s.dropsByLoss, menuPicks: s.menuPicks, menuMoves: s.menuMoves, pinchStarts: __ht.getGestureMetrics().starts.pinch, menuToggles: s.menuToggles, p50: s.latencyP50 }; })()`);
  const state = () => ev(`(() => { const s = __ht.vr.getState(); return { held: s.held.Right ?? null, menuOpen: s.menuOpen }; })()`);
  const cursor = () => ev(`(() => { const c = __ht.vr.getCursors().Right; return { hover: c.hover, direct: c.direct, poke: c.poke }; })()`);
  /** finger to the button, rest there ~0.55 s, away again: how many buttons were pressed */
  const poke = async (id, frames = 8, name) => {
    const n = (await stats()).menuPicks;
    await ev(`(async () => { window.__to = await __pokeAt('${id}'); })()`);
    const to = await ev(`window.__to`);
    if (name) {
      await ev(`__feed('point', window.__to, 4)`);
      const [s0] = await Promise.all([cursor(), shot(name)]);
      R.checks[name] = s0;
    }
    await ev(`__feed('point', window.__to, ${frames})`);
    const picks = (await stats()).menuPicks - n;
    await ev(`__feed('open', { x: 0.5, y: 0.45 }, 5)`);
    return { id, picks, total: (await stats()).menuPicks - n, anchorY: +to.y.toFixed(2) };
  };
  const H = () => ev(`(() => { const h = __ht.vr.anatomy.handling(); return { holds: h.holds, turning: h.turning, pulled: h.pulled, scale: +h.scale.toFixed(2), distance: +h.distance.toFixed(2), position: h.position.map((v) => +v.toFixed(2)), yaw: +__ht.vr.anatomy.yaw().toFixed(2) }; })()`);
  const A = () => ev(`(() => { const s = __ht.vr.anatomy.getState(); return { selected: s.selected, holding: s.holding, quiz: s.quiz && { number: s.quiz.number, score: s.quiz.score, answered: s.quiz.answered } }; })()`);

  const tapOn = async (kind, id, side = '') => {
    const at = await ev(`__over('${kind}', '${id}', 'open${side}', 'pinchAt')`);
    const p0 = await ev(`__ht.vr.getCursors().Right.pinchAt`);
    await ev(`__feed('pinch${side}', null, 4)`);
    const closed = await cursor();
    const p1 = await ev(`__ht.vr.getCursors().Right.pinchAt`);
    closed.movedPx = Math.round(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]));
    await ev(`__feed('open${side}', null, 5)`);
    return { at, closed };
  };
  await shot('h0-start.png');
  // 1. boxes: pinch right on them, hand on its side (ray elsewhere)
  C.shoot = [];
  for (const side of ['', 'Side']) for (let i = 0; i < 5; i++) {
    const n = (await stats()).shoot;
    const t = await tapOn('target', `t${i}`, side);
    C.shoot.push({ id: `t${i}`, side, hover: t.at.hover?.id, direct: t.at.direct, shot: (await stats()).shoot - n });
    await sleep(500);
  }
  // 2. hold and carry one
  await ev(`__over('target', 't1', 'openSide', 'pinchAt')`);
  await shot('h1-fingers-on-box.png');
  await ev(`__feed('pinchSide', null, 9)`);
  C.held = (await state()).held;
  await ev(`(async () => { const p = { ...window.__pos }; await __feed('pinchSide', (k) => ({ x: p.x + (0.6 - p.x) * k, y: p.y + (0.35 - p.y) * k }), 14); await __feed('pinchSide', null, 4); })()`);
  C.carry = await ev(`(() => { const c = __ht.vr.getCursors().Right, b = __ht.vr.getTargets().find((t) => t.heldBy); return b && { id: b.id, offPx: Math.round(Math.hypot(b.screen[0] - c.pinchAt[0], b.screen[1] - c.pinchAt[1])) }; })()`);
  await shot('h2-carried.png');
  await ev(`__feed('openSide', null, 6)`);
  C.letGo = (await state()).held;
  // 3. index finger on the buttons
  C.poke = [];
  for (const id of ['sound', 'recenter', 'sound', 'relayout', 'sound', 'recenter', 'sound', 'relayout', 'sound', 'recenter']) C.poke.push(await poke(id));
  C.pokeStays = await poke('sound', 45); // 3 s on it: one press
  await poke('sound', 8, 'h3-poke.png');
  // 4. passing over all buttons in ~0.6 s, and an open hand resting on them
  let n0 = (await stats()).menuPicks;
  for (let k = 0; k < 6; k++) await ev(`(async () => { const a = await __pokeAt('recenter'); const b = await __pokeAt('close'); await __feed('point', { x: a.x - 0.12, y: a.y }, 1); await __feed('point', (k) => ({ x: a.x - 0.12 + (b.x - a.x + 0.24) * k, y: a.y }), 9); await __feed('open', { x: 0.5, y: 0.45 }, 4); })()`);
  C.sweepPresses = (await stats()).menuPicks - n0;
  n0 = (await stats()).menuPicks;
  await ev(`__over('menu', 'sound', 'open', 'tipAt')`);
  await ev(`__feed('open', null, 20)`);
  C.openHandPresses = (await stats()).menuPicks - n0;
  // 5. level: in by finger, +, bones by fingertips, out by finger
  const enter = async () => {
    const r = await poke('anatomy');
    for (let i = 0; i < 100 && !(await ev(`!!__ht.vr.anatomy.handling()`)); i++) await sleep(100);
    await sleep(1800);
    return r;
  };
  C.enter = await enter();
  C.bones = [];
  for (const id of ['frontal_bone', 'body_of_sternum', 'humerus_l', 'humerus_r', 'femur_l', 'femur_r', 'ulna_l', 'radius_r', 'clavicle_l']) {
    const t = await tapOn('bone', id, id.startsWith('humerus') ? 'Side' : '');
    C.bones.push({ id, hover: t.at.hover?.id, closed: t.closed.hover?.id, movedPx: t.closed.movedPx, selected: (await A()).selected });
    if (id === 'humerus_l') await shot('h4-bone.png');
  }
  // the dearest aim: fingers beside the head, so every probe around them misses (ms of JS per camera frame)
  C.frameMs = await ev(`(async () => {
    const w = __ht.vr.anatomy.world('bone', 'frontal_bone'), v = __ht.vr;
    const g = v.worldToScreen([w[0] + 0.17, w[1], w[2]]);
    for (let k = 0; k < 4; k++) { let c = v.getCursors().Right; while (!c?.screen) { await __feed('open', null, 1); c = v.getCursors().Right; } await __feed('open', v.screenToFrame(c.screen[0] + g[0] - c.pinchAt[0], c.screen[1] + g[1] - c.pinchAt[1]), 2); }
    const real = __ht.feedDetections, ms = [];
    __ht.feedDetections = (...a) => { const t = performance.now(); const r = real(...a); ms.push(performance.now() - t); return r; };
    await __feed('open', null, 40);
    __ht.feedDetections = real;
    ms.sort((a, b) => a - b);
    if (!v.getCursors().Right.hover) await __feed('open', null, 1);
    return { hover: v.getCursors().Right.hover?.kind, p50: +ms[20].toFixed(2), p95: +ms[38].toFixed(2) };
  })()`);
  C.near = [];
  for (let i = 0; i < 2; i++) { C.near.push({ ...(await poke('anat_near', 8, i ? undefined : 'h5-poke-level.png')), distance: (await sleep(600), await ev(`__feed('open', null, 2)`), (await H()).distance) }); }
  C.holdModel = [];
  for (const id of ['frontal_bone', 'body_of_sternum', 'humerus_l', 'humerus_r', 'clavicle_l']) {
    const at = await ev(`__over('bone', '${id}', 'open', 'pinchAt')`);
    await ev(`__feed('pinch', null, 9)`);
    C.holdModel.push({ id, hover: at.hover?.id, closed: (await cursor()).hover?.id, holding: (await A()).holding.Right });
    await ev(`__feed('open', null, 5)`);
  }
  C.reset = await poke('anat_reset');
  C.exit = await poke('anat_exit');
  C.left = !(await ev(`__ht.vr.anatomy.getState().active`));
  // 6. portrait phone
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, S);
  await send('Page.reload', {}, S);
  await sleep(1500);
  await boot();
  await ev(`__feed('open', null, 8)`);
  C.portraitPoke = [];
  for (const id of ['sound', 'recenter', 'sound', 'relayout']) C.portraitPoke.push(await poke(id, 8, id === 'recenter' ? 'h6-portrait-poke.png' : undefined));
  C.portraitShoot = [];
  for (let i = 0; i < 5; i++) {
    const n = (await stats()).shoot;
    const t = await tapOn('target', `t${i}`);
    C.portraitShoot.push({ id: `t${i}`, hover: t.at.hover?.id, shot: (await stats()).shoot - n });
    await sleep(500);
  }
  C.portraitEnter = await enter();
  C.portraitNear = await poke('anat_near');
  await sleep(1200);
  C.portraitLevel = [];
  for (const id of ['frontal_bone', 'body_of_sternum', 'humerus_l', 'humerus_r', 'clavicle_r', 'xiphoid_process']) { const t = await tapOn('bone', id); C.portraitLevel.push({ id, hover: t.at.hover?.id, closed: t.closed.hover?.id, movedPx: t.closed.movedPx, selected: (await A()).selected }); }
  await shot('h7-portrait-level.png');
  C.gestureErrors = await ev(`__ht.getGestureErrors()`);
  R.offOrigin = [...new Set(requests.map((r) => new URL(r.url).origin))].filter((o) => !o.includes('localhost') && !o.startsWith('data:'));
  R.pageErrors = pageErrors;
} catch (e) {
  R.error = String(e.stack ?? e);
} finally {
  writeFileSync(join(outDir, 'result.json'), JSON.stringify(R, null, 2));
  console.log(JSON.stringify(R, null, 1));
  chrome.kill();
}

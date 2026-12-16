// Start screen (ขั้น 28, design "แบบ C"): the VR world behind a glass panel with three steps on top:
// 1 pick a level, 2 open the camera, 3 calibrate the hand. User mode only; ?debug=1 keeps the old top bar.
// The step rules are a pure reducer (tested in node); the DOM part only draws what it returns.

/** @typedef {'cubes'|'anatomy'} Level */
/** @typedef {'level'|'camera'|'calib'|'hidden'} View */
/**
 * @typedef {{view: View, level: Level, fromStart: boolean, ready: boolean, running: boolean}} StartState
 * @typedef {{type: 'next'} | {type: 'back'} | {type: 'pick', level: Level} | {type: 'allow'}
 *   | {type: 'running', ready: boolean, running: boolean}
 *   | {type: 'calibration', phase: import('./calibration-flow.js').FlowPhase}} StartEvent
 * @typedef {{type: 'start'} | {type: 'play', level: Level}} StartEffect
 */

export const LEVELS = /** @type {const} */ ({
  cubes: { name: 'สนามทดลอง', sub: 'ลูกบาศก์ลอย 5 ชิ้น เหมาะกับครั้งแรก' },
  anatomy: { name: 'ด่านกายวิภาค', sub: 'โครงกระดูก หยิบ หมุน แยกชิ้น ตอบคำถาม' },
});

/** @returns {StartState} */
export function initialStartState() {
  return { view: 'level', level: 'cubes', fromStart: false, ready: false, running: false };
}

/**
 * @param {StartState} s @param {StartEvent} ev
 * @returns {{state: StartState, effects: StartEffect[]}}
 */
export function reduceStart(s, ev) {
  /** @type {StartEffect[]} */ const effects = [];
  let n = s;
  switch (ev.type) {
    case 'pick':
      if (s.view === 'level') n = { ...s, level: ev.level };
      break;
    case 'next':
      if (s.view === 'level') n = { ...s, view: 'camera' };
      break;
    case 'back':
      if (s.view === 'camera' && !s.running) n = { ...s, view: 'level', fromStart: false };
      break;
    case 'allow':
      if (s.view === 'camera' && s.ready && !s.running) {
        n = { ...s, fromStart: true };
        effects.push({ type: 'start' });
      }
      break;
    case 'running':
      n = { ...s, ready: ev.ready, running: ev.running };
      // Camera stopped mid-game or during calibration: back to the level choice. A failed open stays on
      // the camera step so the error box and the button are right there, and keeps fromStart: on a PC the
      // app opens the found webcam again by itself after the first try (main.js, NOT_REAR).
      if (!ev.running && s.running && (s.view === 'calib' || s.view === 'hidden')) n = { ...n, view: 'level', fromStart: false };
      break;
    case 'calibration':
      if (ev.phase === 'waiting' || ev.phase === 'collecting') {
        if (s.view !== 'calib') n = { ...s, view: 'calib' };
      } else if (s.view === 'calib' && ev.phase !== 'off') {
        // done, timeout or skipped: into the game. Only the start flow picks the level; a reset does not.
        if (s.fromStart) effects.push({ type: 'play', level: s.level });
        n = { ...s, view: 'hidden', fromStart: false };
      }
      break;
  }
  return { state: n, effects };
}

/** Step strip: 1 level, 2 camera, 3 calibrate. @param {StartState} s */
export function stepItems(s) {
  const cur = s.view === 'level' ? 1 : s.view === 'camera' ? 2 : 3;
  const defs = [
    ['เลือกด่าน', cur > 1 ? LEVELS[s.level].name : 'เลือก 1 ใน 2 ด่าน'],
    ['เปิดกล้อง', cur > 2 ? 'พร้อมแล้ว' : 'ไม่บันทึกภาพ'],
    ['คาลิเบรตมือ', 'แบมือค้าง 3 วินาที'],
  ];
  return defs.map(([title, sub], i) => {
    const n = i + 1;
    return { n, title, sub, state: n < cur ? 'done' : n === cur ? 'current' : 'todo' };
  });
}

/** @param {string} tag @param {Record<string, any>} [props] @param {(Node|string)[]} [kids] */
function el(tag, props = {}, kids = []) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  for (const c of kids) n.append(c);
  return n;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
/** Inline icon from path data (no innerHTML: the production CSP and the DOM rules of this app). */
function icon(/** @type {string} */ viewBox, /** @type {[string, Record<string,string>][]} */ shapes, cls = 'ss-icon') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', cls);
  for (const [tag, attrs] of shapes) {
    const s = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, v);
    svg.append(s);
  }
  return svg;
}
const cubesIcon = () => icon('0 0 56 56', [
  ['rect', { x: '6', y: '20', width: '22', height: '22', rx: '4', fill: '#38bdf8' }],
  ['rect', { x: '26', y: '8', width: '18', height: '18', rx: '4', fill: '#f59e0b' }],
  ['rect', { x: '32', y: '30', width: '18', height: '18', rx: '4', fill: '#a78bfa' }],
]);
const bonesIcon = () => icon('0 0 56 56', [
  ['circle', { cx: '28', cy: '10', r: '6', fill: 'none', stroke: '#f1e9d8', 'stroke-width': '2.4' }],
  ['path', { d: 'M28 16v22M18 22h20M20 27h16M21 32h14M28 38l-7 14M28 38l7 14M18 22l-6 14M38 22l6 14', fill: 'none', stroke: '#f1e9d8', 'stroke-width': '2.4', 'stroke-linecap': 'round' }],
]);
const cameraIcon = () => icon('0 0 24 24', [
  ['path', { d: 'M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z', fill: 'none', stroke: '#7dd3fc', 'stroke-width': '1.6', 'stroke-linejoin': 'round' }],
  ['circle', { cx: '12', cy: '13', r: '3.5', fill: 'none', stroke: '#7dd3fc', 'stroke-width': '1.6' }],
], 'ss-cam-icon');

/** The 1-2-3 strip, used on the panel and over the calibration ring. */
function createStepper(/** @type {string} */ cls) {
  const root = el('ol', { class: `ss-steps ${cls}`, 'aria-label': 'ขั้นตอนก่อนเล่น' });
  return {
    root,
    /** @param {StartState} s */
    update(s) {
      root.replaceChildren(...stepItems(s).map((it) => el('li', { class: 'ss-step', 'data-state': it.state, ...(it.state === 'current' ? { 'aria-current': 'step' } : {}) }, [
        el('span', { class: 'ss-dot', text: it.state === 'done' ? '✓' : String(it.n) }),
        el('span', { class: 'ss-step-text' }, [el('span', { class: 'ss-step-title', text: it.title }), el('span', { class: 'ss-step-sub', text: it.sub })]),
      ])));
    },
  };
}

const GESTURES = [
  ['หยิก', 'เลือก / กดปุ่ม'],
  ['หยิกค้าง', 'หยิบแล้วลาก'],
  ['แบมือ', 'ปล่อยของ'],
  ['กำมือค้าง', 'เปิดเมนู'],
];

/**
 * @param {HTMLElement} root  where the panel goes (the dashboard's root)
 * @param {HTMLElement} calibration  the calibration overlay: the step strip goes on top of it
 * @param {{onStart: () => void, onPlay: (level: Level) => void, onCameraSelect: (id: string | null) => void, autoCameraLabel?: string}} opts
 */
export function createStartScreen(root, calibration, opts) {
  let state = initialStartState();

  const stepper = createStepper('ss-steps-panel');
  const calibSteps = createStepper('ss-steps-calib');
  const title = el('h1', { class: 'ss-title', id: 'ss-title' });
  const lead = el('p', { class: 'ss-lead' });

  /** @type {Record<Level, HTMLButtonElement>} */
  const cards = /** @type {any} */ ({});
  for (const id of /** @type {Level[]} */ (['cubes', 'anatomy'])) {
    cards[id] = /** @type {HTMLButtonElement} */ (el('button', { class: 'ss-card', type: 'button', role: 'radio', 'data-level': id, onclick: () => send({ type: 'pick', level: id }) }, [
      id === 'cubes' ? cubesIcon() : bonesIcon(),
      el('span', { class: 'ss-card-text' }, [el('span', { class: 'ss-card-title', text: LEVELS[id].name }), el('span', { class: 'ss-card-sub', text: LEVELS[id].sub })]),
    ]));
  }
  const levelBody = el('div', { class: 'ss-body ss-body-level' }, [
    el('div', { class: 'ss-cards', role: 'radiogroup', 'aria-label': 'เลือกด่าน' }, [cards.cubes, cards.anatomy]),
    el('div', { class: 'ss-gestures', 'aria-label': 'ท่ามือ' }, GESTURES.map(([g, what]) => el('div', { class: 'ss-gesture' }, [el('strong', { text: g }), el('span', { text: what })]))),
  ]);

  const camSelect = /** @type {HTMLSelectElement} */ (el('select', { class: 'ss-select', id: 'ss-camera' }));
  camSelect.addEventListener('change', () => opts.onCameraSelect(camSelect.value || null));
  const cameraBody = el('div', { class: 'ss-body ss-body-camera' }, [
    el('div', { class: 'ss-cam-badge' }, [cameraIcon()]),
    el('div', { class: 'ss-cam-text' }, [
      el('label', { class: 'ss-label', for: 'ss-camera', text: 'กล้อง' }),
      camSelect,
      el('p', { class: 'ss-privacy', text: 'ภาพจากกล้องใช้จับตำแหน่งมือในเครื่องนี้เท่านั้น จอจะแสดงมือเสมือนแทนภาพจริง ไม่มีภาพถูกส่งออกหรือบันทึก' }),
    ]),
  ]);

  const backBtn = el('button', { class: 'ss-btn ss-back', type: 'button', text: 'ย้อนกลับ', onclick: () => send({ type: 'back' }) });
  const hint = el('span', { class: 'ss-hint' });
  const mainBtn = /** @type {HTMLButtonElement} */ (el('button', { class: 'ss-btn ss-main', type: 'button', onclick: () => send({ type: state.view === 'level' ? 'next' : 'allow' }) }));
  const panel = el('section', { class: 'ss-panel', 'aria-labelledby': 'ss-title' }, [
    stepper.root, el('div', { class: 'ss-head' }, [title, lead]), levelBody, cameraBody,
    el('div', { class: 'ss-foot' }, [backBtn, hint, mainBtn]),
  ]);
  const screen = el('div', { class: 'ss', id: 'start-screen' }, [panel]);
  root.append(screen);
  calibration.prepend(calibSteps.root);

  function draw() {
    const s = state;
    screen.hidden = s.view !== 'level' && s.view !== 'camera';
    calibSteps.root.hidden = !(s.view === 'calib' && s.fromStart);
    stepper.update(s);
    calibSteps.update(s);
    levelBody.hidden = s.view !== 'level';
    cameraBody.hidden = s.view !== 'camera';
    backBtn.hidden = s.view !== 'camera';
    for (const id of /** @type {Level[]} */ (['cubes', 'anatomy'])) cards[id].setAttribute('aria-checked', String(s.level === id));
    if (s.view === 'level') {
      title.textContent = 'เล่นด้วยมือเปล่า';
      lead.textContent = 'ไม่ต้องมีจอย กล้องจับมือคุณแล้วแสดงเป็นมือเสมือนในโลกนี้ เลือกด่านก่อน';
      mainBtn.textContent = 'ถัดไป';
      mainBtn.disabled = false;
      hint.textContent = '';
    } else {
      title.textContent = 'เปิดกล้องเพื่อจับมือ';
      lead.textContent = 'เบราว์เซอร์จะถามสิทธิ์กล้อง กดอนุญาตครั้งเดียว ครั้งต่อไปไม่ถามอีก';
      const busy = s.running;
      mainBtn.textContent = !s.ready ? 'กำลังโหลดโมเดล…' : busy ? 'กำลังเปิดกล้อง…' : 'อนุญาตกล้อง';
      mainBtn.disabled = !s.ready || busy;
      backBtn.toggleAttribute('disabled', busy);
      camSelect.disabled = busy;
      hint.textContent = 'หลังเปิดกล้อง แบมือค้างไว้ตรงกลางจอ';
    }
  }

  /** @param {StartEvent} ev */
  function send(ev) {
    const prevView = state.view;
    const r = reduceStart(state, ev);
    state = r.state;
    draw();
    if (state.view !== prevView && (state.view === 'level' || state.view === 'camera')) mainBtn.focus({ preventScroll: true });
    for (const e of r.effects) {
      if (e.type === 'start') opts.onStart();
      else opts.onPlay(e.level);
    }
  }

  draw();
  return {
    /** @param {boolean} ready @param {boolean} running */
    setRunning: (ready, running) => send({ type: 'running', ready, running }),
    /** @param {import('./calibration-flow.js').FlowPhase} phase */
    setCalibration: (phase) => send({ type: 'calibration', phase }),
    /** @param {{deviceId: string, label: string}[]} cameras @param {string | null} selected */
    setCameras(cameras, selected) {
      const opt = (/** @type {string} */ value, /** @type {string} */ text) => el('option', { value, text });
      camSelect.replaceChildren(opt('', opts.autoCameraLabel ?? 'อัตโนมัติ (กล้องหลัง)'), ...cameras.map((c) => opt(c.deviceId, c.label)));
      camSelect.value = selected && cameras.some((c) => c.deviceId === selected) ? selected : '';
    },
    getState: () => state,
  };
}

// Dashboard: header, calibration overlay, and (only with ?debug=1) the QA panel. DOM only, no pipeline logic.
// User mode (PLAN-VR M3): camera picker, Start / Stop / Reset and a short status. No tuning control exists
// in the DOM at all; the panel below is never built unless opts.debug is true.
// Debug metric text refreshes at most UI_HZ times per second so the DOM never competes with tracking.

import { HAND_STATES } from '../core/contract/index.js';
import { createStartScreen } from './start-screen.js';

/** @typedef {import('../core/contract/types.js').TrackingFrame} TrackingFrame */
/** @typedef {import('../core/contract/types.js').HandOutput} HandOutput */
/** @typedef {import('../core/contract/types.js').AppConfig} AppConfig */
/** @typedef {import('../core/contract/types.js').RenderMetrics} RenderMetrics */
/** @typedef {import('./calibration-flow.js').FlowState} FlowState */
/**
 * @typedef {ReturnType<ReturnType<typeof import('./vr-controller.js').createVrController>['getStats']> &
 *   {active: {Left: {name: string, fistHold: boolean} | null, Right: {name: string, fistHold: boolean} | null}, gestureErrors: number}} GestureStats
 */

const UI_HZ = 6;

/** What the hand cards show as a state: a change here must reach the screen, never be throttled away. */
/** @param {TrackingFrame} f */
export function handKey(f) {
  return `${f.left.state}:${f.left.trackId}|${f.right.state}:${f.right.trackId}`;
}

/**
 * Throttle rule. Metric text may skip frames; a hand state / track change (stop, reset, lost, new hand) may not.
 * @param {{lastUi: number, lastKey: string | null}} prev
 * @param {TrackingFrame} frame
 * @param {number} now
 * @param {boolean} force
 */
export function shouldRefresh(prev, frame, now, force) {
  return force || handKey(frame) !== prev.lastKey || now - prev.lastUi >= 1000 / UI_HZ;
}

/** @param {number|null|undefined} v @param {number} [d] */
export function fmt(v, d = 1) {
  return v == null || !Number.isFinite(v) ? '—' : v.toFixed(d);
}

/** `?debug=1` (exactly) turns the QA panel on. Anything else is user mode. */
/** @param {string} search */
export function isDebugMode(search) {
  return new URLSearchParams(search).get('debug') === '1';
}

const STATE_LABEL = {
  TRACKED: 'ติดตามอยู่',
  LOW_CONFIDENCE: 'มั่นใจต่ำ',
  TEMPORARILY_LOST: 'หายชั่วคราว (ค่าค้าง)',
  LOST: 'ไม่พบ',
};

/** Calibration overlay text per phase. 'off' and 'done' hide the overlay. */
export const CALIBRATION_TEXT = {
  title: 'แบมือค้างไว้ตรงกลาง',
  waiting: 'ชูมือข้างไหนก็ได้ กางนิ้วทั้งห้า แล้วถือนิ่ง ๆ',
  collecting: 'ดีมาก ถือนิ่งไว้อีกนิด…',
  timeout: 'ใช้ค่าตั้งต้นแทน ใช้งานต่อได้เลย (กด "รีเซ็ต" เพื่อคาลิเบรตใหม่)',
  skipped: 'ข้ามการคาลิเบรต ใช้ค่าตั้งต้น (กด "รีเซ็ต" เพื่อคาลิเบรตใหม่)',
};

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

/**
 * @param {HTMLElement} root
 * @param {{
 *   debug: boolean,
 *   dev: boolean,
 *   config: AppConfig,
 *   onStart: () => void, onStop: () => void, onReset: () => void,
 *   onConfig: (overrides: any) => void,
 *   onDebug: (on: boolean) => void, onCameraView: (on: boolean) => void,
 *   onDevFront: (on: boolean) => void,
 *   onResolution: (w: number, h: number) => void,
 *   onCameraSelect: (deviceId: string | null) => void,
 *   onSkipCalibration: () => void,
 *   onPlay: (level: import('./start-screen.js').Level) => void,
 *   autoCameraLabel?: string,
 * }} opts
 */
export function createDashboard(root, opts) {
  // ── header (both modes) ──
  const status = el('span', { class: 'pill', role: 'status', text: 'กำลังโหลดโมเดล…' });
  const startBtn = el('button', { class: 'btn primary', type: 'button', disabled: '', onclick: () => opts.onStart() }, ['เริ่มกล้อง']);
  const stopBtn = el('button', { class: 'btn', type: 'button', hidden: '', onclick: () => opts.onStop() }, ['หยุดกล้อง']);
  const resetBtn = el('button', { class: 'btn ghost', type: 'button', hidden: '', title: 'ล้างการติดตามและคาลิเบรตใหม่ (กล้องไม่ปิด)', onclick: () => opts.onReset() }, ['รีเซ็ต']);
  // '' = auto (rear camera, verified). Any other value = the exact camera the user picked (USB webcam etc.).
  const camSelect = /** @type {HTMLSelectElement} */ (el('select', { class: 'cam-select', 'aria-label': 'กล้อง', title: 'กล้อง' }));
  camSelect.addEventListener('change', () => opts.onCameraSelect(camSelect.value || null));
  const debug = opts.debug ? createDebugPanel(opts) : null;
  const header = el('header', { class: 'topbar' }, [
    el('div', { class: 'brand' }, [el('strong', { text: 'Hand Tracking' }), el('span', { class: 'muted', text: debug ? 'โหมด debug' : 'ควบคุมด้วยมือ' })]),
    status,
    el('div', { class: 'actions' }, [camSelect, startBtn, stopBtn, resetBtn, ...(debug ? [debug.toggle] : [])]),
  ]);
  const errorBox = el('div', { class: 'error', role: 'alert', hidden: '' });

  // ── calibration overlay (both modes) ──
  const calTitle = el('strong', { class: 'calib-title', text: CALIBRATION_TEXT.title });
  const calHint = el('span', { class: 'calib-hint', text: CALIBRATION_TEXT.waiting });
  const calFill = el('span', { class: 'calib-fill' });
  const calBar = el('span', { class: 'calib-bar', role: 'progressbar', 'aria-label': 'ความคืบหน้าการคาลิเบรต', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, [calFill]);
  const calSkip = el('button', { class: 'btn ghost calib-skip', type: 'button', text: 'ข้ามไปเล่นเลย', onclick: () => opts.onSkipCalibration() });
  const calibration = el('div', { class: 'calib', id: 'calibration', hidden: '', 'aria-live': 'polite' }, [
    el('div', { class: 'calib-ring', 'aria-hidden': 'true' }), el('div', { class: 'calib-card' }, [calTitle, calHint, calBar, calSkip]),
  ]);
  const toast = el('div', { class: 'toast', role: 'status', hidden: '' });
  /** @type {ReturnType<typeof setTimeout> | undefined} */ let toastTimer;
  /** @param {string} text */
  function showToast(text) {
    toast.textContent = text;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, 3500);
  }

  // command feedback: short text in the colour of the command, gone after ~1.2 s
  const cmdNote = el('div', { class: 'cmd-note', role: 'status', 'aria-live': 'polite', hidden: '' });
  /** @type {ReturnType<typeof setTimeout> | undefined} */ let cmdTimer;

  root.append(header, errorBox, calibration, toast, cmdNote, ...(debug ? [debug.panel] : []));
  // User mode starts from the 3-step start screen (ขั้น 28); it owns the camera choice and the start press.
  const start = debug
    ? null
    : createStartScreen(root, calibration, {
        onStart: () => opts.onStart(),
        onPlay: (level) => opts.onPlay(level),
        onCameraSelect: (id) => {
          camSelect.value = id ?? '';
          opts.onCameraSelect(id);
        },
        autoCameraLabel: opts.autoCameraLabel?.replace(/^กล้อง: /, ''),
      });
  if (start) {
    root.classList.add('user-mode');
    errorBox.classList.add('over-start');
  }

  return {
    /** @param {string} text @param {'ok'|'warn'|'busy'|'idle'} [kind] */
    setStatus(text, kind = 'idle') {
      status.textContent = text;
      status.dataset.kind = kind;
    },
    /** @param {string | null} msg */
    setError(msg) {
      errorBox.hidden = !msg;
      errorBox.textContent = msg ?? '';
    },
    /** @param {boolean} ready @param {boolean} running */
    setRunning(ready, running) {
      if (ready) startBtn.removeAttribute('disabled');
      else startBtn.setAttribute('disabled', '');
      startBtn.hidden = running;
      stopBtn.hidden = !running;
      resetBtn.hidden = !running; // reset recalibrates a live camera; nothing to reset without one
      camSelect.disabled = running; // the choice applies on the next start
      start?.setRunning(ready, running);
    },
    /** @param {FlowState} s */
    setCalibration(s) {
      const active = s.phase === 'waiting' || s.phase === 'collecting';
      calibration.hidden = !active;
      calibration.dataset.phase = s.phase;
      const pct = Math.round(Math.min(1, Math.max(0, s.progress)) * 100);
      calFill.style.width = `${pct}%`;
      calBar.setAttribute('aria-valuenow', String(pct));
      if (active) calHint.textContent = CALIBRATION_TEXT[s.phase];
      if (s.phase === 'done') showToast('คาลิเบรตเสร็จแล้ว');
      if (s.phase === 'timeout') showToast(CALIBRATION_TEXT.timeout);
      if (s.phase === 'skipped') showToast(CALIBRATION_TEXT.skipped);
      if (s.phase === 'off' || active) toast.hidden = true; // never cover the calibration card
      debug?.setCalibration(s);
      start?.setCalibration(s.phase);
    },
    /** @param {import('../core/contract/types.js').CameraInfo | null} info @param {string} [extra] */
    setCameraInfo(info, extra = '') {
      debug?.setCameraInfo(info, extra);
    },
    /**
     * @param {{deviceId: string, label: string}[]} cameras
     * @param {string | null} selected
     */
    setCameras(cameras, selected) {
      const opt = (value, text) => el('option', { value, text });
      camSelect.replaceChildren(
        opt('', opts.autoCameraLabel ?? 'กล้อง: อัตโนมัติ (กล้องหลัง)'),
        ...cameras.map((c) => opt(c.deviceId, `กล้อง: ${c.label}`)),
      );
      camSelect.value = selected && cameras.some((c) => c.deviceId === selected) ? selected : '';
      start?.setCameras(cameras, selected);
    },
    /** @param {string} text */
    setDelegate(text) {
      debug?.setDelegate(text);
    },
    /** Command feedback on screen. @param {string} text @param {string} [kind] */
    notify(text, kind = '') {
      cmdNote.textContent = text;
      cmdNote.dataset.kind = kind;
      cmdNote.hidden = false;
      cmdNote.classList.remove('pop');
      void cmdNote.offsetWidth; // restart the pop animation
      cmdNote.classList.add('pop');
      clearTimeout(cmdTimer);
      cmdTimer = setTimeout(() => { cmdNote.hidden = true; }, 1200);
    },
    /** Gesture/command numbers, shown only in the debug panel. @param {GestureStats} s */
    setGestureStats(s) {
      debug?.setGestureStats(s);
    },
    /** @param {TrackingFrame} frame @param {RenderMetrics} rm @param {boolean} [force] */
    update(frame, rm, force = false) {
      debug?.update(frame, rm, force);
    },
  };
}

/**
 * The QA panel exactly as before M3, plus a calibration row. Built only for ?debug=1.
 * @param {Parameters<typeof createDashboard>[1]} opts
 */
function createDebugPanel(opts) {
  const cfg = opts.config;
  /** Only keys the user touched; merged by resolveConfig in main. */
  const overrides = { filter: {}, tracking: {} };
  const toggleBtn = el('button', { class: 'btn ghost panel-toggle', type: 'button', 'aria-expanded': 'true', 'aria-controls': 'panel' }, ['แผงควบคุม']);

  // ── hand cards ──
  /** @param {'Left'|'Right'} slot */
  function handCard(slot) {
    const badge = el('span', { class: 'badge', text: '—' });
    const id = el('span', { class: 'mono', text: '—' });
    const confBar = el('span', { class: 'bar-fill' });
    const conf = el('span', { class: 'mono', text: '—' });
    const age = el('span', { class: 'mono', text: '—' });
    const obs = el('span', { class: 'mono', text: '—' });
    const card = el('section', { class: `hand ${slot.toLowerCase()}`, 'aria-label': `มือ${slot === 'Left' ? 'ซ้าย' : 'ขวา'}` }, [
      el('div', { class: 'hand-head' }, [el('h3', { text: slot === 'Left' ? 'มือซ้าย' : 'มือขวา' }), badge]),
      el('dl', {}, [
        el('dt', { text: 'Track ID' }), el('dd', {}, [id]),
        el('dt', { text: 'ความมั่นใจ' }), el('dd', {}, [el('span', { class: 'bar' }, [confBar]), conf]),
        el('dt', { text: 'อายุข้อมูล' }), el('dd', {}, [age]),
        el('dt', { text: 'เห็นจริงตอนนี้' }), el('dd', {}, [obs]),
      ]),
    ]);
    /** @param {HandOutput} h */
    function set(h) {
      card.dataset.state = h.state;
      badge.textContent = STATE_LABEL[h.state];
      id.textContent = h.trackId == null ? '—' : `#${h.trackId}`;
      conf.textContent = h.isObserved ? fmt(h.confidence, 2) : '—';
      confBar.style.width = `${Math.round((h.isObserved ? h.confidence : 0) * 100)}%`;
      age.textContent = h.ageMs == null ? '—' : `${fmt(h.ageMs, 0)} ms`;
      obs.textContent = h.state === HAND_STATES.LOST ? '—' : h.isObserved ? 'ใช่' : 'ไม่ (ค่าค้าง)';
    }
    return { card, set };
  }
  const left = handCard('Left');
  const right = handCard('Right');

  // ── metrics ──
  /** @type {Record<string, HTMLElement>} */
  const m = {};
  const metricRows = [
    ['renderFps', 'Render FPS'],
    ['inferenceFps', 'Inference FPS'],
    ['inferenceMs', 'Inference ms (p50 / p95)'],
    ['frameAge', 'Frame age ms'],
    ['detectionRate', 'เจอมือ (% ของเฟรม)'],
    ['jitter', 'Jitter px (ดิบ → กรอง)'],
    ['filterOffset', 'Filter offset px'],
    ['idSwitch', 'ID switch proxy (relabel / restart)'],
    ['skipped', 'ข้ามเฟรม (busy / idle)'],
    ['errors', 'Reject / ts fix / error'],
    ['delegate', 'Delegate'],
    ['camera', 'กล้อง'],
    ['calibration', 'คาลิเบรต'],
    ['gesture', 'ท่าที่ active (ซ้าย / ขวา)'],
    ['cmdLatency', 'Latency คำสั่ง ms (p50 / p95 · n)'],
    ['cmdCounts', 'ยิง / หยิบ / ปล่อย / เมนู'],
    ['drops', 'ของหลุดมือเพราะมือหาย'],
    ['gestureErrors', 'Gesture error'],
  ];
  const metricsGrid = el('dl', { class: 'metrics' });
  for (const [k, label] of metricRows) {
    m[k] = el('dd', { class: 'mono', text: '—' });
    metricsGrid.append(el('dt', { text: label }), m[k]);
  }

  // ── controls ──
  /**
   * @param {string} label @param {string} section @param {string} key
   * @param {number} min @param {number} max @param {number} step @param {number} value
   */
  function slider(label, section, key, min, max, step, value) {
    const out = el('output', { class: 'mono', text: String(value) });
    const input = /** @type {HTMLInputElement} */ (el('input', { type: 'range', min, max, step, value }));
    input.addEventListener('input', () => {
      const v = Number(input.value);
      out.textContent = String(v);
      overrides[section][key] = v;
      opts.onConfig(overrides);
    });
    return { row: el('label', { class: 'slider' }, [el('span', { text: label }), input, out]), input, out };
  }
  const sMin = slider('minCutoff (Hz)', 'filter', 'minCutoff', 0.1, 5, 0.1, cfg.filter.minCutoff);
  const sBeta = slider('beta', 'filter', 'beta', 0, 60, 0.5, cfg.filter.beta);
  const sD = slider('dCutoff (Hz)', 'filter', 'dCutoff', 0.1, 5, 0.1, cfg.filter.dCutoff);
  const sRec = slider('Recovery timeout (ms)', 'tracking', 'recoveryTimeoutMs', 50, 2000, 50, cfg.tracking.recoveryTimeoutMs);

  /** @param {string} label @param {boolean} checked @param {(v: boolean) => void} cb */
  function toggle(label, checked, cb) {
    const input = /** @type {HTMLInputElement} */ (el('input', { type: 'checkbox' }));
    input.checked = checked;
    input.addEventListener('change', () => cb(input.checked));
    return el('label', { class: 'toggle' }, [input, el('span', { text: label })]);
  }

  const resSelect = /** @type {HTMLSelectElement} */ (el('select', { 'aria-label': 'ความละเอียดกล้อง' }, [
    el('option', { value: '1280x720', text: '1280×720' }),
    el('option', { value: '640x480', text: '640×480' }),
  ]));
  resSelect.value = `${cfg.camera.width}x${cfg.camera.height}`;
  resSelect.addEventListener('change', () => {
    const [w, h] = resSelect.value.split('x').map(Number);
    opts.onResolution(w, h);
  });

  const controls = el('div', { class: 'controls' }, [
    el('h4', { text: 'ลดสั่น (One Euro)' }), sMin.row, sBeta.row, sD.row,
    el('h4', { text: 'การกู้คืน' }), sRec.row,
    el('h4', { text: 'แสดงผล' }),
    el('label', { class: 'select' }, [el('span', { text: 'ความละเอียดกล้อง (มีผลตอนเริ่มกล้องครั้งถัดไป)' }), resSelect]),
    toggle('โครงมือ 2D (debug: ดิบ + กรอง)', false, opts.onDebug),
    toggle('ภาพกล้องมุมจอ (debug)', true, opts.onCameraView),
    ...(opts.dev ? [toggle('DEV: ยอมใช้กล้องที่ไม่ใช่กล้องหลัง (เช่นกล้องโน้ตบุ๊ก)', false, opts.onDevFront)] : []),
    el('div', { class: 'row' }, [
      el('button', { class: 'btn', type: 'button', onclick: () => opts.onReset() }, ['รีเซ็ตการติดตาม']),
      el('button', {
        class: 'btn ghost', type: 'button',
        onclick: () => {
          overrides.filter = {};
          overrides.tracking = {};
          for (const [s, v] of [[sMin, cfg.filter.minCutoff], [sBeta, cfg.filter.beta], [sD, cfg.filter.dCutoff], [sRec, cfg.tracking.recoveryTimeoutMs]]) {
            s.input.value = String(v);
            s.out.textContent = String(v);
          }
          opts.onConfig(overrides);
        },
      }, ['ค่าเริ่มต้น']),
    ]),
  ]);

  const note = el('p', { class: 'note', text: 'ตัวเลขทั้งหมดวัดจริงบนเครื่องที่เปิดหน้านี้ — "—" คือยังมีข้อมูลไม่พอ. ID switch เป็นค่าประมาณ (proxy) ไม่ใช่การนับจริง. ความลึกเป็นค่าเทียบกับข้อมือ ไม่ใช่ระยะจริง' });
  const panel = el('aside', { class: 'panel', id: 'panel' }, [
    el('div', { class: 'hands' }, [left.card, right.card]),
    el('h4', { text: 'ค่าที่วัดได้' }), metricsGrid, controls, note,
  ]);
  toggleBtn.addEventListener('click', () => {
    const open = panel.classList.toggle('collapsed') === false;
    toggleBtn.setAttribute('aria-expanded', String(open));
  });

  const shown = { lastUi: -Infinity, lastKey: /** @type {string | null} */ (null) };

  return {
    panel,
    toggle: toggleBtn,
    /** @param {import('../core/contract/types.js').CameraInfo | null} info @param {string} extra */
    setCameraInfo(info, extra) {
      m.camera.textContent = info ? `${info.width}×${info.height} · ${info.label || info.facingMode}${info.verifiedRear ? ' · กล้องหลัง ✓' : ''}${extra}` : '—';
    },
    /** @param {string} text */
    setDelegate(text) {
      m.delegate.textContent = text;
    },
    /** @param {FlowState} s */
    setCalibration(s) {
      const r = s.result;
      m.calibration.textContent =
        s.phase === 'done' && r
          ? `เสร็จ · openPinch ${fmt(r.openPinchRatio, 2)} · n=${r.samples}`
          : s.phase === 'timeout'
            ? `หมดเวลา (${fmt(s.elapsedMs / 1000, 1)} s) · ค่าตั้งต้น`
            : s.phase === 'off'
              ? r ? `ผลเดิม · openPinch ${fmt(r.openPinchRatio, 2)}` : '—'
              : `${s.phase} ${fmt(s.progress * 100, 0)}%`;
    },
    /** @param {GestureStats} s */
    setGestureStats(s) {
      const name = (a) => (a ? (a.fistHold ? 'fist_hold' : a.name) : '—');
      m.gesture.textContent = `${name(s.active.Left)} / ${name(s.active.Right)}`;
      m.cmdLatency.textContent = `${fmt(s.latencyP50, 0)} / ${fmt(s.latencyP95, 0)} · ${s.latencyCount}`;
      m.cmdCounts.textContent = `${s.shoot} / ${s.grab} / ${s.release} / ${s.menuToggles}`;
      m.drops.textContent = String(s.dropsByLoss);
      m.gestureErrors.textContent = String(s.gestureErrors);
    },
    /** @param {TrackingFrame} frame @param {RenderMetrics} rm @param {boolean} force */
    update(frame, rm, force) {
      const now = performance.now();
      if (!shouldRefresh(shown, frame, now, force)) return;
      shown.lastUi = now;
      shown.lastKey = handKey(frame);
      left.set(frame.left);
      right.set(frame.right);
      const x = frame.metrics;
      m.renderFps.textContent = fmt(rm.renderFps);
      m.inferenceFps.textContent = fmt(x.inferenceFps);
      m.inferenceMs.textContent = `${fmt(x.inferenceMsP50)} / ${fmt(x.inferenceMsP95)}`;
      m.frameAge.textContent = x.frameAgeMs == null ? '—' : `${fmt(x.frameAgeMs, 0)} (${x.frameAgeSource})`;
      m.detectionRate.textContent = x.detectionRate == null ? '—' : `${fmt(x.detectionRate * 100, 0)}%`;
      m.jitter.textContent = `${fmt(x.jitterRawPx, 2)} → ${fmt(x.jitterFilteredPx, 2)}`;
      m.filterOffset.textContent = fmt(x.filterOffsetPx, 2);
      m.idSwitch.textContent = `${x.relabels} / ${x.trackRestarts}`;
      m.skipped.textContent = `${x.framesSkippedBusy} / ${x.framesSkippedIdle}`;
      m.errors.textContent = `${x.rejectedObservations} / ${x.timestampCorrections} / ${x.inferenceErrors}`;
    },
  };
}

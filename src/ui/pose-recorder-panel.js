// The evaluation mode's panel (?record=1, loaded only then). A glass card in the top left corner: one button per pose,
// a countdown, per pose how often a hand was seen and how often the app read the pose right, and a button that
// downloads the result file (for the project report). Nothing leaves the phone. Styles go through element.style: the
// production CSP blocks style attributes.

import { createPoseRecorder, RECORD, RECORD_LABELS } from './pose-recorder.js';

/**
 * @param {{document: Document, now: () => number}} o
 * @returns {{push: (frame: any, active: any) => void}}  call after the gesture engine ran on each frame
 */
export function mountPoseRecorder({ document, now }) {
  const rec = createPoseRecorder({ now });
  const el = (/** @type {string} */ tag, /** @type {Partial<CSSStyleDeclaration>} */ style = {}, text = '') => {
    const e = document.createElement(tag);
    Object.assign(e.style, style);
    if (text) e.textContent = text;
    return e;
  };
  const panel = el('div', {
    position: 'fixed', top: '12px', left: '12px', zIndex: '50', width: '260px', padding: '14px',
    background: 'rgba(255,255,255,0.78)', border: '1px solid rgba(255,255,255,0.95)', borderRadius: '18px',
    boxShadow: '0 8px 30px rgba(11,27,51,0.18)', backdropFilter: 'blur(18px)', color: '#0b1b33',
    font: "14px system-ui, 'Segoe UI', 'Noto Sans Thai', sans-serif",
  });
  panel.append(el('div', { fontWeight: '700', fontSize: '16px', marginBottom: '6px' }, 'วัดผลท่ามือ'));
  panel.append(el('div', { fontSize: '12px', marginBottom: '8px', color: '#334155' }, `แตะท่า รอ ${RECORD.countdownMs / 1000} วิ แล้วทำท่าค้างไว้ ${RECORD.recordMs / 1000} วิ ขยับมือ หมุน ใกล้-ไกลได้`));
  const btnStyle = { display: 'block', width: '100%', margin: '4px 0', padding: '8px 10px', border: 'none', borderRadius: '10px', background: '#0060df', color: '#fff', font: 'inherit', textAlign: 'left' };
  /** @type {Record<string, HTMLElement>} */
  const buttons = {};
  for (const l of RECORD_LABELS) {
    const b = el('button', btnStyle, l.text);
    b.addEventListener('click', () => rec.start(l.id));
    buttons[l.id] = b;
    panel.append(b);
  }
  const status = el('div', { margin: '8px 0', fontSize: '13px', whiteSpace: 'pre-line' });
  const send = el('button', { ...btnStyle, background: '#0b1b33', textAlign: 'center' }, 'ดาวน์โหลดผล');
  const msg = el('div', { fontSize: '12px', color: '#334155', whiteSpace: 'pre-line' });
  panel.append(status, send, msg);
  document.body.append(panel);

  send.addEventListener('click', () => {
    const data = rec.toJSON();
    if (!Object.keys(data.poses).length) {
      msg.textContent = 'ยังไม่มีผล';
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    a.download = `pose-evaluation-${data.createdAt.replace(/[:.]/g, '-')}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    msg.textContent = `ดาวน์โหลดแล้ว · รวม: เห็นมือ ${data.seenPct ?? '-'}% · อ่านถูก ${data.rightPct ?? '-'}%`;
  });

  return {
    push(frame, active) {
      rec.push(frame, active);
      const s = rec.getStatus();
      const text = RECORD_LABELS.find((l) => l.id === s.label)?.text ?? '';
      const head = s.phase === 'countdown' ? `เตรียม: ${text} ${Math.ceil(s.msLeft / 1000)}` : s.phase === 'recording' ? `กำลังวัด: ${text} ${Math.ceil(s.msLeft / 1000)} วิ` : 'พร้อม';
      const pct = (/** @type {number} */ a, /** @type {number} */ b) => (b ? `${Math.round((100 * a) / b)}%` : '-');
      const lines = RECORD_LABELS.map((l) => {
        const st = s.stats[l.id];
        return st ? `${l.text}: เห็นมือ ${pct(st.seen, st.frames)} · อ่านถูก ${pct(st.right, st.seen)}` : `${l.text}: -`;
      });
      status.textContent = [head, ...lines].join('\n');
      for (const l of RECORD_LABELS) buttons[l.id].style.opacity = s.phase !== 'idle' && s.label !== l.id ? '0.45' : '1';
    },
  };
}

// ?debug=1 only: what the visual-inertial movement sees. The flow image (hands masked in red, vectors green =
// used, red = rejected) and a few numbers: state, offset from home, world acceleration, flow confidence.
// Built only when the page is in debug mode; the normal page has none of it.

/**
 * @param {HTMLElement} parent
 * @param {{get: () => any, getLastFlow: () => any}} vio
 */
export function createVioDebug(parent, vio) {
  const box = document.createElement('div');
  box.className = 'vio-debug';
  const canvas = document.createElement('canvas');
  const text = document.createElement('pre');
  box.append(canvas, text);
  parent.append(box);
  const ctx = canvas.getContext('2d');
  const S = 2; // draw the tiny flow image twice as big
  const f2 = (/** @type {number} */ v) => (v >= 0 ? ' ' : '') + v.toFixed(2);

  function draw() {
    const st = vio.get();
    const lf = vio.getLastFlow();
    const vis = st.visual;
    text.textContent = [
      `VIO ${st.state}${st.imu ? '' : ' (ไม่มีเซนเซอร์)'}`,
      `XYZ ${st.offset.map(f2).join(' ')} m`,
      `acc ${st.accel.map(f2).join(' ')} m/s²`,
      vis ? `flow ${vis.ok ? 'lock' : '----'}${vis.used ? ' used' : ''}${vis.turning ? ' turn' : ''} conf ${vis.confidence.toFixed(2)} rot ${vis.rotPx.map(f2).join(' ')}px` : 'flow -',
      lf ? `in ${lf.flow.inliers}/${lf.flow.vectors.length} mask ${lf.flow.masked}/${lf.flow.candidates} d ${lf.flow.d.toFixed(4)}` : '',
    ].join('\n');
    if (!ctx || !lf) return;
    if (canvas.width !== lf.w * S || canvas.height !== lf.h * S) {
      canvas.width = lf.w * S;
      canvas.height = lf.h * S;
    }
    const img = ctx.createImageData(lf.w, lf.h);
    for (let i = 0; i < lf.w * lf.h; i++) {
      const g = lf.gray[i];
      const m = lf.mask[i];
      img.data[i * 4] = m ? Math.min(255, g + 90) : g;
      img.data[i * 4 + 1] = m ? g >> 1 : g;
      img.data[i * 4 + 2] = m ? g >> 1 : g;
      img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    ctx.drawImage(canvas, 0, 0, lf.w, lf.h, 0, 0, lf.w * S, lf.h * S);
    const cx = (lf.w - 1) / 2;
    const cy = (lf.h - 1) / 2;
    ctx.lineWidth = 1.5;
    for (const v of lf.flow.vectors) {
      const x = (v.x + cx) * S;
      const y = (v.y + cy) * S;
      ctx.strokeStyle = v.inlier ? '#4ade80' : '#f87171';
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + v.u * S * 4, y + v.v * S * 4);
      ctx.stroke();
    }
  }
  const timer = setInterval(draw, 200);
  return {
    dispose() {
      clearInterval(timer);
      box.remove();
    },
  };
}

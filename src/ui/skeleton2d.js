// Debug 2D skeleton (prompt: "Canvas 2D skeleton visualization"). Draws raw (thin, grey) and
// filtered (colored) landmarks so the filter effect is visible. Held hands are dashed.

import { HAND_CONNECTIONS, HAND_STATES, LANDMARK_COUNT } from '../core/contract/index.js';
import { computeTransform } from '../adapters/mapping.js';

/** @typedef {import('../core/contract/types.js').TrackingFrame} TrackingFrame */

const COLORS = { Left: '#38bdf8', Right: '#fb923c', low: '#facc15' };

/** @param {HTMLCanvasElement} canvas */
export function createSkeleton2D(canvas) {
  const g = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
  /** @type {ReturnType<typeof computeTransform> | null} */
  let tf = null;
  let vw = 1;
  let vh = 1;

  function px(x) {
    return /** @type {any} */ (tf).ox + x * /** @type {any} */ (tf).wPx;
  }
  function py(y) {
    return /** @type {any} */ (tf).oy + y * /** @type {any} */ (tf).hPx;
  }

  function drawPts(pts, color, width, dashed) {
    g.strokeStyle = color;
    g.lineWidth = width;
    g.setLineDash(dashed ? [6, 5] : []);
    g.beginPath();
    for (const [a, b] of HAND_CONNECTIONS) {
      g.moveTo(px(pts[a].x), py(pts[a].y));
      g.lineTo(px(pts[b].x), py(pts[b].y));
    }
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = color;
    for (let i = 0; i < LANDMARK_COUNT; i++) {
      g.beginPath();
      g.arc(px(pts[i].x), py(pts[i].y), width + 1.5, 0, Math.PI * 2);
      g.fill();
    }
  }

  return {
    /** @param {import('../core/contract/types.js').ViewportMapping} m */
    setViewport(m) {
      vw = m.viewWidth;
      vh = m.viewHeight;
      const dpr = Math.min(globalThis.devicePixelRatio || 1, 2);
      canvas.width = Math.round(vw * dpr);
      canvas.height = Math.round(vh * dpr);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      tf = computeTransform(m);
    },
    /** @param {TrackingFrame | null} frame */
    draw(frame) {
      g.clearRect(0, 0, vw, vh);
      if (!frame || !tf) return;
      for (const hand of [frame.left, frame.right]) {
        if (hand.state === HAND_STATES.LOST) continue;
        const held = hand.state === HAND_STATES.TEMPORARILY_LOST;
        g.globalAlpha = held ? 0.35 : 0.9;
        drawPts(hand.rawLandmarks, 'rgba(255,255,255,0.55)', 1, held);
        const color = hand.state === HAND_STATES.LOW_CONFIDENCE ? COLORS.low : COLORS[hand.handedness];
        drawPts(hand.landmarks, color, 2.5, held);
        g.globalAlpha = 1;
        g.font = '600 13px system-ui, sans-serif';
        g.fillStyle = color;
        const w = hand.landmarks[0];
        g.fillText(`${hand.handedness} #${hand.trackId} ${hand.state}`, px(w.x) + 10, py(w.y) + 18);
      }
    },
    clear() {
      g.clearRect(0, 0, vw, vh);
    },
  };
}

// Owns the WebGL renderer and draws one full-screen layer: the VR world (src/adapters/vr-scene.js).
// The camera image is not drawn (ขั้น 9): the world replaces it, the hands are virtual hands in the world.
// Renders ON DEMAND (new TrackingFrame, resize, or a layer that is still animating), not every frame.
// Measures its own render cost (RenderMetrics in CONTRACT.md §3).

import * as THREE from 'three';
import { quantile } from '../core/metrics/index.js';

/** @typedef {import('../core/contract/types.js').TrackingFrame} TrackingFrame */
/** @typedef {import('../core/contract/types.js').RenderMetrics} RenderMetrics */

const RENDER_WINDOW_MS = 2000;

/**
 * @param {HTMLCanvasElement} canvas  Full-screen canvas of the stage.
 * @param {{maxPixelRatio?: number, antialias?: boolean, onContextLost?: () => void}} [opts]
 */
export function createStage(canvas, opts = {}) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: false, // the world is opaque (sky + floor): nothing shows through
    antialias: opts.antialias ?? false, // off by default on mobile (FRONTEND-PLAN §3)
    powerPreference: 'high-performance',
    stencil: true, // the virtual hand masks its own inside so only the outer contour is drawn
  });
  renderer.setClearColor(0x0b1020, 1);
  renderer.autoClear = false;
  const maxPR = opts.maxPixelRatio ?? 2;

  /** The scene drawn by this stage. @type {{render: (r: THREE.WebGLRenderer) => void} | null} */
  let layer = null;

  let vw = 1;
  let vh = 1;
  let pending = false;
  let contextLost = false;
  /** @type {number[]} */ const renderTimes = [];
  /** @type {number[]} */ const renderMs = [];

  function onContextLost(e) {
    e.preventDefault();
    if (contextLost) return; // a lost context can fire more than once
    contextLost = true;
    console.warn('[stage] WebGL context lost');
    // The renderer can only recover on a fresh canvas; the owner of the page decides how (B3).
    opts.onContextLost?.();
  }
  function onContextRestored() {
    contextLost = false;
    requestRender();
  }
  canvas.addEventListener('webglcontextlost', onContextLost);
  canvas.addEventListener('webglcontextrestored', onContextRestored);

  function resize(width, height) {
    vw = Math.max(1, width);
    vh = Math.max(1, height);
    renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, maxPR));
    renderer.setSize(vw, vh, false);
  }

  function render() {
    pending = false;
    if (contextLost) return;
    const t0 = performance.now();
    renderer.setViewport(0, 0, vw, vh);
    renderer.clear();
    layer?.render(renderer); // may call requestRender() again while it animates (a hand fading out)
    const t1 = performance.now();
    renderTimes.push(t1);
    renderMs.push(t1 - t0);
    while (renderTimes.length && t1 - renderTimes[0] > RENDER_WINDOW_MS) {
      renderTimes.shift();
      renderMs.shift();
    }
  }

  function requestRender() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(render);
  }

  return {
    THREE,
    renderer,
    resize,
    requestRender,
    /** @param {{render: (r: THREE.WebGLRenderer) => void} | null} l */
    setLayer(l) {
      layer = l;
      requestRender();
    },
    /** @param {import('../core/contract/types.js').ViewportMapping} mapping */
    setViewport(mapping) {
      resize(mapping.viewWidth, mapping.viewHeight);
      requestRender();
    },
    /** @param {TrackingFrame} _frame  the layer already took the frame; this only schedules a draw */
    update(_frame) {
      requestRender();
    },
    clear() {
      requestRender();
    },
    /** @returns {RenderMetrics} */
    getRenderMetrics() {
      const n = renderTimes.length;
      const span = n >= 2 ? renderTimes[n - 1] - renderTimes[0] : 0;
      const stale = n === 0 || performance.now() - renderTimes[n - 1] > RENDER_WINDOW_MS;
      return {
        renderFps: span > 0 && !stale ? ((n - 1) * 1000) / span : null,
        renderMsP95: stale ? null : quantile(renderMs, 0.95),
      };
    },
    /** @returns {boolean} */
    isContextLost: () => contextLost,
    dispose() {
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      renderer.dispose();
      // Free the GL context now: iOS keeps only a few alive, and every recovery builds a new one.
      // Skipped when the context is already lost (the extension is gone and Three would warn).
      const gl = renderer.getContext();
      if (gl && !gl.isContextLost()) renderer.forceContextLoss();
    },
  };
}

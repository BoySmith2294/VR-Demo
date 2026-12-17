// B3: the MediaPipe GPU delegate must use a canvas we own, so a lost WebGL context is observable.
// The package is mocked (no wasm in node); the browser contract used is VisionTaskOptions.canvas
// from node_modules/@mediapipe/tasks-vision/vision.d.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG } from '../src/core/contract/index.js';
import { createInferenceEngine } from '../src/mediapipe/index.js';

const h = vi.hoisted(() => ({
  options: /** @type {any[]} */ ([]),
  instances: /** @type {any[]} */ ([]),
  failGpu: false,
}));

vi.mock('@mediapipe/tasks-vision', () => ({
  FilesetResolver: { forVisionTasks: async () => ({}) },
  GestureRecognizer: {
    async createFromOptions(_fileset, options) {
      if (h.failGpu && options.baseOptions.delegate === 'GPU') throw new Error('no GL for MediaPipe');
      const instance = {
        options,
        closed: false,
        recognizeForVideo: () => ({ landmarks: [], worldLandmarks: [], handedness: [], gestures: [] }),
        async setOptions() {},
        close() {
          this.closed = true;
        },
      };
      h.options.push(options);
      h.instances.push(instance);
      return instance;
    },
  },
}));

/** Minimal canvas: MediaPipe events are dispatched by the test, not the browser. */
class FakeCanvas {
  constructor() {
    this.width = 300;
    this.height = 150;
    this.lostContexts = 0;
    /** @type {Map<string, Set<(e: any) => void>>} */
    this.listeners = new Map();
  }
  addEventListener(type, cb) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(cb);
  }
  removeEventListener(type, cb) {
    this.listeners.get(type)?.delete(cb);
  }
  fire(type) {
    const event = { preventDefault: vi.fn() };
    for (const cb of [...(this.listeners.get(type) ?? [])]) cb(event);
    return event;
  }
  getContext(type) {
    if (type === '2d') return { fillStyle: '', fillRect() {} };
    return { getExtension: () => ({ loseContext: () => { this.lostContexts += 1; } }) };
  }
}

const gpuCfg = () => ({
  ...DEFAULT_CONFIG.inference,
  handedness: DEFAULT_CONFIG.handedness,
  validation: DEFAULT_CONFIG.validation,
});

beforeEach(() => {
  h.options.length = 0;
  h.instances.length = 0;
  h.failGpu = false;
  /** @type {any} */ (globalThis).document = { createElement: () => new FakeCanvas() };
});

afterEach(() => {
  delete (/** @type {any} */ (globalThis).document);
});

describe('MediaPipe GPU context loss (B3)', () => {
  it('passes its own canvas to the GPU delegate and reports a lost context once', async () => {
    const onContextLost = vi.fn();
    const engine = await createInferenceEngine(gpuCfg(), { onContextLost });

    expect(engine.delegate).toBe('GPU');
    const options = h.options[0];
    expect(options.baseOptions.delegate).toBe('GPU');
    const canvas = options.canvas;
    expect(canvas).toBeInstanceOf(FakeCanvas); // observable: it is our element, not an internal OffscreenCanvas

    const first = canvas.fire('webglcontextlost');
    canvas.fire('webglcontextlost');
    expect(first.preventDefault).toHaveBeenCalled();
    expect(onContextLost).toHaveBeenCalledTimes(1);
  });

  it('does not report a context lost after close and releases the context', async () => {
    const onContextLost = vi.fn();
    const engine = await createInferenceEngine(gpuCfg(), { onContextLost });
    const canvas = h.options[0].canvas;

    engine.close();
    canvas.fire('webglcontextlost');

    expect(onContextLost).not.toHaveBeenCalled();
    expect(h.instances[0].closed).toBe(true);
    expect(canvas.lostContexts).toBe(1); // iOS allows few live contexts: the old one is released
  });

  it('the CPU delegate gets no canvas (it never touches WebGL)', async () => {
    const engine = await createInferenceEngine(gpuCfg(), { forceDelegate: 'CPU' });
    expect(engine.delegate).toBe('CPU');
    expect(h.options[0].baseOptions.delegate).toBe('CPU');
    expect(h.options[0].canvas).toBeUndefined();
  });

  it('falls back to CPU when the GPU delegate cannot start, and frees the unused canvas', async () => {
    h.failGpu = true;
    const engine = await createInferenceEngine(gpuCfg());

    expect(engine.delegate).toBe('CPU');
    expect(engine.fallbackReason).toMatch(/no GL/);
    expect(h.options).toHaveLength(1); // only the CPU build reached createFromOptions
    expect(h.options[0].baseOptions.delegate).toBe('CPU');
    expect(h.options[0].canvas).toBeUndefined();
  });

  it('detect after close fails loudly instead of returning stale empty frames', async () => {
    const engine = await createInferenceEngine(gpuCfg());
    engine.close();
    await expect(engine.detect({}, 1)).rejects.toThrow(/closed/);
  });

  it('a normal detect still returns the contract shape', async () => {
    const engine = await createInferenceEngine(gpuCfg());
    const out = await engine.detect({}, 1000);
    expect(out).toMatchObject({ timestampMs: 1000, detections: [] });
    expect(Array.isArray(out.rejected)).toBe(true);
    expect(Number.isFinite(out.inferenceMs)).toBe(true);
  });
});

// B3: a lost WebGL context must be recovered, not left showing "tracking".
// The controller is DOM-free, so the rules are tested with fakes: one run at a time, both rebuilds
// attempted, honest status, and a later loss may retry after a failure.

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createGraphicsRecovery } from '../src/ui/recovery.js';
import { resolveConfig } from '../src/core/contract/config.js';

/** @param {Partial<{stage: () => Promise<void>, inference: () => Promise<void>}>} [impl] */
function makeDeps(impl = {}) {
  const calls = [];
  const deps = {
    calls,
    onLost: vi.fn(() => calls.push('lost')),
    rebuildStage: vi.fn(async () => {
      calls.push('stage');
      await impl.stage?.();
    }),
    rebuildInference: vi.fn(async () => {
      calls.push('inference');
      await impl.inference?.();
    }),
    onRecovered: vi.fn(() => calls.push('recovered')),
    onFailed: vi.fn((errors) => calls.push(['failed', errors.length])),
  };
  return deps;
}

describe('graphics recovery (B3)', () => {
  it('reports the lost state, rebuilds stage then inference, then reports recovery', async () => {
    const deps = makeDeps();
    const recovery = createGraphicsRecovery(deps);

    await expect(recovery.handleLost()).resolves.toBe(true);

    expect(deps.calls).toEqual(['lost', 'stage', 'inference', 'recovered']);
    expect(recovery.isRecovering()).toBe(false);
  });

  it('runs once for concurrent losses (the second joins the first run)', async () => {
    /** @type {() => void} */ let release;
    const gate = new Promise((resolve) => {
      release = /** @type {any} */ (resolve);
    });
    const deps = makeDeps({ stage: () => gate });
    const recovery = createGraphicsRecovery(deps);

    const first = recovery.handleLost();
    const second = recovery.handleLost();
    expect(first).toBe(second);
    expect(recovery.isRecovering()).toBe(true);
    expect(deps.rebuildStage).toHaveBeenCalledTimes(1);
    expect(deps.onLost).toHaveBeenCalledTimes(1);

    release();
    await Promise.all([first, second]);
    expect(deps.rebuildInference).toHaveBeenCalledTimes(1);
    expect(deps.onRecovered).toHaveBeenCalledTimes(1);
  });

  it('still rebuilds inference when the stage rebuild fails, and reports the failure', async () => {
    const deps = makeDeps({
      stage: () => Promise.reject(new Error('no gl')),
    });
    const recovery = createGraphicsRecovery(deps);

    await expect(recovery.handleLost()).resolves.toBe(false);

    expect(deps.rebuildInference).toHaveBeenCalledTimes(1);
    expect(deps.onRecovered).not.toHaveBeenCalled();
    expect(deps.onFailed).toHaveBeenCalledTimes(1);
    expect(deps.onFailed.mock.calls[0][0]).toHaveLength(1);
  });

  it('collects both errors when both rebuilds fail', async () => {
    const deps = makeDeps({
      stage: () => Promise.reject(new Error('no gl')),
      inference: () => Promise.reject(new Error('no wasm')),
    });
    const recovery = createGraphicsRecovery(deps);

    await expect(recovery.handleLost()).resolves.toBe(false);
    expect(deps.onFailed.mock.calls[0][0]).toHaveLength(2);
  });

  it('allows a retry after a failed run', async () => {
    let attempt = 0;
    const deps = makeDeps({
      stage: () => (attempt++ === 0 ? Promise.reject(new Error('first')) : Promise.resolve()),
    });
    const recovery = createGraphicsRecovery(deps);

    await expect(recovery.handleLost()).resolves.toBe(false);
    await expect(recovery.handleLost()).resolves.toBe(true);
    expect(deps.rebuildStage).toHaveBeenCalledTimes(2);
    expect(deps.onRecovered).toHaveBeenCalledTimes(1);
  });
});

describe('resolveConfig range checks', () => {
  it('rejects filter.maxGapMs <= 0 at the boundary instead of failing later in the filter', () => {
    expect(() => resolveConfig({ filter: { maxGapMs: 0 } })).toThrow(RangeError);
    expect(() => resolveConfig({ filter: { maxGapMs: -1 } })).toThrow(/maxGapMs/);
  });

  it('keeps the default and accepts a positive value', () => {
    expect(resolveConfig().filter.maxGapMs).toBe(300);
    expect(resolveConfig({ filter: { maxGapMs: 50 } }).filter.maxGapMs).toBe(50);
  });
});

describe('main.js wiring (B3 round)', () => {
  const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');

  it('uses the Backend output module directly, with no local fallback left', () => {
    expect(main).toMatch(/import \{ createOutputApi \} from '\.\/core\/output\/index\.js'/);
    expect(main).not.toMatch(/createLocalOutputApi/);
    expect(main).not.toMatch(/import\.meta\.glob/);
  });

  it('a throwing publish listener cannot end the processing loop', () => {
    // both the frame path and reset publish inside try/catch and count the error
    expect(main.match(/output\.publish\(/g)).toHaveLength(2);
    expect(main.match(/publishErrors \+= 1/g)).toHaveLength(2);
    expect(main).toMatch(/catch \(e\) \{\s*\/\/ CONTRACT §7/);
  });

  it('a lost MediaPipe context and a lost renderer context both start the same recovery', () => {
    expect(main).toMatch(/onContextLost: \(\) => void graphicsRecovery\.handleLost\(\)/);
    expect(main).toMatch(/rebuildStage: rebuildStageAfterLoss/);
    expect(main).toMatch(/rebuildInference: rebuildInferenceAfterLoss/);
  });
});

describe('stage teardown', () => {
  const stage = readFileSync(new URL('../src/adapters/stage.js', import.meta.url), 'utf8');

  it('frees the old WebGL context when a renderer is disposed after a loss', () => {
    // iOS keeps only a handful of contexts alive; a rebuild must release the previous one.
    expect(stage).toMatch(/renderer\.forceContextLoss\(\)/);
    expect(stage).toMatch(/removeEventListener\('webglcontextlost'/);
  });
});

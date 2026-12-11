// Output API (CONTRACT.md §2.2, §3, §7): publish / subscribe / getLatest, frozen frames, slots.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { createOutputApi } from '../src/core/output/index.js';
import { checkHandOutput, createEmptyHandOutput, DEFAULT_CONFIG } from '../src/core/contract/index.js';
import { createHandTracker } from '../src/core/tracking/index.js';
import { createLandmarkFilter } from '../src/core/filter/index.js';
import { checkPlausibility } from '../src/core/validation/index.js';
import { FRAME_MS, makeDetection, makeTick, rng, shuffled } from './helpers/synthetic-hands.js';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '../src');

let nextId = 0;
function frame(overrides = {}) {
  const left = createEmptyHandOutput('Left');
  const right = createEmptyHandOutput('Right');
  return { frameId: nextId++, timestampMs: 1000, frameWidth: 1280, frameHeight: 720, left, right, metrics: { fps: 30, latencyP95Ms: 12 }, ...overrides };
}

function expectDeepFrozen(value, path = 'frame') {
  if (value === null || typeof value !== 'object') return;
  expect(Object.isFrozen(value), `${path} frozen`).toBe(true);
  for (const [k, v] of Object.entries(value)) expectDeepFrozen(v, `${path}.${k}`);
}

describe('output API: publish / getLatest / subscribe', () => {
  it('getLatest() is null before the first publish, then the last published frame', () => {
    const out = createOutputApi();
    expect(out.getLatest()).toBeNull();
    const a = frame();
    const b = frame();
    out.publish(a);
    expect(out.getLatest()).toBe(a);
    out.publish(b);
    expect(out.getLatest()).toBe(b);
  });

  it('notifies every listener synchronously, in subscribe order, with the same frame object', () => {
    const out = createOutputApi();
    const calls = [];
    out.subscribe((f) => calls.push(['a', f]));
    out.subscribe((f) => calls.push(['b', f]));
    const f = frame();
    out.publish(f);
    expect(calls).toEqual([['a', f], ['b', f]]); // already there when publish() returns
    expect(calls[0][1]).toBe(f);
    expect(calls[1][1]).toBe(out.getLatest());
  });

  it('a new subscriber gets only later frames (no replay); use getLatest() for the current one', () => {
    const out = createOutputApi();
    out.publish(frame());
    const cb = vi.fn();
    out.subscribe(cb);
    expect(cb).not.toHaveBeenCalled();
    out.publish(frame());
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('unsubscribe stops notifications and is idempotent; other listeners keep working', () => {
    const out = createOutputApi();
    const a = vi.fn();
    const b = vi.fn();
    const offA = out.subscribe(a);
    out.subscribe(b);
    out.publish(frame());
    offA();
    offA();
    out.publish(frame());
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);
  });

  it('the same function subscribed twice is called once per frame', () => {
    const out = createOutputApi();
    const cb = vi.fn();
    out.subscribe(cb);
    out.subscribe(cb);
    out.publish(frame());
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('subscribe(non-function) throws TypeError', () => {
    const out = createOutputApi();
    expect(() => out.subscribe(null)).toThrow(TypeError);
    expect(() => out.subscribe({})).toThrow(TypeError);
  });

  it('two output instances do not share listeners or latest', () => {
    const a = createOutputApi();
    const b = createOutputApi();
    const cb = vi.fn();
    a.subscribe(cb);
    b.publish(frame());
    expect(cb).not.toHaveBeenCalled();
    expect(a.getLatest()).toBeNull();
  });

  it('republishing the same frameId is allowed (main republishes the latest frame after resetTracking)', () => {
    const out = createOutputApi();
    const f = frame({ frameId: 7 });
    out.publish(f);
    const again = { ...f, left: createEmptyHandOutput('Left'), right: createEmptyHandOutput('Right') };
    expect(() => out.publish(again)).not.toThrow();
    expect(out.getLatest()).toBe(again);
  });
});

describe('output API: frames are frozen and stay unchanged (§2.2)', () => {
  it('the published frame is deep-frozen: frame, hands, point arrays, points, metrics', () => {
    const out = createOutputApi();
    const pts = Array.from({ length: 21 }, (_, i) => ({ x: i / 21, y: 0.5, z: 0 }));
    const left = { ...createEmptyHandOutput('Left'), landmarks: pts, rawLandmarks: pts.map((p) => ({ ...p })) };
    const f = frame({ left });
    out.publish(f);
    expectDeepFrozen(f);
    expect(() => {
      f.metrics.fps = 1;
    }).toThrow(TypeError);
    expect(() => {
      f.left.landmarks[0].x = 9;
    }).toThrow(TypeError);
  });

  it('a kept reference to an old frame does not change when later frames are published', () => {
    const out = createOutputApi();
    let kept = null;
    out.subscribe((f) => {
      kept ??= f;
    });
    const first = frame({ metrics: { fps: 30 } });
    out.publish(first);
    const snapshot = structuredClone(first);
    for (let i = 0; i < 5; i++) out.publish(frame({ metrics: { fps: 10 + i } }));
    expect(kept).toBe(first);
    expect(structuredClone(kept)).toEqual(snapshot);
  });

  it('a listener cannot mutate the frame for the listeners after it', () => {
    const out = createOutputApi();
    out.subscribe((f) => {
      f.left.trackId = 99;
    });
    const seen = [];
    out.subscribe((f) => seen.push(f.left.trackId));
    const f = frame();
    expect(() => out.publish(f)).toThrow(TypeError); // the mutating listener's error is reported
    expect(seen).toEqual([null]);
  });
});

describe('output API: slot guarantee and errors are never swallowed', () => {
  for (const [name, bad] of [
    ['left slot holds a Right hand', () => frame({ left: createEmptyHandOutput('Right') })],
    ['right slot holds a Left hand', () => frame({ right: createEmptyHandOutput('Left') })],
    ['left slot missing', () => frame({ left: undefined })],
    ['right slot null', () => frame({ right: null })],
    ['frame is null', () => null],
  ]) {
    it(`rejects a frame whose ${name}: throws TypeError, publishes nothing`, () => {
      const out = createOutputApi();
      const cb = vi.fn();
      out.subscribe(cb);
      const good = frame();
      out.publish(good);
      expect(() => out.publish(bad())).toThrow(TypeError);
      expect(cb).toHaveBeenCalledTimes(1);
      expect(out.getLatest()).toBe(good);
    });
  }

  it('a throwing listener does not stop the others, and its error is rethrown', () => {
    const out = createOutputApi();
    const boom = new Error('boom');
    const after = vi.fn();
    out.subscribe(() => {
      throw boom;
    });
    out.subscribe(after);
    const f = frame();
    expect(() => out.publish(f)).toThrow(boom);
    expect(after).toHaveBeenCalledWith(f);
    expect(out.getLatest()).toBe(f);
    // and the API keeps working for the next frame
    const g = frame();
    expect(() => out.publish(g)).toThrow(boom);
    expect(after).toHaveBeenLastCalledWith(g);
  });

  it('several throwing listeners → one AggregateError with all of them', () => {
    const out = createOutputApi();
    const e1 = new Error('one');
    const e2 = new Error('two');
    out.subscribe(() => {
      throw e1;
    });
    out.subscribe(() => {
      throw e2;
    });
    let caught;
    try {
      out.publish(frame());
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(AggregateError);
    expect(caught.errors).toEqual([e1, e2]);
  });

  it('publish() from inside a listener throws (would reorder frames); the outer frame still reaches everyone', () => {
    const out = createOutputApi();
    const seen = [];
    out.subscribe((f) => {
      seen.push(['a', f.frameId]);
      out.publish(frame());
    });
    out.subscribe((f) => seen.push(['b', f.frameId]));
    const f = frame();
    expect(() => out.publish(f)).toThrow(/inside a listener/);
    expect(seen).toEqual([['a', f.frameId], ['b', f.frameId]]);
    expect(out.getLatest()).toBe(f);
  });

  it('unsubscribe during dispatch: the removed listener is not called for this frame', () => {
    const out = createOutputApi();
    const b = vi.fn();
    let offB;
    out.subscribe(() => offB());
    offB = out.subscribe(b);
    out.publish(frame());
    expect(b).not.toHaveBeenCalled();
  });

  it('subscribe during dispatch: the new listener starts from the next frame', () => {
    const out = createOutputApi();
    const late = vi.fn();
    let added = false;
    out.subscribe(() => {
      if (!added) out.subscribe(late);
      added = true;
    });
    out.publish(frame());
    expect(late).not.toHaveBeenCalled();
    out.publish(frame());
    expect(late).toHaveBeenCalledTimes(1);
  });
});

describe('output API with the real tracker (tracker → output, as in main.js)', () => {
  it('300 frames, hands in and out of view: every frame valid, frozen, slots right, tracker unaffected', () => {
    const tracker = createHandTracker(DEFAULT_CONFIG, { createLandmarkFilter, checkPlausibility });
    const out = createOutputApi();
    const frames = [];
    out.subscribe((f) => frames.push(f));
    const rand = rng(11);
    for (let i = 0; i < 300; i++) {
      const ts = 1000 + i * FRAME_MS;
      const t = i / 30;
      const hands = [];
      if (i % 120 < 90) hands.push(makeDetection({ x: 0.3 + 0.05 * Math.sin(t), y: 0.5, hand: 'Left' }));
      if (i % 100 < 60) hands.push(makeDetection({ x: 0.7, y: 0.5 + 0.05 * Math.cos(t), hand: 'Right' }));
      const r = tracker.update(shuffled(hands, rand), makeTick(i, ts));
      out.publish({ frameId: i, timestampMs: ts, frameWidth: 1280, frameHeight: 720, left: r.left, right: r.right, metrics: { fps: 30 } });
    }
    expect(frames).toHaveLength(300);
    expect(out.getLatest()).toBe(frames.at(-1));
    const states = new Set();
    frames.forEach((f, i) => {
      expect(f.frameId).toBe(i);
      expect(checkHandOutput(f.left, 'Left'), `frame ${i}`).toEqual([]);
      expect(checkHandOutput(f.right, 'Right'), `frame ${i}`).toEqual([]);
      expectDeepFrozen(f, `frame ${i}`);
      states.add(f.left.state).add(f.right.state);
    });
    // the run really went through hidden and lost hands, not only TRACKED
    expect(states).toEqual(new Set(['TRACKED', 'TEMPORARILY_LOST', 'LOST']));
    // freezing the tracker's output did not break the tracker (it keeps no mutable refs to it)
    expect(frames.at(-1).left.state).toBe('TRACKED');
  });
});

describe('main.js uses this module directly (no fallback publisher)', () => {
  it('imports createOutputApi from src/core/output and keeps no local copy', async () => {
    const main = readFileSync(resolve(SRC, 'main.js'), 'utf8');
    expect(main).toMatch(/import\s*\{\s*createOutputApi\s*\}\s*from\s*'\.\/core\/output\/index\.js'/);
    expect(main).not.toMatch(/import\.meta\.glob/);
    expect(main).not.toMatch(/createLocalOutputApi/);
    const target = resolve(SRC, 'core/output/index.js');
    expect(existsSync(target)).toBe(true);
    const mod = await import(pathToFileURL(target).href);
    expect(mod.createOutputApi).toBe(createOutputApi);
  });

  it('publish errors are caught so the processing loop cannot die (CONTRACT §7 caller rule)', () => {
    const main = readFileSync(resolve(SRC, 'main.js'), 'utf8');
    expect(main).toMatch(/try\s*\{[\s\S]*?output\.publish\(/);
    expect(main).toMatch(/catch[\s\S]*?publishErrors\s*\+=\s*1/);
  });
});

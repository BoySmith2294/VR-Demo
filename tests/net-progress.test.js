// ด่านซ่อมเน็ต: one mission run (clock, actions, hint, stars) and the saved bests (src/ui/net-progress.js).
import { describe, expect, it } from 'vitest';
import { createMissionRun, starsFor, createProgressStore, PROGRESS_KEY } from '../src/ui/net-progress.js';
import { MISSIONS } from '../src/ui/net-missions.js';

const m2 = /** @type {any} */ (MISSIONS.find((m) => m.id === 'm2-gateway'));
const fix = { type: 'set_gateway', device: 'pc1', gateway: '192.168.10.1' };

describe('net progress', () => {
  it('stars: pass, par time, par actions; hint drops the time star', () => {
    const m = { parMs: 1000, parActions: 2 };
    const r = (/** @type {any} */ o) => starsFor({ passed: true, elapsedMs: 500, actions: 1, hintUsed: false, ...o }, /** @type {any} */ (m));
    expect(r({ passed: false })).toBe(0);
    expect(r({})).toBe(3);
    expect(r({ elapsedMs: 1000, actions: 2 })).toBe(3);
    expect(r({ elapsedMs: 1001 })).toBe(2);
    expect(r({ actions: 3 })).toBe(2);
    expect(r({ hintUsed: true })).toBe(2);
    expect(r({ hintUsed: true, actions: 3 })).toBe(1);
  });

  it('clock stops when passed; send and unchanged acts do not count', () => {
    let t = 0;
    const run = createMissionRun(m2, { now: () => t });
    expect(run.getState()).toMatchObject({ actions: 0, elapsedMs: 0, passed: false, stars: 0 });
    t = 100;
    expect(run.send().ok).toBe(false); // starts the clock
    t = 600;
    expect(run.send().ok).toBe(false);
    expect(run.act({ type: 'set_gateway', device: 'pc1', gateway: '192.168.10.254' })).toEqual({ ok: true, changed: false, passed: false });
    expect(run.act({ type: 'set_gateway', device: 'srv1', gateway: '1.1.1.1' })).toMatchObject({ ok: false, changed: false });
    expect(run.getState().actions).toBe(0);
    t = 1100;
    expect(run.act(/** @type {any} */ (fix))).toEqual({ ok: true, changed: true, passed: true });
    t = 999_999;
    expect(run.getState()).toMatchObject({ actions: 1, elapsedMs: 1000, passed: true, stars: 3 });
    expect(run.send().ok).toBe(true);
    expect(run.useHint()).toBe(m2.hint);
    run.reset();
    expect(run.getState()).toMatchObject({ actions: 0, elapsedMs: 0, passed: false, hintUsed: false });
    expect(run.state()).toBe(m2.start);
  });

  it('store keeps the best and survives bad storage', () => {
    const bad = { getItem: () => '{oops', setItem: () => {} };
    expect(createProgressStore(bad).get('m1-cable')).toBeNull();
    const throwing = { getItem: () => { throw new Error('private mode'); }, setItem: () => { throw new Error('quota'); } };
    expect(() => createProgressStore(throwing).record('m1-cable', 2, 5000)).not.toThrow();
    expect(createProgressStore(throwing).get('m1-cable')).toBeNull();
    const nul = createProgressStore(null);
    expect(() => nul.record('m1-cable', 3, 1)).not.toThrow();
    expect(nul.get('m1-cable')).toBeNull();

    const map = new Map();
    const storage = { getItem: (/** @type {string} */ k) => map.get(k) ?? null, setItem: (/** @type {string} */ k, /** @type {string} */ v) => void map.set(k, v) };
    const s = createProgressStore(storage);
    s.record('m1-cable', 2, 9000);
    s.record('m1-cable', 1, 4000);
    expect(s.get('m1-cable')).toEqual({ bestStars: 2, bestMs: 4000 });
    s.record('m1-cable', 0, 100); // not passed: nothing kept
    expect(createProgressStore(storage).get('m1-cable')).toEqual({ bestStars: 2, bestMs: 4000 });
    expect([...map.keys()]).toEqual([PROGRESS_KEY]);
    expect(PROGRESS_KEY).toBe('vr-demo.netfix.v1');
  });
});

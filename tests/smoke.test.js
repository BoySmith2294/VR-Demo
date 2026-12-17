import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const at = (p) => `${root}${p}`;

describe('scaffold smoke', () => {
  it('loads the shared contract as an ES module', async () => {
    const contract = await import('../src/core/contract/index.js');
    expect(contract.LANDMARK_COUNT).toBe(21);
  });

  it('resolves the pinned runtime dependencies', async () => {
    const vision = await import('@mediapipe/tasks-vision');
    expect(typeof vision.GestureRecognizer).toBe('function');
    const three = await import('three');
    expect(typeof three.WebGLRenderer).toBe('function');
  });

  it('has local runtime assets (setup-assets ran)', () => {
    const wasm = readdirSync(at('public/wasm'));
    expect(wasm.some((f) => f.endsWith('.wasm'))).toBe(true);
    const model = at('public/models/gesture_recognizer.task');
    expect(existsSync(model)).toBe(true);
    expect(statSync(model).size).toBeGreaterThan(1_000_000);
  });

  it('does not reference a CDN for runtime assets', () => {
    const main = readFileSync(at('src/main.js'), 'utf8');
    expect(main).not.toMatch(/cdn\.jsdelivr|unpkg\.com|storage\.googleapis\.com/);
  });
});

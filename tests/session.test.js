// Orchestrator rules (QA B1, Security S2/S3/S7): UI refresh on state change, camera session lifecycle.
// No DOM: the session gets fakes, the camera is the real engine on a fake getUserMedia.
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG } from '../src/core/contract/index.js';
import { createCameraEngine } from '../src/camera/index.js';
import { handKey, shouldRefresh } from '../src/ui/dashboard.js';
import { cameraErrorMessage, createCameraSession } from '../src/ui/session.js';

const flush = () => new Promise((r) => setTimeout(r, 0));

// ---------- B1: the frame that changes hand state is never throttled away ----------
const frame = (l, r, id = 1) => ({ left: { state: l, trackId: l === 'LOST' ? null : id }, right: { state: r, trackId: r === 'LOST' ? null : id + 1 } });

/** Same rule as dashboard.update(): returns what the hand card would show after each frame. */
function simulateCard(frames) {
  const shown = { lastUi: -Infinity, lastKey: null };
  let card = null;
  for (const [f, now] of frames) {
    if (!shouldRefresh(shown, f, now, false)) continue;
    shown.lastUi = now;
    shown.lastKey = handKey(f);
    card = `${f.left.state}/${f.right.state}`;
  }
  return card;
}

describe('B1 dashboard refresh', () => {
  it('throttles frames that do not change hand state', () => {
    const shown = { lastUi: 1000, lastKey: handKey(frame('TRACKED', 'TRACKED')) };
    expect(shouldRefresh(shown, frame('TRACKED', 'TRACKED'), 1010, false)).toBe(false);
    expect(shouldRefresh(shown, frame('TRACKED', 'TRACKED'), 1200, false)).toBe(true);
  });

  it('always passes a state change or new trackId inside the throttle window', () => {
    const shown = { lastUi: 1000, lastKey: handKey(frame('TRACKED', 'TRACKED')) };
    expect(shouldRefresh(shown, frame('LOST', 'LOST'), 1001, false)).toBe(true);
    expect(shouldRefresh(shown, frame('TRACKED', 'TRACKED', 7), 1001, false)).toBe(true);
    expect(shouldRefresh(shown, frame('PREDICTED', 'TRACKED'), 1001, false)).toBe(true);
  });

  it('stop right after a TRACKED frame leaves the card LOST in 16/16 timings', () => {
    let ok = 0;
    for (let i = 0; i < 16; i++) {
      const t = 1000 + i * 9; // the reset frame lands 0..135 ms after the last UI refresh
      const card = simulateCard([
        [frame('TRACKED', 'TRACKED'), 1000],
        [frame('TRACKED', 'TRACKED'), t],
        [frame('LOST', 'LOST'), t + 1], // resetTracking('CAMERA_STOPPED'): last frame, nothing follows
      ]);
      if (card === 'LOST/LOST') ok++;
    }
    expect(ok).toBe(16);
  });
});

// ---------- session fakes ----------
function fakeTrack() {
  const listeners = new Set();
  return {
    kind: 'video',
    label: 'fake',
    readyState: 'live',
    getSettings: () => ({ facingMode: 'environment', width: 1280, height: 720, frameRate: 30, deviceId: 'd1' }),
    stop() { this.readyState = 'ended'; },
    addEventListener: (_e, cb) => listeners.add(cb),
    removeEventListener: (_e, cb) => listeners.delete(cb),
    fireEnded() { for (const cb of listeners) cb(); },
  };
}
const fakeStream = (tracks) => ({ getTracks: () => tracks, getVideoTracks: () => tracks });
const fakeVideo = () => ({
  srcObject: null, videoWidth: 1280, videoHeight: 720, muted: false, playsInline: false,
  setAttribute() {}, addEventListener() {}, removeEventListener() {}, play: async () => {},
});

/** getUserMedia that waits until the test resolves it (the permission prompt is open). */
function pendingGum() {
  const track = fakeTrack();
  let resolve;
  const getUserMedia = vi.fn(() => new Promise((r) => { resolve = () => r(fakeStream([track])); }));
  return { track, getUserMedia, grant: () => resolve() };
}

function makeSession(getUserMedia, overrides = {}) {
  const page = { hidden: false };
  const video = fakeVideo();
  const calls = { started: 0, stopped: [], errors: [], schedStart: 0, schedStop: 0 };
  const session = createCameraSession({
    createCamera: () => createCameraEngine(video, DEFAULT_CONFIG.camera, { env: { isSecureContext: true, navigator: { mediaDevices: { getUserMedia } } } }),
    scheduler: { start: () => calls.schedStart++, stop: () => calls.schedStop++ },
    ensureReady: async () => true,
    isHidden: () => page.hidden,
    onStarted: () => calls.started++,
    onStopped: (r) => calls.stopped.push(r),
    onError: (e) => calls.errors.push(e),
    ...overrides,
  });
  return { session, page, video, calls };
}

describe('S2 hide while getUserMedia is pending', () => {
  it('visibilitychange to hidden releases the camera; the late stream is ended, never shown', async () => {
    const g = pendingGum();
    const { session, page, video, calls } = makeSession(g.getUserMedia);
    const p = session.start();
    await flush();
    expect(g.getUserMedia).toHaveBeenCalledTimes(1);
    expect(session.hasCamera()).toBe(true);
    expect(session.isRunning()).toBe(false);

    page.hidden = true;
    session.handleHidden();
    expect(session.hasCamera()).toBe(false);

    g.grant(); // user allows the prompt after the tab was hidden
    await p;
    await flush();
    expect(g.track.readyState).toBe('ended');
    expect(video.srcObject).toBe(null);
    expect(session.isRunning()).toBe(false);
    expect(calls.started).toBe(0);
    expect(calls.schedStart).toBe(0);
    expect(calls.errors).toEqual([]); // a cancelled start is not a user error
    expect(calls.stopped).toEqual(['CAMERA_STOPPED']);
  });

  it('pagehide during the pending start releases the camera too', async () => {
    const g = pendingGum();
    const { session } = makeSession(g.getUserMedia);
    const p = session.start();
    await flush();
    session.handlePageHide();
    g.grant();
    await p;
    await flush();
    expect(g.track.readyState).toBe('ended');
    expect(session.isRunning()).toBe(false);
  });

  it('visible visibilitychange does nothing; hidden while running stops', async () => {
    const t = fakeTrack();
    const { session, page, calls } = makeSession(async () => fakeStream([t]));
    await session.start();
    session.handleHidden(); // still visible
    expect(session.isRunning()).toBe(true);
    page.hidden = true;
    session.handleHidden();
    expect(t.readyState).toBe('ended');
    expect(session.isRunning()).toBe(false);
    expect(calls.schedStop).toBeGreaterThan(0);
  });

  it('never opens the camera when the page went hidden while the model loaded', async () => {
    const gum = vi.fn();
    let ready;
    const { session, page } = makeSession(gum, { ensureReady: () => new Promise((r) => { ready = r; }) });
    const p = session.start();
    page.hidden = true;
    ready(true);
    await p;
    expect(gum).not.toHaveBeenCalled();
    expect(session.hasCamera()).toBe(false);
  });
});

describe('S3 failure after camera.start()', () => {
  it('onStarted throws: stream stopped, not running, error reported', async () => {
    const t = fakeTrack();
    const { session, calls } = makeSession(async () => fakeStream([t]), {
      onStarted: () => { throw new Error('ui boom'); },
    });
    await session.start();
    expect(t.readyState).toBe('ended');
    expect(session.isRunning()).toBe(false);
    expect(session.hasCamera()).toBe(false);
    expect(calls.errors.map((e) => e.message)).toEqual(['ui boom']);
  });

  it('scheduler.start throws: stream stopped, scheduler stopped', async () => {
    const t = fakeTrack();
    let stops = 0;
    const { session, calls } = makeSession(async () => fakeStream([t]), {
      scheduler: { start: () => { throw new Error('no rVFC'); }, stop: () => stops++ },
    });
    await session.start();
    expect(t.readyState).toBe('ended');
    expect(session.isRunning()).toBe(false);
    expect(stops).toBeGreaterThan(0);
    expect(calls.errors).toHaveLength(1);
  });

  it('a failed start can be retried', async () => {
    let n = 0;
    const tracks = [fakeTrack(), fakeTrack()];
    const { session } = makeSession(async () => fakeStream([tracks[n++]]), {
      onStarted: () => { if (n === 1) throw new Error('first'); },
    });
    await session.start();
    await session.start();
    expect(tracks[0].readyState).toBe('ended');
    expect(tracks[1].readyState).toBe('live');
    expect(session.isRunning()).toBe(true);
    session.stop('USER');
    expect(tracks[1].readyState).toBe('ended');
  });

  it('track ended by the OS stops the session with an ENDED message', async () => {
    const t = fakeTrack();
    const { session, calls } = makeSession(async () => fakeStream([t]));
    await session.start();
    t.fireEnded();
    expect(session.isRunning()).toBe(false);
    expect(calls.errors).toEqual([{ code: 'ENDED' }]);
    expect(cameraErrorMessage(calls.errors[0])).toContain('กล้องถูกปิด');
  });
});

describe('S7 camera error messages', () => {
  it('permission denied is a human message, not a DOMException name', async () => {
    const { session, calls } = makeSession(async () => { throw Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }); });
    await session.start();
    expect(calls.errors[0].code).toBe('PERMISSION_DENIED');
    const msg = cameraErrorMessage(calls.errors[0]);
    expect(msg).not.toMatch(/NotAllowedError|Permission denied/);
    expect(msg).toContain('สิทธิ์');
    expect(session.isRunning()).toBe(false);
  });

  it('every known code has its own message', () => {
    const codes = ['PERMISSION_DENIED', 'NOT_FOUND', 'IN_USE', 'NOT_REAR', 'INSECURE_CONTEXT', 'NOT_SUPPORTED', 'ENDED'];
    const msgs = codes.map((code) => cameraErrorMessage({ code, message: 'NotAllowedError' }));
    expect(new Set(msgs).size).toBe(codes.length);
    for (const m of msgs) expect(m).not.toContain('NotAllowedError');
  });
});

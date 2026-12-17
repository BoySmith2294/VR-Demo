// Frontend units: scheduler, camera, normalize, metrics, mapping. No DOM: fakes only.
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, LANDMARK_COUNT, createEmptyHandOutput } from '../src/core/contract/index.js';
import { createFrameScheduler, pickFrameTime } from '../src/core/scheduler/index.js';
import { createCameraEngine, listCameras, mapGetUserMediaError } from '../src/camera/index.js';
import { normalizeResult } from '../src/mediapipe/normalize.js';
import { createMetricsCollector, quantile } from '../src/core/metrics/index.js';
import { computeTransform, toScreen } from '../src/adapters/mapping.js';

const flush = () => new Promise((r) => setTimeout(r, 0));

// ---------- scheduler ----------
function fakeVideo() {
  const cbs = [];
  return {
    videoWidth: 640,
    videoHeight: 480,
    readyState: 4,
    requestVideoFrameCallback(cb) {
      cbs.push(cb);
      return cbs.length;
    },
    cancelVideoFrameCallback() {
      cbs.length = 0;
    },
    /** Deliver one decoded frame to the pending callback. */
    frame(now, meta = {}) {
      const cb = cbs.shift();
      if (cb) cb(now, meta);
      return !!cb;
    },
  };
}

describe('scheduler', () => {
  const cfg = DEFAULT_CONFIG.scheduler;

  it('skips (never queues) frames that arrive while inference is busy', async () => {
    const v = fakeVideo();
    const ticks = [];
    let release;
    const s = createFrameScheduler(v, (t) => { ticks.push(t); return new Promise((r) => { release = r; }); }, cfg, { now: () => 0, doc: { hidden: false } });
    s.start();
    v.frame(10, { captureTime: 10 });
    await flush();
    v.frame(20, { captureTime: 20 });
    v.frame(30, { captureTime: 30 });
    expect(ticks).toHaveLength(1);
    expect(s.getStats().framesSkippedBusy).toBe(2);
    release();
    await flush();
    v.frame(40, { captureTime: 40 });
    await flush();
    expect(ticks.map((t) => t.timestampMs)).toEqual([10, 40]); // 20 and 30 dropped, not replayed
  });

  it('timestamps are strictly increasing even when frame times repeat or go back', async () => {
    const v = fakeVideo();
    const ticks = [];
    const s = createFrameScheduler(v, async (t) => { ticks.push(t); }, cfg, { now: () => 0, doc: { hidden: false } });
    s.start();
    for (const ct of [100, 100, 90, 200]) {
      v.frame(ct, { captureTime: ct });
      await flush();
    }
    const ts = ticks.map((t) => t.timestampMs);
    for (let i = 1; i < ts.length; i++) expect(ts[i]).toBeGreaterThan(ts[i - 1]);
    expect(s.getStats().timestampCorrections).toBeGreaterThan(0);
  });

  it('throttles to idleIntervalMs after idleAfterMs without hands', async () => {
    const v = fakeVideo();
    let clock = 0;
    const ticks = [];
    const s = createFrameScheduler(v, async (t) => { ticks.push(t); }, cfg, { now: () => clock, doc: { hidden: false } });
    s.start();
    s.setIdle(true);
    clock = cfg.idleAfterMs + 1;
    v.frame(clock);
    await flush();
    clock += 10; // < idleIntervalMs since the last run
    v.frame(clock);
    await flush();
    expect(ticks).toHaveLength(1);
    expect(s.getStats().framesSkippedIdle).toBe(1);
    s.setIdle(false);
    clock += 1;
    v.frame(clock);
    await flush();
    expect(ticks).toHaveLength(2);
  });

  it('stops itself when the document is hidden', () => {
    const v = fakeVideo();
    const doc = { hidden: false };
    const s = createFrameScheduler(v, async () => {}, cfg, { now: () => 0, doc });
    s.start();
    doc.hidden = true;
    v.frame(1);
    expect(s.isRunning()).toBe(false);
  });

  it('pickFrameTime prefers capture, then presentation, then callback time', () => {
    expect(pickFrameTime(9, { captureTime: 5, presentationTime: 7 }).sourceTimeKind).toBe('capture');
    expect(pickFrameTime(9, { presentationTime: 7 }).sourceTimeKind).toBe('presentation');
    expect(pickFrameTime(9, null)).toEqual({ sourceTimeMs: 9, sourceTimeKind: 'callback' });
  });
});

// ---------- camera ----------
function fakeTrack(facingMode) {
  const listeners = new Set();
  return {
    kind: 'video',
    label: 'fake',
    readyState: 'live',
    getSettings: () => ({ facingMode, width: 1280, height: 720, frameRate: 30, deviceId: 'd1' }),
    stop() { this.readyState = 'ended'; },
    addEventListener: (_e, cb) => listeners.add(cb),
    removeEventListener: (_e, cb) => listeners.delete(cb),
    fireEnded() { for (const cb of listeners) cb(); },
  };
}
function fakeStream(tracks) {
  return { getTracks: () => tracks, getVideoTracks: () => tracks.filter((t) => t.kind === 'video') };
}
function fakeCamVideo() {
  return {
    srcObject: null, videoWidth: 1280, videoHeight: 720, muted: false, playsInline: false,
    setAttribute() {}, addEventListener() {}, removeEventListener() {},
    play: async () => {},
  };
}
const env = (getUserMedia) => ({ isSecureContext: true, navigator: { mediaDevices: { getUserMedia } } });

describe('camera', () => {
  const cfg = DEFAULT_CONFIG.camera;

  it('stop() ends every track and clears srcObject', async () => {
    const tracks = [fakeTrack('environment'), { ...fakeTrack('environment'), kind: 'audio' }];
    tracks[1].stop = function () { this.readyState = 'ended'; };
    const video = fakeCamVideo();
    const cam = createCameraEngine(video, cfg, { env: env(async () => fakeStream(tracks)) });
    const info = await cam.start();
    expect(info.verifiedRear).toBe(true);
    cam.stop();
    expect(tracks.map((t) => t.readyState)).toEqual(['ended', 'ended']);
    expect(video.srcObject).toBe(null);
    expect(cam.getInfo()).toBe(null);
    cam.stop(); // idempotent
  });

  it('rejects a non-rear camera with NOT_REAR and releases it', async () => {
    const t = fakeTrack('user');
    const cam = createCameraEngine(fakeCamVideo(), cfg, { env: env(async () => fakeStream([t])) });
    await expect(cam.start()).rejects.toMatchObject({ code: 'NOT_REAR', facingMode: 'user' });
    expect(t.readyState).toBe('ended');
  });

  it('accepts a non-rear camera only with allowNonRear (DEV path)', async () => {
    const t = fakeTrack('user');
    const cam = createCameraEngine(fakeCamVideo(), cfg, { allowNonRear: true, env: env(async () => fakeStream([t])) });
    const info = await cam.start();
    expect(info.verifiedRear).toBe(false);
    cam.stop();
    expect(t.readyState).toBe('ended');
  });

  it('a picked camera (USB webcam) opens by exact deviceId, without facingMode, and need not be rear', async () => {
    const t = fakeTrack(undefined); // desktop webcams usually report no facingMode
    let constraints;
    const cam = createCameraEngine(fakeCamVideo(), cfg, {
      deviceId: 'usb-1',
      env: env(async (c) => { constraints = c; return fakeStream([t]); }),
    });
    const info = await cam.start();
    expect(constraints.video.deviceId).toEqual({ exact: 'usb-1' });
    expect(constraints.video.facingMode).toBeUndefined();
    expect(info.verifiedRear).toBe(false);
    cam.stop();
    expect(t.readyState).toBe('ended');
  });

  it('auto mode asks for the rear camera and NOT_REAR reports which camera it got', async () => {
    let constraints;
    const cam = createCameraEngine(fakeCamVideo(), cfg, {
      env: env(async (c) => { constraints = c; return fakeStream([fakeTrack(undefined)]); }),
    });
    await expect(cam.start()).rejects.toMatchObject({ code: 'NOT_REAR', deviceId: 'd1', facingMode: 'unknown' });
    expect(constraints.video.facingMode).toEqual({ ideal: 'environment' });
    expect(constraints.video.deviceId).toBeUndefined();
  });

  it('listCameras keeps only openable video inputs', async () => {
    const devices = [
      { kind: 'videoinput', deviceId: 'a', label: 'USB Camera' },
      { kind: 'audioinput', deviceId: 'm', label: 'Mic' },
      { kind: 'videoinput', deviceId: 'b', label: '' },
      { kind: 'videoinput', deviceId: '', label: '' }, // before permission: no id, cannot be opened
    ];
    const cams = await listCameras({ navigator: { mediaDevices: { enumerateDevices: async () => devices } } });
    expect(cams.map((c) => c.deviceId)).toEqual(['a', 'b']);
    expect(cams[0].label).toBe('USB Camera');
    expect(cams[1].label).not.toBe('');
    expect(await listCameras({ navigator: {} })).toEqual([]);
  });

  it('stop() during a pending getUserMedia still releases the camera', async () => {
    const t = fakeTrack('environment');
    let resolve;
    const cam = createCameraEngine(fakeCamVideo(), cfg, { env: env(() => new Promise((r) => { resolve = r; })) });
    const p = cam.start();
    cam.stop();
    resolve(fakeStream([t]));
    await expect(p).rejects.toBeTruthy();
    expect(t.readyState).toBe('ended');
  });

  it('track ended by the OS releases everything and notifies', async () => {
    const t = fakeTrack('environment');
    const cam = createCameraEngine(fakeCamVideo(), cfg, { env: env(async () => fakeStream([t])) });
    const reasons = [];
    cam.onChange((_i, r) => reasons.push(r));
    await cam.start();
    t.fireEnded();
    expect(reasons).toEqual(['started', 'ended']);
    expect(cam.getStream()).toBe(null);
  });

  it('maps getUserMedia errors and refuses insecure contexts', async () => {
    expect(mapGetUserMediaError({ name: 'NotAllowedError' })).toBe('PERMISSION_DENIED');
    expect(mapGetUserMediaError({ name: 'OverconstrainedError' })).toBe('NOT_FOUND');
    expect(mapGetUserMediaError({ name: 'NotReadableError' })).toBe('IN_USE');
    const cam = createCameraEngine(fakeCamVideo(), cfg, { env: { isSecureContext: false, navigator: {} } });
    await expect(cam.start()).rejects.toMatchObject({ code: 'INSECURE_CONTEXT' });
  });
});

// ---------- normalize ----------
function handPoints(cx = 0.5, cy = 0.5) {
  return Array.from({ length: LANDMARK_COUNT }, (_, i) => ({ x: cx + (i % 5) * 0.01, y: cy + Math.floor(i / 5) * 0.01, z: -0.01 * i }));
}

describe('normalize', () => {
  const v = DEFAULT_CONFIG.validation;

  it('reads handedness, keeps sourceIndex for debug only, fills wrist/palmCenter', () => {
    const r = normalizeResult(
      { landmarks: [handPoints()], worldLandmarks: [handPoints(0, 0)], handedness: [[{ categoryName: 'Left', score: 0.9 }]] },
      { invertReported: false }, v,
    );
    expect(r.detections).toHaveLength(1);
    const d = r.detections[0];
    expect(d.handedness).toBe('Left');
    expect(d.handednessScore).toBeCloseTo(0.9);
    expect(d.wrist).toEqual(d.landmarks[0]);
    expect(d.worldLandmarks).toHaveLength(LANDMARK_COUNT);
    expect(d.palmCenter).toBeTruthy();
  });

  it('applies invertReported only here', () => {
    const r = normalizeResult({ landmarks: [handPoints()], handedness: [[{ categoryName: 'Left', score: 0.8 }]] }, { invertReported: true }, v);
    expect(r.detections[0].handedness).toBe('Right');
  });

  it('unknown label gives null handedness with score 0; bad world landmarks give null', () => {
    const r = normalizeResult({ landmarks: [handPoints()], worldLandmarks: [[{ x: 1, y: 2, z: 3 }]], handedness: [[{ categoryName: 'Hand', score: 0.9 }]] }, { invertReported: false }, v);
    expect(r.detections[0].handedness).toBe(null);
    expect(r.detections[0].handednessScore).toBe(0);
    expect(r.detections[0].worldLandmarks).toBe(null);
  });

  it('rejects structurally bad hands with a reason instead of passing them on', () => {
    const bad = handPoints();
    bad[3] = { x: NaN, y: 0, z: 0 };
    const r = normalizeResult({ landmarks: [bad, handPoints().slice(0, 5)], handedness: [] }, { invertReported: false }, v);
    expect(r.detections).toHaveLength(0);
    expect(r.rejected).toHaveLength(2);
  });

  it('keeps the pretrained classifier\'s top pose per hand, null when there is none', () => {
    const r = normalizeResult(
      { landmarks: [handPoints(), handPoints()], handedness: [[{ categoryName: 'Left', score: 0.9 }], [{ categoryName: 'Right', score: 0.9 }]], gestures: [[{ categoryName: 'Closed_Fist', score: 0.83 }]] },
      { invertReported: false }, v,
    );
    expect(r.detections[0].gesture).toEqual({ name: 'Closed_Fist', score: 0.83 });
    expect(r.detections[1].gesture).toBe(null);
  });

  it('empty or missing result gives no detections', () => {
    expect(normalizeResult(null, { invertReported: false }, v)).toEqual({ detections: [], rejected: [] });
  });
});

// ---------- metrics ----------
const tick = (ts) => ({ frameId: ts, timestampMs: ts, sourceTimeMs: ts - 5, sourceTimeKind: 'capture', frameWidth: 640, frameHeight: 480 });
const stats = { framesSkippedBusy: 0, framesSkippedIdle: 0, timestampCorrections: 0 };
const lost = { left: createEmptyHandOutput('Left'), right: createEmptyHandOutput('Right') };

describe('metrics', () => {
  it('reports null (not 0) when there is not enough data', () => {
    const c = createMetricsCollector(DEFAULT_CONFIG.metrics);
    const m = c.record({ tick: tick(100), inference: null, tracker: { ...lost, events: [] }, schedulerStats: stats, delegate: null, publishTimeMs: 110 });
    expect(m.inferenceMsP50).toBe(null);
    expect(m.inferenceFps).toBe(null);
    expect(m.jitterRawPx).toBe(null);
    expect(m.detectionRate).toBe(null);
    expect(m.inferenceErrors).toBe(1);
    expect(m.frameAgeMs).toBe(15);
  });

  it('counts relabels, restarts (CREATED in a used slot) and rejections', () => {
    const c = createMetricsCollector(DEFAULT_CONFIG.metrics);
    const inf = { inferenceMs: 10, rejected: ['NON_FINITE'] };
    const ev = [
      { type: 'CREATED', trackId: 1, slot: 'Left', timestampMs: 0 },
      { type: 'RELABELED', trackId: 1, slot: 'Right', timestampMs: 0 },
      { type: 'REJECTED', trackId: 1, timestampMs: 0, reason: 'IMPLAUSIBLE_JUMP' },
      { type: 'CREATED', trackId: 2, slot: 'Left', timestampMs: 0 },
    ];
    c.record({ tick: tick(100), inference: inf, tracker: { ...lost, events: ev }, schedulerStats: stats, delegate: 'CPU', publishTimeMs: 100 });
    const m = c.record({ tick: tick(133), inference: { inferenceMs: 20, rejected: [] }, tracker: { ...lost, events: [] }, schedulerStats: stats, delegate: 'CPU', publishTimeMs: 133 });
    expect(m.relabels).toBe(1);
    expect(m.trackRestarts).toBe(1);
    expect(m.rejectedObservations).toBe(2);
    expect(m.inferenceFps).toBeCloseTo(1000 / 33);
    expect(m.inferenceMsP95).toBe(20);
    expect(m.detectionRate).toBe(0);
  });

  it('quantile', () => {
    expect(quantile([], 0.5)).toBe(null);
    expect(quantile([3, 1, 2], 0.5)).toBe(2);
    expect(quantile([1, 2, 3, 4], 0.95)).toBe(4);
  });
});

// ---------- mapping ----------
describe('mapping (object-fit)', () => {
  it('cover crops the longer side and centres it', () => {
    const t = computeTransform({ frameWidth: 640, frameHeight: 480, viewWidth: 400, viewHeight: 800, fit: 'cover', previewMirrored: false });
    expect(t.s).toBeCloseTo(800 / 480);
    expect(toScreen(t, 0.5, 0.5)).toEqual([200, 400]);
    expect(t.oy).toBeCloseTo(0);
    expect(t.ox).toBeLessThan(0);
  });

  it('contain letterboxes', () => {
    const t = computeTransform({ frameWidth: 640, frameHeight: 480, viewWidth: 400, viewHeight: 800, fit: 'contain', previewMirrored: false });
    expect(t.s).toBeCloseTo(400 / 640);
    expect(t.ox).toBeCloseTo(0);
    expect(t.oy).toBeGreaterThan(0);
  });

  it('never flips x (every camera follows the rear-camera rule, CONTRACT v1.4)', () => {
    const m = { frameWidth: 100, frameHeight: 100, viewWidth: 100, viewHeight: 100, fit: 'cover' };
    expect(toScreen(computeTransform({ ...m, previewMirrored: false }), 0.2, 0)[0]).toBeCloseTo(20);
    // an old caller that still passes true gets no mirror either
    expect(toScreen(computeTransform(/** @type {any} */ ({ ...m, previewMirrored: true })), 0.2, 0)[0]).toBeCloseTo(20);
  });
});

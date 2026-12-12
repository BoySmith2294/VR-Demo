// ขั้น 16: phone uses the ultra-wide rear lens first; landscape full-screen button. No DOM: fakes only.
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG } from '../src/core/contract/index.js';
import { createCameraEngine, isUltraWideLabel } from '../src/camera/index.js';
import { FULLSCREEN_TIP, canFullscreen, canLockLandscape, createFullscreenToggle, createLandscapeToggle } from '../src/ui/landscape.js';
import { orientationToLook } from '../src/ui/look-control.js';
import * as THREE from 'three';

const cfg = DEFAULT_CONFIG.camera;

/** A phone with cameras {deviceId, label, facingMode, zoomMin?}; getUserMedia honours deviceId/facingMode. */
function phone(cams) {
  const opened = [];
  const live = new Set();
  const track = (c) => {
    const t = {
      kind: 'video', label: c.label, readyState: 'live', zoom: 1,
      getSettings: () => ({ facingMode: c.facingMode, deviceId: c.deviceId, width: 1280, height: 720, frameRate: 30 }),
      getCapabilities: () => (c.zoomMin ? { zoom: { min: c.zoomMin, max: 8, step: 0.1 } } : {}),
      applyConstraints: vi.fn(async (k) => { t.zoom = k.advanced[0].zoom; }),
      stop() { t.readyState = 'ended'; live.delete(c.deviceId); },
      addEventListener() {}, removeEventListener() {},
    };
    return t;
  };
  const getUserMedia = vi.fn(async ({ video }) => {
    const c = video.deviceId ? cams.find((x) => x.deviceId === video.deviceId.exact)
      : cams.find((x) => x.facingMode === video.facingMode.ideal) ?? cams[0];
    if (!c) throw Object.assign(new Error('nf'), { name: 'NotFoundError' });
    if (live.size) throw Object.assign(new Error('busy'), { name: 'NotReadableError' }); // one camera at a time
    live.add(c.deviceId);
    opened.push(c.deviceId);
    const t = track(c);
    return { getTracks: () => [t], getVideoTracks: () => [t] };
  });
  const enumerateDevices = vi.fn(async () => cams.map((c) => ({ kind: 'videoinput', deviceId: c.deviceId, label: c.label })));
  const video = {
    srcObject: null, videoWidth: 1280, videoHeight: 720, muted: false, playsInline: false,
    setAttribute() {}, addEventListener() {}, removeEventListener() {}, play: async () => {},
  };
  return { opened, live, getUserMedia, enumerateDevices, video, env: { isSecureContext: true, navigator: { mediaDevices: { getUserMedia, enumerateDevices } } } };
}
const IPHONE = [
  { deviceId: 'front', label: 'Front Camera', facingMode: 'user' },
  { deviceId: 'main', label: 'Back Camera', facingMode: 'environment' },
  { deviceId: 'uw', label: 'Back Ultra Wide Camera', facingMode: 'environment' },
];

describe('ultra-wide lens first (phone, auto mode)', () => {
  it('labels: ultra-wide names in several languages; main, dual-wide and front are not', () => {
    for (const l of ['Back Ultra Wide Camera', 'กล้องอัลตร้าไวด์ด้านหลัง', 'Caméra arrière ultra grand-angle', '后置超广角相机', 'ultrawide']) expect(isUltraWideLabel(l), l).toBe(true);
    for (const l of ['Back Camera', 'Back Dual Wide Camera', 'Back Triple Camera', 'camera2 2, facing back', 'Front Camera', '']) expect(isUltraWideLabel(l), l).toBe(false);
  });

  it('opens the ultra-wide rear camera instead of the main one, never two at once', async () => {
    const p = phone(IPHONE);
    const cam = createCameraEngine(p.video, cfg, { env: p.env, preferWide: true });
    const info = await cam.start();
    expect(p.opened).toEqual(['main', 'uw']);
    expect(info.deviceId).toBe('uw');
    expect(info.verifiedRear).toBe(true);
    expect(cam.getLens()).toBe('ultrawide');
    expect([...p.live]).toEqual(['uw']);
    cam.stop();
    expect(cam.getLens()).toBe(null);
    expect(p.live.size).toBe(0);
  });

  it('an "ultra-wide" that is not a verified rear camera is dropped: back to the main lens', async () => {
    const p = phone([IPHONE[1], { deviceId: 'uw', label: 'Ultra Wide', facingMode: 'user' }]);
    const cam = createCameraEngine(p.video, cfg, { env: p.env, preferWide: true });
    const info = await cam.start();
    expect(info.deviceId).toBe('main');
    expect(cam.getLens()).toBe('main');
    expect([...p.live]).toEqual(['main']);
  });

  it('the ultra-wide fails to open: the main lens comes back', async () => {
    const p = phone(IPHONE);
    const real = p.getUserMedia.getMockImplementation();
    p.getUserMedia.mockImplementation(async (c) => {
      if (c.video.deviceId?.exact === 'uw') throw Object.assign(new Error('x'), { name: 'NotReadableError' });
      return real(c);
    });
    const cam = createCameraEngine(p.video, cfg, { env: p.env, preferWide: true });
    expect((await cam.start()).deviceId).toBe('main');
    expect(cam.getLens()).toBe('main');
  });

  it('no labelled ultra-wide (Android): zooms the rear camera out to its minimum when it allows < 1x', async () => {
    const p = phone([{ deviceId: 'b0', label: 'camera2 0, facing back', facingMode: 'environment', zoomMin: 0.6 }]);
    const cam = createCameraEngine(p.video, cfg, { env: p.env, preferWide: true });
    await cam.start();
    expect(cam.getLens()).toBe('zoom-out');
    expect(cam.getStream().getVideoTracks()[0].zoom).toBe(0.6);
  });

  it('nothing wider: keeps the main lens at 1x', async () => {
    const p = phone([{ deviceId: 'b0', label: 'camera2 0, facing back', facingMode: 'environment', zoomMin: 1 }]);
    const cam = createCameraEngine(p.video, cfg, { env: p.env, preferWide: true });
    await cam.start();
    expect(cam.getLens()).toBe('main');
    expect(cam.getStream().getVideoTracks()[0].applyConstraints).not.toHaveBeenCalled();
  });

  it('a camera the user picked, or a PC (preferWide off), is opened as is', async () => {
    for (const opts of [{ deviceId: 'main', preferWide: true }, { preferWide: false }]) {
      const p = phone(IPHONE);
      const cam = createCameraEngine(p.video, cfg, { env: p.env, ...opts });
      expect((await cam.start()).deviceId).toBe('main');
      expect(p.enumerateDevices).not.toHaveBeenCalled();
    }
  });
});

describe('landscape full-screen button', () => {
  function page({ lock = true, fs = true } = {}) {
    const listeners = {};
    const doc = {
      fullscreenElement: null,
      documentElement: fs ? { requestFullscreen: vi.fn(async () => { doc.fullscreenElement = doc.documentElement; listeners.fullscreenchange?.(); }) } : {},
      exitFullscreen: vi.fn(async () => { doc.fullscreenElement = null; listeners.fullscreenchange?.(); }),
      addEventListener: (k, cb) => { listeners[k] = cb; },
    };
    const orientation = { angle: 0, ...(lock ? { lock: vi.fn(async () => { orientation.angle = 90; }), unlock: vi.fn() } : {}) };
    const attrs = {};
    const button = { hidden: false, title: '', setAttribute: (k, v) => { attrs[k] = v; }, addEventListener: (k, cb) => { button[`on${k}`] = cb; } };
    return { win: { screen: { orientation }, document: /** @type {any} */ (doc) }, doc, orientation, button, attrs };
  }

  it('phone that can: shown; tap = full screen + landscape lock, tap again = back', async () => {
    const p = page();
    const t = createLandscapeToggle({ button: /** @type {any} */ (p.button), isPhone: true, win: p.win });
    expect(p.button.hidden).toBe(false);
    expect(await t.enter()).toBe('locked');
    expect(p.orientation.lock).toHaveBeenCalledWith('landscape');
    expect(p.attrs['aria-pressed']).toBe('true');
    expect(await t.leave()).toBe('off');
    expect(p.orientation.unlock).toHaveBeenCalled();
    expect(p.doc.fullscreenElement).toBe(null);
    expect(p.attrs['aria-pressed']).toBe('false');
  });

  it('lock refused (some browsers): stays full screen, the user turns the phone', async () => {
    const p = page();
    p.orientation.lock.mockRejectedValue(new Error('NotSupportedError'));
    const t = createLandscapeToggle({ button: /** @type {any} */ (p.button), isPhone: true, win: p.win });
    expect(await t.enter()).toBe('fullscreen-only');
  });

  it('⛶ full screen: shown where the page can go full screen, tap = on, tap again = off; ⇆ stays unlit', async () => {
    const p = page({ lock: false });
    const t = createFullscreenToggle({ button: /** @type {any} */ (p.button), win: p.win });
    expect(p.button.hidden).toBe(false);
    expect(t.isOn()).toBe(false);
    await p.button.onclick();
    await new Promise((r) => setTimeout(r, 0));
    expect(p.doc.fullscreenElement).not.toBe(null);
    expect(p.attrs['aria-pressed']).toBe('true');
    expect(p.attrs['aria-label']).toBe('ออกจากเต็มจอ');
    await p.button.onclick();
    await new Promise((r) => setTimeout(r, 0));
    expect(p.doc.fullscreenElement).toBe(null);
    expect(p.attrs['aria-pressed']).toBe('false');

    const q = page();
    const btn2 = { ...q.button, hidden: false, setAttribute() {}, addEventListener() {} };
    const land = createLandscapeToggle({ button: /** @type {any} */ (btn2), isPhone: true, win: q.win });
    await createFullscreenToggle({ button: /** @type {any} */ (q.button), win: q.win }).enter();
    expect(land.isOn()).toBe(false); // full screen from ⛶ is not "landscape on"
    expect(await land.enter()).toBe('locked'); // already full screen: just locks
    expect(land.isOn()).toBe(true);
  });

  it('⛶ uses the webkit prefix (iPad Safari) and hides on iPhone Safari (no page full screen)', async () => {
    const doc = /** @type {any} */ ({ webkitFullscreenElement: null, addEventListener: vi.fn() });
    doc.documentElement = { webkitRequestFullscreen: vi.fn(() => { doc.webkitFullscreenElement = doc.documentElement; }) };
    doc.webkitExitFullscreen = vi.fn(() => { doc.webkitFullscreenElement = null; });
    const b = { hidden: true, title: '', setAttribute() {}, addEventListener() {} };
    const t = createFullscreenToggle({ button: /** @type {any} */ (b), win: { document: doc } });
    expect(b.hidden).toBe(false);
    expect(await t.enter()).toBe('on');
    expect(t.isOn()).toBe(true);
    await t.leave();
    expect(t.isOn()).toBe(false);
    expect(doc.addEventListener).toHaveBeenCalledWith('webkitfullscreenchange', expect.any(Function));

    const iphone = page({ fs: false, lock: false });
    createFullscreenToggle({ button: /** @type {any} */ (iphone.button), win: iphone.win });
    expect(iphone.button.hidden).toBe(true);
    expect(canFullscreen(iphone.win)).toBe(false);
  });

  it('⛶ on every phone: iPhone Safari / in-app browser get a how-to tip instead of nothing', async () => {
    const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
    const tips = [];
    const ip = page({ fs: false, lock: false });
    const t = createFullscreenToggle({ button: /** @type {any} */ (ip.button), isPhone: true, showTip: (s) => tips.push(s),
      win: { ...ip.win, navigator: { userAgent: IPHONE_UA, maxTouchPoints: 5 } } });
    expect(ip.button.hidden).toBe(false);
    await ip.button.onclick();
    await new Promise((r) => setTimeout(r, 0));
    expect(tips).toEqual([FULLSCREEN_TIP.ios]);
    expect(t.canFullscreen).toBe(false);

    // Android in-app browser: API present but refused
    const lineApp = page();
    lineApp.doc.documentElement.requestFullscreen = vi.fn(async () => { throw new Error('not allowed'); });
    const t2 = createFullscreenToggle({ button: /** @type {any} */ (lineApp.button), isPhone: true, showTip: (s) => tips.push(s),
      win: { ...lineApp.win, navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 14) Line/14.0' } } });
    expect(await t2.enter()).toBe('tip');
    expect(tips.at(-1)).toBe(FULLSCREEN_TIP.other);

    // opened from the home-screen icon: already no browser bars, no button
    const home = page({ fs: false, lock: false });
    createFullscreenToggle({ button: /** @type {any} */ (home.button), isPhone: true, showTip: () => {},
      win: { ...home.win, navigator: { userAgent: IPHONE_UA, standalone: true } } });
    expect(home.button.hidden).toBe(true);
  });

  it('hidden on iPhone (no page full screen / no lock) and on a PC', () => {
    expect(canLockLandscape(page({ fs: false }).win)).toBe(false);
    expect(canLockLandscape(page({ lock: false }).win)).toBe(false);
    for (const [o, isPhone] of [[{ fs: false }, true], [{ lock: false }, true], [{}, false]]) {
      const p = page(o);
      createLandscapeToggle({ button: /** @type {any} */ (p.button), isPhone, win: p.win });
      expect(p.button.hidden).toBe(true);
    }
  });
});

describe('look sensor across a turn to landscape', () => {
  // W3C device angles from a device quaternion (three's 'YXZ' = beta, alpha, -gamma)
  const toW3C = (qd) => {
    const e = new THREE.Euler().setFromQuaternion(qd, 'YXZ');
    const d = THREE.MathUtils.radToDeg;
    return [d(e.y), d(e.x), -d(e.z)];
  };
  it('same back-camera direction in portrait and landscape (either way) gives the same yaw and pitch', () => {
    for (const [yawDeg, pitchDeg] of [[0, 0], [40, 10], [-120, -15]]) {
      // portrait, back camera at (yaw, pitch)
      const portrait = new THREE.Quaternion().setFromEuler(new THREE.Euler(THREE.MathUtils.degToRad(90 + pitchDeg), THREE.MathUtils.degToRad(yawDeg), 0, 'YXZ'));
      const ref = orientationToLook(...toW3C(portrait), 0);
      for (const screenDeg of [90, 270]) {
        // the phone turned about its own screen axis (z after the -90deg-about-X back-camera turn)
        const back = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
        const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), THREE.MathUtils.degToRad(screenDeg));
        const q = portrait.clone().multiply(back).multiply(turn).multiply(back.clone().invert());
        const l = orientationToLook(...toW3C(q), screenDeg);
        expect(Math.abs(Math.atan2(Math.sin(l.yaw - ref.yaw), Math.cos(l.yaw - ref.yaw)))).toBeLessThan(1e-6);
        expect(l.pitch).toBeCloseTo(ref.pitch, 6);
      }
    }
  });
});

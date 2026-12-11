// Camera session lifecycle: start / stop / hide. Owns "is there a camera" so every exit path releases it.
// DOM-free (all effects injected) so the orchestrator rules are unit-testable:
//  - S2: hiding the page releases the camera whenever one EXISTS, also while getUserMedia is still pending.
//  - S3: any failure after the stream opened stops the stream before reporting the error.
//  - A start cancelled by stop() is not an error for the user.

/**
 * @typedef {Object} SessionCamera
 * @property {() => Promise<any>} start
 * @property {() => void} stop
 * @property {(cb: (info: any, reason: string) => void) => () => void} onChange
 */

/**
 * @param {{
 *   createCamera: () => SessionCamera,
 *   scheduler: {start(): void, stop(): void},
 *   ensureReady: () => Promise<boolean>,
 *   isHidden: () => boolean,
 *   onStarted: (info: any) => void,
 *   onStopped: (reason: 'USER'|'CAMERA_STOPPED') => void,
 *   onError: (err: any) => void,
 *   onCameraEvent?: (info: any, reason: string) => void,
 * }} deps
 */
export function createCameraSession(deps) {
  /** @type {SessionCamera | null} */ let camera = null;
  /** @type {(() => void) | null} */ let unsub = null;
  let running = false;
  let starting = false;

  /** @param {'USER'|'CAMERA_STOPPED'} reason */
  function stop(reason) {
    const had = camera !== null || running;
    running = false;
    deps.scheduler.stop();
    unsub?.();
    unsub = null;
    const cam = camera;
    camera = null; // cleared first: a pending start sees it was cancelled
    cam?.stop(); // stops every track; a pending getUserMedia stops its tracks when it resolves
    if (had) deps.onStopped(reason);
  }

  async function start() {
    if (camera || starting) return;
    starting = true;
    try {
      if (!(await deps.ensureReady())) return;
      if (deps.isHidden()) return; // page went to background while the model loaded: never open the camera hidden
      const cam = deps.createCamera();
      camera = cam;
      unsub = cam.onChange((info, reason) => {
        if (camera !== cam) return;
        if (reason === 'ended') {
          stop('CAMERA_STOPPED');
          deps.onError({ code: 'ENDED' });
          return;
        }
        deps.onCameraEvent?.(info, reason);
      });
      let info;
      try {
        info = await cam.start();
      } catch (e) {
        if (camera !== cam) return; // cancelled by stop(): already cleaned up
        unsub?.();
        unsub = null;
        camera = null;
        cam.stop();
        deps.onError(e);
        return;
      }
      if (camera !== cam) return; // stop() won the race; camera engine already released the stream
      try {
        running = true;
        deps.onStarted(info);
        deps.scheduler.start();
      } catch (e) {
        stop('CAMERA_STOPPED'); // S3: never leave a live stream behind
        deps.onError(e);
      }
    } finally {
      starting = false;
    }
  }

  return {
    start,
    stop,
    /** visibilitychange / pagehide. */
    handleHidden() {
      if (deps.isHidden() && camera) stop('CAMERA_STOPPED');
    },
    /** pagehide: the page is going away even if document.hidden is not set yet. */
    handlePageHide() {
      if (camera) stop('CAMERA_STOPPED');
    },
    isRunning: () => running,
    hasCamera: () => camera !== null,
  };
}

/**
 * Human message for a camera failure (S7). Never shows a raw DOMException name.
 * @param {any} err
 */
export function cameraErrorMessage(err) {
  switch (err?.code) {
    case 'PERMISSION_DENIED':
      return 'ไม่ได้รับสิทธิ์ใช้กล้อง: เปิดสิทธิ์กล้องให้เว็บนี้ในการตั้งค่าของเบราว์เซอร์ (แตะไอคอนข้างช่องที่อยู่เว็บ → กล้อง → อนุญาต) แล้วกด "เริ่มกล้อง" อีกครั้ง';
    case 'NOT_FOUND':
      return 'ไม่พบกล้องที่ใช้ได้บนอุปกรณ์นี้';
    case 'IN_USE':
      return 'กล้องถูกแอปอื่นใช้อยู่ ปิดแอปนั้นแล้วลองใหม่';
    case 'NOT_REAR':
      return 'โหมดอัตโนมัติใช้กล้องหลังเท่านั้น และเบราว์เซอร์ไม่ยืนยันว่ากล้องที่ได้เป็นกล้องหลัง. ถ้าใช้คอมกับกล้อง USB ให้เลือกกล้องในช่อง "กล้อง" ด้านบน แล้วกด "เริ่มกล้อง" อีกครั้ง';
    case 'INSECURE_CONTEXT':
      return 'ต้องเปิดหน้านี้ผ่าน https จึงจะใช้กล้องได้';
    case 'NOT_SUPPORTED':
      return 'เบราว์เซอร์นี้ไม่รองรับการใช้กล้อง';
    case 'ENDED':
      return 'กล้องถูกปิดจากภายนอก (อุปกรณ์หลุดหรือแอปอื่นใช้อยู่)';
    default:
      return `เปิดหรือใช้กล้องไม่ได้ ลองใหม่อีกครั้ง${err?.message ? ` (${err.message})` : ''}`;
  }
}

// Full screen and landscape buttons (ขั้น 16-17). The page works in both orientations (nothing locks
// portrait).
// ⛶ full screen: hides the browser bars. Always shown on a phone (unless the app already runs from the home
//   screen), and on a PC that can go full screen. Where the browser cannot make a page full screen
//   (iPhone Safari, in-app browsers such as LINE/Facebook) a tap shows how to get there instead:
//   iPhone = "Add to Home Screen" (meta tags in index.html), others = open the link in Chrome.
// ⇆ landscape: full screen + lock to landscape in one tap, for a phone whose auto-rotate is off. Phones only,
//   where the browser can do both (Android Chrome and friends).
/** @typedef {{screen?: any, document: Document, navigator?: any, matchMedia?: (q: string) => {matches: boolean}, setTimeout?: typeof setTimeout}} Win */

/** Standard or webkit-prefixed full screen of the page, or null when the browser has none. */
function fullscreenApi(/** @type {Win} */ win) {
  const doc = /** @type {any} */ (win.document);
  const el = doc?.documentElement;
  if (typeof el?.requestFullscreen === 'function') {
    return {
      element: () => doc.fullscreenElement ?? null,
      request: () => el.requestFullscreen({ navigationUI: 'hide' }),
      exit: () => doc.exitFullscreen(),
      change: 'fullscreenchange',
    };
  }
  if (typeof el?.webkitRequestFullscreen === 'function') {
    return {
      element: () => doc.webkitFullscreenElement ?? null,
      request: async () => el.webkitRequestFullscreen(),
      exit: async () => doc.webkitExitFullscreen(),
      change: 'webkitfullscreenchange',
    };
  }
  return null;
}

/** @param {Win} win */
export function canFullscreen(win) {
  return fullscreenApi(win) !== null;
}

/** @param {Win} win */
export function canLockLandscape(win) {
  return typeof win.screen?.orientation?.lock === 'function' && typeof win.document?.documentElement?.requestFullscreen === 'function';
}

export const FULLSCREEN_TIP = {
  ios: 'iPhone เต็มจอจากหน้าเว็บไม่ได้: กดปุ่มแชร์ ⬆ แล้วเลือก "เพิ่มไปยังหน้าจอโฮม" จากนั้นเปิดแอปจากไอคอน จะเต็มจอไม่มีแถบเบราว์เซอร์',
  other: 'เบราว์เซอร์นี้เต็มจอไม่ได้ (เช่น เปิดจากในแอป LINE/Facebook) ให้เปิดลิงก์นี้ใน Chrome แล้วกดปุ่มนี้อีกครั้ง',
};

/** @param {Win} win */
function isIOS(win) {
  const nav = win.navigator;
  const ua = nav?.userAgent ?? '';
  return /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && (nav?.maxTouchPoints ?? 0) > 1);
}

/** Opened from a home-screen icon: there are no browser bars to hide. */
function isStandalone(/** @type {Win} */ win) {
  return win.navigator?.standalone === true || !!win.matchMedia?.('(display-mode: standalone)').matches || !!win.matchMedia?.('(display-mode: fullscreen)').matches;
}

/**
 * ⛶ button: full screen on/off, or a how-to tip where the browser cannot do it.
 * @param {{button: HTMLButtonElement, isPhone?: boolean, win?: Win, showTip?: (text: string) => void}} opts
 */
export function createFullscreenToggle(opts) {
  const win = opts.win ?? window;
  const btn = opts.button;
  const fs = fullscreenApi(win);
  const tipText = isIOS(win) ? FULLSCREEN_TIP.ios : FULLSCREEN_TIP.other;
  const showTip = opts.showTip ?? ((text) => tipBubble(win, text));
  const shown = !isStandalone(win) && (!!fs || !!opts.isPhone);
  btn.hidden = !shown;

  const isOn = () => !!fs?.element();
  const sync = () => {
    const on = isOn();
    btn.setAttribute('aria-pressed', String(on));
    btn.setAttribute('aria-label', on ? 'ออกจากเต็มจอ' : 'เต็มจอ');
    btn.title = on ? 'ออกจากเต็มจอ' : 'เต็มจอ';
  };
  /** @returns {Promise<'on' | 'tip'>} */
  async function enter() {
    if (fs) {
      try {
        await fs.request();
        return 'on';
      } catch {
        /* refused (some in-app browsers have the API but say no): explain instead */
      }
    }
    showTip(tipText);
    return 'tip';
  }
  async function leave() {
    if (fs?.element()) await Promise.resolve(fs.exit()).catch(() => {});
    return 'off';
  }

  if (shown) {
    btn.addEventListener('click', () => void (isOn() ? leave() : enter()).then(sync));
    if (fs) win.document.addEventListener(fs.change, sync); // the back gesture or Esc also leaves full screen
    sync();
  }
  return { usable: shown, canFullscreen: !!fs, enter, leave, isOn };
}

/** A small note above the bottom-right buttons; tap or 8 s closes it. */
function tipBubble(/** @type {Win} */ win, /** @type {string} */ text) {
  const doc = win.document;
  let tip = /** @type {HTMLElement | null} */ (doc.getElementById('fs-tip'));
  if (!tip) {
    tip = doc.createElement('div');
    tip.id = 'fs-tip';
    tip.className = 'fs-tip';
    tip.setAttribute('role', 'status');
    tip.addEventListener('click', () => { /** @type {HTMLElement} */ (tip).hidden = true; });
    doc.body.append(tip);
  }
  tip.textContent = text;
  tip.hidden = false;
  clearTimeout(Number(tip.dataset.timer));
  tip.dataset.timer = String((win.setTimeout ?? setTimeout)(() => { /** @type {HTMLElement} */ (tip).hidden = true; }, 8000));
}
/**
 * ⇆ button: full screen + landscape lock on/off.
 * @param {{button: HTMLButtonElement, isPhone: boolean, win?: Win}} opts
 */
export function createLandscapeToggle(opts) {
  const win = opts.win ?? window;
  const doc = win.document;
  const btn = opts.button;
  const usable = opts.isPhone && canLockLandscape(win);
  btn.hidden = !usable;
  let mine = false; // this button made the full screen (⛶ alone does not light ⇆ up)
  let entering = false; // fullscreenchange can fire before requestFullscreen() resolves

  const isOn = () => mine && !!doc.fullscreenElement;
  const sync = () => {
    if (!doc.fullscreenElement && !entering) mine = false;
    const on = isOn();
    btn.setAttribute('aria-pressed', String(on));
    btn.setAttribute('aria-label', on ? 'ออกจากแนวนอนเต็มจอ' : 'หมุนเป็นแนวนอนเต็มจอ');
    btn.title = on ? 'ออกจากแนวนอนเต็มจอ' : 'แนวนอนเต็มจอ';
  };

  async function enter() {
    mine = true;
    if (!doc.fullscreenElement) {
      entering = true;
      try {
        await doc.documentElement.requestFullscreen({ navigationUI: 'hide' });
      } catch {
        mine = false;
        return 'no-fullscreen';
      } finally {
        entering = false;
      }
    }
    sync();
    try {
      await win.screen.orientation.lock('landscape');
      return 'locked';
    } catch {
      return 'fullscreen-only'; // full screen still helps; the user turns the phone
    }
  }
  async function leave() {
    try {
      win.screen?.orientation?.unlock?.();
    } catch {
      /* not locked */
    }
    mine = false;
    if (doc.fullscreenElement) await doc.exitFullscreen().catch(() => {});
    return 'off';
  }

  if (usable) {
    btn.addEventListener('click', () => void (isOn() ? leave() : enter()).then(sync));
    doc.addEventListener('fullscreenchange', sync);
    sync();
  }
  return { usable, enter, leave, isOn };
}

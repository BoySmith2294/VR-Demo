// Full screen and landscape buttons (ขั้น 16-17). The page works in both orientations (nothing locks
// portrait).
// ⛶ full screen: hides the browser bars; shown wherever the page can go full screen (Android Chrome,
//   iPad Safari via the webkit prefix, PCs). iPhone Safari cannot make a page full screen: the button stays
//   hidden there and "Add to Home Screen" opens the app without browser bars instead (meta tags in index.html).
// ⇆ landscape: full screen + lock to landscape in one tap, for a phone whose auto-rotate is off. Phones only,
//   where the browser can do both (Android Chrome and friends).

/** @typedef {{screen?: any, document: Document}} Win */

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

/**
 * ⛶ button: full screen on/off.
 * @param {{button: HTMLButtonElement, win?: Win}} opts
 */
export function createFullscreenToggle(opts) {
  const win = opts.win ?? window;
  const btn = opts.button;
  const fs = fullscreenApi(win);
  btn.hidden = !fs;

  const isOn = () => !!fs?.element();
  const sync = () => {
    const on = isOn();
    btn.setAttribute('aria-pressed', String(on));
    btn.setAttribute('aria-label', on ? 'ออกจากเต็มจอ' : 'เต็มจอ');
    btn.title = on ? 'ออกจากเต็มจอ' : 'เต็มจอ';
  };
  async function enter() {
    if (!fs) return 'no-fullscreen';
    try {
      await fs.request();
      return 'on';
    } catch {
      return 'no-fullscreen';
    }
  }
  async function leave() {
    if (fs?.element()) await Promise.resolve(fs.exit()).catch(() => {});
    return 'off';
  }

  if (fs) {
    btn.addEventListener('click', () => void (isOn() ? leave() : enter()).then(sync));
    win.document.addEventListener(fs.change, sync); // the back gesture or Esc also leaves full screen
    sync();
  }
  return { usable: !!fs, enter, leave, isOn };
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

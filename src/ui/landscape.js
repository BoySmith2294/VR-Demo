// Landscape on a phone (ขั้น 16). The page itself works in both orientations (nothing locks portrait);
// this button is for a phone whose auto-rotate is off: full screen + lock to landscape in one tap.
// Only where the browser can do both (Android Chrome and friends). iPhone Safari has no full screen for a
// page and no orientation lock, so there the button stays hidden and the phone's own rotation is used.

/**
 * @param {{screen?: any, document: Document}} win
 * @returns {boolean}
 */
export function canLockLandscape(win) {
  return typeof win.screen?.orientation?.lock === 'function' && typeof win.document?.documentElement?.requestFullscreen === 'function';
}

/**
 * @param {{button: HTMLButtonElement, isPhone: boolean, win?: {screen?: any, document: Document}}} opts
 */
export function createLandscapeToggle(opts) {
  const win = opts.win ?? window;
  const doc = win.document;
  const btn = opts.button;
  const usable = opts.isPhone && canLockLandscape(win);
  btn.hidden = !usable;

  const isOn = () => !!doc.fullscreenElement;
  const sync = () => {
    const on = isOn();
    btn.setAttribute('aria-pressed', String(on));
    btn.setAttribute('aria-label', on ? 'ออกจากแนวนอนเต็มจอ' : 'หมุนเป็นแนวนอนเต็มจอ');
    btn.title = on ? 'ออกจากแนวนอนเต็มจอ' : 'แนวนอนเต็มจอ';
  };

  async function enter() {
    try {
      await doc.documentElement.requestFullscreen({ navigationUI: 'hide' });
    } catch {
      return 'no-fullscreen';
    }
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
    if (doc.fullscreenElement) await doc.exitFullscreen().catch(() => {});
    return 'off';
  }

  if (usable) {
    btn.addEventListener('click', () => void (isOn() ? leave() : enter()).then(sync));
    doc.addEventListener('fullscreenchange', sync); // the back gesture also leaves full screen
    sync();
  }
  return { usable, enter, leave, isOn };
}

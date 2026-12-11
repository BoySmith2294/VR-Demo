// Frame -> screen mapping (CONTRACT.md §4.1). Pure; shared by the VR world and the 2D debug view.
// Never mirrored: every camera (rear, or one the user picked such as a USB webcam) follows the
// rear-camera rule, so a point on the left of the frame is drawn on the left of the screen.

/** @typedef {import('../core/contract/types.js').ViewportMapping} ViewportMapping */

/**
 * Precompute the affine map for object-fit cover/contain.
 * Returns scale s (screen px per frame px) and offsets so that px = ox + x·fw·s, py = oy + y·fh·s.
 * @param {Pick<ViewportMapping, 'frameWidth'|'frameHeight'|'viewWidth'|'viewHeight'|'fit'>} m
 */
export function computeTransform(m) {
  const sx = m.viewWidth / m.frameWidth;
  const sy = m.viewHeight / m.frameHeight;
  const s = m.fit === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy);
  return {
    s,
    ox: (m.viewWidth - m.frameWidth * s) / 2,
    oy: (m.viewHeight - m.frameHeight * s) / 2,
    wPx: m.frameWidth * s, // screen px per 1.0 of normalized x (also used for z: same rough scale as x)
    hPx: m.frameHeight * s,
  };
}

/**
 * @param {ReturnType<typeof computeTransform>} t
 * @param {number} x normalized
 * @param {number} y normalized
 * @returns {[number, number]} screen px, origin top-left, y down
 */
export function toScreen(t, x, y) {
  return [t.ox + x * t.wPx, t.oy + y * t.hPx];
}

/**
 * Inverse of toScreen: screen px (top-left, y down) -> normalized frame point.
 * @param {ReturnType<typeof computeTransform>} t
 * @param {number} px
 * @param {number} py
 * @returns {{x: number, y: number}}
 */
export function fromScreen(t, px, py) {
  return { x: (px - t.ox) / t.wPx, y: (py - t.oy) / t.hPx };
}

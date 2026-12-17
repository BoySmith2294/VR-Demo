// Move around the world (simulated 6DoF). The webcam that sees the hands cannot tell where the user is, so the
// eye moves by input instead of by tracking; turning stays in look-control.js (gyro, drag, arrow keys).
//   PC:     W/S forward/back, A/D sideways, E/Q up/down (by key position: any keyboard layout), R back home,
//           mouse wheel = dolly along the view (toward what is in the middle of the screen).
//   phone:  hold the on-screen move buttons; two fingers pinched apart/together on the world = closer/farther.
// Every position goes through clampPosition: eye above the floor, under the ceiling, inside the play area,
// and never inside an object. Pure math is exported for tests; vr-scene.js applies the result.

/** @typedef {[number, number, number]} Vec3 */
/**
 * Something the eye may not enter. box: an axis-aligned box. column: an upright cylinder from y0 to y1.
 * @typedef {{kind: 'box', min: Vec3, max: Vec3} | {kind: 'column', c: [number, number], r: number, y0: number, y1: number}} Obstacle
 */
/** @typedef {'forward'|'back'|'left'|'right'|'up'|'down'} MoveDir */

export const MOVE = Object.freeze({
  home: /** @type {Vec3} */ (Object.freeze([0, 1.6, 0])), // where the eye starts (EYE in vr-scene.js)
  radius: 6, // play area: metres from home, on the floor
  minEye: 0.45, // eye height: not into the floor (the near plane is 5 cm)
  maxEye: 2.8,
  pad: 0.15, // the eye stays this far outside an object
  speed: 1.4, // m/s, held keys or buttons
  vSpeed: 0.8, // m/s up/down
  wheelStep: 0.25, // metres per wheel notch
  pinchPerPx: 0.006, // metres per px the two fingers move apart
  maxDt: 0.1, // s: a hitch in the frame loop does not throw the user across the room
});

const KEYS = /** @type {Record<string, MoveDir>} */ ({
  KeyW: 'forward', KeyS: 'back', KeyA: 'left', KeyD: 'right', KeyE: 'up', KeyQ: 'down',
});

/**
 * Push a point out of one obstacle (grown by pad), by the shortest way that does not go below minEye.
 * @param {Vec3} p @param {Obstacle} o @param {number} pad @param {number} minEye @returns {Vec3}
 */
function pushOut(p, o, pad, minEye) {
  const [x, y, z] = p;
  if (o.kind === 'column') {
    if (y < o.y0 - pad || y > o.y1 + pad) return p;
    const dx = x - o.c[0];
    const dz = z - o.c[1];
    const d = Math.hypot(dx, dz);
    const r = o.r + pad;
    if (d >= r) return p;
    const up = o.y1 + pad - y; // over the top is shorter when the eye is just under it
    if (up < r - d) return [x, o.y1 + pad, z];
    const k = d > 1e-6 ? r / d : 0;
    return d > 1e-6 ? [o.c[0] + dx * k, y, o.c[1] + dz * k] : [x, y, o.c[1] + r]; // dead centre: step back (+z)
  }
  const lo = o.min.map((v) => v - pad);
  const hi = o.max.map((v) => v + pad);
  if (x <= lo[0] || x >= hi[0] || y <= lo[1] || y >= hi[1] || z <= lo[2] || z >= hi[2]) return p;
  /** @type {[number, Vec3][]} */
  const ways = [
    [x - lo[0], [lo[0], y, z]], [hi[0] - x, [hi[0], y, z]],
    [z - lo[2], [x, y, lo[2]]], [hi[2] - z, [x, y, hi[2]]],
    [hi[1] - y, [x, hi[1], z]],
  ];
  if (lo[1] >= minEye) ways.push([y - lo[1], [x, lo[1], z]]); // under it only if that is still above the floor
  ways.sort((a, b) => a[0] - b[0]);
  return ways[0][1];
}

/**
 * The nearest allowed eye position: inside the play area, between floor and ceiling, outside every obstacle.
 * @param {Vec3} p @param {Obstacle[]} [obstacles] @param {typeof MOVE} [b] @returns {Vec3}
 */
export function clampPosition(p, obstacles = [], b = MOVE) {
  /** @type {Vec3} */
  let q = [p[0], p[1], p[2]];
  for (let pass = 0; pass < 3; pass++) {
    const dx = q[0] - b.home[0];
    const dz = q[2] - b.home[2];
    const d = Math.hypot(dx, dz);
    if (d > b.radius) q = [b.home[0] + (dx * b.radius) / d, q[1], b.home[2] + (dz * b.radius) / d];
    q[1] = Math.min(b.maxEye, Math.max(b.minEye, q[1]));
    let moved = false;
    for (const o of obstacles) {
      const r = pushOut(q, o, b.pad, b.minEye);
      if (r !== q) {
        q = r;
        moved = true;
      }
    }
    if (!moved) break;
  }
  q[1] = Math.min(b.maxEye, Math.max(b.minEye, q[1]));
  return q;
}

const SUBSTEP = 0.1; // metres: under the thinnest padded obstacle

/**
 * From p toward `to` in short steps, clamping each: a long move (a big wheel spin, a hitch) stops at the first
 * thing in the way instead of jumping through it.
 * @param {Vec3} p @param {Vec3} to @param {Obstacle[]} obstacles @param {typeof MOVE} b @returns {Vec3}
 */
function sweep(p, to, obstacles, b) {
  const d = Math.hypot(to[0] - p[0], to[1] - p[1], to[2] - p[2]);
  const n = Math.max(1, Math.ceil(d / SUBSTEP));
  /** @type {Vec3} */
  let q = p;
  for (let i = 1; i <= n; i++) {
    const want = /** @type {Vec3} */ ([0, 1, 2].map((k) => q[k] + (to[k] - p[k]) / n));
    q = clampPosition(want, obstacles, b);
  }
  return q;
}
/**
 * Walk: forward/strafe on the floor plane along the view's yaw (looking down does not walk into the floor),
 * up/down straight up. Inputs are -1..1, dt in seconds.
 * @param {Vec3} p @param {{forward?: number, strafe?: number, up?: number}} input @param {number} yaw rad, positive = turned left
 * @param {number} dt @param {Obstacle[]} [obstacles] @param {typeof MOVE} [b] @returns {Vec3}
 */
export function stepPosition(p, input, yaw, dt, obstacles = [], b = MOVE) {
  const t = Math.min(b.maxDt, Math.max(0, dt));
  let f = input.forward ?? 0;
  let s = input.strafe ?? 0;
  const n = Math.hypot(f, s);
  if (n > 1) {
    f /= n; // diagonal is not faster
    s /= n;
  }
  const sin = Math.sin(yaw);
  const cos = Math.cos(yaw);
  const step = b.speed * t;
  return sweep(
    p,
    [
      p[0] + (-sin * f + cos * s) * step,
      p[1] + (input.up ?? 0) * b.vSpeed * t,
      p[2] + (-cos * f - sin * s) * step,
    ],
    obstacles,
    b,
  );
}

/**
 * Dolly: move `metres` along the full view direction (pitch included), so the middle of the screen comes closer.
 * @param {Vec3} p @param {{yaw: number, pitch: number}} view @param {number} metres positive = forward
 * @param {Obstacle[]} [obstacles] @param {typeof MOVE} [b] @returns {Vec3}
 */
export function dollyPosition(p, view, metres, obstacles = [], b = MOVE) {
  const cp = Math.cos(view.pitch);
  return sweep(
    p,
    [
      p[0] - Math.sin(view.yaw) * cp * metres,
      p[1] + Math.sin(view.pitch) * metres,
      p[2] - Math.cos(view.yaw) * cp * metres,
    ],
    obstacles,
    b,
  );
}

/**
 * @param {{
 *   surface: EventTarget,
 *   getView: () => {yaw: number, pitch: number},
 *   onChange: (x: number, y: number, z: number) => void,
 *   getObstacles?: () => Obstacle[],
 *   win?: EventTarget,
 *   raf?: (fn: (t: number) => void) => any,
 *   now?: () => number,
 *   bounds?: typeof MOVE,
 * }} opts
 */
export function createMoveControl(opts) {
  const win = opts.win ?? window;
  const b = opts.bounds ?? MOVE;
  const raf = opts.raf ?? ((fn) => requestAnimationFrame(fn));
  const now = opts.now ?? (() => performance.now());
  const obstacles = () => opts.getObstacles?.() ?? [];
  /** @type {Vec3} */
  let pos = clampPosition([...b.home], obstacles(), b);
  /** Held directions, by source (a key and a button for the same way are separate). @type {Map<string, MoveDir>} */
  const held = new Map();
  let looping = false;
  let last = 0;

  const emit = () => opts.onChange(pos[0], pos[1], pos[2]);
  const axis = (/** @type {MoveDir} */ plus, /** @type {MoveDir} */ minus) => {
    const v = [...held.values()];
    return (v.includes(plus) ? 1 : 0) - (v.includes(minus) ? 1 : 0);
  };

  function frame() {
    if (!held.size) {
      looping = false;
      return;
    }
    const t = now();
    const dt = (t - last) / 1000;
    last = t;
    const next = stepPosition(pos, { forward: axis('forward', 'back'), strafe: axis('right', 'left'), up: axis('up', 'down') }, opts.getView().yaw, dt, obstacles(), b);
    if (next.some((v, i) => v !== pos[i])) {
      pos = next;
      emit();
    }
    raf(frame);
  }
  function hold(/** @type {string} */ source, /** @type {MoveDir} */ dir, /** @type {boolean} */ on) {
    if (on) held.set(source, dir);
    else held.delete(source);
    if (held.size && !looping) {
      looping = true;
      last = now();
      raf(frame);
    }
  }

  // ── keys (by position: KeyW is W on any layout, Thai Kedmanee included) ──
  win.addEventListener('keydown', (/** @type {any} */ e) => {
    const t = /** @type {HTMLElement | null} */ (e.target);
    if (t && t.tagName && /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return; // browser shortcuts (Ctrl+W, Ctrl+R) stay the browser's
    if (e.code === 'KeyR') {
      api.reset();
      e.preventDefault?.();
      return;
    }
    const dir = KEYS[e.code];
    if (!dir) return;
    hold(e.code, dir, true);
    e.preventDefault?.();
  });
  win.addEventListener('keyup', (/** @type {any} */ e) => {
    if (KEYS[e.code]) hold(e.code, KEYS[e.code], false);
  });
  win.addEventListener('blur', () => held.clear()); // a key let go in another window must not keep walking

  // ── wheel = dolly ──
  opts.surface.addEventListener('wheel', (/** @type {any} */ e) => {
    if (!e.deltaY) return;
    e.preventDefault?.();
    api.dolly(e.deltaY < 0 ? b.wheelStep : -b.wheelStep);
  }, /** @type {any} */ ({ passive: false }));

  // ── two-finger pinch on the world = dolly (one finger still turns, in look-control.js) ──
  /** @type {Map<number, [number, number]>} */
  const touches = new Map();
  let pinchD = /** @type {number | null} */ (null);
  const spread = () => {
    const [a, c] = [...touches.values()];
    return Math.hypot(a[0] - c[0], a[1] - c[1]);
  };
  opts.surface.addEventListener('pointerdown', (/** @type {any} */ e) => {
    if (e.target !== opts.surface) return;
    touches.set(e.pointerId, [e.clientX, e.clientY]);
    pinchD = touches.size === 2 ? spread() : null;
  });
  opts.surface.addEventListener('pointermove', (/** @type {any} */ e) => {
    if (!touches.has(e.pointerId)) return;
    touches.set(e.pointerId, [e.clientX, e.clientY]);
    if (touches.size !== 2 || pinchD === null) return;
    const d = spread();
    if (d !== pinchD) api.dolly((d - pinchD) * b.pinchPerPx);
    pinchD = d;
  });
  const lift = (/** @type {any} */ e) => {
    touches.delete(e.pointerId);
    pinchD = touches.size === 2 ? spread() : null;
  };
  opts.surface.addEventListener('pointerup', lift);
  opts.surface.addEventListener('pointercancel', lift);

  const api = {
    /** Hold a direction while a button is down (on-screen pad). @param {MoveDir} dir @param {boolean} on */
    press(dir, on) {
      hold(`btn:${dir}`, dir, on);
    },
    /** Move along the view by `metres` (positive = closer to what is in the middle of the screen). */
    dolly(/** @type {number} */ metres) {
      const next = dollyPosition(pos, opts.getView(), metres, obstacles(), b);
      if (next.every((v, i) => v === pos[i])) return;
      pos = next;
      emit();
    },
    /** Back to where the user started. Turning is reset separately (look-control recenter). */
    reset() {
      held.clear();
      pos = clampPosition([...b.home], obstacles(), b);
      emit();
    },
    /** @returns {Vec3} */
    get: () => /** @type {Vec3} */ ([...pos]),
    isMoving: () => held.size > 0,
  };
  return api;
}

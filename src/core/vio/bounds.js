// Where the eye may be: inside the play area, between floor and ceiling, and outside every object.
// Pure; the scene supplies the obstacles (src/adapters/vr-scene.js getObstacles).

/** @typedef {[number, number, number]} Vec3 */
/**
 * Something the eye may not enter. box: an axis-aligned box. column: an upright cylinder from y0 to y1.
 * @typedef {{kind: 'box', min: Vec3, max: Vec3} | {kind: 'column', c: [number, number], r: number, y0: number, y1: number}} Obstacle
 */
/** @typedef {{home: ReadonlyArray<number>, radius: number, minEye: number, maxEye: number, pad: number}} Bounds */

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
    if (o.y1 + pad - y < r - d) return [x, o.y1 + pad, z]; // over the top is shorter when the eye is just under it
    return d > 1e-6 ? [o.c[0] + (dx * r) / d, y, o.c[1] + (dz * r) / d] : [x, y, o.c[1] + r];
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
 * The nearest allowed eye position (world metres).
 * @param {Vec3} p @param {Obstacle[]} obstacles @param {Bounds} b @returns {Vec3}
 */
export function clampPosition(p, obstacles, b) {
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

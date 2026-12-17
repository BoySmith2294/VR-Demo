// Background optical flow on a tiny grayscale image (pure JS, no DOM). Block matching (SAD) on a grid of
// textured patches, skipping the user's hands, then one robust fit of a similarity motion:
//   u = tx + d*x - r*y,  v = ty + d*y + r*x      (x, y from the image centre, px)
// tx/ty = the background shifted sideways/up-down, d = it grew (camera came closer) or shrank, r = roll.
// Hands move on their own in front of the camera: they are masked out, or the world would follow them.

/** @typedef {ArrayLike<{x: number, y: number}>} Landmarks  normalized frame coordinates (0..1) */
/**
 * @typedef {{ok: boolean, tx: number, ty: number, d: number, r: number, confidence: number,
 *   inliers: number, candidates: number, masked: number,
 *   vectors: {x: number, y: number, u: number, v: number, inlier: boolean}[]}} FlowResult
 */

/**
 * RGBA -> luma (0..255).
 * @param {ArrayLike<number>} rgba @param {number} w @param {number} h @param {Uint8Array} [out]
 */
export function toGray(rgba, w, h, out = new Uint8Array(w * h)) {
  for (let i = 0, j = 0; i < w * h; i++, j += 4) out[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
  return out;
}

/**
 * 1 where a hand (or its forearm) is, padded. The forearm runs from the wrist away from the middle knuckle:
 * the arm comes into the frame from there and moves with the hand.
 * @param {Landmarks[]} hands @param {number} w @param {number} h @param {number} pad normalized
 * @returns {Uint8Array}
 */
export function handMask(hands, w, h, pad) {
  const m = new Uint8Array(w * h);
  for (const lm of hands) {
    if (!lm || lm.length < 10) continue;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    const take = (/** @type {number} */ x, /** @type {number} */ y) => {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    };
    for (let i = 0; i < lm.length; i++) take(lm[i].x, lm[i].y);
    const wr = lm[0];
    const mk = lm[9];
    take(wr.x + (wr.x - mk.x) * 2.5, wr.y + (wr.y - mk.y) * 2.5); // forearm
    const c0 = Math.max(0, Math.floor((x0 - pad) * w));
    const c1 = Math.min(w - 1, Math.ceil((x1 + pad) * w));
    const r0 = Math.max(0, Math.floor((y0 - pad) * h));
    const r1 = Math.min(h - 1, Math.ceil((y1 + pad) * h));
    for (let y = r0; y <= r1; y++) m.fill(1, y * w + c0, y * w + c1 + 1);
  }
  return m;
}

/** Parabola through three costs: sub-pixel offset of the minimum, in -0.5..0.5. */
function subPixel(/** @type {number} */ a, /** @type {number} */ b, /** @type {number} */ c) {
  const den = a - 2 * b + c;
  return den > 1e-9 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den)) : 0;
}

/** Least squares of the similarity model on the listed vectors. @returns {[number, number, number, number] | null} */
function fit(/** @type {{x: number, y: number, u: number, v: number}[]} */ vs) {
  // unknowns [tx, ty, d, r]; rows: u = tx + d x - r y ; v = ty + d y + r x
  const A = [[0, 0, 0, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0]];
  const add = (/** @type {number[]} */ row, /** @type {number} */ rhs) => {
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) A[i][j] += row[i] * row[j];
      A[i][4] += row[i] * rhs;
    }
  };
  for (const p of vs) {
    add([1, 0, p.x, -p.y], p.u);
    add([0, 1, p.y, p.x], p.v);
  }
  for (let c = 0; c < 4; c++) {
    let piv = c;
    for (let r = c + 1; r < 4; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    if (Math.abs(A[piv][c]) < 1e-9) return null;
    [A[c], A[piv]] = [A[piv], A[c]];
    for (let r = 0; r < 4; r++) {
      if (r === c) continue;
      const k = A[r][c] / A[c][c];
      for (let j = c; j < 5; j++) A[r][j] -= k * A[c][j];
    }
  }
  return [A[0][4] / A[0][0], A[1][4] / A[1][1], A[2][4] / A[2][2], A[3][4] / A[3][3]];
}

/**
 * Background motion from `prev` to `curr` (same size grayscale).
 * @param {Uint8Array} prev @param {Uint8Array} curr @param {number} w @param {number} h
 * @param {{block: number, stride: number, search: number, minTexture: number, ambiguity: number,
 *   minVectors: number, outlierK: number, minResidualPx: number}} cfg
 * @param {Uint8Array | null} [mask]  1 = hand: patches touching it (in either frame's search window) are skipped
 * @returns {FlowResult}
 */
export function estimateFlow(prev, curr, w, h, cfg, mask = null) {
  const B = cfg.block;
  const S = cfg.search;
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  /** @type {FlowResult['vectors']} */
  const vectors = [];
  let candidates = 0;
  let masked = 0;
  const n = B * B;
  for (let y0 = S; y0 + B + S <= h; y0 += cfg.stride) {
    for (let x0 = S; x0 + B + S <= w; x0 += cfg.stride) {
      candidates++;
      if (mask && touches(mask, w, x0 - S, y0 - S, B + 2 * S)) {
        masked++;
        continue;
      }
      // texture: a flat patch (sky, wall) matches anywhere
      let sum = 0;
      let sq = 0;
      for (let y = 0; y < B; y++) {
        const row = (y0 + y) * w + x0;
        for (let x = 0; x < B; x++) {
          const g = prev[row + x];
          sum += g;
          sq += g * g;
        }
      }
      if (sq / n - (sum / n) ** 2 < cfg.minTexture) continue;
      const W = 2 * S + 1;
      const cost = new Float64Array(W * W);
      let best = Infinity;
      let bu = 0;
      let bv = 0;
      let total = 0;
      for (let v = -S; v <= S; v++) {
        for (let u = -S; u <= S; u++) {
          let sad = 0;
          for (let y = 0; y < B; y++) {
            const a = (y0 + y) * w + x0;
            const b = (y0 + y + v) * w + x0 + u;
            for (let x = 0; x < B; x++) sad += Math.abs(prev[a + x] - curr[b + x]);
          }
          cost[(v + S) * W + u + S] = sad;
          total += sad;
          if (sad < best) {
            best = sad;
            bu = u;
            bv = v;
          }
        }
      }
      if (best > cfg.ambiguity * (total / (W * W))) continue; // nothing stands out: repeated or changed texture
      if (Math.abs(bu) === S || Math.abs(bv) === S) continue; // at the edge of the search: moved too far, unknown
      const at = (/** @type {number} */ u, /** @type {number} */ v) => cost[(v + S) * W + u + S];
      const u = bu + subPixel(at(bu - 1, bv), best, at(bu + 1, bv));
      const v = bv + subPixel(at(bu, bv - 1), best, at(bu, bv + 1));
      vectors.push({ x: x0 + B / 2 - 0.5 - cx, y: y0 + B / 2 - 0.5 - cy, u, v, inlier: true });
    }
  }
  const none = { ok: false, tx: 0, ty: 0, d: 0, r: 0, confidence: 0, inliers: 0, candidates, masked, vectors };
  if (vectors.length < cfg.minVectors) return none;
  let model = fit(vectors);
  for (let pass = 0; pass < 2 && model; pass++) {
    const [tx, ty, d, r] = model;
    const res = vectors.map((p) => Math.hypot(p.u - (tx + d * p.x - r * p.y), p.v - (ty + d * p.y + r * p.x)));
    const med = [...res].sort((a, b) => a - b)[res.length >> 1];
    const lim = Math.max(cfg.minResidualPx, cfg.outlierK * med);
    vectors.forEach((p, i) => (p.inlier = res[i] <= lim));
    const inl = vectors.filter((p) => p.inlier);
    if (inl.length < cfg.minVectors) return { ...none, inliers: inl.length };
    model = fit(inl);
  }
  if (!model) return none;
  const inliers = vectors.filter((p) => p.inlier).length;
  const confidence = (inliers / vectors.length) * Math.min(1, inliers / (2 * cfg.minVectors));
  const [tx, ty, d, r] = model;
  return { ok: true, tx, ty, d, r, confidence, inliers, candidates, masked, vectors };
}

function touches(/** @type {Uint8Array} */ m, /** @type {number} */ w, /** @type {number} */ x0, /** @type {number} */ y0, /** @type {number} */ size) {
  for (let y = y0; y < y0 + size; y++) {
    const row = y * w;
    for (let x = x0; x < x0 + size; x++) if (m[row + x]) return true;
  }
  return false;
}

// Finds where borders run inside pixels. Every edge pixel is a mix of two colours; the
// shares are known, so a finer map is searched for that gives the same shares back.
import { premul, project } from './segment.js';

/** How finely to look: small images are examined more closely. */
export const fineness = (n) => (n <= 260_000 ? 4 : n <= 460_000 ? 3 : n <= 1_300_000 ? 2 : 1);

/**
 * Splits each pixel into at most two colours.
 * @param {Int32Array} labels first guess per pixel
 * @param {Uint8Array} core 1 where the pixel is surely one colour
 * @returns {{a:Int32Array,b:Int32Array,t:Float32Array}} colour a with share 1-t, colour b with share t
 */
export function shares(data, w, h, labels, core, palette, { reach = 2, stroke = null, ground = null, noisy = false, tint = null } = {}) {
  const n = w * h, a = labels.slice(), b = new Int32Array(n).fill(-1), t = new Float32Array(n), tone = noisy ? luma : premul, pm = palette.map(tone), col = (l, i) => (tint ? tint(l, i) : pm[l]), near = [], dist = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (core[i]) continue;
    if (stroke && stroke[i] >= 0) {
      const o = i * 4, s = project(tone([data[o], data[o + 1], data[o + 2], data[o + 3]]), col(ground[i], i), col(stroke[i], i))[0];
      a[i] = ground[i]; b[i] = stroke[i]; t[i] = s;
      continue;
    }
    near.length = dist.length = 0;
    for (let yy = Math.max(0, y - reach); yy <= Math.min(h - 1, y + reach); yy++) for (let xx = Math.max(0, x - reach); xx <= Math.min(w - 1, x + reach); xx++) {
      const j = yy * w + xx;
      const d = Math.max(Math.abs(xx - x), Math.abs(yy - y)), k = near.indexOf(labels[j]);
      if (k < 0) { near.push(labels[j]); dist.push(d); } else if (d < dist[k]) dist[k] = d;
    }
    if (near.length < 2) continue;
    const o = i * 4, p = tone([data[o], data[o + 1], data[o + 2], data[o + 3]]);
    const seen = near.map((l) => col(l, i));
    let best = Infinity;
    for (let q = 0; q < near.length; q++) for (let r = q + 1; r < near.length; r++) {
      const [s, e] = project(p, seen[q], seen[r]), v = e + 5 * (dist[q] + dist[r]);
      if (v < best) { best = v; a[i] = near[q]; b[i] = near[r]; t[i] = s; }
    }
    if (t[i] < 0.02) { b[i] = -1; t[i] = 0; } else if (t[i] > 0.98) { a[i] = b[i]; b[i] = -1; t[i] = 0; }
  }
  return { a, b, t };
}

/** JPG files blur colour more than brightness, so brightness decides where an edge is. */
function luma(c) {
  const [r, g, b, a] = premul(c), y = 0.299 * r + 0.587 * g + 0.114 * b;
  return [y * 1.7, (b - y) * 0.45, (r - y) * 0.55, a];
}

const TILE = 24, EDGE = 5;

// Tiles repeat a few sizes, so their working space is kept and used again.
const spare = new Map();
const space = (name, size) => { const k = `${name}:${size}`; let a = spare.get(k); if (!a) spare.set(k, (a = new Float32Array(size))); return a; };

/**
 * Enlarges the shares s times.
 * @param {object} o soft: blur instead of search, in pixels (hard-edged or noisy sources); rounds
 * @returns labels, the strength of the winner (v1), and the runner-up (l2, v2) at the new size
 */
export function refine({ a, b, t }, w, h, s, o = {}) {
  const W = w * s, H = h * s, labels = new Int32Array(W * H), v1 = new Float32Array(W * H).fill(1), v2 = new Float32Array(W * H), l2 = new Int32Array(W * H).fill(-1);
  const rounds = o.rounds ?? 8, side = (s === 4 ? 0.32 : s === 3 ? 0.2 : 0.125) * (o.calm ?? 1);
  for (let ty = 0; ty < h; ty += TILE) for (let tx = 0; tx < w; tx += TILE) {
    const x0 = Math.max(0, tx - EDGE), y0 = Math.max(0, ty - EDGE), x1 = Math.min(w, tx + TILE + EDGE), y1 = Math.min(h, ty + TILE + EDGE), m = x1 - x0, k = y1 - y0;
    const list = [];
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = y * w + x; if (!list.includes(a[i])) list.push(a[i]); if (b[i] >= 0 && !list.includes(b[i])) list.push(b[i]); }
    const cx = (tx - x0) * s, cy = (ty - y0) * s, cw = (Math.min(w, tx + TILE) - tx) * s, ch = (Math.min(h, ty + TILE) - ty) * s, M = m * s;
    if (list.length === 1) { for (let y = 0; y < ch; y++) labels.fill(list[0], (ty * s + y) * W + tx * s, (ty * s + y) * W + tx * s + cw); continue; }
    const fields = [];
    for (let q = 0; q < (list.length === 2 ? 1 : list.length); q++) {
      const g = space('share', m * k), l = list[q];
      for (let y = 0; y < k; y++) for (let x = 0; x < m; x++) { const i = (y + y0) * w + x + x0; g[y * m + x] = a[i] === l ? 1 - t[i] : b[i] === l ? t[i] : 0; }
      fields.push(o.soft ? blurred(g, m, k, s, o.soft) : search(g, m, k, s, rounds, side, q));
    }
    if (list.length === 2) { const f = space('other', fields[0].length); for (let i = 0; i < f.length; i++) f[i] = 1 - fields[0][i]; fields.push(f); }
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
      const i = (cy + y) * M + cx + x, j = (ty * s + y) * W + tx * s + x;
      let p = 0, r = -1;
      for (let q = 1; q < fields.length; q++) if (fields[q][i] > fields[p][i]) { r = p; p = q; } else if (r < 0 || fields[q][i] > fields[r][i]) r = q;
      labels[j] = list[p]; v1[j] = fields[p][i]; l2[j] = list[r]; v2[j] = fields[r][i];
    }
  }
  spare.clear();
  return { labels, v1, l2, v2 };
}

function enlarge(g, m, k, s, out = new Float32Array(m * s * k * s)) {
  const M = m * s, row = space('row', M * k);
  const at = Array.from({ length: s }, (_, i) => { const f = (i + 0.5) / s - 0.5; return f < 0 ? [-1, 1 + f] : [0, f]; });
  for (let y = 0; y < k; y++) for (let x = 0; x < m; x++) for (let i = 0; i < s; i++) {
    const [d, f] = at[i], p = Math.max(0, x + d), q = Math.min(m - 1, x + d + 1);
    row[y * M + x * s + i] = g[y * m + p] * (1 - f) + g[y * m + q] * f;
  }
  for (let y = 0; y < k; y++) for (let i = 0; i < s; i++) {
    const [d, f] = at[i], p = Math.max(0, y + d) * M, q = Math.min(k - 1, y + d + 1) * M, o = (y * s + i) * M;
    for (let x = 0; x < M; x++) out[o + x] = row[p + x] * (1 - f) + row[q + x] * f;
  }
  return out;
}

/** Repeatedly compares the pixels a fine map would give with the real ones and corrects it. */
function search(g, m, k, s, rounds, side, id) {
  const M = m * s, K = k * s, u = enlarge(g, m, k, s, space(`field${id}`, M * K)), mid = space('mid', M * K), e = space('off', m * k), mean = 1 / (s * s), keep = 1 - 2 * side;
  for (let r = 0; r < rounds; r++) {
    e.fill(0);
    for (let y = 0, i = 0; y < K; y++) { const o = ((y / s) | 0) * m; for (let x = 0; x < m; x++) for (let j = 0; j < s; j++, i++) { const v = 0.5 + (u[i] - 0.5) * 3; e[o + x] += v < 0 ? 0 : v > 1 ? 1 : v; } }
    for (let i = 0; i < e.length; i++) e[i] = (g[i] - e[i] * mean) * 0.4;
    const d = enlarge(e, m, k, s, space('step', M * K));
    for (let i = 0; i < u.length; i++) u[i] += d[i];
    for (let y = 0; y < K; y++) { const o = y * M; for (let x = 0; x < M; x++) mid[o + x] = u[o + x] * keep + side * (u[o + (x ? x - 1 : 0)] + u[o + (x < M - 1 ? x + 1 : x)]); }
    for (let y = 0; y < K; y++) { const o = y * M, p = (y ? y - 1 : 0) * M, q = (y < K - 1 ? y + 1 : y) * M; for (let x = 0; x < M; x++) u[o + x] = mid[o + x] * keep + side * (mid[p + x] + mid[q + x]); }
  }
  return u;
}

/** Plain smoothing, for sources whose pixel steps are not real shares. */
function blurred(g, m, k, s, sigma) {
  let u = enlarge(g, m, k, s);
  const M = m * s, K = k * s, z = sigma * s, r = Math.ceil(z * 2.4), c = [];
  let sum = 0;
  for (let i = -r; i <= r; i++) { c.push(Math.exp((-i * i) / (2 * z * z))); sum += c[c.length - 1]; }
  const mid = new Float32Array(M * K), out = new Float32Array(M * K);
  for (let y = 0; y < K; y++) for (let x = 0; x < M; x++) { let v = 0; for (let i = -r; i <= r; i++) v += c[i + r] * u[y * M + Math.min(M - 1, Math.max(0, x + i))]; mid[y * M + x] = v / sum; }
  for (let y = 0; y < K; y++) for (let i = -r; i <= r; i++) { const f = Math.min(K - 1, Math.max(0, y + i)) * M, q = c[i + r] / sum; for (let x = 0; x < M; x++) out[y * M + x] += q * mid[f + x]; }
  return out;
}

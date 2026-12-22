// Line art: images made of one colour on another. The drawing is kept as a smooth
// coverage field (0 paper, 1 ink) and its outline is read where the field crosses one half.

import { flatMask } from './color.js';

const pre = (d, o) => { const a = d[o + 3] / 255; return [d[o] * a, d[o + 1] * a, d[o + 2] * a, d[o + 3]]; };
const plain = (c) => (c[3] < 8 ? [0, 0, 0, 0] : [...c.slice(0, 3).map((v) => Math.min(255, Math.round((v * 255) / c[3]))), Math.round(c[3])]);

/** Returns [paper, ink] when every pixel is one of two colours or a blend of them, otherwise null. */
export function twoTone(data, w, h) {
  const n = w * h, bins = new Map();
  for (let i = 0; i < n; i++) {
    const p = pre(data, i * 4), k = ((p[0] >> 4) << 12) | ((p[1] >> 4) << 8) | ((p[2] >> 4) << 4) | (p[3] >> 4);
    let b = bins.get(k);
    if (!b) bins.set(k, (b = [0, 0, 0, 0, 0]));
    b[0] += p[0]; b[1] += p[1]; b[2] += p[2]; b[3] += p[3]; b[4]++;
  }
  const list = [...bins.values()].map((b) => ({ c: b.slice(0, 4).map((v) => v / b[4]), n: b[4] })).sort((a, b) => b.n - a.n);
  const A = list[0].c, dist = (c) => Math.hypot(...c.map((v, k) => v - A[k]));
  let B = null, bs = 0;
  for (const e of list) { const s = e.n * dist(e.c) ** 3; if (e.n > 3 && s > bs) { bs = s; B = e.c; } }
  if (!B || dist(B) < 90) return null;
  const D = B.map((v, k) => v - A[k]), len = D.reduce((s, v) => s + v * v, 0), t = new Float32Array(n);
  let off = 0;
  for (let i = 0; i < n; i++) {
    const p = pre(data, i * 4);
    let dot = 0, e = 0;
    for (let k = 0; k < 4; k++) dot += (p[k] - A[k]) * D[k];
    t[i] = dot / len;
    for (let k = 0; k < 4; k++) e += (p[k] - A[k] - D[k] * t[i]) ** 2;
    if (e > 30 * 30 || t[i] > 1.35 || t[i] < -0.35) off++;
  }
  if (off > n * 0.003) return null;
  // An even patch halfway between the two is a third colour or a gradient.
  let patches = 0;
  for (let y = 2; y < h - 2; y += 2) for (let x = 2; x < w - 2; x += 2) {
    const v = t[y * w + x];
    if (v < 0.1 || v > 0.86) continue;
    let same = true;
    for (let dy = -2; same && dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (Math.abs(t[(y + dy) * w + x + dx] - v) > 0.05) { same = false; break; }
    if (same) patches++;
  }
  return patches > 2 + n * 0.0001 ? null : [plain(A), plain(B)];
}

function blur(src, w, h, sigma) {
  const r = Math.max(1, Math.ceil(sigma * 2.6)), k = [];
  let sum = 0;
  for (let i = -r; i <= r; i++) { const v = Math.exp((-i * i) / (2 * sigma * sigma)); k.push(v); sum += v; }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  const mid = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let i = -r; i <= r; i++) s += k[i + r] * src[y * w + Math.min(w - 1, Math.max(0, x + i))];
    mid[y * w + x] = s;
  }
  for (let y = 0; y < h; y++) for (let i = -r; i <= r; i++) {
    const from = Math.min(h - 1, Math.max(0, y + i)) * w, to = y * w, q = k[i + r];
    for (let x = 0; x < w; x++) out[to + x] += q * mid[from + x];
  }
  return out;
}

/** 2x enlargement with Catmull-Rom weights. */
function enlarge(src, w, h) {
  const K = [[-0.0703125, 0.8671875, 0.2265625, -0.0234375], [-0.0234375, 0.2265625, 0.8671875, -0.0703125]];
  const W = w * 2, H = h * 2, mid = new Float32Array(W * h), out = new Float32Array(W * H);
  for (let y = 0; y < h; y++) for (let X = 0; X < W; X++) {
    const x = X >> 1, odd = X & 1, k = odd ? K[0] : K[1];
    let s = 0;
    for (let i = 0; i < 4; i++) s += k[i] * src[y * w + Math.min(w - 1, Math.max(0, x - (odd ? 1 : 2) + i))];
    mid[y * W + X] = s;
  }
  for (let Y = 0; Y < H; Y++) {
    const y = Y >> 1, odd = Y & 1, k = odd ? K[0] : K[1];
    for (let i = 0; i < 4; i++) { const f = Math.min(h - 1, Math.max(0, y - (odd ? 1 : 2) + i)) * W; for (let X = 0; X < W; X++) out[Y * W + X] += k[i] * mid[f + X]; }
  }
  return out;
}

/** Strengthens one-pixel lines and gaps, so that evening out the pixel steps does not erase them. */
function guardThin(t, w, h) {
  const at = (x, y) => t[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))], out = new Float32Array(t.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let open = -Infinity, close = Infinity;
    for (let a = -1; a <= 0; a++) for (let b = -1; b <= 0; b++) {
      const p = at(x + a, y + b), q = at(x + a + 1, y + b), r = at(x + a, y + b + 1), s = at(x + a + 1, y + b + 1);
      open = Math.max(open, Math.min(p, q, r, s)); close = Math.min(close, Math.max(p, q, r, s));
    }
    // Diagonal steps touch only at their corners and need more help.
    const v = t[y * w + x], alone = [at(x - 1, y), at(x + 1, y), at(x, y - 1), at(x, y + 1)].every((q) => Math.abs(q - v) > 0.5), gain = alone ? 0.95 : 0.5;
    out[y * w + x] = v + gain * (v - open) - gain * (close - v);
  }
  return out;
}

/** Highest value within r pixels, or lowest with sign -1. */
function widest(src, w, h, r, sign = 1) {
  const mid = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let m = -Infinity; for (let i = Math.max(0, x - r); i <= Math.min(w - 1, x + r); i++) m = Math.max(m, sign * src[y * w + i]); mid[y * w + x] = m; }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let m = -Infinity; for (let i = Math.max(0, y - r); i <= Math.min(h - 1, y + r); i++) m = Math.max(m, mid[i * w + x]); out[y * w + x] = sign * m; }
  return out;
}

/**
 * @param {object} o
 *   pair: [paper, ink] colours, or null to take every dark line whatever is around it
 *   level: 0-100, how light a line may be and still count (with pair null)
 *   hard: the source has pixel steps; clean: 0-3 smoothing for noise; scale: 1 or 2
 */
export function inkField(data, w, h, o) {
  const n = w * h;
  let t = new Float32Array(n);
  if (o.pair) {
    const [A, B] = o.pair.map((c) => pre(c, 0)), D = B.map((v, k) => v - A[k]), len = D.reduce((s, v) => s + v * v, 0) || 1;
    for (let i = 0; i < n; i++) { const p = pre(data, i * 4); let dot = 0; for (let k = 0; k < 4; k++) dot += (p[k] - A[k]) * D[k]; t[i] = Math.min(1, Math.max(0, dot / len)); }
  } else {
    // Each edge is judged against the brightness right beside it, so fills of any colour drop out.
    const lum = new Float32Array(n);
    for (let i = 0; i < n; i++) { const q = i * 4; const v = ((0.3 * data[q] + 0.59 * data[q + 1] + 0.11 * data[q + 2]) * data[q + 3]) / 255 + 255 - data[q + 3]; lum[i] = Math.max(0, v - 25) * 1.109; } // Near-black counts as black.
    const near = widest(lum, w, h, 2), dark = widest(lum, w, h, 2, -1), filled = widest(near, w, h, 2, -1), flat = flatMask(data, w, h, 16), shift = ((o.level ?? 50) - 50) / 100;
    for (let i = 0; i < n; i++) {
      // An even area that is not dark is a fill, even right beside something brighter.
      if (flat[i] && lum[i] > 45 + shift * 100) continue;
      // With nothing dark nearby, only narrow lines count: a step between two fills is not ink.
      const m = Math.min(1, Math.max(0, (65 - dark[i]) / 25)), ground = near[i] * m + filled[i] * (1 - m);
      t[i] = Math.min(1, Math.max(0, 1 - lum[i] / Math.max(110, ground) + shift));
    }
  }
  const k = o.scale;
  if (o.hard) t = guardThin(t, w, h);
  if (k === 2) { t = enlarge(t, w, h); w *= 2; h *= 2; }
  t = blur(t, w, h, (o.hard ? 0.95 : [0.4, 0.55, 0.8, 1.1][o.clean ?? 1]) * k);
  if (o.hard) return t;
  // Sharpening lifts hairlines and narrow gaps over the halfway mark; straight edges stay put.
  const wide = blur(t, w, h, 1.6 * k), gain = 1.2;
  for (let i = 0; i < t.length; i++) t[i] += gain * (t[i] - wide[i]);
  return t;
}

// Line art: images made of one colour on another, read as the share of ink in every pixel.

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

/** Brightness on the side of a pixel that faces away from the ink beside it. */
function away(lum, w, h, i) {
  const x = i % w, y = (i / w) | 0;
  let low = lum[i] - 20, dx = 0, dy = 0;
  for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const X = x + a, Y = y + b; if (X < 0 || Y < 0 || X >= w || Y >= h) continue; const v = lum[Y * w + X] + (a && b ? 10 : 0); if (v < low) { low = v; dx = a; dy = b; } }
  if (!dx && !dy) return Infinity;
  const v = lum[Math.min(h - 1, Math.max(0, y - dy * 2)) * w + Math.min(w - 1, Math.max(0, x - dx * 2))];
  return v >= lum[i] ? v : Infinity;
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
 *   hard: the source has pixel steps
 * @returns the share of ink in every pixel
 */
export function inkShare(data, w, h, o) {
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
      const m = Math.min(1, Math.max(0, (65 - dark[i]) / 25)), ground = Math.min(near[i] * m + filled[i] * (1 - m), away(lum, w, h, i));
      t[i] = Math.min(1, Math.max(0, 1 - lum[i] / Math.max(110, ground) + shift));
    }
  }
  return o.hard ? guardThin(t, w, h) : t;
}

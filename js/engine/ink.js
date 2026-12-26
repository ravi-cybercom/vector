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

/** How much of the picture is slightly off from pure paper or pure ink, away from any edge. */
export function grain(t, w, h) {
  let seen = 0, off = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, d = Math.min(t[i], 1 - t[i]);
    let even = d < 0.25;
    for (let dy = -1; even && dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (Math.abs(t[i + dy * w + dx] - t[i]) > 0.25) { even = false; break; }
    if (!even) continue;
    seen++;
    if (d > 0.04) off++;
  }
  return seen ? off / seen : 0;
}

/** Are there full pixels that touch only at a corner? Properly blended art never has them; sharpened or reduced art does. */
function stepped(t, w, h) {
  let all = 0, hard = 0;
  for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) {
    const i = y * w + x;
    for (const [a, d, b, c] of [[i, i + w + 1, i + 1, i + w], [i + 1, i + w, i, i + w + 1]]) {
      if (t[a] < 0.5 || t[d] < 0.5 || t[b] > 0.45 || t[c] > 0.45) continue;
      all++;
      if (t[a] > 0.8 && t[d] > 0.8 && t[b] < 0.15 && t[c] < 0.15) hard++;
    }
  }
  return hard > 3 && hard > all * 0.008;
}

/** Marks the pixels of small compact spots with the size of the spot. They stand alone and must not be tied to what is beside them. */
function roundDots(t, w, h) {
  const seen = new Uint8Array(w * h), dot = new Uint8Array(w * h);
  for (let s = 0; s < t.length; s++) {
    if (seen[s] || t[s] < 0.5) continue;
    const list = [s];
    let x0 = w, x1 = 0, y0 = h, y1 = 0;
    seen[s] = 1;
    for (let q = 0; q < list.length; q++) {
      const i = list[q], x = i % w, y = (i / w) | 0;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      for (const j of [x ? i - 1 : i, x < w - 1 ? i + 1 : i, y ? i - w : i, y < h - 1 ? i + w : i]) if (!seen[j] && t[j] >= 0.5) { seen[j] = 1; list.push(j); }
    }
    const a = x1 - x0 + 1, b = y1 - y0 + 1;
    if (Math.min(a, b) > 1 && Math.max(a, b) < 5 && list.length >= a * b * 0.76) for (const i of list) dot[i] = list.length;
  }
  return dot;
}

/**
 * Keeps hairlines whole. Where a line is thinner than a pixel its strength drops below half
 * in places, which would cut it into dashes; faint ridges that continue a clear line are raised.
 * The same is done for the hairline gaps between two lines.
 */
export function joinThin(src, w, h, hard = false) {
  const out = src.slice(), n = w * h, dot = roundDots(src, w, h);
  for (const sign of [1, -1]) {
    const v = (i) => (sign > 0 ? src[i] : 1 - src[i]), low = sign > 0 ? 0.15 : 0.28, ridge = new Uint8Array(n), stack = [];
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x, c = v(i);
      if (c >= 0.5) { ridge[i] = 2; continue; }
      if (c < low) continue;
      if (sign < 0) { // A gap has ink all around it; the paper beside a single line is no gap.
        let ink = 0;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) ink += src[Math.min(h - 1, Math.max(0, y + dy)) * w + Math.min(w - 1, Math.max(0, x + dx))];
        if (ink < 13) continue;
      }
      // Stronger than both sides along at least one direction across it.
      for (const d of [1, w, w + 1, w - 1]) if (c > v(i - d) + 0.12 && c > v(i + d) + 0.12) { ridge[i] = 1; break; }
      // Two pixels sharing the line: each is weak, together they are not.
      if (!ridge[i]) for (const d of [1, w]) for (const s of [d, -d]) { const a = i + s, b = i + 2 * s, o = i - s; if (b >= 0 && b < n && c + v(a) > 0.4 && v(a) < 0.5 && c >= v(a) && v(o) < 0.12 && v(b) < 0.12) ridge[i] = 1; }
    }
    // Only runs that touch a clear line at both ends, or at one end and go on for a while.
    const seen = new Uint8Array(n);
    for (let s = 0; s < n; s++) {
      if (ridge[s] !== 1 || seen[s]) continue;
      const run = [], ends = new Set();
      stack.push(s); seen[s] = 1;
      while (stack.length) {
        const i = stack.pop();
        run.push(i);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const j = i + dy * w + dx; if (ridge[j] === 2) { if (sign < 0 || !dot[j]) ends.add(j); } else if (ridge[j] === 1 && !seen[j]) { seen[j] = 1; stack.push(j); } }
      }
      const list = [...ends], far = list.some((a) => list.some((b) => Math.max(Math.abs((a % w) - (b % w)), Math.abs(((a / w) | 0) - ((b / w) | 0))) > 1 + (run.length > 1 ? 1 : 0)));
      if (far || (list.length && run.length > 3)) for (const i of run) out[i] = sign > 0 ? Math.max(out[i], 0.62) : Math.min(out[i], 0.38);
    }
  }
  if (hard || !stepped(src, w, h)) return out;
  // Pixels of a slanted hairline touch only at their corners: fill each such corner until the line holds.
  const now = out.slice();
  for (let y = 2; y < h - 3; y++) for (let x = 2; x < w - 3; x++) {
    const i = y * w + x;
    for (const [a, d, b, c] of [[i, i + w + 1, i + 1, i + w], [i + 1, i + w, i, i + w + 1]]) {
      if (now[a] < 0.4 || now[d] < 0.4 || now[b] >= 0.45 || now[c] >= 0.45 || dot[a] || dot[d]) continue;
      const lack = 0.6 - (now[a] + now[d] + now[b] + now[c]) / 4;
      if (lack <= 0) continue;
      let ink = 0;
      for (let dy = -2; dy <= 3; dy++) for (let dx = -2; dx <= 3; dx++) ink += now[i + dy * w + dx];
      if (ink > 18) continue; // Mostly ink: here the slanted hairline is a gap.
      for (const j of [b, c]) out[j] = Math.max(out[j], 0.45);
    }
  }
  return out;
}

/** Strengthens one-pixel lines and gaps, so that evening out the pixel steps does not erase them. */
export function guardThin(t, w, h) {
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
  // A small spot loses most of its strength when evened out: raise it so that its size stays the same.
  const size = roundDots(t, w, h), lift = [0, 0, 0, 2, 1.67, 1.5, 1.4, 1.3, 1.25, 1.2];
  // Where a hairline steps sideways its pixels touch only at a corner: both sides of the corner get a share, for ink and for gaps alike.
  for (let y = 1; y < h - 2; y++) for (let x = 1; x < w - 2; x++) {
    const i = y * w + x;
    for (const [a, d, b, c] of [[i, i + w + 1, i + 1, i + w], [i + 1, i + w, i, i + w + 1]]) {
      const line = t[a] > 0.5;
      if (t[d] > 0.5 !== line || t[b] > 0.5 === line || t[c] > 0.5 === line || (line && (size[a] || size[d]))) continue;
      let same = 0;
      for (let dy = -1; dy <= 2; dy++) for (let dx = -1; dx <= 2; dx++) if (t[i + dy * w + dx] > 0.5 === line) same++;
      if (same <= 6) for (const j of [b, c]) out[j] += line ? 0.5 : -0.35;
    }
  }
  for (let i = 0; i < t.length; i++) if (size[i]) out[i] = Math.max(out[i], lift[size[i]] || 1);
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
 *   level: 0-100, how light a line may be and still count
 * @returns the share of ink in every pixel
 */
export function inkShare(data, w, h, o) {
  const n = w * h;
  let t = new Float32Array(n);
  if (o.pair) {
    const [A, B] = o.pair.map((c) => pre(c, 0)), D = B.map((v, k) => v - A[k]), len = D.reduce((s, v) => s + v * v, 0) || 1;
    for (let i = 0; i < n; i++) { const p = pre(data, i * 4); let dot = 0; for (let k = 0; k < 4; k++) dot += (p[k] - A[k]) * D[k]; t[i] = Math.min(1, Math.max(0, dot / len + ((o.level ?? 50) - 50) / 100)); }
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
  return t;
}

// Smoothly shaded areas. Instead of cutting a gradient into flat stripes, each even area
// gets one paint: a single colour, a linear gradient or a radial gradient.
import { premul } from './segment.js';

const SLOPE = 14, BEND = 5, BINS = 32;
const gap = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2], p[3] - q[3]);
const plain = (c) => (c[3] < 8 ? [0, 0, 0, 0] : [...c.slice(0, 3).map((v) => Math.min(255, Math.max(0, Math.round((v * 255) / c[3])))), Math.round(c[3] > 243 ? 255 : c[3])]);

/** Position along a gradient, 0 to 1. */
export function along(g, x, y) {
  const u = (x - g.m[2]) / g.m[0], v = (y - g.m[3]) / g.m[1];
  if (g.kind === 'radial') return Math.min(1, Math.hypot(u, v));
  const dx = g.x2 - g.x1, dy = g.y2 - g.y1;
  return Math.min(1, Math.max(0, ((u - g.x1) * dx + (v - g.y1) * dy) / (dx * dx + dy * dy)));
}

function colorAt(stops, t) {
  let i = 1;
  while (i < stops.length - 1 && stops[i][0] < t) i++;
  const [a, p] = stops[i - 1], [b, q] = stops[i], k = b > a ? Math.min(1, Math.max(0, (t - a) / (b - a))) : 0;
  return p.map((v, j) => v + (q[j] - v) * k);
}

/** Paints as lookups: a fixed colour, or a function of the pixel for gradients. */
export const tints = (palette, grads, w) => {
  const pm = palette.map(premul);
  return (l, i) => (grads?.[l] ? colorAt(grads[l].stops, along(grads[l], (i % w) + 0.5, ((i / w) | 0) + 0.5)) : pm[l]);
};

/** How well one number per pixel explains its colour: average colour per step, and the error left. */
function explain(list, colors, place) {
  const n = list.length, t = new Float32Array(n);
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) { const v = (t[i] = place(list[i][0], list[i][1])); if (v < lo) lo = v; if (v > hi) hi = v; }
  if (!(hi - lo > 1e-6)) return { rms: Infinity };
  const s = Array.from({ length: BINS }, () => [0, 0, 0, 0, 0, 0]), f = BINS / (hi - lo);
  for (let i = 0; i < n; i++) { const b = s[Math.min(BINS - 1, ((t[i] - lo) * f) | 0)], c = colors[i]; for (let k = 0; k < 4; k++) b[k] += c[k]; b[4]++; b[5] += t[i]; }
  const stops = s.filter((b) => b[4] > 0).map((b) => [(b[5] / b[4] - lo) / (hi - lo), b.slice(0, 4).map((v) => v / b[4])]);
  if (stops.length < 3) return { rms: Infinity };
  let e = 0;
  for (let i = 0; i < n; i++) { const c = colorAt(stops, (t[i] - lo) / (hi - lo)); for (let k = 0; k < 4; k++) e += (c[k] - colors[i][k]) ** 2; }
  return { rms: Math.sqrt(e / n), lo, hi, stops };
}

/** Keeps only the stops that matter and lets the first and last reach the ends. */
function fewer(stops) {
  const first = stops[0], second = stops[1], last = stops[stops.length - 1], before = stops[stops.length - 2];
  const reach = (p, q, t) => { const k = (t - p[0]) / (q[0] - p[0]); return [t, p[1].map((v, j) => Math.min(255, Math.max(0, v + (q[1][j] - v) * k)))]; };
  const all = [reach(first, second, 0), ...stops, reach(before, last, 1)], keep = new Set([0, all.length - 1]);
  const split = (a, b) => {
    let at = -1, most = 2.2;
    for (let i = a + 1; i < b; i++) { const d = gap(colorAt([all[a], all[b]], all[i][0]), all[i][1]); if (d > most) { most = d; at = i; } }
    if (at > 0) { keep.add(at); split(a, at); split(at, b); }
  };
  split(0, all.length - 1);
  return [...keep].sort((a, b) => a - b).map((i) => all[i]);
}

/** Tries to describe an area by one linear or radial gradient. */
function fitGradient(pix, at, w, h, member) {
  const step = Math.max(1, Math.floor(pix.length / 1200)), list = [], colors = [];
  let xx = 0, xy = 0, yy = 0;
  const lines = [];
  for (let q = 0; q < pix.length; q += step) {
    const i = pix[q], x = i % w, y = (i / w) | 0;
    list.push([x + 0.5, y + 0.5]); colors.push(at(i));
    let d = 0;
    for (const r of [6, 3, 1]) if (x >= r && y >= r && x < w - r && y < h - r && member(i - r, i) && member(i + r, i) && member(i - r * w, i) && member(i + r * w, i)) { d = r; break; }
    if (!d) continue;
    const l = at(i - d), r = at(i + d), u = at(i - d * w), v = at(i + d * w);
    let a = 0, b = 0, c = 0;
    for (let k = 0; k < 4; k++) { const gx = (r[k] - l[k]) / d, gy = (v[k] - u[k]) / d; a += gx * gx; b += gx * gy; c += gy * gy; }
    xx += a; xy += b; yy += c;
    const len = a + c;
    if (len > 0.02) { const z = Math.atan2(2 * b, a - c) / 2; lines.push([x + 0.5, y + 0.5, Math.cos(z), Math.sin(z), Math.sqrt(len)]); }
  }
  if (list.length < 24) return null;
  // Straight: turn the axis until the colours line up best.
  let angle = Math.atan2(2 * xy, xx - yy) / 2, best = null;
  const straight = (z) => explain(list, colors, (x, y) => x * Math.cos(z) + y * Math.sin(z));
  best = straight(angle);
  for (let d = 0.12; d > 0.004; d /= 2) for (const s of [-1, 1]) { const r = straight(angle + s * d); if (r.rms < best.rms) { best = r; angle += s * d; } }
  const limit = 3;
  let out = null;
  if (best.rms < limit) out = { kind: 'linear', m: [1, 1, 0, 0], x1: Math.cos(angle) * best.lo, y1: Math.sin(angle) * best.lo, x2: Math.cos(angle) * best.hi, y2: Math.sin(angle) * best.hi, stops: fewer(best.stops), rms: best.rms };
  if (best.rms < 1.6 || lines.length < 12) return out;
  // Round: all slopes point at one centre.
  let a = 0, b = 0, c = 0, d = 0, e = 0;
  for (const [x, y, ux, uy, k] of lines) { const nx = -uy, ny = ux, s = nx * x + ny * y; a += k * nx * nx; b += k * nx * ny; c += k * ny * ny; d += k * nx * s; e += k * ny * s; }
  const det = a * c - b * b;
  if (Math.abs(det) < 1e-6) return out;
  let p = [(d * c - b * e) / det, (a * e - b * d) / det, 1];
  const size = Math.sqrt(pix.length), round = (q) => explain(list, colors, (x, y) => Math.hypot(x - q[0], (y - q[1]) * q[2]));
  if (!(Math.abs(p[0]) < w * 4 && Math.abs(p[1]) < h * 4)) return out;
  let rb = round(p);
  for (const q2 of [0.35, 0.6, 1.7]) { const q = [p[0], p[1], q2], r = round(q); if (r.rms < rb.rms) { rb = r; p = q; } }
  for (let s = size / 6; s > 0.15 && rb.rms > 0.6; s /= 2) for (let again = 0; again < 3; again++) {
    let moved = false;
    for (const v of [[s, 0, 0], [-s, 0, 0], [0, s, 0], [0, -s, 0], [0, 0, (s / size) * 1.5], [0, 0, (-s / size) * 1.5]]) {
      const q = [p[0] + v[0], p[1] + v[1], Math.max(0.15, p[2] + v[2])], r = round(q);
      if (r.rms < rb.rms) { rb = r; p = q; moved = true; }
    }
    if (!moved) break;
  }
  if (rb.rms < limit && (!out || rb.rms < out.rms * 0.75)) {
    // Radii count from the centre, so colours begin at the smallest radius seen.
    const z = rb.lo / rb.hi, stops = fewer(rb.stops).map(([t, col]) => [z + t * (1 - z), col]);
    if (z > 0.001) stops.unshift([0, stops[0][1]]);
    out = { kind: 'radial', m: [rb.hi, rb.hi / p[2], p[0], p[1]], stops, rms: rb.rms };
  }
  return out;
}

/**
 * Finds even and smoothly shaded areas.
 * @returns {{labels:Int32Array, palette:number[][], grads:object[], shaded:number, share:number}|null}
 *   labels are -1 for edges and texture
 */
export function surfaces(data, w, h, { loose = 1 } = {}) {
  const n = w * h, labels = new Int32Array(n).fill(-1), smooth = new Uint8Array(n), at = (i) => premul([data[i * 4], data[i * 4 + 1], data[i * 4 + 2], data[i * 4 + 3]]);
  const calm = (o, d) => { for (let k = 0; k < 4; k++) { const a = data[o - d + k], b = data[o + d + k]; if (Math.abs(a + b - 2 * data[o + k]) > BEND * loose || Math.abs(a - b) > SLOPE * 2) return false; } return true; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = (y * w + x) * 4; smooth[y * w + x] = (x === 0 || x === w - 1 || calm(o, 4)) && (y === 0 || y === h - 1 || calm(o, w * 4)) ? 1 : 0; }
  const near = (i, j) => { for (let k = 0; k < 4; k++) if (Math.abs(data[i * 4 + k] - data[j * 4 + k]) > SLOPE) return false; return true; };
  const palette = [], grads = [], pm = [], weight = [], id = new Int32Array(n).fill(-1);
  const family = [], level = new Float32Array(n).fill(-1);
  let shaded = 0, groups = 0;
  const solid = (pix, c) => {
    let l = pm.findIndex((q, k) => !grads[k] && gap(q, c) < 5);
    if (l < 0) { l = palette.push(plain(c)) - 1; pm.push(c); weight.push(0); grads.push(null); }
    weight[l] += pix.length;
    for (const i of pix) labels[i] = l;
  };
  const flood = (open) => {
    const out = [], stack = [];
    for (let s = 0; s < n; s++) {
      if (!open(s) || id[s] >= 0) continue;
      const g = groups++, pix = [s];
      id[s] = g;
      for (let q = 0; q < pix.length; q++) {
        const i = pix[q], x = i % w;
        if (x > 0 && id[i - 1] < 0 && open(i - 1) && near(i, i - 1)) { id[i - 1] = g; pix.push(i - 1); }
        if (x < w - 1 && id[i + 1] < 0 && open(i + 1) && near(i, i + 1)) { id[i + 1] = g; pix.push(i + 1); }
        if (i >= w && id[i - w] < 0 && open(i - w) && near(i, i - w)) { id[i - w] = g; pix.push(i - w); }
        if (i < n - w && id[i + w] < 0 && open(i + w) && near(i, i + w)) { id[i + w] = g; pix.push(i + w); }
      }
      out.push(pix);
    }
    return out;
  };
  const work = flood((i) => smooth[i]).map((pix) => [pix, 0]).sort((a, b) => b[0].length - a[0].length);
  while (work.length) {
    const [pix, depth] = work.pop();
    if (pix.length < 9) { for (const i of pix) id[i] = -1; continue; }
    const mean = [0, 0, 0, 0], lo = [255, 255, 255, 255], hi = [0, 0, 0, 0], count = new Map();
    for (const i of pix) {
      const c = at(i);
      for (let k = 0; k < 4; k++) { mean[k] += c[k]; if (c[k] < lo[k]) lo[k] = c[k]; if (c[k] > hi[k]) hi[k] = c[k]; }
      const key = ((data[i * 4] << 24) | (data[i * 4 + 1] << 16) | (data[i * 4 + 2] << 8) | data[i * 4 + 3]) >>> 0;
      count.set(key, (count.get(key) || 0) + 1);
    }
    for (let k = 0; k < 4; k++) mean[k] /= pix.length;
    const range = gap(lo, hi), [top, many] = [...count].reduce((a, b) => (b[1] > a[1] ? b : a)), main = premul([top >>> 24, (top >>> 16) & 255, (top >>> 8) & 255, top & 255]);
    if (range < 11 * loose) { solid(pix, many > pix.length * 0.4 ? main : mean); continue; }
    const page = many > 30 && depth < 4 && many > pix.length * 0.15;
    if (pix.length >= 60 && lo[3] > 250 && !(page && many > pix.length * 0.3)) {
      const g = fitGradient(pix, at, w, h, (j, i) => id[j] === id[i]);
      if (g) {
        const l = palette.push(plain(mean)) - 1;
        pm.push(mean); weight.push(pix.length); grads.push(g); shaded += pix.length;
        for (const i of pix) labels[i] = l;
        continue;
      }
    }
    // One exact colour with shading at its side, such as a page with a drop shadow.
    if (page) {
      const own = [], rest = new Set();
      for (const i of pix) if (gap(at(i), main) < 1.6) own.push(i); else { rest.add(i); id[i] = -1; }
      solid(own, main);
      for (const i of own) id[i] = -2;
      for (const part of flood((i) => rest.has(i))) work.push([part, depth + 1]);
      continue;
    }
    if (pix.length < 40) { for (const i of pix) id[i] = -1; continue; }
    // Shading of no simple form: steps along its main colour direction, close together.
    let dir = hi.map((v, k) => v - lo[k]);
    const step = Math.max(1, Math.floor(pix.length / 3000));
    for (let r = 0; r < 12; r++) {
      const s = [0, 0, 0, 0];
      for (let q = 0; q < pix.length; q += step) { const c = at(pix[q]); let v = 0; for (let k = 0; k < 4; k++) v += (c[k] - mean[k]) * dir[k]; for (let k = 0; k < 4; k++) s[k] += v * (c[k] - mean[k]); }
      const len = Math.hypot(...s) || 1;
      dir = s.map((v) => v / len);
    }
    let off = 0, m = 0, a = Infinity, b = -Infinity;
    const place = new Map();
    for (const i of pix) { const c = at(i); let v = 0; for (let k = 0; k < 4; k++) v += (c[k] - mean[k]) * dir[k]; place.set(i, v); if (v < a) a = v; if (v > b) b = v; let d = 0; for (let k = 0; k < 4; k++) d += (c[k] - mean[k] - v * dir[k]) ** 2; off += d; m++; }
    if (Math.sqrt(off / m) > 7) { for (const i of pix) id[i] = -1; continue; }
    const steps = Math.max(2, Math.min(14, Math.round((b - a) / 10))), sums = Array.from({ length: steps }, () => [0, 0, 0, 0, 0]), pick = new Map();
    for (const i of pix) {
      const x = i % w;
      let s = 0, c = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { if (x + dx < 0 || x + dx >= w) continue; const v = place.get(i + dy * w + dx); if (v !== undefined) { s += v; c++; } }
      const z = Math.min(steps - 0.001, Math.max(0, ((s / c - a) / (b - a)) * steps)), k = Math.floor(z), p = at(i);
      level[i] = z;
      pick.set(i, k); for (let j = 0; j < 4; j++) sums[k][j] += p[j]; sums[k][4]++;
    }
    const base = palette.length;
    for (const s of sums) { family[palette.length] = base; const c = s[4] ? s.slice(0, 4).map((v) => v / s[4]) : [0, 0, 0, 0]; palette.push(plain(c)); pm.push(c); weight.push(s[4]); grads.push(null); }
    for (const [i, k] of pick) labels[i] = base + k;
    shaded += pix.length;
  }
  if (!palette.length) return null;
  let known = 0;
  for (const l of labels) if (l >= 0) known++;
  return { labels, palette, grads, shaded, share: known / n, family: palette.map((_, l) => family[l] ?? l), level };
}

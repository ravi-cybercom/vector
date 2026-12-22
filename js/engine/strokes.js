// Thin strokes and small text: lines so fine that hardly any pixel shows their full colour.
import { premul, project } from './segment.js';

const gap = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2], p[3] - q[3]);
/** Close in brightness, and in colour as far as a JPG can tell. */
const like = (p, q) => { const t = ([r, g, b, a]) => { const y = 0.299 * r + 0.587 * g + 0.114 * b; return [y, b - y, r - y, a]; }, u = t(p), v = t(q); return Math.abs(u[0] - v[0]) < 38 && Math.hypot(u[1] - v[1], u[2] - v[2]) < 45 && Math.abs(u[3] - v[3]) < 40; };
const plain = (c) => (c[3] < 8 ? [0, 0, 0, 0] : [...c.slice(0, 3).map((v) => Math.min(255, Math.max(0, Math.round((v * 255) / c[3])))), Math.round(c[3] > 243 ? 255 : c[3])]);

/**
 * Finds strokes on an even ground and gives each one colour.
 * @returns {{palette:number[][], stroke:Int32Array, ground:Int32Array}} per pixel: the stroke's
 *   colour number (-1 outside strokes) and the colour it lies on
 */
export function findStrokes(data, w, h, flat, labels, palette, { fixed = false, noisy = false, tint = null, most = 90 } = {}) {
  const n = w * h, pm = palette.map(premul), col = (l, i) => (tint && l < palette.length ? tint(l, i) : pm[l]), ground = new Int32Array(n).fill(-1), at = (i) => premul([data[i * 4], data[i * 4 + 1], data[i * 4 + 2], data[i * 4 + 3]]);
  const seen = [], many = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (flat[i]) continue;
    seen.length = many.length = 0;
    for (let yy = Math.max(0, y - 2); yy <= Math.min(h - 1, y + 2); yy++) for (let xx = Math.max(0, x - 2); xx <= Math.min(w - 1, x + 2); xx++) {
      const j = yy * w + xx, k = seen.indexOf(labels[j]);
      if (!flat[j]) continue;
      if (k < 0) { seen.push(labels[j]); many.push(1); } else many[k]++;
    }
    if (!seen.length) continue;
    const p = at(i);
    // A blend of two even colours beside it is an ordinary edge.
    let edge = false;
    for (let a = 0; !edge && a < seen.length; a++) for (let b = a + 1; b < seen.length; b++) if (project(p, col(seen[a], i), col(seen[b], i))[1] < (noisy ? 30 : 16)) { edge = true; break; }
    if (!edge) ground[i] = seen[many.indexOf(Math.max(...many))];
  }
  // Group touching stroke pixels that lie on the same ground.
  const id = new Int32Array(n).fill(-1), groups = [], stack = [];
  for (let s = 0; s < n; s++) {
    if (ground[s] < 0 || id[s] >= 0 || gap(at(s), col(ground[s], s)) < 14) continue;
    const g = { ground: ground[s], pix: [], near: new Map() };
    id[s] = groups.length; stack.push(s);
    while (stack.length) {
      const i = stack.pop(), x = i % w, y = (i / w) | 0;
      g.pix.push(i);
      for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
        const j = yy * w + xx;
        if (flat[j]) { if (labels[j] !== g.ground) g.near.set(labels[j], (g.near.get(labels[j]) || 0) + 1); } else if (id[j] < 0 && ground[j] === g.ground && gap(at(j), col(ground[j], j)) >= 14) { id[j] = id[s]; stack.push(j); }
      }
    }
    groups.push(g);
  }
  if (!noisy) splitGroups(groups, id, w, h, at, (i) => col(ground[i], i), tint ? 1 : 40);
  for (const g of groups) {
    const G = col(g.ground, g.pix[g.pix.length >> 1]), d = g.pix.map((i) => gap(at(i), col(g.ground, i))), sorted = [...d].sort((a, b) => b - a), peak = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.04))];
    const c = [0, 0, 0, 0];
    let k = 0, half = 0;
    d.forEach((v, j) => { if (v > peak * 0.5) half++; if (v >= peak * 0.9) { const p = at(g.pix[j]); for (let q = 0; q < 4; q++) c[q] += p[q]; k++; } });
    g.G = G; g.top = c.map((v) => v / k); g.full = k; g.half = half; g.peak = peak;
  }
  // Colours that only occur in strokes.
  const strokes = groups.filter((g) => g.pix.length >= 4 && g.peak > (noisy ? 30 : 18)), kinds = [];
  for (const g of [...strokes].sort((a, b) => b.full - a.full)) {
    const k = kinds.find((q) => q.ground === g.ground && gap(q.c, g.top) < (noisy ? 34 : 20));
    if (k) { const s = g.full / (g.full + k.full); k.c = k.c.map((v, j) => v + (g.top[j] - v) * s); k.full += g.full; k.half += g.half; k.count++; } else kinds.push({ ground: g.ground, G: g.G, c: g.top, full: g.full, half: g.half, count: 1 });
  }
  const out = palette.slice();
  if (!fixed) for (const k of kinds.sort((a, b) => gap(b.c, b.G) * Math.sqrt(b.full) - gap(a.c, a.G) * Math.sqrt(a.full))) {
    let mixed = false, same = false;
    for (let j = 0; j < pm.length; j++) {
      if (j === k.ground) continue;
      const [t, e] = project(k.c, k.G, pm[j]);
      if (gap(k.c, pm[j]) < (noisy ? 44 : 34)) same = true; else if (e < 26 && t > 0.2) mixed = true;
    }
    // Many pixels at exactly this strength: a colour of its own, not a thinner version of another.
    const steady = k.full >= 14 && k.full > k.half * 0.2 && k.count >= 3;
    // JPG marks beside edges look like faint lines; real ones are clear, frequent and unlike every known colour.
    if (noisy && (k.count < 3 || k.full < 14 || gap(k.c, k.G) < 70 || pm.some((p) => like(p, k.c)))) continue;
    if (same || (mixed && !steady) || k.full < 5) continue;
    out.push(plain(k.c)); pm.push(k.c);
  }
  const stroke = new Int32Array(n).fill(-1);
  for (const g of groups) {
    let best = -1, bc = Infinity;
    for (let j = 0; j < pm.length; j++) {
      if (j === g.ground) continue;
      const [t, e] = project(g.top, g.G, pm[j]), cost = e + (tint ? 200 : 45) * Math.max(0, 0.95 - t) + (t < 0.1 ? 200 : 0) - (g.near.has(j) ? 18 : 0);
      if (cost < bc) { bc = cost; best = j; }
    }
    if (best < 0 || bc > most) { for (const i of g.pix) ground[i] = -1; continue; }
    for (const i of g.pix) stroke[i] = best;
  }
  return { palette: out, stroke, ground };
}

/** Where strokes of different colours touch, cuts the group: each part keeps one strongest colour nearby. */
function splitGroups(groups, id, w, h, at, base, least) {
  for (let k = 0, count = groups.length; k < count; k++) {
    const g = groups[k];
    if (g.pix.length < 12) continue;
    const force = new Map(g.pix.map((i) => [i, gap(at(i), base(i))])), top = new Map();
    for (const i of g.pix) {
      const x = i % w, y = (i / w) | 0;
      let best = i;
      for (let yy = Math.max(0, y - 2); yy <= Math.min(h - 1, y + 2); yy++) for (let xx = Math.max(0, x - 2); xx <= Math.min(w - 1, x + 2); xx++) { const j = yy * w + xx; if (force.has(j) && force.get(j) > force.get(best)) best = j; }
      top.set(i, at(best));
    }
    const left = new Set(g.pix), parts = [];
    for (const s of g.pix) {
      if (!left.delete(s)) continue;
      const pix = [s];
      for (let q = 0; q < pix.length; q++) {
        const i = pix[q], x = i % w, y = (i / w) | 0;
        for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) { const j = yy * w + xx; if (left.has(j) && gap(top.get(s), top.get(j)) < 32) { left.delete(j); pix.push(j); } }
      }
      parts.push(pix);
    }
    parts.sort((a, b) => b.length - a.length);
    while (parts.length > 1 && parts[parts.length - 1].length < least) parts[0].push(...parts.pop());
    if (parts.length < 2) continue;
    g.pix = parts[0];
    for (const pix of parts.slice(1)) { for (const i of pix) id[i] = groups.length; groups.push({ ...g, pix }); }
  }
}

/** Counts pixels as sure of their colour when they and a neighbour match it, even in a line two pixels wide. */
export function widenFlat(data, w, h, flat, labels, palette, noisy, grads = null) {
  const n = w * h, pm = palette.map(premul), limit = noisy ? 14 : 7, close = new Int32Array(n).fill(-1), out = flat.slice();
  // Colours sorted into boxes, so each pixel is compared only with the few that could match.
  const boxes = new Map(), box = (p, a = 0, b = 0, c = 0) => (((p[0] >> 4) + a + 1) * 20 + (p[1] >> 4) + b + 1) * 20 + (p[2] >> 4) + c + 1;
  pm.forEach((p, k) => {
    if (!grads?.[k]) for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) { const q = box(p, a, b, c); if (boxes.has(q)) boxes.get(q).push(k); else boxes.set(q, [k]); }
  });
  for (let i = 0; i < n; i++) {
    if (flat[i]) { close[i] = labels[i]; continue; }
    const p = premul([data[i * 4], data[i * 4 + 1], data[i * 4 + 2], data[i * 4 + 3]]);
    let best = limit;
    for (const k of boxes.get(box(p)) || []) { const d = gap(p, pm[k]); if (d < best) { best = d; close[i] = k; } }
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, l = close[i];
    if (flat[i] || l < 0) continue;
    let same = 0;
    const near = [];
    for (let yy = Math.max(0, y - 2); yy <= Math.min(h - 1, y + 2); yy++) for (let xx = Math.max(0, x - 2); xx <= Math.min(w - 1, x + 2); xx++) {
      const j = yy * w + xx, k = close[j];
      if (k === l) { if (Math.abs(xx - x) < 2 && Math.abs(yy - y) < 2) same++; } else if (k >= 0 && !near.includes(k)) near.push(k);
    }
    if (same < 4) continue;
    // Unless two other colours beside it would blend to the same thing.
    let blend = false;
    for (let a = 0; !blend && a < near.length; a++) for (let b = a + 1; b < near.length; b++) { const [t, e] = project(pm[l], pm[near[a]], pm[near[b]]); if (e < 20 && t > 0.08 && t < 0.92) { blend = true; break; } }
    if (!blend) { out[i] = 1; labels[i] = l; }
  }
  return out;
}

/** Finds colours that only exist as a blurred rim between two others, as JPG compression leaves behind. */
export function rims(labels, w, h, palette) {
  const pm = palette.map(premul), total = new Array(palette.length).fill(0), rim = total.slice(), mixOf = palette.map(() => null);
  for (const l of labels) total[l]++;
  for (let k = 0; k < pm.length; k++) {
    let be = 42;
    for (let a = 0; a < pm.length; a++) for (let b = a + 1; b < pm.length; b++) {
      if (a === k || b === k || total[a] < total[k] || total[b] < total[k] * 0.7) continue;
      const [t, e] = project(pm[k], pm[a], pm[b]);
      if (t > 0.08 && t < 0.92 && e < be) { be = e; mixOf[k] = [a, b]; }
    }
  }
  const R = 4;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const k = labels[y * w + x], m = mixOf[k];
    if (!m) continue;
    let a = false, b = false;
    for (let yy = Math.max(0, y - R); yy <= Math.min(h - 1, y + R) && !(a && b); yy++) for (let xx = Math.max(0, x - R); xx <= Math.min(w - 1, x + R); xx++) { const l = labels[yy * w + xx]; if (l === m[0]) a = true; else if (l === m[1]) b = true; }
    if (a && b) rim[k]++;
  }
  // Darker or lighter bands beside an edge: never an area of their own, and close to a common colour.
  const solid = new Array(palette.length).fill(0), tone = palette.map((c) => { const [r, g, b, a] = premul(c), y = 0.299 * r + 0.587 * g + 0.114 * b; return [y, b - y, r - y, a]; });
  for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) {
    const k = labels[y * w + x];
    let same = 0;
    for (let yy = y - 2; yy <= y + 2; yy++) for (let xx = x - 2; xx <= x + 2; xx++) if (labels[yy * w + xx] === k) same++;
    if (same >= 22) solid[k]++;
  }
  const ghost = (k) => solid[k] < total[k] * 0.03 && palette.some((_, j) => total[j] > total[k] * 2 && solid[j] > total[j] * 0.05 && Math.abs(tone[j][0] - tone[k][0]) < 42 && Math.hypot(tone[j][1] - tone[k][1], tone[j][2] - tone[k][2]) < 60 && Math.abs(tone[j][3] - tone[k][3]) < 40);
  return palette.map((_, k) => total[k] > 0 && (rim[k] > total[k] * 0.6 || ghost(k)));
}

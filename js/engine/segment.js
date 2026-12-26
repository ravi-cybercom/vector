// Turns pixels into connected, single-colour regions.
import { blendShare, detectPalette, exactPalette, flatMask, labDist, paletteMiss, toLab } from './color.js';
import { grain, guardThin, inkShare, joinThin, stepped, twoTone } from './ink.js';
import { findStrokes, rims, widenFlat } from './strokes.js';
import { surfaces, tints } from './surfaces.js';
import { fineness, refine, shares } from './mix.js';
import { mergeRegions, regionColors } from './regions.js';

/**
 * Cleans JPG marks and grain. Brightness is evened out among similar neighbours; colour,
 * which JPG stores coarsely, is borrowed from pixels of the same brightness further away.
 */
export function denoise(src, w, h, strength = 1) {
  const n = w * h, Y = new Float32Array(n), B = new Float32Array(n), R = new Float32Array(n), out = new Uint8ClampedArray(src.length);
  for (let i = 0; i < n; i++) { const o = i * 4, y = 0.299 * src[o] + 0.587 * src[o + 1] + 0.114 * src[o + 2]; Y[i] = y; B[i] = src[o + 2] - y; R[i] = src[o] - y; }
  const s1 = 1 / (9 * strength), s2 = 1 / (13 * strength), s3 = 1 / 60, near = [], far = [];
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) near.push([dx, dy, Math.exp(-(dx * dx + dy * dy) / 3)]);
  for (let dy = -5; dy <= 5; dy++) for (let dx = -5; dx <= 5; dx++) if (((dx + dy) & 1) === 0 && dx * dx + dy * dy < 30) far.push([dx, dy, Math.exp(-(dx * dx + dy * dy) / 16)]);
  const drop = (v) => 1 / (1 + v * v * v * v);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, o = i * 4, a = src[o + 3];
    let sy = 0, wy = 0, sb = 0, sr = 0, wc = 0;
    for (const [dx, dy, g] of near) { const X = x + dx, Z = y + dy; if (X < 0 || Z < 0 || X >= w || Z >= h) continue; const j = Z * w + X; if (Math.abs(src[j * 4 + 3] - a) > 20) continue; const q = g * drop((Y[j] - Y[i]) * s1); sy += Y[j] * q; wy += q; }
    for (const [dx, dy, g] of far) { const X = x + dx, Z = y + dy; if (X < 0 || Z < 0 || X >= w || Z >= h) continue; const j = Z * w + X; if (Math.abs(src[j * 4 + 3] - a) > 20) continue; const q = g * drop((Y[j] - Y[i]) * s2) * drop((Math.abs(B[j] - B[i]) + Math.abs(R[j] - R[i])) * s3); sb += B[j] * q; sr += R[j] * q; wc += q; }
    const l = sy / wy, b = sb / wc, r = sr / wc;
    out[o] = l + r; out[o + 2] = l + b; out[o + 1] = (l - 0.299 * (l + r) - 0.114 * (l + b)) / 0.587; out[o + 3] = a;
  }
  return out;
}

const premul = (c) => [(c[0] * c[3]) / 255, (c[1] * c[3]) / 255, (c[2] * c[3]) / 255, c[3]];

/** Position of p between a (0) and b (1), and its distance from that line. */
function project(p, a, b) {
  let dot = 0, len = 0;
  for (let i = 0; i < 4; i++) { const d = b[i] - a[i]; dot += (p[i] - a[i]) * d; len += d * d; }
  const t = len ? Math.min(1, Math.max(0, dot / len)) : 0;
  let e = 0;
  for (let i = 0; i < 4; i++) e += (p[i] - a[i] - (b[i] - a[i]) * t) ** 2;
  return [t, Math.sqrt(e)];
}

function assignLabels(data, w, h, flat, palette) {
  const n = w * h, labels = new Int32Array(n);
  const labs = palette.map((c) => toLab(...c));
  const lut = new Int16Array(1 << 18).fill(-1);
  const nearest = (r, g, b, a) => {
    const lab = toLab(r, g, b, a);
    let best = 0, bd = Infinity;
    for (let i = 0; i < labs.length; i++) { const d = labDist(lab, labs[i]); if (d < bd) { bd = d; best = i; } }
    return best;
  };
  for (let i = 0; i < n; i++) {
    const o = i * 4, a = data[o + 3];
    if (a === 255) {
      const key = ((data[o] >> 2) << 12) | ((data[o + 1] >> 2) << 6) | (data[o + 2] >> 2);
      if (lut[key] < 0) lut[key] = nearest(data[o], data[o + 1], data[o + 2], 255);
      labels[i] = lut[key];
    } else labels[i] = a < 12 ? nearest(0, 0, 0, 0) : nearest(data[o], data[o + 1], data[o + 2], a);
  }

  // An edge pixel is a blend of the colours on each side. Give it to one of those
  // rather than to an unrelated palette colour that happens to look like the blend.
  const pm = palette.map(premul), src = labels.slice(), R = 3, thin = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (flat[i]) continue;
      const cand = [];
      for (let yy = Math.max(0, y - R); yy <= Math.min(h - 1, y + R); yy++) {
        for (let xx = Math.max(0, x - R); xx <= Math.min(w - 1, x + R); xx++) {
          const j = yy * w + xx;
          if (flat[j] && !cand.includes(src[j])) cand.push(src[j]);
        }
      }
      if (!cand.length) continue;
      const o = i * 4, p = premul([data[o], data[o + 1], data[o + 2], data[o + 3]]);
      if (cand.length === 1) {
        // Only one plain colour nearby: a thin stroke that never reaches its full colour.
        const a = cand[0];
        let b = -1, be = 40, bt = 0;
        for (let k = 0; k < pm.length; k++) {
          if (k === a) continue;
          const [t, e] = project(p, pm[a], pm[k]);
          if (t > 0.12 && e / Math.sqrt(t) < be) { be = e / Math.sqrt(t); b = k; bt = t; }
        }
        thin.push([i, a, b, bt]);
        continue;
      }
      if (cand.includes(src[i])) continue;
      let best = -1, be = 34;
      for (let a = 0; a < cand.length; a++) for (let b = a + 1; b < cand.length; b++) {
        const [t, e] = project(p, pm[cand[a]], pm[cand[b]]);
        if (e < be) { be = e; best = t < 0.5 ? cand[a] : cand[b]; }
      }
      if (best >= 0) labels[i] = best;
    }
  }
  // Faint strokes are judged against their own strongest nearby pixel.
  const cover = new Float32Array(n);
  for (const [i, , , t] of thin) cover[i] = t;
  for (const [i, a, b, t] of thin) {
    if (b < 0) { labels[i] = a; continue; }
    const x = i % w, y = (i / w) | 0;
    let peak = 0;
    for (let yy = Math.max(0, y - 2); yy <= Math.min(h - 1, y + 2); yy++) for (let xx = Math.max(0, x - 2); xx <= Math.min(w - 1, x + 2); xx++) peak = Math.max(peak, cover[yy * w + xx]);
    labels[i] = t >= Math.max(0.25, peak * 0.52) ? b : a;
  }
  return labels;
}

/** 4-connected components. */
export function components(labels, w, h) {
  const n = w * h, comp = new Int32Array(n).fill(-1), stack = new Int32Array(n);
  const label = [], area = [];
  for (let s = 0; s < n; s++) {
    if (comp[s] >= 0) continue;
    const id = label.length, l = labels[s];
    let top = 0, count = 0;
    stack[top++] = s; comp[s] = id;
    while (top) {
      const i = stack[--top], x = i % w;
      count++;
      if (x > 0 && comp[i - 1] < 0 && labels[i - 1] === l) { comp[i - 1] = id; stack[top++] = i - 1; }
      if (x < w - 1 && comp[i + 1] < 0 && labels[i + 1] === l) { comp[i + 1] = id; stack[top++] = i + 1; }
      if (i >= w && comp[i - w] < 0 && labels[i - w] === l) { comp[i - w] = id; stack[top++] = i - w; }
      if (i < n - w && comp[i + w] < 0 && labels[i + w] === l) { comp[i + w] = id; stack[top++] = i + w; }
    }
    label.push(l); area.push(count);
  }
  return { comp, label, area };
}

/** Folds specks and thin blend-coloured fringes into the regions around them. */
function cleanup(data, labels, w, h, palette, minArea) {
  const labs = palette.map((c) => toLab(...c)), pm = palette.map(premul), n = w * h;
  for (let pass = 0; pass < 4; pass++) {
    const { comp, label, area } = components(labels, w, h);
    const k = label.length;
    const interior = new Int32Array(k), start = new Int32Array(k + 1);
    for (let i = 0; i < n; i++) {
      const c = comp[i], x = i % w;
      start[c + 1]++;
      if ((x === 0 || comp[i - 1] === c) && (x === w - 1 || comp[i + 1] === c) &&
          (i < w || comp[i - w] === c) && (i >= n - w || comp[i + w] === c)) interior[c]++;
    }
    for (let c = 0; c < k; c++) start[c + 1] += start[c];
    const fill = start.slice(), pix = new Int32Array(n);
    for (let i = 0; i < n; i++) pix[fill[comp[i]]++] = i;

    let changed = 0;
    const order = [];
    for (let c = 0; c < k; c++) if (area[c] < minArea || interior[c] < area[c] * 0.04) order.push(c);
    order.sort((a, b) => area[a] - area[b]);
    for (const c of order) {
      const me = label[c], border = new Map();
      let total = 0;
      for (let p = start[c]; p < start[c + 1]; p++) {
        const i = pix[p], x = i % w;
        const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w < n ? i + w : -1];
        for (const j of nb) if (j >= 0 && comp[j] !== c && labels[j] !== me) {
          border.set(labels[j], (border.get(labels[j]) || 0) + 1); total++;
        }
      }
      if (!total) continue;
      if (area[c] < minArea) {
        let best = -1, bs = -1;
        for (const [l, cnt] of border) { const s = cnt / (0.05 + labDist(labs[me], labs[l])); if (s > bs) { bs = s; best = l; } }
        for (let p = start[c]; p < start[c + 1]; p++) labels[pix[p]] = best;
        changed++;
      } else {
        const top = [...border].sort((a, b) => b[1] - a[1]).slice(0, 2);
        if (top.length < 2 || top[1][1] < total * 0.2) continue;
        const A = pm[top[0][0]], B = pm[top[1][0]];
        const [t, e] = project(pm[me], A, B);
        if (e > 40 || t < 0.08 || t > 0.92) continue;
        for (let p = start[c]; p < start[c + 1]; p++) {
          const o = pix[p] * 4;
          const [u] = project(premul([data[o], data[o + 1], data[o + 2], data[o + 3]]), A, B);
          labels[pix[p]] = u < 0.5 ? top[0][0] : top[1][0];
        }
        changed++;
      }
    }
    if (!changed) break;
  }
}

const DETAIL = { low: { q: 110, area: 30 }, medium: { q: 900, area: 7 }, high: { q: 5000, area: 3 } };

/** Evens out shadows on photographed or scanned paper by dividing by the paper's own brightness. */
export function flattenLight(src, w, h) {
  const B = Math.max(8, Math.round(Math.max(w, h) / 40)), W = Math.ceil(w / B), H = Math.ceil(h / B);
  const paper = new Float32Array(W * H * 3);
  for (let by = 0; by < H; by++) for (let bx = 0; bx < W; bx++) {
    const v = [];
    for (let y = by * B; y < Math.min(h, (by + 1) * B); y += 2) for (let x = bx * B; x < Math.min(w, (bx + 1) * B); x += 2) { const o = (y * w + x) * 4; v.push([src[o] + src[o + 1] + src[o + 2], o]); }
    v.sort((a, b) => a[0] - b[0]);
    const o = v[Math.floor(v.length * 0.8)][1];
    for (let k = 0; k < 3; k++) paper[(by * W + bx) * 3 + k] = src[o + k];
  }
  // Blocks full of ink borrow the paper around them.
  const lift = paper.slice();
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let k = 0; k < 3; k++) {
    let m = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = Math.min(W - 1, Math.max(0, x + dx)), Y = Math.min(H - 1, Math.max(0, y + dy)); m = Math.max(m, paper[(Y * W + X) * 3 + k]); }
    lift[(y * W + x) * 3 + k] = Math.max(paper[(y * W + x) * 3 + k], m * 0.93);
  }
  const out = new Uint8ClampedArray(src.length);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(H - 1, Math.max(0, (y + 0.5) / B - 0.5)), y0 = Math.floor(fy), y1 = Math.min(H - 1, y0 + 1), v = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(W - 1, Math.max(0, (x + 0.5) / B - 0.5)), x0 = Math.floor(fx), x1 = Math.min(W - 1, x0 + 1), u = fx - x0, o = (y * w + x) * 4;
      for (let k = 0; k < 3; k++) {
        const p = (lift[(y0 * W + x0) * 3 + k] * (1 - u) + lift[(y0 * W + x1) * 3 + k] * u) * (1 - v) + (lift[(y1 * W + x0) * 3 + k] * (1 - u) + lift[(y1 * W + x1) * 3 + k] * u) * v;
        out[o + k] = Math.min(255, (src[o + k] / Math.max(24, p)) * 262);
      }
      out[o + 3] = src[o + 3];
    }
  }
  return out;
}

/**
 * Splits an image into regions.
 * @param {{data:Uint8ClampedArray,width:number,height:number}} image
 * @param {object} opts
 *   type: auto | photo | blended | hard | ink   (hard = no in-between edge pixels, ink = only the dark lines, in black)
 *   inkLevel: 0-100, how light a line may be with type ink
 *   colors: 0 automatic, 2-256 fixed count, 'unlimited' for one colour per region
 *   palette: [[r,g,b,a?]] to use exactly these colours
 *   flatten: true evens out shadows on photographed paper
 *   gradients: false draws shading as steps of flat colour
 *   detail: low | medium | high; denoise: 0-3; minArea: smallest region in image pixels
 */
export function segment(image, opts = {}) {
  // What is judged about the picture as a whole can be handed over from an earlier trace (`like`),
  // so that a pencil stroke in one place does not change how the rest is drawn.
  const traits = {}, judge = (name, find) => (traits[name] = opts.like?.[name] ?? find());
  return { ...separate(image, opts, judge), traits, like: opts.like };
}

function separate(image, opts, judge) {
  let { data, width: w, height: h } = image;
  const n0 = w * h;
  if (opts.flatten) data = flattenLight(data, w, h);
  if (opts.type !== 'hard' && opts.type !== 'photo') {
    const soft = judge('soft', () => softness(data, w, h));
    // An enlarged picture holds no more than a smaller one, which is sharper and quicker to read.
    const by = Math.min(4, Math.round(soft / 0.5), Math.floor(Math.sqrt(n0 / 60_000)));
    if (soft > 0.85 && by > 1) return enlarged(separate(shrink(data, w, h, by), { ...opts, flatten: false, ...(opts.minArea != null && { minArea: opts.minArea / (by * by) }) }, (name, find) => judge(`small ${name}`, find)), by, w, h);
    if (soft > 0.85 && judge('grain', () => noise(data, w, h)) < 0.06) data = sharpen(data, w, h, Math.min(2.2, Math.sqrt(soft * soft - 0.16)));
  }
  let type = opts.type || 'auto', palette = opts.palette?.length ? opts.palette.map((c) => (c.length > 3 ? c : [...c, 255])) : null;
  const detail = DETAIL[opts.detail] || DETAIL.medium;
  let few = false;
  if (type === 'auto') {
    const mixed = judge('mixed', () => blendShare(data, w, h));
    // A handful of exact colours: the few blends on its edges were snapped to colours that mean nothing there.
    few = mixed >= 0.06 && mixed < 0.35 && !!exactPalette(data, n0, 12);
    if (few || (mixed < 0.06 && exactPalette(data, n0))) type = 'hard';
  }
  const only = type === 'ink', two = !palette && (!opts.colors || opts.colors === 2) && type !== 'photo';
  const pair = only ? null : palette?.length === 2 ? palette : two ? twoTone(data, w, h) || (opts.colors === 2 && detectPalette(data, w, h, flatMask(data, w, h), 2)) : null;
  if (only || pair?.length === 2) return lineArt(data, w, h, pair, type, opts, judge);
  let colors = opts.colors || 0, flat;
  const uneven = type === 'hard' ? 0 : judge('uneven', () => noise(data, w, h)), noisy = uneven > 0.03;

  if ((type === 'auto' || type === 'blended') && !palette && (!colors || colors === 'unlimited') && opts.gradients !== false && uneven < 0.1) {
    const s = surfaces(data, w, h);
    if (s && judge('shaded', () => s.shaded > n0 * 0.004 && s.share > 0.6)) return shadedArt(data, w, h, s, detail, opts);
  }
  if (type === 'hard') {
    palette ||= (!colors && exactPalette(data, n0)) || detectPalette(data, w, h, new Uint8Array(n0).fill(1), colors === 'unlimited' ? 0 : colors);
  } else {
    const passes = opts.denoise ?? 1;
    if (passes > 1 || noisy) for (let i = 0; i < passes; i++) data = denoise(data, w, h, 1 + i * 0.5);
    flat = flatMask(data, w, h);
    const open = !palette && !colors;
    const guess = open || type === 'auto' ? detectPalette(data, w, h, flat) : null;
    if (guess) {
      const miss = judge('miss', () => paletteMiss(data, n0, flat, guess));
      if (type === 'auto') type = miss > 0.45 || (judge('even', () => flat.reduce((a, b) => a + b, 0) / n0) < 0.72 && miss > 0.15) ? 'photo' : 'blended';
      if (open && (type === 'photo' || miss > 0.15)) colors = 'unlimited';
    }
    if (colors !== 'unlimited') palette ||= open ? guess : detectPalette(data, w, h, flat, colors);
  }
  const loose = !palette;
  const minArea = opts.minArea ?? (loose || type === 'photo' ? detail.area : opts.detail === 'low' ? 10 : opts.detail === 'high' ? (type === 'hard' ? 0.9 : noisy ? 2 : 0.4) : type === 'hard' ? 3 : noisy ? 5 : n0 > 200_000 ? 3 : 0.7);
  let labels, thin = {};
  if (loose) {
    const r = mergeRegions(data, w, h, detail.q);
    labels = r.labels;
    cleanup(data, labels, w, h, regionColors(data, labels, w, h, r.count), minArea);
    // Renumber what is left and measure its colours again.
    const id = new Map();
    for (let i = 0; i < labels.length; i++) { let l = id.get(labels[i]); if (l === undefined) id.set(labels[i], (l = id.size)); labels[i] = l; }
    palette = regionColors(data, labels, w, h, id.size);
  } else {
    flat = type === 'hard' ? new Uint8Array(n0).fill(1) : flatMask(data, w, h, 20);
    labels = assignLabels(data, w, h, flat, palette);
    if (type !== 'hard') {
      if (noisy && !opts.palette?.length) {
        const out = rims(labels, w, h, palette);
        if (out.some(Boolean)) { palette = palette.filter((_, k) => !out[k]); labels = assignLabels(data, w, h, flat, palette); }
      }
      let sure = widenFlat(data, w, h, flat, labels, palette, noisy);
      const fixed = !!opts.palette?.length || colors > 0;
      if (!fixed) {
        // Colours seen only in lines two or three pixels wide join the palette first.
        const more = findStrokes(data, w, h, sure, labels, palette, { noisy }).palette;
        if (more.length > palette.length) { palette = more; labels = assignLabels(data, w, h, flat, palette); sure = widenFlat(data, w, h, flat, labels, palette, noisy); }
      }
      flat = sure;
      thin = findStrokes(data, w, h, flat, labels, palette, { fixed: true, noisy });
      palette = thin.palette;
    }
  }
  if (few) cleanup(data, labels, w, h, palette, 3);
  if (type === 'hard') return finish({ a: labels, b: new Int32Array(n0).fill(-1), t: new Float32Array(n0) }, w, h, { soft: 0.8 }, minArea, { palette, type, few, unlimited: loose });
  const core = new Uint8Array(n0);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, l = labels[i];
    if (flat && !flat[i]) continue;
    core[i] = 1;
    for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) if (labels[yy * w + xx] !== l) core[i] = 0;
  }
  return finish(shares(data, w, h, labels, core, palette, { ...thin, noisy }), w, h, noisy ? { rounds: 6, calm: 1.3 } : {}, minArea, { palette, type, unlimited: loose, rough: noisy });
}

/** Artwork with gradients or soft shadows: even areas are known, the pixels between them are shared out. */
function shadedArt(data, w, h, { labels, palette, grads, family, level }, detail, opts) {
  const n = w * h, R = 3, at = (i) => premul([data[i * 4], data[i * 4 + 1], data[i * 4 + 2], data[i * 4 + 3]]), near = [], cols = [];
  let tint = tints(palette, grads, w);
  const known = labels.slice();
  // Colours around a pixel, nearest first.
  const around = (i) => {
    const x = i % w, y = (i / w) | 0;
    near.length = cols.length = 0;
    for (let r = 1; r <= R; r++) for (let yy = Math.max(0, y - r); yy <= Math.min(h - 1, y + r); yy++) for (let xx = Math.max(0, x - r); xx <= Math.min(w - 1, x + r); xx++) {
      if (Math.max(Math.abs(xx - x), Math.abs(yy - y)) !== r) continue;
      const l = known[yy * w + xx];
      if (l >= 0 && !near.includes(l)) { near.push(l); cols.push(tint(l, i)); }
    }
  };
  /** Best two-colour mix for a pixel: [label, error]. */
  const between = (i) => {
    around(i);
    if (!near.length) return [-1, Infinity];
    const p = at(i);
    let l = near[0], e = Infinity;
    for (let a = 0; a < near.length; a++) { const [, d] = project(p, cols[a], cols[a]); if (d < e) { e = d; l = near[a]; } }
    if (e > 5) for (let a = 0; a < near.length; a++) for (let b = a + 1; b < near.length; b++) { const [t, d] = project(p, cols[a], cols[b]); if (d + 2 < e) { e = d + 2; l = t < 0.5 ? near[a] : near[b]; } }
    return [l, e];
  };
  const sure = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (labels[i] >= 0) sure[i] = 1; else { const [l, e] = between(i); if (e < 16) labels[i] = l; }
  // Thin lines and small text.
  const base = labels.map((l, i) => (sure[i] ? l : 0)), wide = widenFlat(data, w, h, sure, base, palette, false, grads);
  for (let i = 0; i < n; i++) if (wide[i] && !sure[i]) labels[i] = known[i] = base[i];
  const thin = findStrokes(data, w, h, wide, base, palette, { tint, most: 24 });
  while (grads.length < thin.palette.length) grads.push(null);
  palette = thin.palette; tint = tints(palette, grads, w);
  for (let i = 0; i < n; i++) if (thin.stroke[i] >= 0) labels[i] = thin.ground[i];
  // What is left is texture: it gets regions of its own where there is room for them.
  if (labels.some((l) => l < 0)) {
    const r = mergeRegions(data, w, h, detail.q), part = components(labels.map((l, i) => (l < 0 ? r.labels[i] : -1)), w, h), room = new Int32Array(part.label.length);
    for (let i = 0; i < n; i++) { const c = part.comp[i], x = i % w; if (labels[i] < 0 && x > 0 && x < w - 1 && i >= w && i < n - w && part.comp[i - 1] === c && part.comp[i + 1] === c && part.comp[i - w] === c && part.comp[i + w] === c) room[c]++; }
    const own = new Map(), color = regionColors(data, part.comp, w, h, part.label.length), rest = [];
    for (let i = 0; i < n; i++) {
      if (labels[i] >= 0) continue;
      const c = part.comp[i];
      if (!room[c] && part.area[c] < 8) { rest.push(i); continue; }
      let l = own.get(c);
      if (l === undefined) { own.set(c, (l = palette.length)); palette.push(color[c]); grads.push(null); }
      labels[i] = known[i] = l; sure[i] = 0;
    }
    tint = tints(palette, grads, w);
    for (const i of rest) labels[i] = Math.max(0, between(i)[0]);
  }
  const core = new Uint8Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (known[i] < 0) continue;
    core[i] = 1;
    for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) if (labels[yy * w + xx] !== labels[i]) core[i] = 0;
  }
  while (family.length < palette.length) family.push(family.length);
  const mix = shares(data, w, h, labels, core, palette, { stroke: thin.stroke, ground: thin.ground, tint });
  return finish(mix, w, h, {}, opts.minArea ?? 2, { palette, grads, family, level, steps: family.some((f, l) => f !== l), type: 'blended', unlimited: palette.length > 40 });
}

/** Typical width of the softest clear edges, as the sigma of a blur in pixels. */
function softness(data, w, h) {
  const seen = [], R = 4;
  const run = (o, step) => {
    let lo = 1e9, hi = -1e9, top = 0, sum = 0, at = 0;
    for (let k = -R; k <= R; k++) { const q = o + k * step, v = data[q] + data[q + 1] + data[q + 2] + data[q + 3]; if (v < lo) lo = v; if (v > hi) hi = v; if (k > -R) { const u = q - step, d = Math.abs(v - data[u] - data[u + 1] - data[u + 2] - data[u + 3]); sum += d; if (d > top) { top = d; at = k; } } }
    // One clean step only, centred here.
    if (hi - lo > 120 && sum < (hi - lo) * 1.05 && (at === 0 || at === 1)) seen.push(top / (hi - lo));
  };
  for (let y = R; y < h - R; y += 2) for (let x = R; x < w - R; x++) {
    // Measure across an edge, never along it.
    const o = (y * w + x) * 4, gx = Math.abs(data[o + 1] + data[o] - data[o - 4] - data[o - 3]), gy = Math.abs(data[o + 1] + data[o] - data[o - w * 4] - data[o - w * 4 + 1]);
    if (gx > gy * 1.6) run(o, 4); else if (gy > gx * 1.6) run(o, w * 4);
  }
  if (seen.length < 40) return 0;
  seen.sort((a, b) => a - b);
  return 0.4 / seen[Math.floor(seen.length * 0.7)];
}

function shrink(src, w, h, by) {
  const W = Math.ceil(w / by), H = Math.ceil(h / by), data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let v = 0; v < by; v++) for (let u = 0; u < by; u++) { const o = (Math.min(h - 1, y * by + v) * w + Math.min(w - 1, x * by + u)) * 4, k = src[o + 3]; r += src[o] * k; g += src[o + 1] * k; b += src[o + 2] * k; a += k; }
    if (a) data.set([r / a, g / a, b / a, a / (by * by)], (y * W + x) * 4);
  }
  return { data, width: W, height: H };
}

/** Puts the result for a shrunken picture back at full size. */
function enlarged(seg, by, w, h) {
  const grads = seg.grads?.map((g) => g && { ...g, m: g.m.map((v) => v * by) });
  return { ...seg, scale: seg.scale / by, by, size: [w, h], ...(grads && { grads }) };
}

/** Undoes an even blur by looking for the picture that would blur into this one. */
function sharpen(src, w, h, sigma) {
  const n = w * h, r = Math.ceil(sigma * 2.5), g = [], out = new Uint8ClampedArray(src);
  let sum = 0;
  for (let i = -r; i <= r; i++) { g.push(Math.exp((-i * i) / (2 * sigma * sigma))); sum += g[g.length - 1]; }
  for (let i = 0; i < g.length; i++) g[i] /= sum;
  const mid = new Float32Array(n), soft = new Float32Array(n);
  const blur = (a) => {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let v = 0; for (let k = -r; k <= r; k++) v += g[k + r] * a[y * w + Math.min(w - 1, Math.max(0, x + k))]; mid[y * w + x] = v; }
    soft.fill(0);
    for (let y = 0; y < h; y++) for (let k = -r; k <= r; k++) { const f = Math.min(h - 1, Math.max(0, y + k)) * w, q = g[k + r]; for (let x = 0; x < w; x++) soft[y * w + x] += q * mid[f + x]; }
  };
  for (let k = 0; k < 4; k++) {
    const y = new Float32Array(n), u = new Float32Array(n);
    let flat = true;
    for (let i = 0; i < n; i++) { u[i] = y[i] = src[i * 4 + k]; if (y[i] !== y[0]) flat = false; }
    if (flat) continue;
    for (let q = 0; q < 14; q++) { blur(u); for (let i = 0; i < n; i++) u[i] = Math.min(255, Math.max(0, u[i] + (y[i] - soft[i]) * 0.9)); }
    for (let i = 0; i < n; i++) out[i * 4 + k] = u[i];
  }
  return out;
}

/** Are even areas slightly uneven? That tells JPG marks and grain from clean artwork. */
function noise(data, w, h) {
  let seen = 0, off = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1 + (y & 1); x < w - 1; x += 2) {
    const o = (y * w + x) * 4;
    let most = 0;
    for (let dy = -1; dy <= 1 && most < 14; dy++) for (let dx = -1; dx <= 1; dx++) { const q = o + (dy * w + dx) * 4; for (let k = 0; k < 4; k++) most = Math.max(most, Math.abs(data[o + k] - data[q + k])); }
    if (most >= 14) continue;
    seen++;
    // Steady shading is not noise: there, both sides of a pixel differ by the same amount.
    if (most > 2) for (let k = 0; k < 4; k++) if (Math.abs(data[o - 4 + k] + data[o + 4 + k] - 2 * data[o + k]) > 2 || Math.abs(data[o - w * 4 + k] + data[o + w * 4 + k] - 2 * data[o + k]) > 2) { off++; break; }
  }
  return seen ? off / seen : 0;
}

/** Splits soft shading into its steps along smooth lines, after its outer border is settled. */
function shadeSteps(labels, v1, l2, v2, w, h, s, family, level) {
  const last = new Map(), W = w * s;
  family.forEach((f, l) => { if (f !== l) last.set(f, l); });
  // Carry the shading a little past its edge.
  let z = level;
  for (let r = 0; r < 4; r++) {
    const next = z.slice();
    for (let i = 0; i < w * h; i++) if (z[i] < 0) { let t = 0, c = 0; for (const j of around(i, w, h)) if (z[j] >= 0) { t += z[j]; c++; } if (c) next[i] = t / c; }
    z = next;
  }
  for (let y = 0; y < h * s; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, f = labels[i], end = last.get(f);
    if (end === undefined) continue;
    const fx = (x + 0.5) / s - 0.5, fy = (y + 0.5) / s - 0.5, x0 = Math.floor(fx), y0 = Math.floor(fy);
    let t = 0, c = 0;
    for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) {
      const X = Math.min(w - 1, Math.max(0, x0 + a)), Y = Math.min(h - 1, Math.max(0, y0 + b)), v = z[Y * w + X], k = (a ? fx - x0 : 1 - fx + x0) * (b ? fy - y0 : 1 - fy + y0);
      if (v >= 0) { t += v * k; c += k; }
    }
    const v = c > 0 ? t / c : 0, k = Math.min(end - f, Math.floor(v)), q = v - k;
    labels[i] = f + k;
    if (l2[i] >= 0 && v2[i] > 0.05) continue;
    if (q > 0.5 && f + k < end) { l2[i] = f + k + 1; v1[i] = 1.5 - q; v2[i] = q - 0.5; } else if (k > 0) { l2[i] = f + k - 1; v1[i] = 0.5 + q; v2[i] = 0.5 - q; }
  }
}

/** Looks inside the pixels, then folds specks into what surrounds them. */
function finish(mix, w, h, how, minArea, rest) {
  const scale = fineness(w * h), { family, level, steps } = rest;
  if (steps) for (const k of ['a', 'b']) mix[k] = mix[k].map((l) => (l < 0 ? l : family[l]));
  const { labels, v1, l2, v2 } = refine(mix, w, h, scale, how);
  if (steps) shadeSteps(labels, v1, l2, v2, w, h, scale, family, level);
  w *= scale; h *= scale;
  for (let pass = 0; pass < 2; pass++) {
    const { comp, area } = components(labels, w, h), min = minArea * scale * scale, votes = new Map();
    if (!area.some((v) => v < min)) break;
    for (let i = 0; i < labels.length; i++) if (area[comp[i]] < min) for (const j of around(i, w, h)) if (comp[j] !== comp[i]) {
      let m = votes.get(comp[i]);
      if (!m) votes.set(comp[i], (m = new Map()));
      m.set(labels[j], (m.get(labels[j]) || 0) + 1);
    }
    const to = new Map([...votes].map(([c, m]) => [c, [...m].sort((p, q) => q[1] - p[1])[0][0]]));
    for (let i = 0; i < labels.length; i++) { const l = to.get(comp[i]); if (l !== undefined) { labels[i] = l; v1[i] = 1; l2[i] = -1; } }
  }
  return { ...components(labels, w, h), labels, v1, l2, v2, width: w, height: h, scale, ...rest };
}

/** Orders a pair of colours as [paper, ink]: the darker one is the ink. */
function darkOnLight(pair) {
  const tone = ([r, g, b, a]) => ((0.3 * r + 0.59 * g + 0.11 * b) * a) / 255 + 255 - a;
  return pair && (tone(pair[1]) < tone(pair[0]) ? pair : [pair[1], pair[0]]);
}

/** Darkens the grey pixels of thin lines. Beside a solid area they are left alone, as they already say where its edge is. */
function firmLines(t, w, h) {
  const solid = new Uint8Array(t.length);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    let full = true;
    for (let dy = -1; dy <= 1 && full; dy++) for (let dx = -1; dx <= 1; dx++) if (t[(y + dy) * w + x + dx] < 0.8) { full = false; break; }
    if (!full) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (x + dx >= 0 && x + dx < w && y + dy >= 0 && y + dy < h) solid[(y + dy) * w + x + dx] = 1;
  }
  return t.map((v, i) => (solid[i] ? v : v ** 0.7));
}

function lineArt(data, w, h, pair, type, opts, judge) {
  // A drawing in one dark colour is read as it is; in a coloured picture the lines have to be found first.
  const plain = pair ? null : darkOnLight(twoTone(data, w, h)), both = pair || plain;
  // Faint grain means nothing between two strong colours, and cleaning it would wear away thin lines.
  const hard = type === 'hard' || (type === 'ink' && !!both && judge('mixed', () => blendShare(data, w, h)) < 0.06), clean = opts.denoise ?? 1, noisy = !hard && judge(both ? 'inkNoisy' : 'noisy', () => noise(data, w, h) > 0.03 && (!both || grain(inkShare(data, w, h, { pair: both }), w, h) > 0.03));
  if (noisy || clean > 1) for (let i = 0; i < clean; i++) data = denoise(data, w, h, 1 + i * 0.5);
  const n = w * h, palette = pair || [[0, 0, 0, 0], [0, 0, 0, 255]];
  let t = inkShare(data, w, h, { pair: both, level: pair ? 50 : opts.inkLevel });
  const steps = !hard && !noisy && judge('stepped', () => stepped(t, w, h));
  // Sharpening leaves the grey rim of thin lines too light, which would thin or break them.
  if (steps) t = firmLines(t, w, h);
  if (!noisy) t = joinThin(t, w, h, steps);
  if (hard) t = guardThin(t, w, h);
  // Dots are part of a drawing, so only marks too small to be drawn on purpose go.
  const speck = opts.detail === 'high' ? 0.4 : opts.detail === 'low' ? 8 : !both ? 3 : hard ? 2 : noisy ? 1.5 : 0.7;
  const how = hard ? { soft: 0.95 } : clean > 2 ? { soft: 0.7 } : noisy || clean > 1 ? { rounds: 4, calm: 1.6 } : steps ? { calm: 1.6 } : {};
  return finish({ a: new Int32Array(n), b: new Int32Array(n).fill(1), t }, w, h, how, opts.minArea ?? speck, { palette, type: type === 'auto' ? 'blended' : type, hard, jagged: steps, unlimited: false, rough: noisy || clean > 1 });
}

/**
 * Applies retouching to a finished segmentation. Coordinates are image pixels.
 * paint: brush stroke in a colour; fill: whole region to a colour;
 * dissolve: split a region between the regions around it.
 */
export function retouch(seg, ops) {
  if (!ops?.length) return seg;
  const { width: w, height: h, scale: k } = seg, labels = seg.labels.slice(), v1 = seg.v1.slice(), l2 = seg.l2.slice(), palette = seg.palette.slice();
  const labelOf = (hex) => {
    const c = hex ? [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) : [0, 0, 0];
    c.push(hex ? 255 : 0);
    const i = palette.findIndex((p, q) => !seg.grads?.[q] && p.every((v, j) => v === c[j]));
    return i >= 0 ? i : palette.push(c) - 1;
  };
  const put = (i, l) => { labels[i] = l; v1[i] = 1; l2[i] = -1; };
  const flood = (x, y) => {
    const s = Math.floor(y * k) * w + Math.floor(x * k), l = labels[s], seen = new Set([s]), out = [s];
    for (let q = 0; q < out.length; q++) for (const j of around(out[q], w, h)) if (labels[j] === l && !seen.has(j)) { seen.add(j); out.push(j); }
    return out;
  };
  for (const op of ops) {
    if (op.k === 'paint') {
      const l = labelOf(op.hex), r = Math.max(0.5, (op.size * k) / 2);
      const dab = (cx, cy) => {
        for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(h - 1, cy + r); y++) for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(w - 1, cx + r); x++) if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= r) put(y * w + x, l);
      };
      op.pts.forEach(([x, y], i) => {
        const [a, b] = op.pts[Math.max(0, i - 1)], d = Math.hypot(x - a, y - b) * k, m = Math.max(1, Math.ceil(d / Math.max(0.5, r / 2)));
        for (let j = 1; j <= m; j++) dab((a + ((x - a) * j) / m) * k, (b + ((y - b) * j) / m) * k);
      });
      continue;
    }
    if (op.x < 0 || op.y < 0 || op.x * k >= w || op.y * k >= h) continue;
    const area = flood(op.x, op.y);
    if (op.k === 'fill') { const l = labelOf(op.hex); for (const i of area) put(i, l); continue; }
    // Dissolve: neighbours grow inward at the same speed until they meet.
    const own = new Set(area);
    let front = [];
    for (const i of area) { const j = around(i, w, h).find((q) => !own.has(q)); if (j !== undefined) front.push([i, labels[j]]); }
    if (!front.length) continue;
    while (front.length) {
      const next = [];
      for (const [i, l] of front) { if (!own.has(i)) continue; own.delete(i); put(i, l); for (const j of around(i, w, h)) if (own.has(j)) next.push([j, l]); }
      front = next;
    }
  }
  return { ...seg, ...components(labels, w, h), labels, v1, l2, palette };
}

const around = (i, w, h) => { const x = i % w, o = []; if (x) o.push(i - 1); if (x < w - 1) o.push(i + 1); if (i >= w) o.push(i - w); if (i < w * (h - 1)) o.push(i + w); return o; };

/** Places where same-coloured regions almost touch: often a thin line that broke. In image pixels. */
export function weakSpots({ comp, label, width: w, height: h, scale: k }) {
  const cells = new Map(), out = [], far = Math.max(2, Math.round(2.5 * k));
  const check = (i, j, x, y) => {
    if (comp[i] === comp[j] || label[comp[i]] !== label[comp[j]]) return;
    const key = `${Math.floor(x / (8 * k))},${Math.floor(y / (8 * k))}`;
    if (!cells.has(key)) { cells.set(key, 1); out.push([(x + 0.5) / k, (y + 0.5) / k]); }
  };
  for (let y = 0; y < h - far; y++) for (let x = 0; x < w - far; x++) {
    const i = y * w + x;
    check(i, i + w + 1, x + 0.5, y + 0.5); check(i + 1, i + w, x + 0.5, y + 0.5);
    for (let d = 2; d <= far; d++) { check(i, i + d, x + d / 2, y); check(i, i + d * w, x, y + d / 2); }
  }
  return out.slice(0, 400);
}

export { premul, project };

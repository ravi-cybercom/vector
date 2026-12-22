// Turns pixels into connected, single-colour regions.
import { blendShare, detectPalette, exactPalette, flatMask, labDist, paletteMiss, toLab } from './color.js';
import { inkField, twoTone } from './ink.js';
import { mergeRegions, regionColors } from './regions.js';

/** Averages each pixel with similar neighbours: removes JPEG noise and keeps edges. */
export function denoise(src, w, h, limit) {
  const out = new Uint8ClampedArray(src.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const r = src[o], g = src[o + 1], b = src[o + 2], a = src[o + 3];
      let sr = 0, sg = 0, sb = 0, sa = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const q = (yy * w + xx) * 4;
          if (Math.abs(src[q] - r) <= limit && Math.abs(src[q + 1] - g) <= limit &&
              Math.abs(src[q + 2] - b) <= limit && Math.abs(src[q + 3] - a) <= limit) {
            sr += src[q]; sg += src[q + 1]; sb += src[q + 2]; sa += src[q + 3]; n++;
          }
        }
      }
      out[o] = sr / n; out[o + 1] = sg / n; out[o + 2] = sb / n; out[o + 3] = sa / n;
    }
  }
  return out;
}

/** 2x bilinear enlargement in premultiplied colour, so thin lines stay connected. */
export function upscale2(src, w, h) {
  const W = w * 2, H = h * 2, out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    const sy = (y + 0.5) / 2 - 0.5, y0 = Math.max(0, Math.floor(sy)), y1 = Math.min(h - 1, Math.floor(sy) + 1);
    const fy = sy < 0 ? 0 : sy - Math.floor(sy);
    for (let x = 0; x < W; x++) {
      const sx = (x + 0.5) / 2 - 0.5, x0 = Math.max(0, Math.floor(sx)), x1 = Math.min(w - 1, Math.floor(sx) + 1);
      const fx = sx < 0 ? 0 : sx - Math.floor(sx);
      const p = [(y0 * w + x0) * 4, (y0 * w + x1) * 4, (y1 * w + x0) * 4, (y1 * w + x1) * 4];
      const k = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];
      let r = 0, g = 0, b = 0, a = 0;
      for (let i = 0; i < 4; i++) {
        const al = src[p[i] + 3] * k[i];
        r += src[p[i]] * al; g += src[p[i] + 1] * al; b += src[p[i] + 2] * al; a += al;
      }
      const o = (y * W + x) * 4;
      if (a > 0) { out[o] = r / a; out[o + 1] = g / a; out[o + 2] = b / a; out[o + 3] = a; }
    }
  }
  return out;
}

/** 2x enlargement for hard-edged art: keeps exact colours and joins diagonal steps. */
export function upscaleHard(src, w, h) {
  const px = new Uint32Array(src.buffer.slice(src.byteOffset, src.byteOffset + w * h * 4)), out = new Uint32Array(w * h * 4), W = w * 2;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, p = px[i], u = y ? px[i - w] : p, d = y < h - 1 ? px[i + w] : p, l = x ? px[i - 1] : p, r = x < w - 1 ? px[i + 1] : p, o = y * 2 * W + x * 2;
    const go = u !== d && l !== r;
    out[o] = go && l === u ? l : p; out[o + 1] = go && u === r ? r : p;
    out[o + W] = go && l === d ? l : p; out[o + W + 1] = go && d === r ? r : p;
  }
  return new Uint8ClampedArray(out.buffer);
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
 *   detail: low | medium | high; denoise: 0-3; minArea: smallest region in image pixels
 */
export function segment(image, opts = {}) {
  let { data, width: w, height: h } = image;
  const n0 = w * h;
  if (opts.flatten) data = flattenLight(data, w, h);
  let type = opts.type || 'auto', palette = opts.palette?.length ? opts.palette.map((c) => (c.length > 3 ? c : [...c, 255])) : null;
  const detail = DETAIL[opts.detail] || DETAIL.medium;
  if (type === 'auto' && blendShare(data, w, h) < 0.06 && exactPalette(data, n0)) type = 'hard';
  const only = type === 'ink', two = !palette && (!opts.colors || opts.colors === 2) && type !== 'photo';
  const pair = only ? null : palette?.length === 2 ? palette : two ? twoTone(data, w, h) || (opts.colors === 2 && detectPalette(data, w, h, flatMask(data, w, h), 2)) : null;
  if (only || pair?.length === 2) return lineArt(data, w, h, pair, type, opts);
  let colors = opts.colors || 0, flat;

  if (type === 'hard') {
    palette ||= (!colors && exactPalette(data, n0)) || detectPalette(data, w, h, new Uint8Array(n0).fill(1), colors === 'unlimited' ? 0 : colors);
  } else {
    const passes = opts.denoise ?? 1;
    for (let i = 0; i < passes; i++) data = denoise(data, w, h, 14 + i * 8);
    flat = flatMask(data, w, h);
    const open = !palette && !colors;
    const guess = open || type === 'auto' ? detectPalette(data, w, h, flat) : null;
    if (guess) {
      const miss = paletteMiss(data, n0, flat, guess);
      if (type === 'auto') type = miss > 0.45 || (flat.reduce((a, b) => a + b, 0) < n0 * 0.72 && miss > 0.15) ? 'photo' : 'blended';
      if (open && (type === 'photo' || miss > 0.15)) colors = 'unlimited';
    }
    if (colors !== 'unlimited') palette ||= open ? guess : detectPalette(data, w, h, flat, colors);
  }
  const loose = !palette;
  const scale = n0 <= (type === 'photo' ? 0 : loose ? 500_000 : 1_000_000) ? 2 : 1;
  if (scale === 2) { data = type === 'hard' ? upscaleHard(data, w, h) : upscale2(data, w, h); w *= 2; h *= 2; }

  const minArea = (opts.minArea ?? (loose || type === 'photo' ? detail.area : 4)) * scale * scale;
  let labels;
  if (loose) {
    const r = mergeRegions(data, w, h, detail.q);
    labels = r.labels;
    cleanup(data, labels, w, h, regionColors(data, labels, w, h, r.count), minArea);
    // Renumber what is left and measure its colours again.
    const id = new Map();
    for (let i = 0; i < labels.length; i++) { let l = id.get(labels[i]); if (l === undefined) id.set(labels[i], (l = id.size)); labels[i] = l; }
    palette = regionColors(data, labels, w, h, id.size);
  } else {
    labels = assignLabels(data, w, h, type === 'hard' ? new Uint8Array(w * h).fill(1) : flatMask(data, w, h, scale === 2 ? 12 : 20), palette);
    cleanup(data, labels, w, h, palette, minArea);
  }
  return { ...components(labels, w, h), labels, data, width: w, height: h, scale, palette, type, unlimited: loose };
}

function lineArt(data, w, h, pair, type, opts) {
  const hard = type === 'hard', clean = opts.denoise ?? 1, scale = w * h <= 1_000_000 ? 2 : 1;
  if (!hard) for (let i = 0; i < clean; i++) data = denoise(data, w, h, 14 + i * 8);
  const field = inkField(data, w, h, { pair, hard, clean, scale, level: opts.inkLevel }), palette = pair || [[0, 0, 0, 0], [0, 0, 0, 255]];
  w *= scale; h *= scale;
  const labels = new Int32Array(w * h);
  for (let i = 0; i < labels.length; i++) labels[i] = field[i] > 0.5 ? 1 : 0;
  // Specks and pinholes take the colour around them.
  const min = (opts.minArea ?? (pair ? 5 : 12)) * scale * scale, { comp, area } = components(labels, w, h);
  for (let i = 0; i < labels.length; i++) if (area[comp[i]] < min) { labels[i] ^= 1; field[i] = labels[i]; }
  const [A, B] = palette.map(premul), out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < labels.length; i++) {
    const t = Math.min(1, Math.max(0, field[i])), a = A[3] + (B[3] - A[3]) * t;
    for (let k = 0; k < 3; k++) out[i * 4 + k] = a ? ((A[k] + (B[k] - A[k]) * t) * 255) / a : 0;
    out[i * 4 + 3] = a;
  }
  return { ...components(labels, w, h), labels, data: out, width: w, height: h, scale, palette, type: type === 'auto' ? 'blended' : type, unlimited: false, field };
}

/**
 * Applies retouching to a finished segmentation. Coordinates are image pixels.
 * paint: brush stroke in a colour; fill: whole region to a colour;
 * dissolve: split a region between the regions around it.
 */
export function retouch(seg, ops) {
  if (!ops?.length) return seg;
  const { width: w, height: h, scale: k } = seg, labels = seg.labels.slice(), data = seg.data.slice(), palette = seg.palette.slice(), field = seg.field?.slice();
  const labelOf = (hex) => {
    const c = hex ? [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) : [0, 0, 0];
    c.push(hex ? 255 : 0);
    const i = palette.findIndex((p) => p.every((v, j) => v === c[j]));
    return i >= 0 ? i : palette.push(c) - 1;
  };
  const put = (i, l) => { labels[i] = l; data.set(palette[l], i * 4); if (field) field[i] = l === 1 ? 1 : 0; };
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
  return { ...seg, ...components(labels, w, h), labels, data, palette, field };
}

const around = (i, w, h) => { const x = i % w, o = []; if (x) o.push(i - 1); if (x < w - 1) o.push(i + 1); if (i >= w) o.push(i - w); if (i < w * (h - 1)) o.push(i + w); return o; };

/** Places where same-coloured regions almost touch: often a thin line that broke. In image pixels. */
export function weakSpots({ comp, label, width: w, height: h, scale: k, field }) {
  const cells = new Map(), out = [];
  const check = (i, j, x, y) => {
    if (comp[i] === comp[j] || label[comp[i]] !== label[comp[j]]) return;
    const key = `${Math.floor(x / (8 * k))},${Math.floor(y / (8 * k))}`;
    if (!cells.has(key)) { cells.set(key, 1); out.push([(x + 0.5) / k, (y + 0.5) / k]); }
  };
  for (let y = 0; y < h - 5; y++) for (let x = 0; x < w - 5; x++) {
    const i = y * w + x;
    check(i, i + w + 1, x + 0.5, y + 0.5); check(i + 1, i + w, x + 0.5, y + 0.5);
    for (let d = 2; d <= (k === 2 ? (field ? 5 : 3) : 2); d++) { check(i, i + d, x + d / 2, y); check(i, i + d * w, x, y + d / 2); }
  }
  return out.slice(0, 400);
}

export { premul, project };

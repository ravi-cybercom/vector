// Turns pixels into connected, single-colour regions.
import { detectPalette, flatMask, labDist, toLab } from './color.js';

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
  const n = w * h, labels = new Uint8Array(n);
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
  const pm = palette.map(premul), src = labels.slice(), R = 3;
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
      if (cand.length < 2 || cand.includes(src[i])) continue;
      const o = i * 4, p = premul([data[o], data[o + 1], data[o + 2], data[o + 3]]);
      let best = -1, be = 34;
      for (let a = 0; a < cand.length; a++) for (let b = a + 1; b < cand.length; b++) {
        const [t, e] = project(p, pm[cand[a]], pm[cand[b]]);
        if (e < be) { be = e; best = t < 0.5 ? cand[a] : cand[b]; }
      }
      if (best >= 0) labels[i] = best;
    }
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

/**
 * @param {{data:Uint8ClampedArray,width:number,height:number}} image
 * @param {{colors?:number,palette?:number[][],denoise?:number,minArea?:number}} opts
 */
export function segment(image, opts = {}) {
  let { data, width: w, height: h } = image;
  const passes = opts.denoise ?? 1;
  for (let i = 0; i < passes; i++) data = denoise(data, w, h, 14 + i * 8);
  const palette = opts.palette?.length
    ? opts.palette.map((c) => (c.length > 3 ? c : [...c, 255]))
    : detectPalette(data, w, h, flatMask(data, w, h), opts.colors || 0);
  const scale = w * h <= 1_000_000 ? 2 : 1;
  if (scale === 2) { data = upscale2(data, w, h); w *= 2; h *= 2; }
  const labels = assignLabels(data, w, h, flatMask(data, w, h, scale === 2 ? 12 : 20), palette);
  cleanup(data, labels, w, h, palette, (opts.minArea ?? 4) * scale * scale);
  return { ...components(labels, w, h), data, width: w, height: h, scale, palette };
}

export { premul, project };

// Colour helpers and automatic palette detection.

const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  LIN[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** RGBA (0-255) to alpha-weighted OKLab + alpha, a space where distance roughly matches what the eye sees. */
export function toLab(r, g, b, a = 255) {
  const lr = LIN[r], lg = LIN[g], lb = LIN[b];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const k = a / 255;
  return [
    (0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s) * k,
    (1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s) * k,
    (0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s) * k,
    k,
  ];
}

export function labDist(p, q) {
  const a = p[0] - q[0], b = p[1] - q[1], c = p[2] - q[2], d = p[3] - q[3];
  return Math.sqrt(a * a + 1.6 * (b * b + c * c) + 0.8 * d * d);
}

export const toHex = (c) => '#' + [c[0], c[1], c[2]].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

export function parseHex(h) {
  const s = h.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16));
}

/** Marks pixels that sit inside an evenly coloured area. Anti-aliased edge pixels are not flat. */
export function flatMask(data, w, h, limit = 22) {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x, o = i * 4;
      let same = 0, seen = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if ((!dx && !dy) || xx < 0 || xx >= w) continue;
          seen++;
          const q = (yy * w + xx) * 4;
          if (data[o + 3] < 8 && data[q + 3] < 8) { same++; continue; }
          if (Math.abs(data[o] - data[q]) < limit && Math.abs(data[o + 1] - data[q + 1]) < limit &&
              Math.abs(data[o + 2] - data[q + 2]) < limit && Math.abs(data[o + 3] - data[q + 3]) < limit) same++;
        }
      }
      if (same >= seen * 0.6) out[i] = 1;
    }
  }
  return out;
}

/**
 * Finds the image's real colours. Edge pixels barely count, so blends between
 * two colours do not become colours of their own.
 * @param {number} count 0 picks the number of colours automatically.
 * @returns {number[][]} palette of [r, g, b, a], most used first.
 */
export function detectPalette(data, w, h, flat, count = 0, maxAuto = 40) {
  const bins = new Map();
  const n = w * h;
  let total = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    let r = data[o], g = data[o + 1], b = data[o + 2], a = data[o + 3];
    if (a < 12) r = g = b = a = 0;
    else if (a > 243) a = 255;
    const key = ((a >> 5) << 15) | ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const wt = flat[i] ? 1 : 0.03;
    let e = bins.get(key);
    if (!e) bins.set(key, (e = [0, 0, 0, 0, 0, 0, 0]));
    e[0] += wt; e[1] += r * wt; e[2] += g * wt; e[3] += b * wt; e[4] += a * wt; e[5] += flat[i]; e[6]++;
    total += wt;
  }
  const mean = (e) => [e[1] / e[0], e[2] / e[0], e[3] / e[0], e[4] / e[0]].map(Math.round);
  let list = [...bins.values()].sort((p, q) => q[0] - p[0]).map((e) => {
    const c = mean(e);
    return { w: e[0], c, lab: toLab(...c), peakW: e[0], flat: e[5], raw: e[6] };
  });

  // Leader clustering: strong colours absorb close, weaker ones.
  const seeds = [];
  const absorb = (t, s) => {
    const k = s.w / (t.w + s.w);
    for (let j = 0; j < 4; j++) t.lab[j] += (s.lab[j] - t.lab[j]) * k;
    t.sum = (t.sum || t.c.map((v) => v * t.w)).map((v, j) => v + s.c[j] * s.w);
    t.w += s.w; t.flat += s.flat; t.raw += s.raw;
  };
  for (const e of list) {
    let best = null, bd = 0.035;
    for (const s of seeds) {
      const d = labDist(e.lab, s.lab);
      if (d < bd) { bd = d; best = s; }
    }
    if (best) absorb(best, e);
    else if (seeds.length < 400) seeds.push(e);
    else {
      bd = Infinity;
      for (const s of seeds) { const d = labDist(e.lab, s.lab); if (d < bd) { bd = d; best = s; } }
      absorb(best, e);
    }
  }

  // Drop colours seen almost only on edges when they are a mix of two others.
  // In thin strokes nothing is flat, so the far end of the mix only has to be common enough.
  const pre = (c) => [(c[0] * c[3]) / 255, (c[1] * c[3]) / 255, (c[2] * c[3]) / 255, c[3]];
  for (const s of seeds) { s.p = pre(s.c); s.solid = s.flat > Math.max(3, n * 0.00015) && s.flat > s.raw * 0.35; }
  const solid = seeds.filter((s) => s.solid);
  // Error of s against the straight mix of a and b, or Infinity when it is not between them.
  const mixError = (s, a, b, end) => {
    let dot = 0, len = 0, err = 0;
    for (let k = 0; k < 4; k++) { const d = b.p[k] - a.p[k]; dot += (s.p[k] - a.p[k]) * d; len += d * d; }
    const t = dot / (len || 1);
    if (t < -0.05 || t > end) return Infinity;
    for (let k = 0; k < 4; k++) err += (s.p[k] - a.p[k] - (b.p[k] - a.p[k]) * t) ** 2;
    return Math.sqrt(err);
  };
  const strong = solid.length ? solid.slice() : seeds.slice(0, 1);
  // Colours that only occur in thin strokes: group what the solid colours can't explain,
  // and start from the group furthest from its background, which is the least diluted.
  const between = (s, limit) => strong.some((a, i) => labDist(a.lab, s.lab) < 0.05 || strong.some((b, j) => j > i && Math.min(mixError(s, a, b, 1.05), mixError(s, b, a, 1.05)) < limit));
  const groups = [];
  for (const s of seeds.filter((q) => !q.solid && !strong.includes(q) && !between(q, 24)).sort((p, q) => q.raw - p.raw)) {
    const near = groups.find((g) => labDist(g.lab, s.lab) < 0.11);
    if (near) absorb(near, s); else groups.push(s);
  }
  const far = (g) => labDist(g.lab, strong[0].lab);
  const enough = Math.max(6, Math.min(n * 0.0012, 60 + n * 0.0002));
  for (const g of groups.filter((q) => q.raw > enough).sort((p, q) => far(q) - far(p))) {
    if (g.sum) g.c = g.sum.map((v) => Math.round(v / g.w));
    g.sum = undefined; g.p = pre(g.c); g.lab = toLab(...g.c);
    if (!between(g, 40)) strong.push(g);
  }

  // Merge the cheapest pair until the target is reached.
  const cost = (p, q) => {
    const d = labDist(p.lab, q.lab);
    const share = Math.min(p.w, q.w) / total;
    return count ? d * d * ((p.w * q.w) / (p.w + q.w)) ** 0.6 : d * Math.min(1, 0.12 + (share / 0.0012) ** 0.5);
  };
  list = strong;
  for (const s of list) s.w = Math.max(s.w, s.raw * 0.25);
  const target = count || 1;
  const costs = list.map((p, i) => list.map((q, j) => (j > i ? cost(p, q) : Infinity)));
  const alive = list.map(() => true);
  let left = list.length;
  while (left > target) {
    let bi = -1, bj = -1, bc = Infinity;
    for (let i = 0; i < list.length; i++) {
      if (!alive[i]) continue;
      const row = costs[i];
      for (let j = i + 1; j < list.length; j++) if (alive[j] && row[j] < bc) { bc = row[j]; bi = i; bj = j; }
    }
    if (bi < 0 || (!count && bc > 0.062 && left <= maxAuto)) break;
    const [t, s] = list[bi].w >= list[bj].w ? [bi, bj] : [bj, bi];
    absorb(list[t], list[s]);
    if (list[s].peakW > list[t].peakW) { list[t].peakW = list[s].peakW; list[t].c = list[s].c; }
    alive[s] = false;
    left--;
    for (let j = 0; j < list.length; j++) {
      if (!alive[j] || j === t) continue;
      costs[Math.min(t, j)][Math.max(t, j)] = cost(list[t], list[j]);
    }
  }
  return list.filter((_, i) => alive[i]).sort((p, q) => q.w - p.w).map((e) => {
    // A dominant exact colour (a logo) wins over the average of its neighbourhood.
    if (!e.sum || e.peakW > e.w * 0.45) return e.c;
    return e.sum.map((v) => Math.round(v / e.w));
  });
}

/** Share of evenly coloured pixels that the palette describes badly: high for photos and gradients. */
export function paletteMiss(data, n, flat, palette, limit = 0.022) {
  const labs = palette.map((c) => toLab(...c)), step = Math.max(1, Math.floor(n / 60000));
  let miss = 0, seen = 0;
  for (let i = 0; i < n; i += step) {
    if (!flat[i]) continue;
    const o = i * 4, p = toLab(data[o], data[o + 1], data[o + 2], data[o + 3]);
    let d = Infinity;
    for (const l of labs) d = Math.min(d, labDist(p, l));
    seen++; if (d > limit) miss++;
  }
  return seen ? miss / seen : 0;
}

/** Share of colour edges that pass through an in-between pixel: near zero for hard-edged art. */
export function blendShare(data, w, h) {
  let edges = 0, blends = 0;
  const scan = (i, step) => {
    const a = (i - step) * 4, p = i * 4, b = (i + step) * 4;
    let len = 0, dot = 0;
    for (let k = 0; k < 4; k++) { const d = data[b + k] - data[a + k]; len += d * d; dot += (data[p + k] - data[a + k]) * d; }
    if (len < 60 * 60) return;
    edges++;
    const t = dot / len;
    if (t > 0.1 && t < 0.9) blends++;
  };
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; scan(i, 1); scan(i, w); }
  return edges ? blends / edges : 1;
}

/** Every exact colour of hard-edged art, or null if there are too many to be a palette. */
export function exactPalette(data, n, max = 64) {
  const m = new Map();
  for (let i = 0; i < n; i++) {
    const o = i * 4, k = data[o + 3] < 12 ? 0 : ((data[o] << 24) | (data[o + 1] << 16) | (data[o + 2] << 8) | data[o + 3]) >>> 0;
    m.set(k, (m.get(k) || 0) + 1);
    if (m.size > max) return null;
  }
  return [...m].sort((a, b) => b[1] - a[1]).map(([k]) => [k >>> 24, (k >>> 16) & 255, (k >>> 8) & 255, k & 255]);
}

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
    if (!e) bins.set(key, (e = [0, 0, 0, 0, 0, 0]));
    e[0] += wt; e[1] += r * wt; e[2] += g * wt; e[3] += b * wt; e[4] += a * wt; e[5] += flat[i];
    total += wt;
  }
  const mean = (e) => [e[1] / e[0], e[2] / e[0], e[3] / e[0], e[4] / e[0]].map(Math.round);
  let list = [...bins.values()].sort((p, q) => q[0] - p[0]).map((e) => {
    const c = mean(e);
    return { w: e[0], c, lab: toLab(...c), peakW: e[0], flat: e[5] };
  });

  // Leader clustering: strong colours absorb close, weaker ones.
  const seeds = [];
  const absorb = (t, s) => {
    const k = s.w / (t.w + s.w);
    for (let j = 0; j < 4; j++) t.lab[j] += (s.lab[j] - t.lab[j]) * k;
    t.sum = (t.sum || t.c.map((v) => v * t.w)).map((v, j) => v + s.c[j] * s.w);
    t.w += s.w; t.flat += s.flat;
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

  // Drop colours seen almost only on edges when they are a mix of two stronger ones.
  const solid = seeds.filter((s) => s.flat > Math.max(3, n * 0.00015) || s.w > total * 0.004);
  const pre = (c) => [c[0] * c[3] / 255, c[1] * c[3] / 255, c[2] * c[3] / 255, c[3]];
  for (const s of seeds) s.p = pre(s.c);
  const mix = (s) => solid.some((a, i) => solid.some((b, j) => {
    if (j <= i || a === s || b === s) return false;
    let dot = 0, len = 0, err = 0;
    for (let k = 0; k < 4; k++) { const d = b.p[k] - a.p[k]; dot += (s.p[k] - a.p[k]) * d; len += d * d; }
    const t = dot / (len || 1);
    if (t < 0.04 || t > 0.96) return false;
    for (let k = 0; k < 4; k++) err += (s.p[k] - a.p[k] - (b.p[k] - a.p[k]) * t) ** 2;
    return err < 30 * 30;
  }));
  const strong = seeds.filter((s) => solid.includes(s) || !mix(s));

  // Merge the cheapest pair until the target is reached.
  const cost = (p, q) => {
    const d = labDist(p.lab, q.lab);
    const share = Math.min(p.w, q.w) / total;
    return count ? d * d * ((p.w * q.w) / (p.w + q.w)) ** 0.6 : d * Math.min(1, 0.12 + (share / 0.0012) ** 0.5);
  };
  list = strong;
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

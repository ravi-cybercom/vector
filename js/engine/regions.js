// Colour regions for photos and gradients, by statistical region merging
// (Nock & Nielsen, 2004): neighbours join when their averages are too close to
// tell apart, so every region keeps its own colour.
export function mergeRegions(data, w, h, q) {
  const n = w * h, parent = new Int32Array(n), size = new Int32Array(n).fill(1), sum = new Float64Array(n * 4);
  for (let i = 0; i < n; i++) {
    parent[i] = i;
    const a = data[i * 4 + 3] / 255;
    for (let k = 0; k < 3; k++) sum[i * 4 + k] = data[i * 4 + k] * a;
    sum[i * 4 + 3] = data[i * 4 + 3];
  }
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };

  // Bucket-sort neighbour pairs by colour difference. Pair 2i goes right, 2i+1 goes down.
  const diff = (i, j) => { let d = 0; for (let k = 0; k < 4; k++) d = Math.max(d, Math.abs(sum[i * 4 + k] - sum[j * 4 + k])); return d | 0; };
  const cost = new Uint8Array(n * 2), count = new Int32Array(257);
  const valid = (e) => { const i = e >> 1; return e & 1 ? i < n - w : i % w < w - 1; };
  for (let e = 0; e < n * 2; e++) if (valid(e)) { cost[e] = diff(e >> 1, (e >> 1) + (e & 1 ? w : 1)); count[cost[e] + 1]++; }
  for (let i = 0; i < 256; i++) count[i + 1] += count[i];
  const order = new Int32Array(count[256]);
  for (let e = 0; e < n * 2; e++) if (valid(e)) order[count[cost[e]]++] = e;

  const G = 256, base = 2 * Math.log(6 * n);
  const bound = (s) => ((G * G) / (2 * q * s)) * (Math.min(G, s) * Math.log(1 + s) + base);
  for (const e of order) {
    const a = find(e >> 1), b = find((e >> 1) + (e & 1 ? w : 1));
    if (a === b) continue;
    const sa = size[a], sb = size[b], lim = bound(sa) + bound(sb);
    let ok = true;
    for (let k = 0; k < 4 && ok; k++) { const d = sum[a * 4 + k] / sa - sum[b * 4 + k] / sb; ok = d * d < lim; }
    if (!ok) continue;
    const [p, c] = sa >= sb ? [a, b] : [b, a];
    parent[c] = p; size[p] += size[c];
    for (let k = 0; k < 4; k++) sum[p * 4 + k] += sum[c * 4 + k];
  }
  const labels = new Int32Array(n), id = new Map();
  for (let i = 0; i < n; i++) { const r = find(i); let l = id.get(r); if (l === undefined) id.set(r, (l = id.size)); labels[i] = l; }
  return { labels, count: id.size };
}

/** Average colour per label. Pixels beside a border are blends, so they count little. */
export function regionColors(data, labels, w, h, count) {
  const s = new Float64Array(count * 5), n = w * h;
  for (let i = 0; i < n; i++) {
    const l = labels[i], x = i % w;
    const inside = (x === 0 || labels[i - 1] === l) && (x === w - 1 || labels[i + 1] === l) && (i < w || labels[i - w] === l) && (i >= n - w || labels[i + w] === l);
    const k = inside ? 1 : 0.01, a = data[i * 4 + 3] * k, o = l * 5;
    s[o] += data[i * 4] * a; s[o + 1] += data[i * 4 + 1] * a; s[o + 2] += data[i * 4 + 2] * a; s[o + 3] += a; s[o + 4] += k;
  }
  return Array.from({ length: count }, (_, l) => {
    const o = l * 5, a = s[o + 3];
    if (!s[o + 4]) return [0, 0, 0, 0];
    let al = Math.round(a / s[o + 4]);
    if (al > 243) al = 255;
    return al < 12 ? [0, 0, 0, 0] : [Math.round(s[o] / a), Math.round(s[o + 1] / a), Math.round(s[o + 2] / a), al];
  });
}

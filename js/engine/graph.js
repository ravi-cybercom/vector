// Boundary graph: every border between two regions is one chain, fitted once
// and shared, so neighbouring shapes meet exactly.
import { fitClosed, fitLine, fitOpen, fitShape, fitStar, fitSymmetric } from './fit.js';
import { premul, project } from './segment.js';
import { roundCorner } from './curves.js';

const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1];

export function buildGraph(seg) {
  const { comp, width: w, height: h, data, label, palette, scale, field } = seg;
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? -1 : comp[y * w + x]);
  const W1 = w + 1, pm = palette.map(premul);
  // Is there a border leaving vertex (x,y) in direction d? Returns [left, right] pixels.
  const sides = (x, y, d) => d === 0 ? [x, y - 1, x, y] : d === 1 ? [x, y, x - 1, y] : d === 2 ? [x - 1, y, x - 1, y - 1] : [x - 1, y - 1, x, y - 1];
  const open = (x, y, d) => { const s = sides(x, y, d); return at(s[0], s[1]) !== at(s[2], s[3]); };
  const seen = new Uint8Array(W1 * (h + 1)); // bit 0: right crack used, bit 1: down crack used
  const use = (x, y, d) => {
    if (d === 2) { x--; d = 0; } else if (d === 3) { y--; d = 1; }
    const i = y * W1 + x, b = 1 << d;
    if (seen[i] & b) return false;
    seen[i] |= b;
    return true;
  };

  const tval = (x, y, A, B) => {
    const o = (y * w + x) * 4, t = project(premul([data[o], data[o + 1], data[o + 2], data[o + 3]]), A, B)[0];
    return t < 0.05 ? 0 : t > 0.95 ? 1 : t;
  };
  const K = scale === 2 ? 3 : 2;
  let shifted = 0, inner = 0;
  // Border position across one pixel edge, from how blended the pixels beside it are.
  const point = (x, y, d) => {
    const [lx, ly, rx, ry] = sides(x, y, d), mx = x + DX[d] / 2, my = y + DY[d] / 2, a = at(lx, ly), b = at(rx, ry);
    if (a < 0 || b < 0) return [mx, my];
    if (field && label[a] < 2 && label[b] < 2) {
      const p = field[ly * w + lx], q = field[ry * w + rx], s = (0.5 - p) / (q - p);
      if (!(s >= 0 && s <= 1)) return [mx, my];
      inner++; shifted++;
      return [mx + (rx - lx) * (s - 0.5), my + (ry - ly) * (s - 0.5)];
    }
    const A = pm[label[a]], B = pm[label[b]], nx = rx - lx, ny = ry - ly;
    const walk = (px, py, dx, dy, id, inv) => {
      let run = 0;
      while (run < K * 2 && at(px + dx * run, py + dy * run) === id) run++;
      const lim = Math.min(K, run / 2);
      let s = 0;
      for (let i = 0; i < lim; i++) { const t = tval(px + dx * i, py + dy * i, A, B); s += (inv ? 1 - t : t) * Math.min(1, lim - i); }
      return s;
    };
    let off = walk(rx, ry, nx, ny, b, true) - walk(lx, ly, -nx, -ny, a, false);
    off = Math.max(-1.2, Math.min(1.2, off));
    inner++;
    if (Math.abs(off) > 0.08) shifted++;
    return [mx + nx * off, my + ny * off];
  };

  const nodes = new Map(), chains = [];
  const node = (x, y) => {
    const k = y * W1 + x;
    let n = nodes.get(k);
    if (!n) nodes.set(k, (n = { x, y, gx: x, gy: y, out: [null, null, null, null], ends: [] }));
    return n;
  };
  const isNode = (x, y) => {
    if ((x === 0 || x === w) && (y === 0 || y === h)) return true;
    return open(x, y, 0) + open(x, y, 1) + open(x, y, 2) + open(x, y, 3) > 2;
  };
  const trace = (sx, sy, sd, loop) => {
    const s = sides(sx, sy, sd), c = { left: at(s[0], s[1]), right: at(s[2], s[3]), raw: [], loop };
    let x = sx, y = sy, d = sd;
    for (;;) {
      use(x, y, d);
      c.raw.push(point(x, y, d));
      x += DX[d]; y += DY[d];
      if (loop ? x === sx && y === sy : isNode(x, y)) break;
      for (const t of [3, 0, 1]) { const e = (d + t) & 3; if (open(x, y, e)) { d = e; break; } }
    }
    const id = chains.push(c) - 1;
    if (!loop) {
      c.a = node(sx, sy); c.b = node(x, y);
      c.a.out[sd] = id * 2; c.b.out[(d + 2) & 3] = id * 2 + 1; c.lastDir = d;
      c.a.ends.push({ c, end: 0 }); c.b.ends.push({ c, end: 1 });
    }
  };
  for (let y = 0; y <= h; y++) for (let x = 0; x <= w; x++) {
    if (!isNode(x, y)) continue;
    for (let d = 0; d < 4; d++) if (open(x, y, d) && !(d === 2 ? seen[y * W1 + x - 1] & 1 : d === 3 ? seen[(y - 1) * W1 + x] & 2 : seen[y * W1 + x] & (1 << d))) trace(x, y, d, false);
  }
  for (let y = 0; y <= h; y++) for (let x = 0; x < w; x++) if (!(seen[y * W1 + x] & 1) && open(x, y, 0)) trace(x, y, 0, true);

  // Closed walks around each region, keeping the region on the left.
  const used = new Uint8Array(chains.length * 2), loops = [];
  for (let e = 0; e < chains.length * 2; e++) {
    const c = chains[e >> 1], region = e & 1 ? c.right : c.left;
    if (used[e] || region < 0) continue;
    const loop = { region, edges: [] };
    let cur = e;
    do {
      used[cur] = 1; loop.edges.push(cur);
      const k = chains[cur >> 1];
      if (k.loop) break;
      const nd = cur & 1 ? k.a : k.b;
      let arrive;
      if (cur & 1) { arrive = (nd.out.indexOf(cur - 1) + 2) & 3; if (nd.out.indexOf(cur - 1) < 0) break; } else arrive = k.lastDir;
      cur = -1;
      for (const t of [3, 0, 1]) { const o = nd.out[(arrive + t) & 3]; if (o !== null) { cur = o; break; } }
    } while (cur >= 0 && !used[cur]);
    let area = 0, first = null, prev = null;
    for (const ed of loop.edges) {
      const k = chains[ed >> 1], r = k.raw, m = r.length;
      for (let i = 0; i < m; i++) { const p = ed & 1 ? r[m - 1 - i] : r[i]; if (prev) area += prev[0] * p[1] - p[0] * prev[1]; else first = p; prev = p; }
    }
    if (first) area += prev[0] * first[1] - first[0] * prev[1];
    loop.area = area / 2;
    loops.push(loop);
  }
  return { chains, nodes: [...nodes.values()], loops, antialiased: inner ? shifted / inner : 0, width: w, height: h };
}

/** Averages neighbouring points: evens out pixel steps and keeps them in order. */
function relax(raw, loop, times = 1) {
  if (times > 1) raw = relax(raw, loop, times - 1);
  const n = raw.length;
  if (n < 8) return raw.slice();
  const out = [];
  for (let i = 0; i < (loop ? n : n - 1); i++) { const p = raw[i], q = raw[(i + 1) % n]; out.push([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]); }
  return out;
}

export function fitGraph(g, seg, opts) {
  const { scale } = seg, w = g.width, h = g.height;
  // Hard-edged art has pixel steps half a pixel deep, so it needs a looser fit.
  const ink = !!seg.field, hard = seg.type === 'hard', photo = seg.type === 'photo';
  const base = opts.tolerance ?? 0.3, tol = (hard ? Math.max(base, 0.62) : photo ? Math.max(base, 0.5) : g.antialiased < 0.2 ? Math.max(base, 0.55) : base) * scale;
  const o = { tol, win: (hard ? 6 : photo ? 5 : 3.6) * scale, reach: (hard ? 5 : 3) * scale, cornerAngle: ((opts.cornerAngle ?? 48) * Math.PI) / 180, arcs: opts.arcs !== false, nodeSkip: 1.4 * scale + 0.4, skip: ink ? 1.7 * scale : 1.6, plan: !photo, keep: ink ? 0.76 : undefined, smooth: (ink ? (hard ? 9 : 3) : photo ? 0 : 2) * scale };
  // Beside a junction three colours blend, which misplaces points: those are skipped.

  // Move each junction to where its borders really meet.
  for (const n of g.nodes) {
    const fx = n.gx === 0 || n.gx === w, fy = n.gy === 0 || n.gy === h, lines = [];
    for (const { c, end } of n.ends) {
      const pts = [], r = c.raw, m = r.length;
      for (let i = 0; i < m && pts.length < 18; i++) {
        const p = end ? r[m - 1 - i] : r[i], d = Math.hypot(p[0] - n.gx, p[1] - n.gy);
        if (d > o.nodeSkip && d < 5 * scale) pts.push(p);
      }
      if (pts.length > 2) { const l = fitLine(pts, 0, pts.length - 1); l.c = c; l.end = end; lines.push(l); }
    }
    if (lines.length && !(fx && fy)) {
      let a = 0.12, b = 0, c = 0.12, u = 0, v = 0;
      for (const l of lines) {
        const nx = -l.dy, ny = l.dx, k = nx * (l.x - n.gx) + ny * (l.y - n.gy);
        a += nx * nx; b += nx * ny; c += ny * ny; u += nx * k; v += ny * k;
      }
      const det = a * c - b * b;
      let x = (u * c - v * b) / det, y = (v * a - u * b) / det;
      if (fx) { x = 0; y = v / c; }
      if (fy) { y = 0; x = u / a; }
      const d = Math.hypot(x, y), k = d > 1.6 ? 1.6 / d : 1;
      n.x = n.gx + x * k; n.y = n.gy + y * k;
    }
    // Borders that run straight through a junction share one direction there.
    let best = null, bv = -0.92;
    for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
      const v = lines[i].dx * lines[j].dx + lines[i].dy * lines[j].dy;
      if (v < bv) { bv = v; best = [lines[i], lines[j]]; }
    }
    if (best) {
      const [p, q] = best, dx = p.dx - q.dx, dy = p.dy - q.dy, l = Math.hypot(dx, dy);
      (p.c.tan ||= [])[p.end] = [dx / l, dy / l];
      (q.c.tan ||= [])[q.end] = [-dx / l, -dy / l];
    }
  }

  for (const c of g.chains) {
    if (c.left < 0 || c.right < 0) {
      // Image frame: always a straight line.
      const e = c.loop ? c.raw[0] : [c.b.x, c.b.y];
      c.path = { x: c.a.x, y: c.a.y, segs: [{ t: 'L', x: e[0], y: e[1] }], corners: [], frame: true };
      continue;
    }
    const pts = relax(c.raw, c.loop, (hard && !ink) || photo ? 4 : 1);
    if (c.loop) {
      c.path = (opts.shapes !== false && fitShape(pts, tol)) || null;
      if (!c.path) {
        const free = fitClosed(pts, o);
        c.path = (opts.shapes !== false && fitStar(free, tol)) || (opts.symmetry !== false && pts.length > 24 && fitSymmetric(pts, o)) || free;
      }
      if (c.path.segs.length < 2 && c.path.segs[0]?.t !== 'C') c.path = fitClosed(pts, { ...o, cornerAngle: 9 });
    } else {
      const s = [c.a.x, c.a.y], e = [c.b.x, c.b.y], far = (d) => pts.filter((p) => Math.hypot(p[0] - s[0], p[1] - s[1]) > d && Math.hypot(p[0] - e[0], p[1] - e[1]) > d);
      let mid = far(o.nodeSkip);
      if (mid.length < 3) mid = far(1);
      const run = [s, ...mid, e];
      if (c.a === c.b && run.length < 5) run.splice(1, 0, ...c.raw);
      c.path = fitOpen(run, o, c.tan?.[0], c.tan?.[1]);
    }
  }
}

export const cornerKey = (x, y) => `${x.toFixed(1)},${y.toFixed(1)}`;

/** Applies global and per-corner rounding. Radii are in image pixels. */
export function applyCorners(chains, scale, opts) {
  const all = [], set = opts.corners || {}, base = opts.cornerRadius || 0;
  for (const c of chains) {
    let p = c.path;
    if (p.frame) continue;
    const list = p.corners.map((i) => ({ i, x: p.segs[i].x / scale, y: p.segs[i].y / scale }));
    let sharp = p, prim = p.prim;
    // Later corners first, so earlier segment numbers stay valid. The seam corner goes last.
    const n = p.segs.length, order = [...list].sort((a, b) => b.i - a.i);
    if (p.closed && order.length && order[0].i === n - 1) order.push(order.shift());
    for (const k of order) {
      const key = cornerKey(k.x, k.y), r = set[key] ?? base;
      all.push({ x: k.x, y: k.y, key, r });
      if (r > 0) { sharp = roundCorner(sharp, k.i === n - 1 && p.closed ? sharp.segs.length - 1 : k.i, r * scale); prim = undefined; }
    }
    c.out = { ...sharp, prim };
  }
  for (const c of chains) c.out ||= c.path;
  return all;
}

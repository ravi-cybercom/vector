// Boundary graph: every border between two regions is one chain, fitted once
// and shared, so neighbouring shapes meet exactly.
import { fitClosed, fitLine, fitOpen, fitShape, fitStar, fitSymmetric, smooth } from './fit.js';
import { roundCorner } from './curves.js';

const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1];

export function buildGraph(seg) {
  const { comp, width: w, height: h, label, v1, l2, v2, family } = seg, kin = (l) => family?.[l] ?? l;
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? -1 : comp[y * w + x]);
  const W1 = w + 1;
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

  // Border position between two pixels: where both colours are equally strong.
  const lead = (i, other) => Math.max(0, v1[i] - (l2[i] >= 0 && kin(l2[i]) === kin(other) ? v2[i] : 0));
  const point = (x, y, d) => {
    const [lx, ly, rx, ry] = sides(x, y, d), mx = x + DX[d] / 2, my = y + DY[d] / 2, a = at(lx, ly), b = at(rx, ry);
    if (a < 0 || b < 0) return [mx, my];
    const p = lead(ly * w + lx, label[b]), q = lead(ry * w + rx, label[a]), s = p + q > 1e-6 ? p / (p + q) - 0.5 : 0;
    return [mx + (rx - lx) * s, my + (ry - ly) * s];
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
  return { chains, nodes: [...nodes.values()], loops, width: w, height: h };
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

/** How far borders waver around their own smoothed course, in image pixels: the median over all points. */
function wobble(chains, scale) {
  const all = [];
  for (const c of chains) {
    if (c.left < 0 || c.right < 0 || c.raw.length < 24 * scale) continue;
    const p = relax(c.raw, c.loop), q = smooth(p, 3 * scale, c.loop), r = smooth(p, 7 * scale, c.loop);
    // Only stretches that run steadily tell: elsewhere the smoothed course itself is off.
    for (let i = 0; i < p.length; i += 3) if (Math.hypot(q[i][0] - r[i][0], q[i][1] - r[i][1]) < 0.12 * scale) all.push(Math.hypot(p[i][0] - q[i][0], p[i][1] - q[i][1]));
  }
  return all.length > 60 ? all.sort((a, b) => a - b)[all.length >> 1] / scale : 0;
}

/** Whether the shape on either side of a border point is only a line, two pixels or so across. */
function thinAt([px, py], nx, ny, comp, w, h, scale) {
  for (const side of [1, -1]) {
    let first = -1;
    for (let d = 0.6; d < 2.8; d += 0.4) {
      const x = Math.floor(px + nx * side * d * scale), y = Math.floor(py + ny * side * d * scale);
      if (x < 0 || y < 0 || x >= w || y >= h) break;
      if (first < 0) first = comp[y * w + x]; else if (comp[y * w + x] !== first) return true;
    }
  }
  return false;
}

/** Is much of this border the side of something only a pixel or two wide? */
function narrow({ raw, loop }, { comp }, w, h, scale) {
  const n = raw.length, s = Math.max(2, Math.round(scale * 1.5));
  let seen = 0, slim = 0;
  for (let i = loop ? 0 : s; i < (loop ? n : n - s); i += scale) {
    const p = raw[i], a = raw[(i - s + n) % n], b = raw[(i + s) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l < s * 0.5) continue;
    const nx = -(b[1] - a[1]) / l, ny = (b[0] - a[0]) / l;
    seen++;
    if (thinAt(p, nx, ny, comp, w, h, scale)) slim++;
  }
  return seen > 3 && slim > seen * 0.25;
}

/** Evens out pixel steps: every stretch takes the longest smoothing that still follows it. */
function steady(p, scale, loop, limit = 0.34, reaches = [2.5, 5]) {
  const n = p.length, near = smooth(p, 1.2 * scale, loop);
  let out = near;
  for (const reach of reaches) {
    const far = smooth(p, reach * scale, loop), r = Math.round(reach * scale * 0.7), off = far.map((q, i) => Math.hypot(q[0] - near[i][0], q[1] - near[i][1]) / scale);
    out = out.map((q, i) => {
      let most = 0;
      for (let j = -r; j <= r; j++) { const k = loop ? (i + j + n * 9) % n : i + j; if (k >= 0 && k < n) most = Math.max(most, off[k]); }
      const f = Math.min(1, Math.max(0, (limit - most) / (limit * 0.35)));
      return [q[0] + (far[i][0] - q[0]) * f, q[1] + (far[i][1] - q[1]) * f];
    });
  }
  return out;
}

export function fitGraph(g, seg, opts) {
  const scale = seg.scale * (seg.by ?? 1), w = g.width, h = g.height;
  // Hard-edged art has pixel steps half a pixel deep, so it needs a looser fit.
  const hard = seg.type === 'hard' || !!seg.hard, photo = seg.type === 'photo';
  const base = opts.tolerance ?? 0.3, fine = !hard && !photo && !seg.rough;
  const tol = (hard ? (seg.few ? Math.max(base * 1.33, 0.4) : Math.max(base, 0.62)) : photo ? Math.max(base, 0.5) : fine ? base * 0.45 : base * 0.6) * scale;
  const o = {
    tol, whole: Math.max(tol, base * scale), win: (hard ? 6 : photo ? 5 : fine ? 1.9 : 2.8) * scale, reach: (hard ? 5 : fine ? 1.0 : 3) * scale, cornerAngle: ((opts.cornerAngle ?? 48) * Math.PI) / 180, arcs: opts.arcs !== false,
    nodeSkip: fine ? 0.9 * scale : 1.4 * scale + 0.4, skip: 0.6 * scale, plan: !photo, keep: 0.76, smooth: (hard ? (seg.few ? 4 : 9) : photo ? 0 : fine ? 0.7 : 2.5) * scale,
  };
  // Sharpened or reduced art has pixel steps left in its borders. They are evened out, and only clear corners count.
  const steps = fine && (seg.like?.steps ?? (!!seg.jagged || wobble(g.chains, scale) > 0.072));
  if (seg.traits && fine) seg.traits.steps = steps;
  const close = { tol: base * 0.5 * scale, win: 3 * scale, smooth: 0, reach: 1.5 * scale, cornerAngle: Math.max(o.cornerAngle, 1.08), skip: 0.3 * scale, slack: 0.25 * scale };
  if (steps) Object.assign(o, close, { steady: { reach: 6 * scale, near: 1.2 * scale, most: 0.3 * scale, limit: 0.6 * scale }, arms: { from: 1.2 * scale, len: 5 * scale, bend: 0.3 * scale, slot: 4.5 * scale, blunt: 0.7 * scale, bent: 0.3 * scale, thin: (p, nx, ny) => thinAt(p, nx, ny, seg.comp, w, h, scale) }, slack: 1.5 * scale, cornerAngle: Math.max(o.cornerAngle, 0.85), win: 3 * scale, tol: base * 0.5 * scale });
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
    let pts = relax(c.raw, c.loop, photo ? 4 : 1);
    // A loose fit would cut lines a pixel or two wide, so in hard-edged art those get a close one.
    const slim = hard && !seg.few && narrow(c, seg, w, h, scale), dot = (steps || slim) && c.loop && c.raw.length < 14 * scale, own = slim ? { ...o, ...close } : o;
    if (steps) pts = smooth(pts, 1.2 * scale, c.loop);
    if (slim) pts = steady(pts, scale, c.loop, 0.6, [3, 6, 9]);
    if (c.loop) {
      c.path = (opts.shapes !== false && fitShape(pts, o.whole)) || null;
      if (dot && c.path && !/circle|ellipse/.test(c.path.prim?.kind)) c.path = null; // Too small to tell a square from a dot.
      if (!c.path) {
        const free = fitClosed(pts, dot ? { ...own, cornerAngle: 9 } : own);
        c.path = (opts.shapes !== false && fitStar(free, own.tol)) || (opts.symmetry !== false && pts.length > 24 && fitSymmetric(pts, own)) || free;
      }
      if (c.path.segs.length < 2 && c.path.segs[0]?.t !== 'C') c.path = fitClosed(pts, { ...own, cornerAngle: 9 });
    } else {
      const s = [c.a.x, c.a.y], e = [c.b.x, c.b.y], far = (d) => pts.filter((p) => Math.hypot(p[0] - s[0], p[1] - s[1]) > d && Math.hypot(p[0] - e[0], p[1] - e[1]) > d);
      let mid = far(o.nodeSkip);
      if (mid.length < 3) mid = far(1);
      const run = [s, ...mid, e];
      if (c.a === c.b && run.length < 5) run.splice(1, 0, ...c.raw);
      c.path = fitOpen(run, own, c.tan?.[0], c.tan?.[1]);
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

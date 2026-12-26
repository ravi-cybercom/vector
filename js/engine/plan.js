// Describes an outline with as few real pieces as possible: straight lines, circular
// arcs and long smooth curves. The pieces are chosen together, then joined exactly.
import { arcCenter, arcThrough, circle3, cubicAt, samplePath } from './curves.js';
import { endTangent, fitCubic, fitLine, tryArc } from './fit.js';

const hyp = Math.hypot, COST = { L: 1, A: 1.15, C: 1.7 };
const unit = (x, y) => { const l = hyp(x, y) || 1; return [x / l, y / l]; };
const neg = (t) => [-t[0], -t[1]];

/** Largest distance from points a..b to their chord. */
function lineError(p, a, b) {
  const [dx, dy] = unit(p[b][0] - p[a][0], p[b][1] - p[a][1]), step = Math.max(1, (b - a) / 24);
  let e = 0;
  for (let i = a + step; i < b; i += step) { const q = p[i | 0]; e = Math.max(e, Math.abs((q[0] - p[a][0]) * dy - (q[1] - p[a][1]) * dx)); }
  return e;
}
function arcOf(p, a, b) {
  const m = (a + b) >> 1, c = circle3(...p[a], ...p[m], ...p[b]);
  if (!c) return null;
  const cross = (p[m][0] - p[a][0]) * (p[b][1] - p[m][1]) - (p[m][1] - p[a][1]) * (p[b][0] - p[m][0]);
  return { ...c, turn: cross > 0 ? 1 : -1 };
}
const arcTangent = (c, q) => [(-(q[1] - c.y) / c.r) * c.turn, ((q[0] - c.x) / c.r) * c.turn];

/** Best single cubic with these end directions. Returns { error, seg }. */
const NONE = { error: Infinity };
function oneCubic(p, a, b, t0, t1, most = 18, rounds = 3) {
  const n = Math.min(b - a, most), q = Array.from({ length: n + 1 }, (_, i) => p[a + Math.round((i * (b - a)) / n)]), u = [0], A = q[0], B = q[n];
  for (let i = 1; i <= n; i++) u.push(u[i - 1] + hyp(q[i][0] - q[i - 1][0], q[i][1] - q[i - 1][1]));
  const total = u[n] || 1, L = hyp(B[0] - A[0], B[1] - A[1]);
  for (let i = 0; i <= n; i++) u[i] /= total;
  let worst = Infinity, seg = null;
  for (let round = 0; round < rounds; round++) {
    let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
    const dot = t0[0] * t1[0] + t0[1] * t1[1];
    for (let i = 0; i <= n; i++) {
      const t = u[i], s = 1 - t, b0 = s * s * s, b1 = 3 * t * s * s, b2 = 3 * t * t * s, b3 = t * t * t;
      c00 += b1 * b1; c01 += b1 * b2 * dot; c11 += b2 * b2;
      const dx = q[i][0] - A[0] * (b0 + b1) - B[0] * (b2 + b3), dy = q[i][1] - A[1] * (b0 + b1) - B[1] * (b2 + b3);
      x0 += b1 * (t0[0] * dx + t0[1] * dy); x1 += b2 * (t1[0] * dx + t1[1] * dy);
    }
    const det = c00 * c11 - c01 * c01, al = (x0 * c11 - x1 * c01) / det, ar = (c00 * x1 - c01 * x0) / det;
    if (!(al > L * 0.05) || !(ar > L * 0.05) || al > total || ar > total) return NONE;
    const s = seg = { t: 'C', x1: A[0] + t0[0] * al, y1: A[1] + t0[1] * al, x2: B[0] + t1[0] * ar, y2: B[1] + t1[1] * ar, x: B[0], y: B[1] };
    worst = 0;
    for (let i = 1; i < n; i++) {
      const [x, y] = cubicAt(A[0], A[1], s, u[i]), [xx, yy] = cubicAt(A[0], A[1], s, u[i] + 0.001), dx = xx - x, dy = yy - y, l = hyp(dx, dy) || 1;
      const ex = q[i][0] - x, ey = q[i][1] - y;
      worst = Math.max(worst, Math.abs(ex * dy - ey * dx) / l);
      u[i] = Math.min(1, Math.max(0, u[i] + ((ex * dx + ey * dy) / l / l) * 0.001));
    }
  }
  return { error: worst, seg };
}

/** Is the whole stretch one line or one arc? A few points may stray: borders that meet at a shallow angle blur together. */
function whole(p, tol) {
  const n = p.length, a = p[0], b = p[n - 1], few = Math.max(1, n * 0.1), stray = (dist) => { let k = 0; for (const q of p) { const d = dist(q); if (d > tol * 2.4) return false; if (d > tol && ++k > few) return false; } return true; };
  if (n < 10 || hyp(a[0] - b[0], a[1] - b[1]) < 3) return null;
  const [dx, dy] = unit(b[0] - a[0], b[1] - a[1]);
  if (stray((q) => Math.abs((q[0] - a[0]) * dy - (q[1] - a[1]) * dx))) return 'L';
  // Least-squares circle over the middle of the stretch.
  const m = p.slice(Math.round(n * 0.08), Math.round(n * 0.92)), k = m.length;
  let mx = 0, my = 0, xx = 0, xy = 0, yy = 0, xz = 0, yz = 0;
  for (const q of m) { mx += q[0] / k; my += q[1] / k; }
  for (const q of m) { const x = q[0] - mx, y = q[1] - my, z = x * x + y * y; xx += x * x; xy += x * y; yy += y * y; xz += x * z; yz += y * z; }
  const det = 2 * (xx * yy - xy * xy);
  if (Math.abs(det) < 1e-6) return null;
  const x = (xz * yy - yz * xy) / det, y = (yz * xx - xz * xy) / det, r = Math.sqrt(x * x + y * y + (xx + yy) / k);
  return r < 5000 && stray((q) => Math.abs(hyp(q[0] - mx - x, q[1] - my - y) - r)) ? 'A' : null;
}

/** Cheapest chain of pieces through one corner-free stretch. Returns [{t, a, b}] with point numbers. */
function choose(p, tol, reach, ta, tb) {
  const one = ta || tb ? null : whole(p, tol);
  if (one) return [{ t: one, a: 0, b: p.length - 1, t0: endTangent(p, false, reach), t1: neg(endTangent(p, true, reach)) }];
  const n = p.length, count = Math.min(160, Math.max(1, Math.floor((n - 1) / 3))), knots = Array.from({ length: count + 1 }, (_, i) => Math.round((i * (n - 1)) / count));
  const tan = knots.map((k, i) => {
    if (i === 0) return ta || endTangent(p, false, reach);
    if (i === count) return neg(tb || endTangent(p, true, reach));
    let a = k, b = k;
    while (a > 0 && hyp(p[a][0] - p[k][0], p[a][1] - p[k][1]) < reach) a--;
    while (b < n - 1 && hyp(p[b][0] - p[k][0], p[b][1] - p[k][1]) < reach) b++;
    const l = fitLine(p, a, b);
    return [l.dx, l.dy];
  });
  // How well a direction agrees with the outline at a knot. Free ends only guess theirs.
  const agree = (i, d, min) => (i === 0 && !ta) || (i === count && !tb) || tan[i][0] * d[0] + tan[i][1] * d[1] > min;
  const best = knots.map(() => [Infinity, Infinity]), from = knots.map(() => [null, null]); // [after a curve, after a line]
  best[0][0] = 0;
  for (let i = 0; i < count; i++) {
    let misses = 0;
    for (let j = i + 1; j <= count && misses < 3; j++) {
      const a = knots[i], b = knots[j], base = Math.min(best[i][0], best[i][1]);
      let ok = false;
      const put = (t, e, line) => {
        ok = true;
        const c = COST[t] + 0.5 * (e / tol) ** 2, prev = line && best[i][1] + 2 < best[i][0] ? 1 : line ? 0 : best[i][1] < best[i][0] ? 1 : 0;
        const v = (line ? Math.min(best[i][0], best[i][1] + 2) : base) + c;
        if (v < best[j][line]) { best[j][line] = v; from[j][line] = { i, prev, t }; }
      };
      const e = lineError(p, a, b), d = unit(p[b][0] - p[a][0], p[b][1] - p[a][1]);
      if (e <= tol && agree(i, d, 0.985) && agree(j, d, 0.985)) put('L', e, 1);
      if (b - a > 4) {
        const c = e > tol * 0.5 && arcOf(p, a, b);
        if (c) {
          let w = 0;
          for (let k = a, s = Math.max(1, (b - a) / 20); k < b; k += s) { const q = p[k | 0]; w = Math.max(w, Math.abs(hyp(q[0] - c.x, q[1] - c.y) - c.r)); }
          if (w <= tol * 0.9 && agree(i, arcTangent(c, p[a]), 0.97) && agree(j, arcTangent(c, p[b]), 0.97)) put('A', w, 0);
        }
        const w = e < tol * 0.4 ? Infinity : oneCubic(p, a, b, tan[i], neg(tan[j])).error;
        if (w <= tol) put('C', w, 0);
      }
      if (!ok && j === i + 1) put('C', tol * 2, 0); // Always leaves a way forward.
      misses = ok ? 0 : misses + 1;
    }
  }
  const out = [];
  for (let j = count, s = best[count][1] < best[count][0] ? 1 : 0; j > 0;) {
    const f = from[j][s];
    if (!f) return null;
    out.push({ t: f.t, a: knots[f.i], b: knots[j], t0: tan[f.i], t1: tan[j] });
    j = f.i; s = f.prev;
  }
  return out.reverse();
}

const onLine = (l, q) => { const d = (q[0] - l.x) * l.dx + (q[1] - l.y) * l.dy; return [l.x + l.dx * d, l.y + l.dy * d]; };
const cross = (p, q) => {
  const d = p.dx * q.dy - p.dy * q.dx;
  if (Math.abs(d) < 0.05) return null;
  const t = ((q.x - p.x) * q.dy - (q.y - p.y) * q.dx) / d;
  return [p.x + p.dx * t, p.y + p.dy * t];
};

/** Best straight line through a piece, level or upright when it is within a hair of that. */
function straight(p, len, tol, pin) {
  const l = fitLine(p, 0, p.length - 1);
  if (pin) { const [dx, dy] = unit(l.x - pin[0], l.y - pin[1]), s = dx * l.dx + dy * l.dy < 0 ? -1 : 1; Object.assign(l, { x: pin[0], y: pin[1], dx: dx * s, dy: dy * s }); }
  const lean = Math.min(Math.abs(l.dx), Math.abs(l.dy));
  if (lean < 0.03 && (lean * len) / 2 < tol * 0.7) { if (Math.abs(l.dx) > Math.abs(l.dy)) { l.dx = Math.sign(l.dx); l.dy = 0; } else { l.dx = 0; l.dy = Math.sign(l.dy); } }
  return l;
}

/**
 * Builds a path from corner-free stretches.
 * @param {number[][][]} runs points of each stretch; neighbours share their end point
 * @param {object} o tol, reach, skip (how far blur reaches from a corner)
 * @param {boolean} closed the last stretch meets the first in a corner
 * @param {boolean} loop one smooth stretch whose ends meet without a corner
 */
export function buildPath(runs, o, { closed = false, loop = false, ta = null, tb = null, skipA = o.skip, skipB = o.skip } = {}) {
  const list = [];
  runs.forEach((run, r) => {
    const a = run[0], b = run[run.length - 1], first = r === 0, last = r === runs.length - 1;
    const sa = loop ? 0 : first && !closed ? skipA : o.skip, sb = loop ? 0 : last && !closed ? skipB : o.skip;
    let mid = run.slice(1, -1).filter((q) => hyp(q[0] - a[0], q[1] - a[1]) > sa && hyp(q[0] - b[0], q[1] - b[1]) > sb);
    if (mid.length < 3) mid = run.slice(1, -1).filter((q) => hyp(q[0] - a[0], q[1] - a[1]) > 1 && hyp(q[0] - b[0], q[1] - b[1]) > 1);
    const p = [a, ...mid, b], pieces = p.length < 3 ? [{ t: 'L', a: 0, b: p.length - 1 }] : choose(p, o.tol, o.reach, first ? ta : null, last ? tb : null);
    if (!pieces) { list.failed = true; return; }
    for (const q of pieces) list.push({ ...q, p: p.slice(q.a, q.b + 1), start: q.a === 0, end: q.b === p.length - 1 });
  });
  if (list.failed || !list.length) return null;
  if (loop && list.length > 2 && list[0].t === 'L' && list[list.length - 1].t === 'L') {
    // The loop was cut open in the middle of a side: put that side back together.
    const tail = list.pop();
    list[0].p = [...tail.p, ...list[0].p.slice(1)]; list[0].t0 = tail.t0;
  }
  const n = list.length, wrap = closed || loop, next = (i) => (i + 1 < n ? list[i + 1] : wrap && n > 1 ? list[0] : null);
  for (const [i, q] of list.entries()) q.sharp = q.end && !loop && (i < n - 1 || closed); // a corner follows this piece
  // Two arcs in a row would meet at a slight angle; curves can share a direction.
  for (let i = 0; i < n; i++) { const m = next(i); if (m && m !== list[i] && !list[i].sharp && list[i].t === 'A' && m.t === 'A') { list[i].t = 'C'; m.t = 'C'; } }

  for (let i = 0; i < n; i++) { const m = next(i), q = list[i]; if (m && m !== q && !q.sharp && q.t === 'L' && m.t === 'L') (q.p.length < m.p.length ? q : m).t = 'C'; }

  // Lines first: everything else is fitted to them.
  list.forEach((q, i) => {
    if (q.t !== 'L') return;
    const A = q.p[0], B = q.p[q.p.length - 1], len = hyp(B[0] - A[0], B[1] - A[1]), fixA = !wrap && i === 0, fixB = !wrap && i === n - 1;
    const inner = q.p.slice(q.start && !loop ? 1 : 0, q.end && !loop ? -1 : undefined);
    if ((fixA && fixB) || inner.length < 3 || len < 3) { const [dx, dy] = unit(B[0] - A[0], B[1] - A[1]); q.line = { x: A[0], y: A[1], dx, dy }; } else q.line = straight(inner, len, o.tol, fixA ? A : fixB ? B : null);
  });
  // Arcs between two lines touch both exactly.
  for (let i = 0; i < n; i++) {
    const m = next(i), k = m && next((i + 1) % n), q = list[i];
    if (!k || m === q || q.sharp || m.sharp || q.t !== 'L' || m.t !== 'A' || k.t !== 'L' || (k === q && n < 2)) continue;
    const c = arcOf(m.p, 0, m.p.length - 1);
    if (!c) continue;
    const N = (l) => [-l.dy * c.turn, l.dx * c.turn], u = N(q.line), v = N(k.line), w = [u[0] - v[0], u[1] - v[1]], ww = w[0] * w[0] + w[1] * w[1];
    if (ww < 0.02) continue;
    const g = u[0] * q.line.x + u[1] * q.line.y - v[0] * k.line.x - v[1] * k.line.y, f = (g - w[0] * c.x - w[1] * c.y) / ww;
    const x = c.x + w[0] * f, y = c.y + w[1] * f, r = u[0] * (x - q.line.x) + u[1] * (y - q.line.y);
    if (r < 0.5 || m.p.some((s) => Math.abs(hyp(s[0] - x, s[1] - y) - r) > o.tol * 1.2)) continue;
    m.fillet = { x, y, r, turn: c.turn, A: onLine(q.line, [x, y]), B: onLine(k.line, [x, y]) };
  }
  // Meeting points.
  for (let i = 0; i < n; i++) {
    const q = list[i], m = next(i) || (wrap ? q : null), k = q.p[q.p.length - 1];
    let at = k;
    if (m) {
      if (q.fillet) at = q.fillet.B;
      else if (m.fillet) at = m.fillet.A;
      else if (q.line && m.line && m !== q) { const x = cross(q.line, m.line); at = x && hyp(x[0] - k[0], x[1] - k[1]) < (q.sharp ? o.slack ?? 4 : 2) ? x : k; } else if (q.line) at = onLine(q.line, k);
      else if (m.line) at = onLine(m.line, k);
      if (hyp(at[0] - k[0], at[1] - k[1]) > 6 && !q.fillet && !m.fillet) at = k;
    }
    q.to = at;
    if (m) m.from = at; else if (!wrap) q.to = k;
  }
  if (!wrap) list[0].from = list[0].p[0];
  // Arcs that touch one line, or none.
  list.forEach((q, i) => {
    if (q.t !== 'A') return;
    const prev = i ? list[i - 1] : wrap && n > 1 ? list[n - 1] : null, m = next(i), A = q.from, B = q.to;
    if (q.fillet) { const f = q.fillet, v = [(A[0] + B[0]) / 2 - f.x, (A[1] + B[1]) / 2 - f.y]; q.circle = f; const t = arcTangent(f, A), s = t[0] * (B[0] - A[0]) + t[1] * (B[1] - A[1]); const [vx, vy] = hyp(...v) > f.r * 0.02 && s > 0 ? unit(...v) : t; q.seg = arcThrough(...A, f.x + vx * f.r, f.y + vy * f.r, ...B); return; }
    const touch = (P, E, d) => { const nx = -d[1], ny = d[0], ex = E[0] - P[0], ey = E[1] - P[1], r = (ex * ex + ey * ey) / (2 * (nx * ex + ny * ey)); return { x: P[0] + nx * r, y: P[1] + ny * r, r: Math.abs(r) }; };
    const c0 = arcOf(q.p, 0, q.p.length - 1);
    let c = null;
    const held = !wrap && ((i === 0 && ta) || (i === n - 1 && tb)); // the end direction is given: only a curve can honour it
    if (held || (prev?.line && !prev.sharp && m?.line && !q.sharp)) { q.t = 'C'; return; }
    if (c0 && prev?.line && !prev.sharp) c = touch(A, B, [prev.line.dx, prev.line.dy]); else if (c0 && m?.line && !q.sharp) c = touch(B, A, [m.line.dx, m.line.dy]);
    if (c && q.p.slice(1, -1).every((s) => Math.abs(hyp(s[0] - c.x, s[1] - c.y) - c.r) <= o.tol * 1.2)) {
      const M = q.p[q.p.length >> 1], [vx, vy] = unit(M[0] - c.x, M[1] - c.y);
      q.circle = { ...c, turn: c0.turn }; q.seg = arcThrough(...A, c.x + vx * c.r, c.y + vy * c.r, ...B);
    } else if (!c) {
      q.seg = tryArc(q.p.slice(1, -1), A, B, o.tol * 2.6);
      if (q.seg?.t === 'A') { const e = arcCenter(...A, q.seg); q.circle = { x: e.cx, y: e.cy, r: e.rx, turn: q.seg.sweep ? 1 : -1 }; }
    }
    if (!q.circle) { q.t = 'C'; q.seg = null; }
  });
  // Curves take their end directions from the pieces they join.
  const dir = (q, at) => (q.line ? [q.line.dx, q.line.dy] : q.circle ? arcTangent(q.circle, at) : null);
  const path = { x: list[0].from[0], y: list[0].from[1], segs: [], corners: [] };
  if (wrap) path.closed = true;
  list.forEach((q, i) => {
    const prev = i ? list[i - 1] : wrap && n > 1 ? list[n - 1] : null, m = next(i);
    if (q.t === 'L') path.segs.push({ t: 'L', x: q.to[0], y: q.to[1] });
    else if (q.seg) path.segs.push(q.seg);
    else {
      const pts = [q.from, ...q.p.slice(1, -1), q.to];
      const t0 = (prev && !prev.sharp && dir(prev, q.from)) || q.t0, t1 = (m && !q.sharp && dir(m, q.to)) || q.t1;
      const s = oneCubic(pts, 0, pts.length - 1, t0, neg(t1), 60, 8);
      if (s.error <= o.tol * 1.25) path.segs.push(s.seg); else fitCubic(pts, t0, neg(t1), o.tol, o.reach, path.segs);
    }
    if (q.sharp) path.corners.push(path.segs.length - 1);
  });
  return path;
}

/** True when the path stays close to the points it was built from. */
export function follows(path, pts, limit) {
  const line = samplePath(path), n = line.length;
  for (let i = 0; i < pts.length; i += Math.max(1, Math.floor(pts.length / 300))) {
    const p = pts[i];
    let d = Infinity;
    for (let j = 1; j < n && d > limit; j++) {
      const a = line[j - 1], b = line[j], dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      d = Math.min(d, hyp(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t));
    }
    if (d > limit) return false;
  }
  return true;
}
/** Middle of the longest piece, the calmest place to cut a smooth loop open. */
export function calmPoint(pts, o) {
  const p = [...pts, pts[0]], list = choose(p, o.tol, o.reach, null, null);
  if (!list) return 0;
  const line = list.filter((q) => q.t === 'L').sort((a, b) => b.b - b.a - (a.b - a.a))[0];
  if (line) return (line.a + line.b) >> 1;
  return list.length > 1 ? list[0].b : 0;
}

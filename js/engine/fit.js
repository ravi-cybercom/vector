// Fits lines, circular arcs, cubic curves and whole shapes to boundary points.
import { arcThrough, cubicAt, samplePath } from './curves.js';
import { buildPath, calmPoint, follows } from './plan.js';

const hyp = Math.hypot;

/** Total-least-squares line through pts[a..b]. */
export function fitLine(pts, a, b) {
  let mx = 0, my = 0;
  const n = b - a + 1;
  for (let i = a; i <= b; i++) { mx += pts[i][0]; my += pts[i][1]; }
  mx /= n; my /= n;
  let xx = 0, xy = 0, yy = 0;
  for (let i = a; i <= b; i++) { const x = pts[i][0] - mx, y = pts[i][1] - my; xx += x * x; xy += x * y; yy += y * y; }
  const t = 0.5 * Math.atan2(2 * xy, xx - yy);
  let dx = Math.cos(t), dy = Math.sin(t);
  if (dx * (pts[b][0] - pts[a][0]) + dy * (pts[b][1] - pts[a][1]) < 0) { dx = -dx; dy = -dy; }
  return { x: mx, y: my, dx, dy };
}

function intersect(p, q) {
  const d = p.dx * q.dy - p.dy * q.dx;
  if (Math.abs(d) < 0.15) return null;
  const t = ((q.x - p.x) * q.dy - (q.y - p.y) * q.dx) / d;
  return [p.x + p.dx * t, p.y + p.dy * t];
}

/** Finds sharp corners. Returns [{i, x, y}] with x,y at the meeting point of both sides. */
export function findCorners(pts, closed, win, minAngle, keep = 0.62, slack = 3, arms = null) {
  const n = pts.length, at = (i) => pts[((i % n) + n) % n];
  if (n < 6) return [];
  const side = (i, dir, len) => {
    const out = [];
    let l = 0;
    for (let k = 1; k < n / 2; k++) {
      const j = i + dir * k;
      if (!closed && (j < 0 || j >= n)) break;
      const p = at(j), q = at(j - dir);
      l += hyp(p[0] - q[0], p[1] - q[1]);
      out.push(p);
      if (l >= len) break;
    }
    return l >= len * 0.55 && out.length > 1 ? out : null;
  };
  const angle = (i, len) => {
    const a = side(i, -1, len), b = side(i, 1, len);
    if (!a || !b) return null;
    a.reverse();
    const p = fitLine(a, 0, a.length - 1), q = fitLine(b, 0, b.length - 1);
    return { v: Math.acos(Math.max(-1, Math.min(1, p.dx * q.dx + p.dy * q.dy))), p, q };
  };
  const bend = (a) => { const l = fitLine(a, 0, a.length - 1); let e = 0; for (const p of a) e = Math.max(e, Math.abs((p[0] - l.x) * l.dy - (p[1] - l.y) * l.dx)); return e; };
  // The end of a narrow slot, whose sides run on side by side, is round and not a corner.
  const capped = (i) => {
    const gap = (len) => {
      const a = side(i, -1, len), b = side(i, 1, len);
      if (!a || !b) return Infinity;
      const p = a[a.length - 1], q = b[b.length - 1];
      return Math.min(...b.map((r) => hyp(r[0] - p[0], r[1] - p[1])), ...a.map((r) => hyp(r[0] - q[0], r[1] - q[1])));
    };
    const far = gap(arms.len * 1.5);
    return far < arms.slot && far < gap(arms.len * 0.8) * 1.45;
  };
  const big = pts.map((_, i) => angle(i, win)), cand = [];
  for (let i = 0; i < n; i++) {
    const A = big[i];
    if (!A || A.v < minAngle) continue;
    const s = angle(i, win * 0.5);
    // On a smooth bend the turn halves with the window; at a corner it stays.
    if (!s || (!arms && s.v < A.v * keep)) continue;
    // Among pixel steps, only a corner between two long straight sides is certain.
    if (arms) {
      // The tip itself is always blunted, so the sides are read from a little further out.
      const arm = (dir) => { const a = side(i, dir, arms.len)?.filter((p) => hyp(p[0] - pts[i][0], p[1] - pts[i][1]) > arms.from); return a?.length > 3 ? a : null; }, a = arm(-1), b = arm(1);
      if (!a || !b || bend(a) > arms.bend || bend(b) > arms.bend) continue;
      a.reverse();
      if (capped(i)) continue;
      A.p = fitLine(a, 0, a.length - 1); A.q = fitLine(b, 0, b.length - 1);
      A.v = Math.acos(Math.max(-1, Math.min(1, A.p.dx * A.q.dx + A.p.dy * A.q.dy)));
      if (A.v < minAngle) continue;
      // Blur takes only so much off a corner, more off an acute one. A tip further out than that is a round bend.
      // A pen line is seldom that sharp where it bends, so there the limit is lower.
      const m = a[a.length >> 1], r = b[b.length >> 1], line = arms.thin(m, -A.p.dy, A.p.dx) && arms.thin(r, -A.q.dy, A.q.dx);
      const X = intersect(A.p, A.q), most = (line ? arms.bent : arms.blunt) / Math.max(0.2, Math.cos(A.v / 2));
      if (!X || hyp(X[0] - pts[i][0], X[1] - pts[i][1]) > most) continue;
    }
    cand.push({ i, score: A.v + s.v, A });
  }
  cand.sort((a, b) => b.score - a.score);
  const picked = [];
  for (const c of cand) {
    const near = picked.some((q) => {
      let d = Math.abs(q.i - c.i);
      if (closed) d = Math.min(d, n - d);
      return d < 40 && hyp(at(q.i)[0] - at(c.i)[0], at(q.i)[1] - at(c.i)[1]) < win * 0.6;
    });
    if (near) continue;
    const X = intersect(c.A.p, c.A.q), p = pts[c.i];
    const ok = X && hyp(X[0] - p[0], X[1] - p[1]) < slack;
    picked.push({ i: c.i, x: ok ? X[0] : p[0], y: ok ? X[1] : p[1] });
  }
  return picked.sort((a, b) => a.i - b.i);
}

function maxLineError(pts, a, b) {
  const L = hyp(b[0] - a[0], b[1] - a[1]) || 1e-9, dx = (b[0] - a[0]) / L, dy = (b[1] - a[1]) / L;
  let e = 0, s = 0;
  for (const p of pts) { const d = (p[0] - a[0]) * dy - (p[1] - a[1]) * dx; e = Math.max(e, Math.abs(d)); s += d; }
  return { max: e, mean: -s / (pts.length || 1), nx: -dy, ny: dx, L };
}

export function tryArc(pts, a, b, tol) {
  const m = maxLineError(pts, a, b);
  if (pts.length < 5 || m.L < 1) return null;
  const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
  const err = (h) => {
    if (Math.abs(h) < 1e-4) return Infinity;
    const R = (m.L * m.L) / (8 * h) + h / 2, cx = mx + m.nx * (h - R), cy = my + m.ny * (h - R), r = Math.abs(R);
    let e = 0;
    for (const p of pts) e += (hyp(p[0] - cx, p[1] - cy) - r) ** 2;
    return e;
  };
  // Sagitta search, starting from the estimate a shallow arc would give.
  let best = m.mean * 1.5, be = err(best), step = Math.abs(best) * 0.5 + 0.1;
  const far = pts.reduce((q, p) => { const d = (p[0] - a[0]) * m.nx + (p[1] - a[1]) * m.ny; return Math.abs(d) > Math.abs(q) ? d : q; }, 0);
  if (err(far) < be) { best = far; be = err(far); }
  for (let k = 0; k < 40 && step > 1e-3; k++) {
    const u = err(best + step), v = err(best - step);
    if (u < be) { best += step; be = u; } else if (v < be) { best -= step; be = v; } else step /= 2;
  }
  const R = (m.L * m.L) / (8 * best) + best / 2, cx = mx + m.nx * (best - R), cy = my + m.ny * (best - R), r = Math.abs(R);
  if (r > m.L * 40) return null;
  for (const p of pts) if (Math.abs(hyp(p[0] - cx, p[1] - cy) - r) > tol) return null;
  return arcThrough(a[0], a[1], mx + m.nx * best, my + m.ny * best, b[0], b[1]);
}

function unit(x, y) { const l = hyp(x, y) || 1; return [x / l, y / l]; }

export function endTangent(pts, fromEnd, reach) {
  const n = pts.length, o = fromEnd ? pts[n - 1] : pts[0];
  let sx = 0, sy = 0;
  for (let k = 1; k < n; k++) {
    const p = fromEnd ? pts[n - 1 - k] : pts[k], dx = p[0] - o[0], dy = p[1] - o[1], d = hyp(dx, dy);
    sx += dx; sy += dy;
    if (d > reach) break;
  }
  return unit(sx, sy);
}

/** Least-squares cubic with fixed ends and end directions, after Schneider (1990). */
export function fitCubic(pts, t0, t1, tol, reach, out, depth = 0) {
  const n = pts.length, a = pts[0], b = pts[n - 1], L = hyp(b[0] - a[0], b[1] - a[1]);
  if (n <= 2 || depth > 24) {
    const k = L / 3;
    out.push({ t: 'C', x1: a[0] + t0[0] * k, y1: a[1] + t0[1] * k, x2: b[0] + t1[0] * k, y2: b[1] + t1[1] * k, x: b[0], y: b[1] });
    return;
  }
  const u = [0];
  for (let i = 1; i < n; i++) u.push(u[i - 1] + hyp(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const total = u[n - 1] || 1;
  for (let i = 0; i < n; i++) u[i] /= total;
  let seg, worst = 0, at = n >> 1;
  for (let iter = 0; iter < 6; iter++) {
    let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
    for (let i = 0; i < n; i++) {
      const t = u[i], s = 1 - t, b0 = s * s * s, b1 = 3 * t * s * s, b2 = 3 * t * t * s, b3 = t * t * t;
      const A = [t0[0] * b1, t0[1] * b1], B = [t1[0] * b2, t1[1] * b2];
      c00 += A[0] * A[0] + A[1] * A[1]; c01 += A[0] * B[0] + A[1] * B[1]; c11 += B[0] * B[0] + B[1] * B[1];
      const dx = pts[i][0] - (a[0] * (b0 + b1) + b[0] * (b2 + b3)), dy = pts[i][1] - (a[1] * (b0 + b1) + b[1] * (b2 + b3));
      x0 += A[0] * dx + A[1] * dy; x1 += B[0] * dx + B[1] * dy;
    }
    const det = c00 * c11 - c01 * c01;
    let al = det ? (x0 * c11 - x1 * c01) / det : 0, ar = det ? (c00 * x1 - c01 * x0) / det : 0;
    if (!(al > L * 0.02) || !(ar > L * 0.02) || al > total * 1.5 || ar > total * 1.5) al = ar = L / 3;
    seg = { t: 'C', x1: a[0] + t0[0] * al, y1: a[1] + t0[1] * al, x2: b[0] + t1[0] * ar, y2: b[1] + t1[1] * ar, x: b[0], y: b[1] };
    worst = 0;
    for (let i = 1; i < n - 1; i++) {
      const [x, y] = cubicAt(a[0], a[1], seg, u[i]), d = hyp(x - pts[i][0], y - pts[i][1]);
      if (d > worst) { worst = d; at = i; }
    }
    if (worst <= tol) { out.push(seg); return; }
    if (worst > tol * 6) break;
    for (let i = 1; i < n - 1; i++) {
      const t = u[i], s = 1 - t, [x, y] = cubicAt(a[0], a[1], seg, t);
      const d1x = 3 * (s * s * (seg.x1 - a[0]) + 2 * s * t * (seg.x2 - seg.x1) + t * t * (b[0] - seg.x2));
      const d1y = 3 * (s * s * (seg.y1 - a[1]) + 2 * s * t * (seg.y2 - seg.y1) + t * t * (b[1] - seg.y2));
      const d2x = 6 * (s * (seg.x2 - 2 * seg.x1 + a[0]) + t * (b[0] - 2 * seg.x2 + seg.x1));
      const d2y = 6 * (s * (seg.y2 - 2 * seg.y1 + a[1]) + t * (b[1] - 2 * seg.y2 + seg.y1));
      const ex = x - pts[i][0], ey = y - pts[i][1], den = d1x * d1x + d1y * d1y + ex * d2x + ey * d2y;
      if (Math.abs(den) > 1e-9) u[i] = Math.min(1, Math.max(0, t - (ex * d1x + ey * d1y) / den));
    }
  }
  at = Math.max(1, Math.min(n - 2, at));
  // Direction at the split comes from points on both sides, so the join stays smooth.
  let i0 = at, i1 = at;
  while (i0 > 0 && hyp(pts[i0][0] - pts[at][0], pts[i0][1] - pts[at][1]) < reach) i0--;
  while (i1 < n - 1 && hyp(pts[i1][0] - pts[at][0], pts[i1][1] - pts[at][1]) < reach) i1++;
  const m = i1 - i0 >= 2 ? fitLine(pts, i0, i1) : { dx: pts[i1][0] - pts[i0][0], dy: pts[i1][1] - pts[i0][1] };
  const c = unit(m.dx, m.dy);
  fitCubic(pts.slice(0, at + 1), t0, [-c[0], -c[1]], tol, reach, out, depth + 1);
  fitCubic(pts.slice(at), c, t1, tol, reach, out, depth + 1);
}

/** Fits one corner-free stretch. ta/tb are optional fixed end directions (both pointing inward). */
export function fitPiece(pts, tol, reach, ta, tb, arcs = true, skipA = 1.6, skipB = 1.6) {
  const a = pts[0], b = pts[pts.length - 1];
  // Points right beside a corner are rounded off by anti-aliasing; ignore them.
  let inner = pts.slice(1, -1).filter((p) => hyp(p[0] - a[0], p[1] - a[1]) > skipA && hyp(p[0] - b[0], p[1] - b[1]) > skipB);
  if (inner.length < 3) inner = pts.slice(1, -1).filter((p) => hyp(p[0] - a[0], p[1] - a[1]) > 1 && hyp(p[0] - b[0], p[1] - b[1]) > 1);
  const same = hyp(a[0] - b[0], a[1] - b[1]) < 1e-6;
  if (!same && maxLineError(inner, a, b).max <= tol) return [{ t: 'L', x: b[0], y: b[1] }];
  if (!same && arcs) { const s = tryArc(inner, a, b, tol); if (s) return [s]; }
  const q = [a, ...inner, b], out = [];
  if (q.length === 2) return [{ t: 'L', x: b[0], y: b[1] }];
  fitCubic(q, ta || endTangent(q, false, reach), tb || endTangent(q, true, reach), tol, reach, out);
  let x = a[0], y = a[1];
  return out.map((s) => {
    const L = hyp(s.x - x, s.y - y) || 1, d = (px, py) => Math.abs((px - x) * (s.y - y) - (py - y) * (s.x - x)) / L;
    const flat = d(s.x1, s.y1) < tol * 0.25 && d(s.x2, s.y2) < tol * 0.25;
    x = s.x; y = s.y;
    return flat ? { t: 'L', x, y } : s;
  });
}

/** Evens out wobble with a local parabola, which keeps bends as tight as they are. */
export function smooth(pts, reach, closed) {
  const n = pts.length;
  let len = 0;
  for (let i = 1; i < n; i++) len += hyp(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  const most = Math.min(Math.round((reach * n) / (len || 1)), Math.floor((n - 1) / (closed ? 6 : 2)));
  if (most < 2) return pts;
  return pts.map((p, i) => {
    const m = closed ? most : Math.min(most, i, n - 1 - i);
    if (m < 2) return p;
    let x = 0, y = 0, s = 0;
    for (let j = -m; j <= m; j++) { const q = pts[(i + j + n) % n], w = 3 * m * m + 3 * m - 1 - 5 * j * j; x += q[0] * w; y += q[1] * w; s += w; }
    return [x / s, y / s];
  });
}

/**
 * Finds the calmest course that stays within `most` of every point. Pixel steps are smaller
 * than that and disappear; bends and shapes are larger and stay.
 */
export function steady(pts, { reach, near, most, limit }, closed) {
  const n = pts.length, fine = smooth(pts, near, closed), wide = smooth(pts, reach, closed);
  let q = pts;
  for (let k = 0; k < 10; k++) q = smooth(q, reach, closed).map((p, i) => {
    const dx = p[0] - pts[i][0], dy = p[1] - pts[i][1], d = hyp(dx, dy);
    return d > most ? [pts[i][0] + (dx / d) * most, pts[i][1] + (dy / d) * most] : p;
  });
  q = smooth(q, near * 1.5, closed);
  // Small shapes would lose their form to so long a view: there only the fine smoothing counts.
  const off = wide.map((p, i) => hyp(p[0] - fine[i][0], p[1] - fine[i][1])), r = Math.round(reach * 0.6);
  return q.map((p, i) => {
    let far = 0;
    for (let j = -r; j <= r; j++) { const k = closed ? (((i + j) % n) + n) % n : i + j; if (k >= 0 && k < n && off[k] > far) far = off[k]; }
    const f = Math.min(1, Math.max(0, (limit - far) / (limit * 0.3)));
    return [fine[i][0] + (p[0] - fine[i][0]) * f, fine[i][1] + (p[1] - fine[i][1]) * f];
  });
}
/** Leaves out the blunted points beside a corner, which would bend the sides on their way to the tip. */
const trim = (run, o) => {
  if (!o.arms) return run;
  const a = run[0], b = run[run.length - 1], near = (p, q) => hyp(p[0] - q[0], p[1] - q[1]) < o.arms.from, out = run.filter((p, i) => !i || i === run.length - 1 || (!(a.tip && near(p, a)) && !(b.tip && near(p, b))));
  return out.length > 4 ? out : run;
};
const tip = (c) => Object.assign([c.x, c.y], { tip: true });
const calm = (pts, o, closed) => (o.steady ? steady(pts, o.steady, closed) : smooth(pts, o.smooth, closed));

/** Fits an open run of points: corners first, then the stretches between them. */
export function fitOpen(pts, o, ta, tb) {
  const cs = findCorners(pts, false, o.win, o.cornerAngle, o.keep, o.slack, o.arms);
  if (o.plan) {
    const at = [{ i: 0, x: pts[0][0], y: pts[0][1] }, ...cs, { i: pts.length - 1, x: pts[pts.length - 1][0], y: pts[pts.length - 1][1] }];
    const runs = at.slice(1).map((e, k) => calm(trim([k ? tip(at[k]) : [at[k].x, at[k].y], ...pts.slice(at[k].i + 1, e.i), k < cs.length ? tip(e) : [e.x, e.y]], o), o));
    const p = buildPath(runs, o, { ta, tb, skipA: o.nodeSkip, skipB: o.nodeSkip });
    if (p && follows(p, runs.flat(), o.tol * 2.5)) return p;
  }
  const path = { x: pts[0][0], y: pts[0][1], segs: [], corners: [] };
  let from = 0, start = pts[0];
  for (let k = 0; k <= cs.length; k++) {
    const c = cs[k], end = c ? [c.x, c.y] : pts[pts.length - 1], to = c ? c.i : pts.length - 1;
    path.segs.push(...fitPiece(calm([start, ...pts.slice(from + 1, to), end], o), o.tol, o.reach, k === 0 ? ta : null, c ? null : tb, o.arcs, k === 0 ? o.nodeSkip : undefined, c ? undefined : o.nodeSkip));
    if (c) { path.corners.push(path.segs.length - 1); start = end; from = c.i; }
  }
  return path;
}

export function fitClosed(pts, o) {
  const n = pts.length, cs = findCorners(pts, true, o.win, o.cornerAngle, o.keep, o.slack, o.arms);
  if (!cs.length) {
    pts = calm(pts, o, true);
    if (o.plan) {
      const s = calmPoint(pts, o), run = [...pts.slice(s), ...pts.slice(0, s)], m = fitLine([...run.slice(-5), ...run.slice(0, 6)], 0, Math.min(10, 2 * n - 1));
      const p = buildPath([[...run, run[0]]], o, { loop: true, ta: [m.dx, m.dy], tb: [-m.dx, -m.dy] });
      if (p && follows(p, pts, o.tol * 2.5)) return p;
    }
    const wrap = [...pts.slice(-6), ...pts.slice(0, 7)], m = fitLine(wrap, 0, wrap.length - 1);
    const segs = fitPiece([...pts, pts[0]], o.tol, o.reach, [m.dx, m.dy], [-m.dx, -m.dy], false);
    return { x: pts[0][0], y: pts[0][1], segs, corners: [], closed: true };
  }
  const runs = cs.map((c, k) => {
    const d = cs[(k + 1) % cs.length], run = [tip(c)], stop = k === cs.length - 1 ? d.i + n : d.i;
    for (let i = c.i + 1; i < stop; i++) run.push(pts[i % n]);
    run.push(tip(d));
    return calm(trim(run, o), o);
  });
  if (o.plan) { const p = buildPath(runs, o, { closed: true }); if (p && follows(p, runs.flat(), o.tol * 2.5)) return p; }
  const path = { x: cs[0].x, y: cs[0].y, segs: [], corners: [], closed: true };
  for (let k = 0; k < cs.length; k++) {
    path.segs.push(...fitPiece(runs[k], o.tol, o.reach, null, null, o.arcs));
    path.corners.push(path.segs.length - 1);
  }
  return path;
}

// ---- Whole shapes -------------------------------------------------------

function moments(p) {
  let A = 0, cx = 0, cy = 0, xx = 0, yy = 0, xy = 0;
  const [ox, oy] = p[0], n = p.length;
  for (let i = 0; i < n; i++) {
    const x0 = p[i][0] - ox, y0 = p[i][1] - oy, q = p[(i + 1) % n], x1 = q[0] - ox, y1 = q[1] - oy, c = x0 * y1 - x1 * y0;
    A += c; cx += (x0 + x1) * c; cy += (y0 + y1) * c;
    xx += (x0 * x0 + x0 * x1 + x1 * x1) * c; yy += (y0 * y0 + y0 * y1 + y1 * y1) * c;
    xy += (x0 * y1 + 2 * x0 * y0 + 2 * x1 * y1 + x1 * y0) * c;
  }
  A /= 2;
  if (Math.abs(A) < 1e-6) return null;
  cx /= 6 * A; cy /= 6 * A;
  return { A: Math.abs(A), sign: Math.sign(A), cx: cx + ox, cy: cy + oy, xx: xx / (12 * A) - cx * cx, yy: yy / (12 * A) - cy * cy, xy: xy / (24 * A) - cx * cy };
}

/** Path for a recognised shape; `cw` true means positive (clockwise on screen) direction. */
export function primPath(s, cw = true) {
  const deg = ((s.rot || 0) * Math.PI) / 180, c = Math.cos(deg), n = Math.sin(deg);
  const m = (x, y) => [s.cx + c * x - n * y, s.cy + n * x + c * y];
  const p = { closed: true, prim: s, corners: [], segs: [] };
  if (s.kind === 'circle' || s.kind === 'ellipse') {
    const rx = s.kind === 'circle' ? s.r : s.rx, ry = s.kind === 'circle' ? s.r : s.ry;
    [p.x, p.y] = m(rx, 0);
    const q = cw ? [[0, ry], [-rx, 0], [0, -ry], [rx, 0]] : [[0, -ry], [-rx, 0], [0, ry], [rx, 0]];
    for (const [a, b] of q) { const [x, y] = m(a, b); p.segs.push({ t: 'A', rx, ry, rot: s.rot || 0, large: 0, sweep: cw ? 1 : 0, x, y }); }
    return p;
  }
  let v;
  if (s.kind === 'rect') {
    const X = s.w / 2, Y = s.h / 2, r = s.r || 0;
    if (r) {
      [p.x, p.y] = m(-X + r, -Y);
      const line = (a, b) => { const [x, y] = m(a, b), l = p.segs[p.segs.length - 1] || p; if (hyp(l.x - x, l.y - y) > 1e-3) p.segs.push({ t: 'L', x, y }); };
      const arc = (a, b) => { const [x, y] = m(a, b); p.segs.push({ t: 'A', rx: r, ry: r, rot: 0, large: 0, sweep: 1, x, y }); };
      line(X - r, -Y); arc(X, -Y + r); line(X, Y - r); arc(X - r, Y); line(-X + r, Y); arc(-X, Y - r); line(-X, -Y + r); arc(-X + r, -Y);
      return cw ? p : rev(p);
    }
    v = [[-X, -Y], [X, -Y], [X, Y], [-X, Y]];
  } else {
    const k = s.inner ? s.n * 2 : s.n;
    v = Array.from({ length: k }, (_, i) => { const a = (i * 2 * Math.PI) / k, r = s.inner && i % 2 ? s.inner : s.r; return [r * Math.cos(a), r * Math.sin(a)]; });
  }
  if (!cw) v = [v[0], ...v.slice(1).reverse()];
  [p.x, p.y] = m(...v[0]);
  for (let i = 1; i <= v.length; i++) { const [x, y] = m(...v[i % v.length]); p.segs.push({ t: 'L', x, y }); p.corners.push(i - 1); }
  return p;
}
function rev(p) {
  const pts = [[p.x, p.y], ...p.segs.map((s) => [s.x, s.y])], segs = [];
  for (let i = p.segs.length - 1; i >= 0; i--) { const s = p.segs[i]; segs.push({ ...s, ...(s.t === 'A' ? { sweep: s.sweep ? 0 : 1 } : {}), x: pts[i][0], y: pts[i][1] }); }
  return { ...p, segs };
}

/** Recognises circles, ellipses and (rounded, rotated) rectangles. */
export function fitShape(pts, tol) {
  const m = moments(pts);
  if (!m || m.A < 12) return null;
  const tr = (m.xx + m.yy) / 2, df = hyp((m.xx - m.yy) / 2, m.xy), ax = 2 * Math.sqrt(tr + df), bx = 2 * Math.sqrt(Math.max(1e-9, tr - df));
  const phi = 0.5 * Math.atan2(2 * m.xy, m.xx - m.yy);
  const cw = m.sign > 0;
  // Allow a touch more error than for curves: a true shape is worth it.
  const lim = Math.min(tol * 1.15, bx * 0.14);
  {
    const r = Math.sqrt(ax * bx);
    if (ax / bx < 1.12 && pts.every((p) => Math.abs(hyp(p[0] - m.cx, p[1] - m.cy) - r) <= lim)) return primPath({ kind: 'circle', cx: m.cx, cy: m.cy, r }, cw);
    const c = Math.cos(phi), s = Math.sin(phi);
    const ok = pts.every((p) => {
      const x = (p[0] - m.cx) * c + (p[1] - m.cy) * s, y = -(p[0] - m.cx) * s + (p[1] - m.cy) * c;
      const g = hyp(x / ax, y / bx), gr = hyp(x / (ax * ax), y / (bx * bx)) / (g || 1);
      return Math.abs(g - 1) / (gr || 1) <= lim;
    });
    if (ok) return primPath({ kind: 'ellipse', cx: m.cx, cy: m.cy, rx: ax, ry: bx, rot: (phi * 180) / Math.PI }, cw);
  }
  let sx = 0, sy = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) { const p = pts[i], q = pts[(i + 3) % n], dx = q[0] - p[0], dy = q[1] - p[1], l = hyp(dx, dy), a = 4 * Math.atan2(dy, dx); sx += l * Math.cos(a); sy += l * Math.sin(a); }
  const raw = Math.atan2(sy, sx) / 4;
  for (const th of Math.abs(raw) < 0.03 ? [0, raw] : [raw]) {
    const c = Math.cos(th), s = Math.sin(th);
    const loc = pts.map((p) => [(p[0] - m.cx) * c + (p[1] - m.cy) * s, -(p[0] - m.cx) * s + (p[1] - m.cy) * c]);
    const hi = (k, d) => { const v = loc.map((p) => p[k] * d).sort((a, b) => b - a), o = loc.filter((p) => p[k] * d > v[0] - Math.max(0.6, tol)); return (d * o.reduce((q, p) => q + p[k] * d, 0)) / o.length; };
    const x0 = hi(0, -1), x1 = hi(0, 1), y0 = hi(1, -1), y1 = hi(1, 1), w = x1 - x0, h = y1 - y0;
    if (w < 3 || h < 3) return null;
    let r = Math.min(Math.sqrt(Math.max(0, (w * h - m.A) / (4 - Math.PI))), Math.min(w, h) / 2);
    if (r < tol * 3.7) r = 0; // That small is just edge blur.
    const ox = (x0 + x1) / 2, oy = (y0 + y1) / 2;
    const ok = loc.every((p) => {
      const qx = Math.abs(p[0] - ox) - w / 2 + r, qy = Math.abs(p[1] - oy) - h / 2 + r;
      const d = hyp(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
      const nearCorner = !r && qx > -2 && qy > -2;
      return Math.abs(d) <= (nearCorner ? Math.max(tol, 1.3) : tol);
    });
    if (ok) return primPath({ kind: 'rect', cx: m.cx + ox * c - oy * s, cy: m.cy + ox * s + oy * c, w, h, r, rot: (th * 180) / Math.PI }, cw);
  }
  return null;
}

/** Snaps an all-straight outline to a regular polygon or star when it is one. */
export function fitStar(path, tol) {
  const n = path.segs.length;
  if (n < 3 || n > 16 || n === 4 || path.segs.some((s) => s.t !== 'L')) return null;
  const v = path.segs.map((s) => [s.x, s.y]);
  const cx = v.reduce((a, p) => a + p[0], 0) / n, cy = v.reduce((a, p) => a + p[1], 0) / n;
  const rad = v.map((p) => hyp(p[0] - cx, p[1] - cy)), avg = (a) => a.reduce((p, q) => p + q, 0) / a.length;
  const area = v.reduce((a, p, i) => { const q = v[(i + 1) % n]; return a + p[0] * q[1] - q[0] * p[1]; }, 0);
  let s;
  const e = avg(rad.filter((_, i) => i % 2 === 0)), o = avg(rad.filter((_, i) => i % 2));
  const star = n >= 6 && n % 2 === 0 && Math.abs(e - o) > tol * 3;
  const first = star && o > e ? 1 : 0, dir = area > 0 ? 1 : -1;
  // Average the rotation over every vertex.
  let c = 0, q = 0;
  for (let i = 0; i < n; i++) { const p = v[(i + first) % n], a = Math.atan2(p[1] - cy, p[0] - cx) - (dir * i * 2 * Math.PI) / n; c += Math.cos(a); q += Math.sin(a); }
  const rot = (Math.atan2(q, c) * 180) / Math.PI;
  if (star) s = { kind: 'star', n: n / 2, r: Math.max(e, o), inner: Math.min(e, o), cx, cy, rot };
  else s = { kind: 'polygon', n, r: avg(rad), cx, cy, rot };
  const p = primPath(s, area > 0), w = p.segs.map((k) => [k.x, k.y]);
  return v.every((a) => w.some((b) => hyp(a[0] - b[0], a[1] - b[1]) < tol * 2.2)) ? p : null;
}

/** Finds a mirror axis; returns the points averaged with their mirror image, or null. */
function mirror(pts, tol) {
  const N = 160, len = [0], n = pts.length;
  for (let i = 1; i <= n; i++) len.push(len[i - 1] + hyp(pts[i % n][0] - pts[i - 1][0], pts[i % n][1] - pts[i - 1][1]));
  const L = len[n], z = [];
  for (let k = 0, i = 0; k < N; k++) {
    const d = (k * L) / N;
    while (len[i + 1] < d) i++;
    const f = (d - len[i]) / (len[i + 1] - len[i] || 1), a = pts[i], b = pts[(i + 1) % n];
    z.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
  }
  const m = moments(pts);
  if (!m) return null;
  let bk = -1, bv = 0, br = 0, bi = 0;
  for (let k = 0; k < N; k++) {
    let re = 0, im = 0;
    for (let j = 0; j < N; j++) {
      const a = z[j], b = z[(k - j + N) % N], ax = a[0] - m.cx, ay = a[1] - m.cy, bx = b[0] - m.cx, by = b[1] - m.cy;
      re += ax * bx - ay * by; im += ax * by + ay * bx;
    }
    const v = hyp(re, im);
    if (v > bv) { bv = v; bk = k; br = re; bi = im; }
  }
  if (bk < 0) return null;
  let phi = Math.atan2(bi, br) / 2;
  for (const snap of [0, Math.PI / 2, -Math.PI / 2]) if (Math.abs(phi - snap) < 0.02) phi = snap;
  const c2 = Math.cos(2 * phi), s2 = Math.sin(2 * phi);
  const flip = (p) => { const x = p[0] - m.cx, y = p[1] - m.cy; return [m.cx + c2 * x + s2 * y, m.cy + s2 * x - c2 * y]; };
  // Every mirrored point must land on the outline.
  for (const p of z) {
    const q = flip(p);
    let d = Infinity;
    for (let j = 0; j < n && d > tol; j++) {
      const a = pts[j], b = pts[(j + 1) % n], dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      d = Math.min(d, hyp(q[0] - a[0] - dx * t, q[1] - a[1] - dy * t));
    }
    if (d > tol) return null;
  }
  return { phi, cx: m.cx, cy: m.cy, flip };
}

/** Fits half of a mirror-symmetric outline and reflects it, so both sides match exactly. */
export function fitSymmetric(pts, o) {
  const m = mirror(pts, (o.whole ?? o.tol) * 0.8);
  if (!m) return null;
  const n = pts.length, nx = -Math.sin(m.phi), ny = Math.cos(m.phi), side = (p) => (p[0] - m.cx) * nx + (p[1] - m.cy) * ny;
  const cross = [];
  for (let i = 0; i < n; i++) { const a = side(pts[i]), b = side(pts[(i + 1) % n]); if (a <= 0 !== b <= 0) cross.push(i); }
  if (cross.length !== 2) return null;
  const hit = (i) => { const a = pts[i], b = pts[(i + 1) % n], f = side(a) / (side(a) - side(b)); return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]; };
  const run = [hit(cross[0])];
  for (let i = cross[0] + 1; i <= cross[1]; i++) run.push(pts[i]);
  run.push(hit(cross[1]));
  if (run.length < 8) return null;
  // At the axis the outline is either smooth (square to the axis) or a corner on it.
  const ends = [false, true].map((e) => {
    const near = e ? run.slice(-7, -1).reverse() : run.slice(1, 7), l = fitLine(near, 0, near.length - 1), sq = Math.abs(l.dx * nx + l.dy * ny);
    const p = e ? run[run.length - 1] : run[0];
    if (sq > 0.9) { const d = side(near[0]) > 0 ? 1 : -1; return { p, t: [nx * d, ny * d], corner: false }; }
    const den = l.dx * nx + l.dy * ny, f = -side([l.x, l.y]) / den, x = [l.x + l.dx * f, l.y + l.dy * f];
    return { p: Number.isFinite(f) && hyp(x[0] - p[0], x[1] - p[1]) < 3 ? x : p, t: null, corner: true };
  });
  run[0] = ends[0].p; run[run.length - 1] = ends[1].p;
  const half = fitOpen(run, o, ends[0].t, ends[1].t), back = [], pt = [[half.x, half.y], ...half.segs.map((s) => [s.x, s.y])];
  for (let i = half.segs.length - 1; i >= 0; i--) {
    const s = half.segs[i], [x, y] = i ? m.flip(pt[i]) : pt[0];
    if (s.t === 'C') { const [x1, y1] = m.flip([s.x2, s.y2]), [x2, y2] = m.flip([s.x1, s.y1]); back.push({ t: 'C', x1, y1, x2, y2, x, y }); }
    else back.push({ ...s, x, y }); // Reversing and mirroring an arc cancel out.
  }
  const h = half.segs.length, path = { x: half.x, y: half.y, closed: true, symmetric: true, segs: [...half.segs, ...back], corners: [...half.corners] };
  if (ends[1].corner) path.corners.push(h - 1);
  for (const c of [...half.corners].reverse()) path.corners.push(2 * h - 2 - c);
  if (ends[0].corner) path.corners.push(2 * h - 1);
  return path;
}

export const pathArea = (p) => { const m = moments(samplePath(p)); return m ? m.A * m.sign : 0; };

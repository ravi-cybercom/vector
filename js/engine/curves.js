// Path segments and geometry. A path is a start point plus segments:
//   {t:'L',x,y}  {t:'Q',x1,y1,x,y}  {t:'C',x1,y1,x2,y2,x,y}  {t:'A',rx,ry,rot,large,sweep,x,y}
// Arcs use SVG's endpoint form; rot is in degrees.

export const clonePath = (p) => ({ ...p, segs: p.segs.map((s) => ({ ...s })) });

export function reversePath(p) {
  const pts = [[p.x, p.y], ...p.segs.map((s) => [s.x, s.y])], segs = [];
  for (let i = p.segs.length - 1; i >= 0; i--) {
    const s = p.segs[i], [x, y] = pts[i];
    if (s.t === 'L') segs.push({ t: 'L', x, y });
    else if (s.t === 'Q') segs.push({ t: 'Q', x1: s.x1, y1: s.y1, x, y });
    else if (s.t === 'C') segs.push({ t: 'C', x1: s.x2, y1: s.y2, x2: s.x1, y2: s.y1, x, y });
    else segs.push({ ...s, sweep: s.sweep ? 0 : 1, x, y });
  }
  const [x, y] = pts[pts.length - 1];
  return { ...p, x, y, segs };
}

/** Scale (sx, sy) then translate. Non-uniform scaling needs arcs converted first. */
export function transformPath(p, sx, sy, tx = 0, ty = 0) {
  return {
    ...p, x: p.x * sx + tx, y: p.y * sy + ty,
    segs: p.segs.map((s) => {
      const o = { ...s, x: s.x * sx + tx, y: s.y * sy + ty };
      if ('x1' in s) { o.x1 = s.x1 * sx + tx; o.y1 = s.y1 * sy + ty; }
      if ('x2' in s) { o.x2 = s.x2 * sx + tx; o.y2 = s.y2 * sy + ty; }
      if (s.t === 'A') { o.rx = s.rx * Math.abs(sx); o.ry = s.ry * Math.abs(sx); }
      return o;
    }),
  };
}

/** SVG endpoint arc to centre form. Angles in radians. */
export function arcCenter(x0, y0, s) {
  const phi = (s.rot * Math.PI) / 180, c = Math.cos(phi), n = Math.sin(phi);
  const dx = (x0 - s.x) / 2, dy = (y0 - s.y) / 2;
  const X = c * dx + n * dy, Y = -n * dx + c * dy;
  let { rx, ry } = s;
  const L = (X / rx) ** 2 + (Y / ry) ** 2;
  if (L > 1) { rx *= Math.sqrt(L); ry *= Math.sqrt(L); }
  const num = rx * rx * ry * ry - rx * rx * Y * Y - ry * ry * X * X;
  const k = (s.large === s.sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / (rx * rx * Y * Y + ry * ry * X * X || 1)));
  const CX = (k * rx * Y) / ry, CY = (-k * ry * X) / rx;
  const a0 = Math.atan2((Y - CY) / ry, (X - CX) / rx), a1 = Math.atan2((-Y - CY) / ry, (-X - CX) / rx);
  let da = a1 - a0;
  if (s.sweep && da < 0) da += 2 * Math.PI;
  if (!s.sweep && da > 0) da -= 2 * Math.PI;
  return { cx: c * CX - n * CY + (x0 + s.x) / 2, cy: n * CX + c * CY + (y0 + s.y) / 2, rx, ry, phi, a0, da };
}

export function arcToCubics(x0, y0, s) {
  const { cx, cy, rx, ry, phi, a0, da } = arcCenter(x0, y0, s);
  const n = Math.max(1, Math.ceil(Math.abs(da) / (Math.PI / 2) - 1e-6)), d = da / n;
  const k = (4 / 3) * Math.tan(d / 4), c = Math.cos(phi), q = Math.sin(phi);
  const map = (u, v) => [cx + c * rx * u - q * ry * v, cy + q * rx * u + c * ry * v];
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = a0 + d * i, b = a + d;
    const [x1, y1] = map(Math.cos(a) - k * Math.sin(a), Math.sin(a) + k * Math.cos(a));
    const [x2, y2] = map(Math.cos(b) + k * Math.sin(b), Math.sin(b) - k * Math.cos(b));
    const [x, y] = i === n - 1 ? [s.x, s.y] : map(Math.cos(b), Math.sin(b));
    out.push({ t: 'C', x1, y1, x2, y2, x, y });
  }
  return out;
}

export function splitCubic(x0, y0, s, t = 0.5) {
  const m = (a, b) => a + (b - a) * t;
  const ax = m(x0, s.x1), ay = m(y0, s.y1), bx = m(s.x1, s.x2), by = m(s.y1, s.y2), cx = m(s.x2, s.x), cy = m(s.y2, s.y);
  const dx = m(ax, bx), dy = m(ay, by), ex = m(bx, cx), ey = m(by, cy), x = m(dx, ex), y = m(dy, ey);
  return [{ t: 'C', x1: ax, y1: ay, x2: dx, y2: dy, x, y }, { t: 'C', x1: ex, y1: ey, x2: cx, y2: cy, x: s.x, y: s.y }];
}

export function cubicAt(x0, y0, s, t) {
  const u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  return [a * x0 + b * s.x1 + c * s.x2 + d * s.x, a * y0 + b * s.y1 + c * s.y2 + d * s.y];
}

function cubicFlat(x0, y0, s) {
  // Standard bound on the distance between a cubic and its chord.
  const ux = 3 * s.x1 - 2 * x0 - s.x, uy = 3 * s.y1 - 2 * y0 - s.y;
  const vx = 3 * s.x2 - 2 * s.x - x0, vy = 3 * s.y2 - 2 * s.y - y0;
  return Math.sqrt((Math.max(ux * ux, vx * vx) + Math.max(uy * uy, vy * vy)) / 16);
}

function cubicToLines(x0, y0, s, tol, out, depth = 0) {
  if (depth > 12 || cubicFlat(x0, y0, s) <= tol) { out.push({ t: 'L', x: s.x, y: s.y }); return; }
  const [a, b] = splitCubic(x0, y0, s);
  cubicToLines(x0, y0, a, tol, out, depth + 1);
  cubicToLines(a.x, a.y, b, tol, out, depth + 1);
}

function cubicToQuads(x0, y0, s, tol, out, depth = 0) {
  const ex = s.x - 3 * s.x2 + 3 * s.x1 - x0, ey = s.y - 3 * s.y2 + 3 * s.y1 - y0;
  if (depth > 10 || (Math.sqrt(3) / 36) * Math.hypot(ex, ey) <= tol) {
    out.push({ t: 'Q', x1: (3 * (s.x1 + s.x2) - x0 - s.x) / 4, y1: (3 * (s.y1 + s.y2) - y0 - s.y) / 4, x: s.x, y: s.y });
    return;
  }
  const [a, b] = splitCubic(x0, y0, s);
  cubicToQuads(x0, y0, a, tol, out, depth + 1);
  cubicToQuads(a.x, a.y, b, tol, out, depth + 1);
}

/** Circle through three points, or null when they are in a line. */
export function circle3(ax, ay, bx, by, cx, cy) {
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-9) return null;
  const A = ax * ax + ay * ay, B = bx * bx + by * by, C = cx * cx + cy * cy;
  const x = (A * (by - cy) + B * (cy - ay) + C * (ay - by)) / d, y = (A * (cx - bx) + B * (ax - cx) + C * (bx - ax)) / d;
  return { x, y, r: Math.hypot(ax - x, ay - y) };
}

/** Arc segment from (x0,y0) through (mx,my) to (x1,y1). */
export function arcThrough(x0, y0, mx, my, x1, y1) {
  const c = circle3(x0, y0, mx, my, x1, y1);
  if (!c || c.r > 1e5) return { t: 'L', x: x1, y: y1 };
  const cross = (x1 - x0) * (my - y0) - (y1 - y0) * (mx - x0);
  const sweep = cross < 0 ? 1 : 0;
  const sag = Math.abs(cross) / (Math.hypot(x1 - x0, y1 - y0) || 1);
  return { t: 'A', rx: c.r, ry: c.r, rot: 0, large: sag > c.r ? 1 : 0, sweep, x: x1, y: y1 };
}

function cubicToArcs(x0, y0, s, tol, out, depth = 0) {
  if (cubicFlat(x0, y0, s) <= tol * 0.5) { out.push({ t: 'L', x: s.x, y: s.y }); return; }
  const [mx, my] = cubicAt(x0, y0, s, 0.5), c = circle3(x0, y0, mx, my, s.x, s.y);
  let ok = !!c;
  if (c) for (const t of [0.12, 0.25, 0.38, 0.62, 0.75, 0.88]) {
    const [x, y] = cubicAt(x0, y0, s, t);
    if (Math.abs(Math.hypot(x - c.x, y - c.y) - c.r) > tol) { ok = false; break; }
  }
  if (ok || depth > 9) { out.push(arcThrough(x0, y0, mx, my, s.x, s.y)); return; }
  const [a, b] = splitCubic(x0, y0, s);
  cubicToArcs(x0, y0, a, tol, out, depth + 1);
  cubicToArcs(a.x, a.y, b, tol, out, depth + 1);
}

/**
 * Rewrites a path using only the allowed curve types.
 * @param {{quad:boolean,cubic:boolean,circular:boolean,elliptical:boolean,arcFit?:boolean}} allow
 * @param {number} tol largest error, in path units, when a curve must be approximated
 */
export function convertPath(p, allow, tol) {
  const segs = [];
  let x = p.x, y = p.y;
  const cubic = (s) => {
    if (allow.cubic) segs.push(s);
    else if (allow.quad) cubicToQuads(x, y, s, tol, segs);
    else if (allow.arcFit && allow.circular) cubicToArcs(x, y, s, tol, segs);
    else cubicToLines(x, y, s, tol, segs);
  };
  for (const s of p.segs) {
    if (s.t === 'L') segs.push(s);
    else if (s.t === 'Q') {
      if (allow.quad) segs.push(s);
      else cubic({ t: 'C', x1: x + (2 / 3) * (s.x1 - x), y1: y + (2 / 3) * (s.y1 - y), x2: s.x + (2 / 3) * (s.x1 - s.x), y2: s.y + (2 / 3) * (s.y1 - s.y), x: s.x, y: s.y });
    } else if (s.t === 'C') cubic(s);
    else {
      const round = Math.abs(s.rx - s.ry) < 1e-6 * s.rx;
      if (round ? allow.circular || allow.elliptical : allow.elliptical) segs.push(s);
      else for (const c of arcToCubics(x, y, s)) { cubic(c); x = c.x; y = c.y; }
    }
    x = s.x; y = s.y;
  }
  return { ...p, segs };
}

/** Points along a path, for hit tests, areas and checks. */
export function samplePath(p, tol = 0.2) {
  const q = convertPath(p, {}, tol);
  return [[p.x, p.y], ...q.segs.map((s) => [s.x, s.y])];
}

/** Unit direction leaving the start of segment s, or arriving at its end. */
export function tangent(x0, y0, s, atEnd) {
  if (s.t === 'A') { const c = arcToCubics(x0, y0, s); if (!atEnd) return tangent(x0, y0, c[0], false); const n = c.length; return tangent(n > 1 ? c[n - 2].x : x0, n > 1 ? c[n - 2].y : y0, c[n - 1], true); }
  const pts = [[x0, y0]];
  if ('x1' in s) pts.push([s.x1, s.y1]);
  if ('x2' in s) pts.push([s.x2, s.y2]);
  pts.push([s.x, s.y]);
  if (atEnd) pts.reverse();
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - pts[0][0], dy = pts[i][1] - pts[0][1], l = Math.hypot(dx, dy);
    if (l > 1e-6) return atEnd ? [-dx / l, -dy / l] : [dx / l, dy / l];
  }
  return [1, 0];
}

/** Rounds the corner between segments i and i+1 with radius r, trimming both sides. */
export function roundCorner(p, i, r) {
  const n = p.segs.length, j = (i + 1) % n;
  if (n < 2 || (j === 0 && !p.closed)) return p;
  const st = (k) => (k ? [p.segs[k - 1].x, p.segs[k - 1].y] : [p.x, p.y]);
  const a = p.segs[i], b = p.segs[j], [ax, ay] = st(i), [bx, by] = [a.x, a.y];
  const u = tangent(ax, ay, a, true), v = tangent(bx, by, b, false);
  const turn = Math.acos(Math.max(-1, Math.min(1, u[0] * v[0] + u[1] * v[1])));
  if (turn < 0.05 || turn > 3.1) return p;
  const la = segLength(ax, ay, a), lb = segLength(bx, by, b);
  const d = Math.min(r * Math.tan(turn / 2), la * 0.48, lb * 0.48);
  if (d < 1e-3) return p;
  const A = trimSeg(ax, ay, a, la - d)[0], B = trimSeg(bx, by, b, d);
  const start = A[A.length - 1], end = B[0][B[0].length - 1];
  const tu = tangent(A.length > 1 ? A[A.length - 2].x : ax, A.length > 1 ? A[A.length - 2].y : ay, start, true);
  const tv = tangent(end.x, end.y, B[1][0], false);
  const R = d / Math.tan(turn / 2);
  const bend = a.t === 'L' && b.t === 'L'
    ? { t: 'A', rx: R, ry: R, rot: 0, large: 0, sweep: u[0] * v[1] - u[1] * v[0] > 0 ? 1 : 0, x: end.x, y: end.y }
    : { t: 'C', x1: start.x + tu[0] * d * 0.6, y1: start.y + tu[1] * d * 0.6, x2: end.x - tv[0] * d * 0.6, y2: end.y - tv[1] * d * 0.6, x: end.x, y: end.y };
  if (j === 0) return { ...p, x: end.x, y: end.y, segs: [...B[1], ...p.segs.slice(1, i), ...A, bend] };
  return { ...p, segs: [...p.segs.slice(0, i), ...A, bend, ...B[1], ...p.segs.slice(j + 1)] };
}

export function segLength(x0, y0, s) {
  if (s.t === 'L') return Math.hypot(s.x - x0, s.y - y0);
  if (s.t === 'A') return arcToCubics(x0, y0, s).reduce((acc, c) => { const l = segLength(acc.x, acc.y, c); return { l: acc.l + l, x: c.x, y: c.y }; }, { l: 0, x: x0, y: y0 }).l;
  let l = 0, px = x0, py = y0;
  for (let i = 1; i <= 24; i++) { const [x, y] = cubicAt(x0, y0, s, i / 24); l += Math.hypot(x - px, y - py); px = x; py = y; }
  return l;
}

/** Splits a segment at arc length d. Returns [before[], after[]]. */
function trimSeg(x0, y0, s, d) {
  if (s.t === 'L') {
    const k = d / segLength(x0, y0, s), m = { t: 'L', x: x0 + (s.x - x0) * k, y: y0 + (s.y - y0) * k };
    return [[m], [{ ...s }]];
  }
  if (s.t === 'A') {
    const c = arcToCubics(x0, y0, s), before = [];
    let x = x0, y = y0, left = d;
    for (let i = 0; i < c.length; i++) {
      const l = segLength(x, y, c[i]);
      if (left < l || i === c.length - 1) { const [p, q] = trimSeg(x, y, c[i], Math.min(left, l * 0.999)); return [[...before, ...p], [...q, ...c.slice(i + 1)]]; }
      before.push(c[i]); left -= l; x = c[i].x; y = c[i].y;
    }
  }
  let l = 0, px = x0, py = y0, t = 1;
  for (let i = 1; i <= 48; i++) {
    const [x, y] = cubicAt(x0, y0, s, i / 48), step = Math.hypot(x - px, y - py);
    if (l + step >= d) { t = (i - 1 + (d - l) / (step || 1)) / 48; break; }
    l += step; px = x; py = y;
  }
  const [a, b] = splitCubic(x0, y0, s, t);
  return [[a], [b]];
}

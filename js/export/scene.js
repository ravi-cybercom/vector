// Turns a traced result plus export options into a list of drawing items that
// every file writer (and the on-screen preview) shares.
import { arcToCubics, convertPath, reversePath, transformPath } from '../engine/curves.js';

export const DEFAULTS = {
  format: 'svg',
  svgVersion: '1.1', svgFixedSize: true, svgAdobe: false,
  dxfLevel: 'splines',
  drawStyle: 'fill', stacking: 'cutouts', groupBy: 'none', flattenShapes: false,
  curves: { quad: true, cubic: true, circular: true, elliptical: true },
  lineTolerance: 0.1,
  gapFill: true, gapWidth: 2, gapNonScaling: true, gapClip: false,
  strokeWidth: 1, strokeNonScaling: true, strokeOverride: false, strokeColor: '#000000',
  sizeMode: 'same', width: 0, height: 0, scale: 1, unit: 'px', dpi: 96, pngScale: 4,
};

const PX = { px: () => 1, in: (d) => d, cm: (d) => d / 2.54, mm: (d) => d / 25.4 };

/** Output size in pixels at the chosen DPI. */
export function outputSize(w, h, o) {
  const u = PX[o.unit](o.dpi), W = (o.width || 0) * u, H = (o.height || 0) * u;
  let sx = 1, sy = 1;
  if (o.sizeMode === 'scale') sx = sy = o.scale || 1;
  else if (o.sizeMode === 'width' && W) sx = sy = W / w;
  else if (o.sizeMode === 'height' && H) sx = sy = H / h;
  else if (W && H && o.sizeMode === 'fit') sx = sy = Math.min(W / w, H / h);
  else if (W && H && o.sizeMode === 'fill') sx = sy = Math.max(W / w, H / h);
  else if (W && H && o.sizeMode === 'stretch') { sx = W / w; sy = H / h; }
  return { width: w * sx, height: h * sy, sx, sy };
}

/** What each format can hold. */
const LIMITS = {
  svg: {}, png: {},
  eps: { quad: false, circular: false, elliptical: false },
  ai: { quad: false, circular: false, elliptical: false },
  pdf: { quad: false, circular: false, elliptical: false },
  dxf: {},
};

export function regionAt(r, x, y) {
  if (x < 0 || y < 0 || x >= r.width || y >= r.height) return -1;
  return r.map[Math.floor((y * r.mapHeight) / r.height) * r.mapWidth + Math.floor((x * r.mapWidth) / r.width)];
}

export function buildScene(result, options = {}, edits = {}) {
  const o = { ...DEFAULTS, ...options, curves: { ...DEFAULTS.curves, ...(options.curves || {}) } };
  const size = outputSize(result.width, result.height, o), { sx, sy } = size, even = Math.abs(sx - sy) < 1e-9;
  let allow = { ...o.curves, ...LIMITS[o.format] };
  if (o.format === 'svg' && o.svgAdobe) allow = { cubic: true };
  if (o.format === 'svg' && o.svgVersion === 'tiny') allow = { ...allow, circular: false, elliptical: false };
  if (o.format === 'dxf') allow = o.dxfLevel === 'lines' ? {} : o.dxfLevel === 'arcs' ? { circular: o.curves.circular, arcFit: true } : { ...allow, quad: false };
  const native = !o.flattenShapes && even && !(o.format === 'svg' && o.svgAdobe) && (o.format === 'svg' || o.format === 'png' || o.format === 'dxf');
  const tol = o.lineTolerance;

  const cache = new Map();
  const edge = (e) => {
    if (!cache.has(e)) {
      let p = result.chains[e >> 1].path;
      if (e & 1) p = { ...reversePath(p), prim: p.prim };
      if (!even) {
        // An uneven stretch turns circles into general curves.
        const segs = [];
        let x = p.x, y = p.y;
        for (const s of p.segs) { if (s.t === 'A') segs.push(...arcToCubics(x, y, s)); else segs.push(s); x = s.x; y = s.y; }
        p = { ...p, segs, prim: undefined };
      }
      const prim = p.prim && native ? { ...p.prim } : undefined;
      p = convertPath(transformPath(p, sx, sy), allow, tol);
      if (prim) { for (const k of ['cx', 'cy', 'r', 'rx', 'ry', 'w', 'h', 'inner']) if (k in prim) prim[k] *= sx; }
      cache.set(e, { ...p, prim });
    }
    return cache.get(e);
  };
  const loop = (edges) => {
    const parts = edges.map(edge);
    return { x: parts[0].x, y: parts[0].y, segs: parts.flatMap((p) => p.segs), closed: true, prim: parts.length === 1 ? parts[0].prim : undefined };
  };
  // Shape edits are stored by position, so find which shape each one lands on.
  const placed = new Map();
  for (const e of edits.regions || []) placed.set(regionAt(result, e.x, e.y), e.hex);
  for (const id of edits.hidden || []) if (!placed.has(id)) placed.set(id, null);
  const paint = (r) => {
    if (r === undefined) return null;
    const own = placed.get(r.id);
    if (own !== undefined) return own === null ? null : { hex: own, alpha: 1 };
    let c = result.palette[r.color];
    if (c.grad && o.format !== 'dxf') { const { m } = c.grad; c = { ...c, id: r.color, grad: { ...c.grad, m: [m[0] * sx, m[1] * sy, m[2] * sx, m[3] * sy] } }; }
    const swap = edits.palette?.[r.color], alpha = edits.alpha?.[r.color];
    if (alpha !== undefined) c = { ...c, alpha };
    if (swap !== undefined) return swap === null ? null : { hex: swap, alpha: alpha ?? (c.alpha || 1) };
    return c.alpha ? c : null;
  };
  const byId = new Map(result.regions.map((r) => [r.id, r]));
  const visible = result.regions.map((r) => ({ r, c: paint(r) })).filter((v) => v.c);
  const fill = o.drawStyle === 'fill';
  const items = [];

  if (o.drawStyle === 'edges') {
    result.chains.forEach((c, i) => {
      const a = paint(byId.get(c.left)), b = paint(byId.get(c.right));
      if (!a && !b) return;
      const l = byId.get(c.left), q = byId.get(c.right);
      const top = !a ? b : !b ? a : l.depth !== q.depth ? (l.depth > q.depth ? a : b) : l.area < q.area ? a : b;
      const p = edge(i * 2);
      items.push({ paths: [{ ...p, closed: !!p.closed }], color: top, group: [top.hex], id: i });
    });
  } else {
    for (const { r, c } of visible) {
      const paths = [loop(r.outer)];
      // Stacked shapes cover their children, so holes are only cut where the child is see-through.
      for (const h of r.holes) {
        const open = o.stacking === 'cutouts' || c.alpha < 1 || h.some((e) => {
          const ch = result.chains[e >> 1], p = paint(byId.get(e & 1 ? ch.left : ch.right));
          return !p || p.alpha < 1;
        });
        if (open) paths.push(loop(h));
      }
      const key = { color: [c.hex + (c.grad ? `-g${c.id}` : '') + (o.stacking === 'stacked' ? '-' + r.depth : '')], parent: ['in-' + r.parent], layer: ['layer-' + r.depth] }[o.groupBy];
      items.push({ paths, color: c, group: key, id: r.id });
    }
  }
  let groups = [{ items }];
  if (o.groupBy !== 'none') {
    const m = new Map();
    for (const it of items) { const k = it.group?.[0] ?? ''; if (!m.has(k)) m.set(k, { name: k, items: [] }); m.get(k).items.push(it); }
    groups = [...m.values()];
  }

  // Thin strokes under touching shapes hide the hairline seams some viewers show.
  const gaps = [];
  if (fill && o.gapFill && o.format !== 'dxf') {
    const shown = new Map(visible.map((v) => [v.r.id, v.c]));
    result.chains.forEach((ch, i) => {
      const a = shown.get(ch.left), b = shown.get(ch.right);
      if (!a || !b || a.alpha < 1 || b.alpha < 1) return;
      const l = byId.get(ch.left), q = byId.get(ch.right);
      if (o.stacking === 'stacked' && l.depth !== q.depth) return;
      gaps.push({ paths: [{ ...edge(i * 2) }], color: l.area > q.area ? a : b });
    });
  }
  const strokePx = sx; // Widths are given in image pixels.
  return {
    ...size, options: o, groups, gaps,
    clip: gaps.length && o.gapClip && !(o.format === 'svg' && o.svgVersion === 'tiny') ? visible.map((v) => loop(v.r.outer)) : null,
    gapWidth: o.gapWidth * (o.gapNonScaling && o.format === 'svg' ? 1 : strokePx),
    strokeWidth: o.strokeWidth * (o.strokeNonScaling && o.format === 'svg' ? 1 : strokePx),
    fill, strokeColor: o.strokeOverride ? o.strokeColor : null,
  };
}

const f = (v) => { const s = v.toFixed(2); return s.includes('.') ? s.replace(/\.?0+$/, '').replace(/^-0$/, '0') : s; };
const pt = (x, y) => `${f(x)} ${f(y)}`;

/** SVG path data. */
export function pathData(paths) {
  let d = '';
  for (const p of paths) {
    d += `M${pt(p.x, p.y)}`;
    for (const s of p.segs) {
      if (s.t === 'L') d += `L${pt(s.x, s.y)}`;
      else if (s.t === 'Q') d += `Q${pt(s.x1, s.y1)} ${pt(s.x, s.y)}`;
      else if (s.t === 'C') d += `C${pt(s.x1, s.y1)} ${pt(s.x2, s.y2)} ${pt(s.x, s.y)}`;
      else d += `A${f(s.rx)} ${f(s.ry)} ${f(s.rot)} ${s.large} ${s.sweep} ${pt(s.x, s.y)}`;
    }
    if (p.closed) d += 'Z';
  }
  return d;
}

export { f as fmt };

export function countNodes(scene) {
  let shapes = 0, nodes = 0;
  for (const g of scene.groups) for (const it of g.items) { shapes++; for (const p of it.paths) nodes += p.segs.length; }
  return { shapes, nodes };
}

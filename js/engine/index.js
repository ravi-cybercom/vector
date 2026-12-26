// Public engine entry point. Works in a page, a worker or Node.
import { retouch, segment, weakSpots } from './segment.js';
import { applyCorners, buildGraph, fitGraph } from './graph.js';
import { transformPath } from './curves.js';
import { toHex } from './color.js';

export { segment };

const idAt = (seg, x, y) => seg.comp[Math.min(seg.height - 1, Math.floor(y * seg.scale)) * seg.width + Math.min(seg.width - 1, Math.floor(x * seg.scale))];

/** Joins regions: each entry lists points [x, y], one inside each region. The first one's colour is kept. */
function applyMerges(seg, merges) {
  if (!merges?.length) return seg;
  const to = seg.label.map((_, i) => i);
  const root = (i) => { while (to[i] !== i) i = to[i]; return i; };
  for (const pts of merges) { const [keep, ...rest] = pts.map(([x, y]) => idAt(seg, x, y)); for (const r of rest) to[root(r)] = root(keep); }
  const comp = new Int32Array(seg.comp.length), area = seg.area.slice().fill(0);
  for (let i = 0; i < comp.length; i++) { comp[i] = root(seg.comp[i]); area[comp[i]]++; }
  return { ...seg, comp, area };
}

/**
 * Builds shapes from a segmentation.
 * @param {object} opts tolerance (px), cornerAngle (deg), cornerRadius (px), corners, shapes, symmetry, arcs, merges, retouch
 */
export function trace(base, opts = {}) {
  const seg = applyMerges(retouch(base, opts.retouch), opts.merges), k = 1 / seg.scale;
  const g = buildGraph(seg);
  fitGraph(g, seg, opts);
  const corners = applyCorners(g.chains, seg.scale, opts);

  const regions = new Map();
  for (const l of g.loops) {
    let r = regions.get(l.region);
    if (!r) regions.set(l.region, (r = { id: l.region, color: seg.label[l.region], area: seg.area[l.region] * k * k, outer: null, holes: [], parent: -1, depth: 0 }));
    // A region has one outline; every other loop is a hole.
    if (l.area < 0 && (!r.outer || l.area < r.outer.area)) { if (r.outer) r.holes.push(r.outer); r.outer = l; } else r.holes.push(l);
  }
  // Which region encloses which.
  const other = (e) => (e & 1 ? g.chains[e >> 1].left : g.chains[e >> 1].right);
  const done = new Set();
  const visit = (seeds, parent, depth) => {
    const stack = [...seeds], group = [];
    while (stack.length) {
      const id = stack.pop();
      if (id < 0 || id === parent || done.has(id)) continue;
      done.add(id);
      const r = regions.get(id);
      if (!r) continue;
      r.parent = parent; r.depth = depth; group.push(r);
      if (r.outer) for (const e of r.outer.edges) stack.push(other(e));
    }
    return group;
  };
  const top = [];
  for (const c of g.chains) { if (c.left < 0) top.push(c.right); if (c.right < 0) top.push(c.left); }
  const queue = visit(top, -1, 0);
  while (queue.length) { const r = queue.pop(); for (const h of r.holes) queue.push(...visit(h.edges.map(other), r.id, r.depth + 1)); }

  const chains = g.chains.map((c) => {
    const path = transformPath(c.out, k, k), p = c.out.prim;
    if (p) path.prim = { ...p, ...Object.fromEntries(['cx', 'cy', 'r', 'rx', 'ry', 'w', 'h', 'inner'].filter((f) => f in p).map((f) => [f, p[f] * k])) };
    delete path.corners;
    return { left: c.left, right: c.right, path };
  });
  const list = [...regions.values()].filter((r) => r.outer).map((r) => ({ ...r, outer: r.outer.edges, holes: r.holes.map((h) => h.edges) }));
  list.sort((a, b) => a.depth - b.depth || b.area - a.area);
  return {
    width: seg.size?.[0] ?? seg.width * k, height: seg.size?.[1] ?? seg.height * k,
    palette: seg.palette.map((c, i) => ({ hex: toHex(c), alpha: c[3] < 8 ? 0 : c[3] / 255, ...(seg.grads?.[i] && { grad: shade(seg.grads[i]) }) })),
    regions: list, chains, corners,
    background: findBackground(seg), type: seg.type, traits: seg.traits, unlimited: seg.unlimited, weak: seg.type === 'photo' ? [] : weakSpots(seg),
    stats: {
      shapes: chains.filter((c) => c.path.prim).length,
      symmetric: chains.filter((c) => c.path.symmetric).length,
    },
    map: seg.comp, mapWidth: seg.width, mapHeight: seg.height,
  };
}

const shade = ({ kind, m, x1, y1, x2, y2, stops }) => ({ kind, m, ...(kind === 'linear' && { x1, y1, x2, y2 }), stops: stops.map(([t, c]) => [t, toHex(c.map((v) => Math.min(255, Math.max(0, v))))]) });

/** The colour that covers most of the image border, and the regions of it that touch the border. */
function findBackground({ comp, label, width: w, height: h }) {
  const count = new Map(), ids = new Set();
  const edge = [];
  for (let x = 0; x < w; x++) edge.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) edge.push(y * w, y * w + w - 1);
  for (const i of edge) count.set(label[comp[i]], (count.get(label[comp[i]]) || 0) + 1);
  const [color, n] = [...count].sort((a, b) => b[1] - a[1])[0];
  for (const i of edge) if (label[comp[i]] === color) ids.add(comp[i]);
  return { color, regions: [...ids], share: n / edge.length };
}

export const vectorize = (image, opts = {}) => trace(segment(image, opts), opts);

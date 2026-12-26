import test from 'node:test';
import assert from 'node:assert/strict';
import { vectorize } from '../js/engine/index.js';
import { samplePath } from '../js/engine/curves.js';
import { render, shapesImage } from './helpers.js';

const near = (a, b, e, m) => assert.ok(Math.abs(a - b) <= e, `${m || ''} expected ${b} ± ${e}, got ${a}`);
const prims = (r) => r.chains.map((c) => c.path.prim).filter(Boolean);

test('recovers whole shapes to within a fraction of a pixel', () => {
  const r = vectorize(shapesImage()), p = prims(r);
  const c = p.find((s) => s.kind === 'circle'), q = p.find((s) => s.kind === 'rect'), s = p.find((v) => v.kind === 'star');
  near(c.cx, 40.3, 0.1); near(c.cy, 40.7, 0.1); near(c.r, 25.2, 0.1);
  near(q.w, 50, 0.2); near(q.h, 30, 0.2); near(q.rot, 17.19, 0.3); assert.equal(q.r, 0);
  assert.equal(s.n, 5); near(s.r, 22, 0.6); near(s.inner, 9, 0.4);
});

test('finds exactly the real colours, not edge blends', () => {
  const hex = vectorize(shapesImage()).palette.map((c) => c.hex).sort();
  assert.deepEqual(hex, ['#0a963c', '#143cc8', '#5a1478', '#dc1e28', '#fac800', '#ffffff']);
});

test('touching shapes share one border and cover the whole image', () => {
  const r = vectorize(shapesImage());
  const total = r.regions.reduce((a, g) => a + g.area, 0);
  assert.equal(total, 160 * 120);
  assert.equal(r.chains.filter((c) => c.left >= 0 && c.right >= 0 && [c.left, c.right].every((i) => r.regions.find((g) => g.id === i).depth === 0 && r.palette[r.regions.find((g) => g.id === i).color].hex !== '#ffffff')).length, 1);
});

test('ellipse and rounded rectangle', () => {
  const r = vectorize(render(150, 80, (x, y) => {
    if (((x - 35) / 28) ** 2 + ((y - 40) / 15) ** 2 < 1) return [200, 0, 90];
    const qx = Math.abs(x - 110) - 20, qy = Math.abs(y - 40) - 10;
    if (Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) < 10) return [0, 90, 200];
    return [255, 255, 255];
  }));
  const e = prims(r).find((s) => s.kind === 'ellipse'), q = prims(r).find((s) => s.kind === 'rect');
  near(e.rx, 28, 0.15); near(e.ry, 15, 0.15);
  near(q.w, 60, 0.2); near(q.h, 40, 0.2); near(q.r, 10, 0.4);
});

test('mirror symmetry is exact', () => {
  // A heart, symmetric about x = 60.
  const r = vectorize(render(120, 110, (x, y) => {
    const X = (x - 60) / 36, Y = (62 - y) / 36;
    return (X * X + Y * Y - 1) ** 3 - X * X * Y ** 3 < 0 ? [210, 20, 60] : [255, 255, 255];
  }));
  const c = r.chains.find((k) => k.path.symmetric);
  assert.ok(c, 'symmetric outline found');
  const xs = c.path.segs.map((s) => s.x), mid = (Math.max(...xs) + Math.min(...xs)) / 2;
  near(mid, 60, 0.1);
  const m = c.path.segs.length;
  for (let i = 0; i < m / 2 - 1; i++) near(c.path.segs[i].x + c.path.segs[m - 2 - i].x, 2 * mid, 0.02);
});

test('transparent areas are left out; thin lines survive', () => {
  const r = vectorize(render(100, 60, (x, y) => Math.abs(y - 30 - (x - 50) * 0.3) < 0.7 && x > 8 && x < 92 ? [0, 0, 0, 255] : [0, 0, 0, 0]));
  const seen = r.regions.filter((g) => r.palette[g.color].alpha > 0);
  assert.equal(seen.length, 1);
  const pts = r.regions.find((g) => g === seen[0]).outer.flatMap((e) => samplePath(r.chains[e >> 1].path));
  near(Math.min(...pts.map((p) => p[0])), 8, 1.2); near(Math.max(...pts.map((p) => p[0])), 92, 1.2);
});

test('colour count, corner rounding and merging', () => {
  const img = shapesImage();
  assert.equal(vectorize(img, { colors: 3 }).palette.length, 3);
  const plain = vectorize(img), round = vectorize(img, { cornerRadius: 3 });
  const segs = (r) => r.chains.reduce((a, c) => a + c.path.segs.length, 0);
  assert.ok(segs(round) > segs(plain));
  assert.equal(vectorize(img, { merges: [[[100, 110], [140, 110]]] }).regions.length, plain.regions.length - 1);
});
test('one flat colour and tiny images do not fail', () => {
  for (const [w, h] of [[1, 1], [2, 3], [40, 40]]) assert.equal(vectorize(render(w, h, () => [9, 9, 9])).regions.length, 1);
});

const count = (r) => r.regions.length;
test('hard-edged art is recognised and stays smooth', () => {
  const r = vectorize(render(120, 90, (x, y) => (Math.hypot(Math.floor(x) - 45, Math.floor(y) - 45) < 34 ? [220, 30, 30] : [255, 255, 255]), 1));
  assert.equal(r.type, 'hard'); assert.equal(count(r), 2);
  const c = prims(r).find((s) => s.kind === 'circle');
  assert.ok(c, 'circle found'); near(c.r, 34, 0.6);
});
test('gradients get many colours; detail changes how many', () => {
  const g = render(160, 120, (x, y) => [x * 1.5, 80 + y, 220 - x], 2);
  const n = ['low', 'medium', 'high'].map((detail) => { const r = vectorize(g, { detail }); assert.ok(r.unlimited); return count(r); });
  assert.ok(n[0] < n[1] && n[1] < n[2], n.join());
});
test('own palette is used exactly', () => {
  const r = vectorize(shapesImage(), { palette: [[255, 255, 255], [0, 0, 0]] });
  assert.deepEqual(r.palette.map((c) => c.hex), ['#ffffff', '#000000']);
});
test('retouching: a brush joins shapes, dissolve removes one', () => {
  const two = render(100, 60, (x, y) => (y > 20 && y < 40 && ((x > 10 && x < 45) || (x > 55 && x < 90)) ? [0, 0, 0] : [255, 255, 255]));
  assert.equal(count(vectorize(two)), 3);
  assert.equal(count(vectorize(two, { retouch: [{ k: 'paint', hex: '#000000', size: 8, pts: [[40, 30], [60, 30]] }] })), 2);
  assert.equal(count(vectorize(two, { retouch: [{ k: 'dissolve', x: 25, y: 30 }] })), 2);
  assert.equal(count(vectorize(two, { retouch: [{ k: 'fill', hex: '#ffffff', x: 25, y: 30 }] })), 2);
});
test('weak spots flag a broken line', () => {
  const r = vectorize(render(80, 40, (x, y) => (y > 18 && y < 22 && x > 5 && x < 75 && !(x > 40 && x < 41) ? [0, 0, 0] : [255, 255, 255]), 1));
  assert.ok(count(r) === 2 || r.weak.length > 0);
});
test('a shadow across a photographed drawing is removed', () => {
  const img = render(240, 160, (x, y) => { const l = 1 - 0.55 * (x / 240), ink = Math.abs(Math.hypot(x - 120, y - 80) - 50) < 2.5; return (ink ? [50, 50, 60] : [235, 230, 220]).map((v) => v * l); }, 3);
  const r = vectorize(img, { type: 'blended', colors: 2, flatten: true });
  assert.equal(count(r), 3); // paper, ring, paper inside the ring
});
// An eye: thick outline tapering into a hairline, with a pupil.
const eye = (paper, ink, fill = paper) => (x, y) => {
  const top = 80 - 50 * Math.sin((Math.PI * (x - 20)) / 200), inside = x > 20 && x < 220;
  if (Math.hypot(x - 120, y - 85) < 20) return ink;
  if (inside && y > top - (0.5 + 4 * (x - 20) / 200) && y < top + 0.5) return ink;
  return y > top && y < 130 && inside ? fill : paper;
};
const wobble = (r) => Math.max(...r.chains.flatMap((c) => samplePath(c.path)).filter(([x, y]) => x > 40 && x < 200 && y < 60).map(([x, y]) => {
  const top = 80 - 50 * Math.sin((Math.PI * (x - 20)) / 200), slope = (50 * Math.PI / 200) * Math.cos((Math.PI * (x - 20)) / 200);
  return Math.min(Math.abs(y - top - 0.5), Math.abs(y - top + 0.5 + (4 * (x - 20)) / 200)) / Math.hypot(1, slope);
}));
test('line art follows its edges closely with few points', () => {
  const r = vectorize(render(240, 160, eye([255, 255, 255], [0, 0, 0])));
  assert.equal(r.palette.length, 2); assert.ok(count(r) <= 4, `${count(r)} regions`);
  assert.ok(wobble(r) < 0.3, `wobble ${wobble(r)}`);
  const nodes = r.chains.reduce((a, c) => a + c.path.segs.length, 0);
  assert.ok(nodes < 40, `${nodes} segments`);
});
test('black lines only: other colours are dropped', () => {
  const r = vectorize(render(240, 160, eye([255, 255, 255], [0, 0, 0], [0, 230, 240])), { type: 'ink' });
  assert.deepEqual(r.palette.map((c) => [c.hex, c.alpha]), [['#000000', 0], ['#000000', 1]]);
  assert.equal(r.regions.filter((g) => g.color === 1).length, 2);
  assert.ok(wobble(r) < 0.5, `wobble ${wobble(r)}`);
});
test('a grey area keeps an image from being read as line art', () => {
  assert.equal(vectorize(render(120, 80, (x, y) => (x < 40 ? [0, 0, 0] : x < 80 ? [130, 130, 130] : [255, 255, 255]))).palette.length, 3);
});
test('rounded outlines become real lines and arcs that join smoothly', () => {
  // An L-shaped pipe: straight sides, round ends, one round bend.
  const near2 = (x, y) => { const d = (ax, ay, bx, by) => { const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2))); return Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay)); }; return Math.min(d(40, 30, 40, 90), d(70, 120, 150, 120), x < 70 && y > 90 ? Math.abs(Math.hypot(x - 70, y - 90) - 30) : 99); };
  const r = vectorize(render(190, 150, (x, y) => (near2(x, y) < 12 ? [20, 120, 80] : [255, 255, 255])));
  const segs = r.chains.filter((c) => c.left >= 0 && c.right >= 0).flatMap((c) => c.path.segs);
  assert.ok(segs.length <= 10, `${segs.length} pieces`);
  assert.ok(segs.every((s) => s.t !== 'C'), segs.map((s) => s.t).join(''));
  const p = r.chains.find((c) => c.left >= 0 && c.right >= 0).path;
  p.segs.forEach((s, i) => { const [x, y] = i ? [p.segs[i - 1].x, p.segs[i - 1].y] : [p.x, p.y]; if (s.t === 'L') assert.ok(Math.min(Math.abs(s.x - x), Math.abs(s.y - y)) < 1e-6, 'side is exactly straight'); });
  assert.ok(segs.some((s) => s.t === 'A' && Math.abs(s.rx - 42) < 0.4));
});

test('a two-stop gradient becomes one shape with one gradient', () => {
  const r = vectorize(render(160, 120, (x, y) => { const t = Math.min(1, Math.max(0, (x + y - 60) / 160)); return x > 20 && x < 140 && y > 20 && y < 100 ? [250 - 200 * t, 80 + 60 * t, 40 + 200 * t] : [255, 255, 255]; }));
  assert.equal(count(r), 2);
  const g = r.palette.find((c) => c.grad)?.grad;
  assert.equal(g?.kind, 'linear');
  near(Math.abs((g.x2 - g.x1) / (g.y2 - g.y1)), 1, 0.05);
});
test('a round glow becomes a radial gradient', () => {
  const r = vectorize(render(160, 120, (x, y) => { const d = Math.hypot(x - 80, y - 60); return d < 45 ? [255 - 3 * d, 220 - 4 * d, 60] : [255, 255, 255]; }));
  const g = r.palette.find((c) => c.grad)?.grad;
  assert.equal(g?.kind, 'radial');
  near(g.m[2], 80, 1); near(g.m[3], 60, 1);
});
test('gradients can be switched off', () => {
  const r = vectorize(render(120, 90, (x) => [x * 2, 60, 200 - x]), { gradients: false });
  assert.ok(r.palette.every((c) => !c.grad));
});
test('small text keeps its own colour', () => {
  // Bars 1.2 px wide in slate, next to a solid black block.
  const r = vectorize(render(160, 60, (x, y) => (y > 40 ? [0, 0, 0] : x > 10 && x < 150 && y > 10 && y < 30 && (x * 1.013) % 9 < 1.3 ? [90, 110, 160] : [255, 255, 255])));
  const c = r.palette.map((p) => p.hex).find((h) => h !== '#ffffff' && h !== '#000000');
  assert.ok(c, 'a third colour');
  const [R, G, B] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  assert.ok(Math.hypot(R - 90, G - 110, B - 160) < 45, c);
});

test('an enlarged, soft picture is read at its real size and drawn at full size', () => {
  // Edges five pixels wide, as in a small logo that was blown up.
  const r = vectorize(render(900, 700, (x, y) => { const t = Math.min(1, Math.max(0, (Math.hypot(x - 450, y - 350) - 247.5) / 5)); return [t * 255, 60 + t * 195, 120 + t * 135]; }, 1));
  assert.deepEqual([r.width, r.height], [900, 700]);
  const c = r.chains.find((k) => k.path.prim)?.path.prim;
  assert.equal(c?.kind, 'circle');
  near(c.cx, 450, 0.5); near(c.cy, 350, 0.5); near(c.r, 250, 0.7);
});

// Black drawing on a clear ground: rows of dots, with faint grain in a solid bar.
const dotted = () => {
  const w = 160, h = 90, data = new Uint8ClampedArray(w * h * 4);
  const put = (x, y, a) => { data[(y * w + x) * 4 + 3] = a; };
  for (let y = 6; y < 60; y += 9) for (let x = 6; x < 150; x += 9) { put(x, y, 255); put(x + 1, y, 230); put(x, y + 1, 240); put(x + 1, y + 1, 255); }
  for (let y = 66; y < 84; y++) for (let x = 5; x < 155; x++) { put(x, y, 255); const v = (x * 7 + y * 13) % 11; data.fill(v, (y * w + x) * 4, (y * w + x) * 4 + 3); }
  return { data, width: w, height: h };
};
const inked = (r) => r.regions.filter((g) => r.palette[g.color].alpha > 0).length;

test('small dots survive when only the black lines are wanted', () => {
  for (const type of ['ink', 'auto']) assert.equal(inked(vectorize(dotted(), { type })), 97, type);
});

test('the detail setting decides how small a mark may be in drawings', () => {
  assert.equal(inked(vectorize(dotted(), { type: 'ink', detail: 'high' })), 97);
  assert.equal(inked(vectorize(dotted(), { type: 'ink', detail: 'low' })), 1);
  assert.equal(inked(vectorize(dotted(), { type: 'ink', detail: 'low', minArea: 1 })), 97);
});

test('a slanted hairline with pixel steps and faint spots stays one line', () => {
  const w = 120, h = 80, data = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let x = 8; x < 110; x++) for (let k = 0; k < 2; k++) {
    const y = Math.round(10 + x * 0.55) + k * 12, v = x % 13 === 0 ? 170 : 0;
    data.fill(v, (y * w + x) * 4, (y * w + x) * 4 + 3);
  }
  const r = vectorize({ data, width: w, height: h }, { type: 'ink' });
  assert.equal(inked(r), 2);
});

test('a later stroke keeps what was judged about the whole picture', () => {
  const a = dotted(), first = vectorize(a, { type: 'ink' }), b = { ...a, data: a.data.slice() };
  for (let y = 0; y < 62; y++) for (let x = 100; x < 160; x++) b.data[(y * 160 + x) * 4 + 3] = 0; // rubbed out
  const r = vectorize(b, { type: 'ink', like: first.traits });
  assert.deepEqual(r.traits, first.traits);
  const left = (t) => t.regions.filter((g) => t.palette[g.color].alpha > 0).map((g) => t.chains[g.outer[0] >> 1].path).filter((p) => p.x < 90 && p.y < 60).map((p) => [p.x, p.y]).sort();
  assert.deepEqual(left(r), left(first));
});

test('a solid shape with pixel steps gets even edges and sharp corners', () => {
  // A slanted block with stepped edges, among stepped hairlines.
  const w = 140, h = 120, data = new Uint8ClampedArray(w * h * 4).fill(255), P = [[20, 65], [100, 82], [94, 114], [14, 97]];
  const inside = (x, y) => P.every((p, i) => { const q = P[(i + 1) % 4]; return (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]) >= 0; });
  const line = (x, y) => x > 10 && x < 128 && [0, 6, 12].some((k) => y === Math.round(6 + k + x * 0.35));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let c = 0;
    for (let k = 0; k < 64; k++) { const u = x + (k % 8 + 0.5) / 8, v = y + ((k >> 3) + 0.5) / 8; if (line(x, y) || inside(u, v)) c++; }
    data.fill(255 - 255 * Math.max(0, Math.min(1, (c / 64 - 0.5) * 2 + 0.5)), (y * w + x) * 4, (y * w + x) * 4 + 3);
  }
  const r = vectorize({ data, width: w, height: h }, { type: 'ink' });
  assert.ok(r.traits.steps, JSON.stringify(r.traits));
  const block = r.regions.filter((g) => r.palette[g.color].alpha > 0).sort((a, b) => b.area - a.area)[0], path = r.chains[block.outer[0] >> 1].path;
  const off = ([x, y]) => Math.min(...P.map((p, i) => { const q = P[(i + 1) % 4], dx = q[0] - p[0], dy = q[1] - p[1], t = Math.max(0, Math.min(1, ((x - p[0]) * dx + (y - p[1]) * dy) / (dx * dx + dy * dy))); return Math.hypot(x - p[0] - t * dx, y - p[1] - t * dy); }));
  const pts = samplePath(path, 0.5);
  for (const p of pts) assert.ok(off(p) < 0.3, `edge ${off(p)} from true at ${p}`);
  for (const c of P) near(Math.min(...pts.map((p) => Math.hypot(p[0] - c[0], p[1] - c[1]))), 0, 0.4, 'corner');
});

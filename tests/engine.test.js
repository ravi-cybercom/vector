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
  const ids = plain.regions.filter((g) => ['#fac800', '#5a1478'].includes(plain.palette[g.color].hex)).map((g) => g.id);
  assert.equal(vectorize(img, { merges: [ids] }).regions.length, plain.regions.length - 1);
});
test('one flat colour and tiny images do not fail', () => {
  for (const [w, h] of [[1, 1], [2, 3], [40, 40]]) assert.equal(vectorize(render(w, h, () => [9, 9, 9])).regions.length, 1);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { vectorize } from '../js/engine/index.js';
import { buildScene, outputSize, pathData, DEFAULTS } from '../js/export/scene.js';
import { toSVG } from '../js/export/svg.js';
import { toEPS, toPDF } from '../js/export/print.js';
import { toDXF } from '../js/export/dxf.js';
import { shapesImage } from './helpers.js';

const r = vectorize(shapesImage());
const svg = (o, e) => toSVG(buildScene(r, { format: 'svg', ...o }, e));
const letters = (s) => new Set([...s.matchAll(/ d="([^"]+)"/g)].flatMap((m) => m[1].match(/[A-Z]/g)));

test('SVG keeps recognised shapes, or flattens them on request', () => {
  assert.match(svg(), /<circle /); assert.match(svg({ stacking: 'stacked' }), /<rect /);
  assert.doesNotMatch(svg({ flattenShapes: true }), /<(circle|rect|ellipse)/);
});
test('SVG versions and Adobe mode', () => {
  assert.match(svg({ svgVersion: '1.0' }), /version="1.0"/);
  assert.match(svg({ svgVersion: 'tiny', gapClip: true }), /baseProfile="tiny"/);
  assert.doesNotMatch(svg({ svgVersion: 'tiny', gapClip: true }), /clipPath/);
  assert.match(svg({ gapClip: true }), /clipPath/);
  for (const l of letters(svg({ svgAdobe: true }))) assert.ok('MLCZ'.includes(l), l);
  assert.doesNotMatch(svg({ svgFixedSize: false }), /<svg[^>]+ width=/);
});
test('curve types fall back in order', () => {
  const only = (c) => letters(svg({ flattenShapes: true, curves: { quad: false, cubic: false, circular: false, elliptical: false, ...c } }));
  assert.deepEqual([...only({})].sort(), ['L', 'M', 'Z']);
  assert.ok(only({ quad: true }).has('Q')); assert.ok(!only({ quad: true }).has('A'));
  assert.ok(only({ cubic: true }).has('C')); assert.ok(only({ circular: true }).has('A'));
});
test('output sizes', () => {
  const s = (o) => { const q = outputSize(200, 100, { ...DEFAULTS, ...o }); return [q.width, q.height]; };
  assert.deepEqual(s({ sizeMode: 'scale', scale: 2 }), [400, 200]);
  assert.deepEqual(s({ sizeMode: 'width', width: 1, unit: 'in', dpi: 96 }), [96, 48]);
  assert.deepEqual(s({ sizeMode: 'fit', width: 100, height: 100 }), [100, 50]);
  assert.deepEqual(s({ sizeMode: 'fill', width: 100, height: 100 }), [200, 100]);
  assert.deepEqual(s({ sizeMode: 'stretch', width: 100, height: 100 }), [100, 100]);
});
test('each shared edge is drawn once', () => {
  assert.equal(buildScene(r, { format: 'svg', drawStyle: 'edges' }).groups[0].items.length, r.chains.length);
  assert.ok(buildScene(r, { format: 'svg', drawStyle: 'shapes' }).groups[0].items.length === r.regions.length);
});
test('hidden and recoloured parts', () => {
  assert.doesNotMatch(svg({}, { hidden: r.background.regions }), /#ffffff/);
  assert.match(svg({}, { regions: [{ x: 110, y: 40, hex: '#abcdef' }] }), /#abcdef/);
  assert.match(svg({}, { alpha: { 1: 0.5 } }), /fill-opacity="0.5"/);
  assert.match(svg({}, { palette: { 1: '#123456' } }), /#123456/);
});
test('grouping', () => { for (const g of ['color', 'parent', 'layer']) assert.ok(buildScene(r, { format: 'svg', groupBy: g }).groups.length > 1, g); });
test('no writer emits broken numbers', async () => {
  for (const drawStyle of ['fill', 'shapes', 'edges']) for (const sizeMode of ['same', 'stretch']) {
    const o = { drawStyle, sizeMode, width: 300, height: 90 };
    for (const t of [svg(o), toEPS(buildScene(r, { ...o, format: 'eps' })), ...['lines', 'arcs', 'splines'].map((dxfLevel) => toDXF(buildScene(r, { ...o, format: 'dxf', dxfLevel })))]) assert.doesNotMatch(t, /NaN|undefined|Infinity/);
    assert.equal(new TextDecoder().decode((await toPDF(buildScene(r, { ...o, format: 'pdf' }))).slice(0, 8)), '%PDF-1.4');
  }
});
test('path data stays inside the image', () => {
  const n = pathData(buildScene(r, { format: 'svg', curves: { quad: false, cubic: false, circular: false, elliptical: false } }).groups[0].items.flatMap((i) => i.paths)).match(/-?[\d.]+/g).map(Number);
  assert.ok(Math.min(...n) >= -0.5 && Math.max(...n) <= 160.5);
});

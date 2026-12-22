// DXF AC1021 (AutoCAD 2007) writer. Shapes become closed polylines, circles,
// ellipses, or lines, arcs and splines, on one layer per colour.
import { arcCenter } from '../engine/curves.js';

const ACI = [[1, 255, 0, 0], [2, 255, 255, 0], [3, 0, 255, 0], [4, 0, 255, 255], [5, 0, 0, 255], [6, 255, 0, 255], [7, 255, 255, 255], [7, 0, 0, 0], [8, 128, 128, 128], [9, 192, 192, 192], [30, 255, 127, 0], [14, 153, 0, 0], [94, 0, 153, 0], [174, 0, 0, 153]];
const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const aci = (hex) => { const c = rgbOf(hex); return ACI.reduce((b, a) => { const d = (a[1] - c[0]) ** 2 + (a[2] - c[1]) ** 2 + (a[3] - c[2]) ** 2; return d < b[1] ? [a[0], d] : b; }, [7, Infinity])[0]; };

export function toDXF(scene) {
  const o = scene.options, k = { px: 1, in: 1 / o.dpi, cm: 2.54 / o.dpi, mm: 25.4 / o.dpi }[o.unit], units = { px: 0, in: 1, mm: 4, cm: 5 }[o.unit];
  const H = scene.height, X = (x) => x * k, Y = (y) => (H - y) * k, n = (v) => String(+v.toFixed(6));
  let handle = 0x100;
  const hx = () => (handle++).toString(16).toUpperCase();
  const out = [], w = (...a) => { for (let i = 0; i < a.length; i += 2) out.push(String(a[i]), typeof a[i + 1] === 'number' ? n(a[i + 1]) : a[i + 1]); };
  const layers = new Map(), ents = [];
  const layer = (hex) => { if (!layers.has(hex)) layers.set(hex, `COLOR_${hex.slice(1).toUpperCase()}`); return layers.get(hex); };
  const ent = (type, sub, hex, ...a) => { const [r, g, b] = rgbOf(hex); ents.push([0, type, 5, hx(), 330, '1F', 100, 'AcDbEntity', 8, layer(hex), 62, String(aci(hex)), 420, String((r << 16) | (g << 8) | b), ...(sub ? [100, sub] : []), ...a]); };

  const polyline = (p, hex) => {
    const pts = [{ x: p.x, y: p.y, b: 0 }];
    let x = p.x, y = p.y;
    for (const s of p.segs) {
      if (s.t === 'A') { const c = arcCenter(x, y, s); pts[pts.length - 1].b = -Math.tan(c.da / 4); }
      pts.push({ x: s.x, y: s.y, b: 0 });
      x = s.x; y = s.y;
    }
    const closed = p.closed;
    if (closed && Math.hypot(pts[0].x - x, pts[0].y - y) < 1e-6) pts.pop();
    const a = [90, String(pts.length), 70, closed ? '1' : '0'];
    for (const q of pts) { a.push(10, X(q.x), 20, Y(q.y)); if (q.b) a.push(42, q.b); }
    ent('LWPOLYLINE', 'AcDbPolyline', hex, ...a);
  };
  const spline = (run, hex) => {
    // Joined cubic pieces as one B-spline: every inner knot repeats three times.
    const c = [[run.x, run.y]];
    for (const s of run.segs) c.push([s.x1, s.y1], [s.x2, s.y2], [s.x, s.y]);
    const knots = [0, 0, 0, 0];
    for (let i = 1; i < run.segs.length; i++) knots.push(i, i, i);
    knots.push(...Array(4).fill(run.segs.length));
    ent('SPLINE', 'AcDbSpline', hex, 210, 0, 220, 0, 230, 1, 70, '8', 71, '3', 72, String(knots.length), 73, String(c.length), 74, '0', 42, 1e-6, 43, 1e-6,
      ...knots.flatMap((v) => [40, v]), ...c.flatMap(([x, y]) => [10, X(x), 20, Y(y), 30, 0]));
  };
  const add = (p, hex) => {
    if (p.prim?.kind === 'circle') { if (o.dxfLevel !== 'lines' && o.curves.circular) { ent('CIRCLE', 'AcDbCircle', hex, 10, X(p.prim.cx), 20, Y(p.prim.cy), 30, 0, 40, p.prim.r * k); return; } }
    if (p.prim?.kind === 'ellipse' && o.dxfLevel === 'splines' && o.curves.elliptical) {
      const e = p.prim, a = (e.rot * Math.PI) / 180;
      ent('ELLIPSE', 'AcDbEllipse', hex, 10, X(e.cx), 20, Y(e.cy), 30, 0, 11, e.rx * k * Math.cos(a), 21, -e.rx * k * Math.sin(a), 31, 0, 210, 0, 220, 0, 230, 1, 40, Math.min(1, e.ry / e.rx), 41, 0, 42, 2 * Math.PI);
      return;
    }
    if (p.segs.every((s) => s.t === 'L' || (s.t === 'A' && Math.abs(s.rx - s.ry) < 1e-6 * s.rx))) { polyline(p, hex); return; }
    // Mixed outline: one spline per curved run, one polyline per straight or arc run.
    let run = null, x = p.x, y = p.y;
    const flush = () => { if (run) (run.curved ? spline : polyline)(run, hex); run = null; };
    for (const s of p.segs) {
      const curved = s.t === 'C';
      if (run && run.curved !== curved) flush();
      run ||= { x, y, segs: [], curved, closed: false };
      run.segs.push(s); x = s.x; y = s.y;
    }
    flush();
  };
  for (const g of scene.groups) for (const it of g.items) for (const p of it.paths) add(p, (!scene.fill && scene.strokeColor) || it.color.hex);

  w(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1021', 9, '$DWGCODEPAGE', 3, 'ANSI_1252', 9, '$INSUNITS', 70, String(units), 9, '$HANDSEED', 5, 'FFFFFF',
    9, '$EXTMIN', 10, 0, 20, 0, 30, 0, 9, '$EXTMAX', 10, scene.width * k, 20, H * k, 30, 0, 0, 'ENDSEC', 0, 'SECTION', 2, 'CLASSES', 0, 'ENDSEC', 0, 'SECTION', 2, 'TABLES');
  const table = (name, h, rows) => { w(0, 'TABLE', 2, name, 5, h, 330, '0', 100, 'AcDbSymbolTable', 70, String(rows.length), ...(name === 'DIMSTYLE' ? [100, 'AcDbDimStyleTable'] : [])); for (const r of rows) w(...r); w(0, 'ENDTAB'); };
  const rec = (type, h, owner, sub, ...a) => [0, type, type === 'DIMSTYLE' ? 105 : 5, h, 330, owner, 100, 'AcDbSymbolTableRecord', 100, sub, ...a];
  table('VPORT', '8', [rec('VPORT', '29', '8', 'AcDbViewportTableRecord', 2, '*Active', 70, '0', 10, 0, 20, 0, 11, 1, 21, 1, 12, (scene.width * k) / 2, 22, (H * k) / 2, 40, H * k * 1.1, 41, 1.5)]);
  table('LTYPE', '5', [['14', 'ByBlock', ''], ['15', 'ByLayer', ''], ['16', 'Continuous', 'Solid line']].map(([h, name, d]) => rec('LTYPE', h, '5', 'AcDbLinetypeTableRecord', 2, name, 70, '0', 3, d, 72, '65', 73, '0', 40, 0)));
  table('LAYER', '2', [['#ffffff', '0'], ...layers].map(([hex, name], i) => rec('LAYER', i ? hx() : '10', '2', 'AcDbLayerTableRecord', 2, name, 70, '0', 62, String(aci(hex)), 6, 'Continuous', 390, 'F')));
  table('STYLE', '3', [rec('STYLE', '11', '3', 'AcDbTextStyleTableRecord', 2, 'Standard', 70, '0', 40, 0, 41, 1, 50, 0, 71, '0', 42, 2.5, 3, 'txt', 4, '')]);
  table('VIEW', '6', []); table('UCS', '7', []);
  table('APPID', '9', [rec('APPID', '12', '9', 'AcDbRegAppTableRecord', 2, 'ACAD', 70, '0')]);
  table('DIMSTYLE', 'A', [rec('DIMSTYLE', '27', 'A', 'AcDbDimStyleTableRecord', 2, 'Standard', 70, '0')]);
  table('BLOCK_RECORD', '1', [rec('BLOCK_RECORD', '1F', '1', 'AcDbBlockTableRecord', 2, '*Model_Space', 340, '22'), rec('BLOCK_RECORD', '1B', '1', 'AcDbBlockTableRecord', 2, '*Paper_Space', 340, '1E')]);
  w(0, 'ENDSEC', 0, 'SECTION', 2, 'BLOCKS');
  for (const [name, own, a, b, paper] of [['*Model_Space', '1F', '20', '21', 0], ['*Paper_Space', '1B', '1C', '1D', 1]]) {
    const head = [100, 'AcDbEntity', ...(paper ? [67, '1'] : []), 8, '0'];
    w(0, 'BLOCK', 5, a, 330, own, ...head, 100, 'AcDbBlockBegin', 2, name, 70, '0', 10, 0, 20, 0, 30, 0, 3, name, 1, '', 0, 'ENDBLK', 5, b, 330, own, ...head, 100, 'AcDbBlockEnd');
  }
  w(0, 'ENDSEC', 0, 'SECTION', 2, 'ENTITIES');
  for (const e of ents) w(...e);
  const layout = (h, name, tab, rec_, flags) => [0, 'LAYOUT', 5, h, 330, '1A', 100, 'AcDbPlotSettings', 1, '', 2, 'none_device', 4, '', 6, '', 70, flags, 72, '0', 73, '0', 74, '5', 100, 'AcDbLayout', 1, name, 70, '1', 71, tab, 10, 0, 20, 0, 11, 420, 21, 297, 12, 0, 22, 0, 32, 0, 14, 0, 24, 0, 34, 0, 15, 0, 25, 0, 35, 0, 146, 0, 13, 0, 23, 0, 33, 0, 16, 1, 26, 0, 36, 0, 17, 0, 27, 1, 37, 0, 76, '0', 330, rec_];
  w(0, 'ENDSEC', 0, 'SECTION', 2, 'OBJECTS',
    0, 'DICTIONARY', 5, 'C', 330, '0', 100, 'AcDbDictionary', 281, '1', 3, 'ACAD_GROUP', 350, 'D', 3, 'ACAD_LAYOUT', 350, '1A', 3, 'ACAD_PLOTSTYLENAME', 350, 'E',
    0, 'DICTIONARY', 5, 'D', 330, 'C', 100, 'AcDbDictionary', 281, '1',
    0, 'ACDBDICTIONARYWDFLT', 5, 'E', 330, 'C', 100, 'AcDbDictionary', 281, '1', 3, 'Normal', 350, 'F', 100, 'AcDbDictionaryWithDefault', 340, 'F',
    0, 'ACDBPLACEHOLDER', 5, 'F', 330, 'E',
    0, 'DICTIONARY', 5, '1A', 330, 'C', 100, 'AcDbDictionary', 281, '1', 3, 'Layout1', 350, '1E', 3, 'Model', 350, '22',
    ...layout('1E', 'Layout1', '1', '1B', '688'), ...layout('22', 'Model', '0', '1F', '1712'), 0, 'ENDSEC', 0, 'EOF');
  return out.join('\r\n') + '\r\n';
}

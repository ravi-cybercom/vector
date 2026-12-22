// EPS level 3 and PDF 1.4 writers. Both use points and a y-up page.
const n = (v) => { const s = v.toFixed(3).replace(/\.?0+$/, ''); return s === '-0' ? '0' : s; };
const rgb = (hex) => [1, 3, 5].map((i) => n(parseInt(hex.slice(i, i + 2), 16) / 255)).join(' ');

/** A gradient as a PostScript or PDF dictionary; both languages share this form. */
function shading(g) {
  const s = g.stops, tone = (hex) => `[${rgb(hex)}]`, part = (a, b) => `<< /FunctionType 2 /Domain [0 1] /C0 ${tone(a[1])} /C1 ${tone(b[1])} /N 1 >>`;
  const parts = s.slice(1).map((b, i) => part(s[i], b));
  const fn = parts.length === 1 ? parts[0] : `<< /FunctionType 3 /Domain [0 1] /Functions [${parts.join(' ')}] /Bounds [${s.slice(1, -1).map(([t]) => t.toFixed(5)).join(' ')}] /Encode [${parts.map(() => '0 1').join(' ')}] >>`;
  return `<< /ShadingType ${g.kind === 'linear' ? 2 : 3} /ColorSpace /DeviceRGB /Coords [${g.kind === 'linear' ? [g.x1, g.y1, g.x2, g.y2].map(n).join(' ') : '0 0 0 0 0 1'}] /Function ${fn} /Extend [true true] >>`;
}
/** From the gradient's own space to the page. */
const placed = (g, k, H) => `[${[g.m[0] * k, 0, 0, -g.m[1] * k, g.m[2] * k, H - g.m[3] * k].map((v) => +v.toFixed(5)).join(' ')}]`;

function draw(scene, k, H, ops) {
  const paint = (c, op) => (c.grad ? ops.pattern(c, op, k, H) : `${rgb(c.hex)} ${op}\n`);
  const X = (x) => n(x * k), Y = (y) => n(H - y * k);
  const path = (paths) => paths.map((p) => {
    let s = `${X(p.x)} ${Y(p.y)} ${ops.m}\n`;
    for (const g of p.segs) s += g.t === 'L' ? `${X(g.x)} ${Y(g.y)} ${ops.l}\n` : `${X(g.x1)} ${Y(g.y1)} ${X(g.x2)} ${Y(g.y2)} ${X(g.x)} ${Y(g.y)} ${ops.c}\n`;
    return s + (p.closed ? `${ops.h}\n` : '');
  }).join('');
  let out = '';
  if (scene.gaps.length) {
    out += `${ops.q}\n`;
    // Every outline must run the same way for the nonzero rule to join them; they do.
    if (scene.clip) out += `${ops.start}${path(scene.clip)}${ops.clip}\n`;
    out += `${n(scene.gapWidth * k)} ${ops.w}\n`;
    let last = '';
    for (const g of scene.gaps) { const c = paint(g.color, ops.RG); if (c !== last) out += last = c; out += `${ops.start}${path(g.paths)}${ops.S}\n`; }
    out += `${ops.Q}\n`;
  }
  if (!scene.fill) out += `${n(scene.strokeWidth * k)} ${ops.w} 1 ${ops.j} 1 ${ops.J}\n`;
  let alpha = 1;
  for (const g of scene.groups) for (const it of g.items) {
    if (ops.gs && scene.fill && it.color.alpha !== alpha) { alpha = it.color.alpha; out += ops.gs(alpha); }
    out += `${paint(!scene.fill && scene.strokeColor ? { hex: scene.strokeColor } : it.color, scene.fill ? ops.rg : ops.RG)}${ops.start}${path(it.paths)}${scene.fill ? ops.f : ops.S}\n`;
  }
  return out;
}

export function toEPS(scene) {
  const k = 72 / scene.options.dpi, W = scene.width * k, H = scene.height * k, used = new Map();
  const ops = { m: 'm', l: 'l', c: 'c', h: 'h', q: 'gsave', Q: 'grestore', w: 'setlinewidth', RG: 'rg', rg: 'rg', S: 'stroke', f: 'eofill', j: 'setlinejoin', J: 'setlinecap', clip: 'clip newpath', start: 'n\n', pattern: (c) => { used.set(c.id, c.grad); return `P${c.id} setpattern\n`; } };
  const body = draw(scene, k, H, ops);
  return `%!PS-Adobe-3.0 EPSF-3.0
%%BoundingBox: 0 0 ${Math.ceil(W)} ${Math.ceil(H)}
%%HiResBoundingBox: 0 0 ${n(W)} ${n(H)}
%%Creator: Pathloom
%%LanguageLevel: 3
%%Pages: 1
%%EndComments
%%Page: 1 1
gsave
/m {moveto} bind def /l {lineto} bind def /c {curveto} bind def /h {closepath} bind def /n {newpath} bind def /rg {setrgbcolor} bind def
${[...used].map(([id, g]) => `/P${id} << /PatternType 2 /Shading ${shading(g)} >> ${placed(g, k, H)} makepattern def\n`).join('')}${body}grestore
showpage
%%EOF
`;
}

async function deflate(text) {
  const s = new Blob([text]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

export async function toPDF(scene) {
  const k = 72 / scene.options.dpi, W = scene.width * k, H = scene.height * k, states = new Map(), used = new Map();
  const ops = {
    m: 'm', l: 'l', c: 'c', h: 'h', q: 'q', Q: 'Q', w: 'w', RG: 'RG', rg: 'rg', S: 'S', f: 'f*', j: 'j', J: 'J', clip: 'W n', start: '',
    gs: (a) => { const key = n(a); if (!states.has(key)) states.set(key, `G${states.size}`); return `/${states.get(key)} gs\n`; },
    pattern: (c, op) => { used.set(c.id, c.grad); return op === 'rg' ? `/Pattern cs /P${c.id} scn\n` : `/Pattern CS /P${c.id} SCN\n`; },
  };
  const body = await deflate(draw(scene, k, H, ops));
  const gs = [...states].map(([a, name]) => `/${name} << /Type /ExtGState /ca ${a} >>`).join(' ');
  const patterns = [...used].map(([id, g]) => `/P${id} << /Type /Pattern /PatternType 2 /Matrix ${placed(g, k, H)} /Shading ${shading(g)} >>`).join(' ');
  const enc = new TextEncoder(), parts = [], offs = [];
  let len = 0;
  const put = (d) => { const b = typeof d === 'string' ? enc.encode(d) : d; parts.push(b); len += b.length; };
  const obj = (i, s) => { offs[i] = len; put(`${i} 0 obj\n${s}\nendobj\n`); };
  put('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(W)} ${n(H)}] /Contents 4 0 R /Resources << ${gs ? `/ExtGState << ${gs} >>` : ''}${patterns ? ` /Pattern << ${patterns} >>` : ''} >> >>`);
  offs[4] = len;
  put(`4 0 obj\n<< /Length ${body.length} /Filter /FlateDecode >>\nstream\n`); put(body); put('\nendstream\nendobj\n');
  obj(5, '<< /Producer (Pathloom) >>');
  const xref = len;
  put(`xref\n0 6\n0000000000 65535 f \n${offs.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(len);
  let p = 0;
  for (const b of parts) { out.set(b, p); p += b.length; }
  return out;
}

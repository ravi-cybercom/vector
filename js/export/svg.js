import { fmt as f, pathData } from './scene.js';

const HEAD = {
  '1.0': ['<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.0//EN" "http://www.w3.org/TR/2001/REC-SVG-20010904/DTD/svg10.dtd">\n', 'version="1.0"'],
  '1.1': ['', 'version="1.1"'],
  tiny: ['', 'version="1.2" baseProfile="tiny"'],
};

function shape(it, attrs) {
  const p = it.paths.length === 1 && it.paths[0].prim;
  if (!p || p.kind === 'star' || p.kind === 'polygon') return `<path d="${pathData(it.paths)}"${attrs}/>`;
  const spin = p.rot && Math.abs(p.rot) > 0.005 ? ` transform="rotate(${f(p.rot)} ${f(p.cx)} ${f(p.cy)})"` : '';
  if (p.kind === 'circle') return `<circle cx="${f(p.cx)}" cy="${f(p.cy)}" r="${f(p.r)}"${attrs}/>`;
  if (p.kind === 'ellipse') return `<ellipse cx="${f(p.cx)}" cy="${f(p.cy)}" rx="${f(p.rx)}" ry="${f(p.ry)}"${spin}${attrs}/>`;
  return `<rect x="${f(p.cx - p.w / 2)}" y="${f(p.cy - p.h / 2)}" width="${f(p.w)}" height="${f(p.h)}"${p.r ? ` rx="${f(p.r)}"` : ''}${spin}${attrs}/>`;
}

const f4 = (v) => +v.toFixed(4);

/** Gradient definitions, one per paint in use. */
function gradients(scene) {
  const seen = new Map(), all = [...scene.gaps, ...scene.groups.flatMap((g) => g.items)];
  for (const { color: c } of all) if (c.grad && !seen.has(c.id)) {
    const g = c.grad, [a, d, x, y] = g.m, stops = g.stops.map(([t, hex]) => `<stop offset="${f4(t)}" stop-color="${hex}"/>`).join('');
    const place = a === 1 && d === 1 && !x && !y ? '' : ` gradientTransform="matrix(${f4(a)} 0 0 ${f4(d)} ${f4(x)} ${f4(y)})"`;
    seen.set(c.id, g.kind === 'linear' ? `<linearGradient id="g${c.id}" gradientUnits="userSpaceOnUse" x1="${f(g.x1)}" y1="${f(g.y1)}" x2="${f(g.x2)}" y2="${f(g.y2)}"${place}>${stops}</linearGradient>` : `<radialGradient id="g${c.id}" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1"${place}>${stops}</radialGradient>`);
  }
  return seen.size ? `<defs>${[...seen.values()].join('')}</defs>` : '';
}
const ink = (c) => (c.grad ? `url(#g${c.id})` : c.hex);

export function toSVG(scene) {
  const o = scene.options, [doctype, ver] = HEAD[o.svgAdobe ? '1.1' : o.svgVersion], W = f(scene.width), H = f(scene.height);
  const real = { px: 1, in: o.dpi, cm: o.dpi / 2.54, mm: o.dpi / 25.4 }[o.unit];
  const size = o.svgFixedSize ? ` width="${f(scene.width / real)}${o.unit === 'px' ? '' : o.unit}" height="${f(scene.height / real)}${o.unit === 'px' ? '' : o.unit}"` : '';
  const out = [`<?xml version="1.0" encoding="UTF-8"?>\n${doctype}<svg xmlns="http://www.w3.org/2000/svg" ${ver}${size} viewBox="0 0 ${W} ${H}">`];
  const op = (c, k) => (c.alpha < 1 ? ` ${k}-opacity="${f(c.alpha)}"` : '');
  const defs = gradients(scene);
  if (defs) out.push(defs);
  if (scene.gaps.length) {
    if (scene.clip) out.push(`<clipPath id="shapes">${scene.clip.map((p) => `<path d="${pathData([p])}"/>`).join('')}</clipPath>`);
    const fixed = o.gapNonScaling && !o.svgAdobe ? ' vector-effect="non-scaling-stroke"' : '';
    out.push(`<g fill="none" stroke-width="${f(scene.gapWidth)}" stroke-linecap="butt"${scene.clip ? ' clip-path="url(#shapes)"' : ''}>`);
    // One path per colour keeps the file small.
    const by = new Map();
    for (const g of scene.gaps) by.set(ink(g.color), (by.get(ink(g.color)) || '') + pathData(g.paths));
    for (const [hex, d] of by) out.push(`<path stroke="${hex}" d="${d}"${fixed}/>`);
    out.push('</g>');
  }
  if (!scene.fill) out.push(`<g fill="none" stroke-width="${f(scene.strokeWidth)}" stroke-linejoin="round" stroke-linecap="round">`);
  for (const g of scene.groups) {
    // A colour group carries the colour once.
    const shared = scene.options.groupBy === 'color' && scene.fill ? g.items[0]?.color : null;
    if (g.name !== undefined) out.push(shared ? `<g fill="${ink(shared)}"${op(shared, 'fill')}>` : '<g>');
    for (const it of g.items) {
      const fixed = o.strokeNonScaling && !o.svgAdobe ? ' vector-effect="non-scaling-stroke"' : '';
      const a = shared ? '' : scene.fill ? ` fill="${ink(it.color)}"${op(it.color, 'fill')}` : ` stroke="${scene.strokeColor || ink(it.color)}"${fixed}`;
      out.push(shape(it, scene.fill && it.paths.length > 1 ? `${a} fill-rule="evenodd"` : a));
    }
    if (g.name !== undefined) out.push('</g>');
  }
  if (!scene.fill) out.push('</g>');
  out.push('</svg>');
  return out.join('\n');
}

import { buildScene, countNodes, pathData } from './scene.js';
import { toSVG } from './svg.js';
import { toEPS, toPDF } from './print.js';
import { toDXF } from './dxf.js';
import { toBMP, toGIF, toTIFF } from './raster.js';

const TYPES = { svg: 'image/svg+xml', eps: 'application/postscript', pdf: 'application/pdf', ai: 'application/pdf', dxf: 'image/vnd.dxf', png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', tiff: 'image/tiff' };
export const PIXEL = ['png', 'jpg', 'gif', 'bmp', 'tiff'];

async function toPixels(result, options, edits) {
  // Pixel files are drawn larger than the source by the chosen factor.
  const scene = buildScene(result, options, edits), k = options.pngScale || 1;
  const w = Math.max(1, Math.round(scene.width * k)), h = Math.max(1, Math.round(scene.height * k));
  if (w * h > 120e6 || w > 16384 || h > 16384) throw new Error(`A ${w} × ${h} image is too large for a browser. Choose a smaller pixel scale or output size.`);
  const { paintScene } = await import('../viewer.js');
  const canvas = new OffscreenCanvas(w, h), c = canvas.getContext('2d');
  if (options.format === 'jpg') { c.fillStyle = '#fff'; c.fillRect(0, 0, w, h); }
  c.scale(w / scene.width, h / scene.height);
  const wrap = (g) => ({ ...g, path: new Path2D(pathData(g.paths)) });
  let clip = null;
  if (scene.clip) { clip = new Path2D(); for (const p of scene.clip) clip.addPath(new Path2D(pathData([p]))); }
  paintScene(c, scene, scene.groups.flatMap((g) => g.items).map(wrap), scene.gaps.map(wrap), clip, { gap: scene.gapWidth, stroke: scene.strokeWidth });
  const f = options.format, type = TYPES[f];
  if (f === 'png' || f === 'jpg') return canvas.convertToBlob({ type, quality: 0.92 });
  return new Blob([f === 'bmp' ? toBMP(canvas) : f === 'gif' ? toGIF(canvas) : toTIFF(canvas, scene.options.dpi * k)], { type });
}

/** Writes the result as a file. Resolves to a Blob. */
export async function exportFile(result, options, edits) {
  if (PIXEL.includes(options.format)) return toPixels(result, options, edits);
  const scene = buildScene(result, options, edits);
  const body = { svg: toSVG, eps: toEPS, pdf: toPDF, ai: toPDF, dxf: toDXF }[options.format](scene);
  return new Blob([await body], { type: TYPES[options.format] });
}

export { buildScene, countNodes };

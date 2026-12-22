# Pathloom

Turns PNG, JPG, GIF, BMP and WebP images into SVG, PDF, AI, EPS, DXF or clean PNG files. Everything runs in the browser: no server, no account, no upload.

## Run it

It is a static site with no build step. Browsers block module scripts on `file://`, so serve the folder:

```bash
npm start          # http://localhost:8080
npm test           # needs Node 20 or later
```

To publish it with GitHub Pages, open **Settings → Pages**, choose **Deploy from a branch**, and pick the branch and the `/ (root)` folder.

## Features

- Detects photos, soft-edged art and hard-edged art, and traces each its own way; a guided setup asks instead
- Automatic, unlimited or fixed colour count, or your own palette; three detail levels; noise cleanup and speck removal
- Colour map view with brush, fill and dissolve tools, and a finder for lines that may have broken
- One-click fixes for common problems; side-by-side, slider, overlay, segment and outline views
- PNG, JPG, GIF, BMP and TIFF output; images up to 12 megapixels; saved preferences
- Gradients and soft shading written as real linear and radial gradient fills (`js/engine/surfaces.js`)
- Outlines built from real lines, arcs and long curves (`js/engine/plan.js`), with few points
- Smooth line art tracing, and a “Black lines only” mode that drops every other colour
- Shadow removal for photographed or scanned drawings
- English and Hindi interface (`js/i18n.js`)
- Several images at once, saved as one zip
- Borders placed to a fraction of a pixel using edge blending
- Recognises circles, ellipses, rounded and rotated rectangles, polygons and stars; evens out mirrored shapes
- Lines, circular arcs, elliptical arcs, quadratic and cubic curves
- Crop, background removal, palette editing, shape recolour, remove and merge, corner rounding, undo and redo
- Fill, outline or shared-edge drawing; cut-out or stacked shapes; grouping; seam filling; output size and units

## How it works

| Step | File |
| --- | --- |
| Find the palette and give every pixel a colour | `js/engine/color.js`, `js/engine/segment.js` |
| Find where borders run inside edge pixels | `js/engine/mix.js` |
| Find thin lines and small text, and their true colour | `js/engine/strokes.js` |
| Fit linear and radial gradients to shaded areas | `js/engine/surfaces.js` |
| Merge photos into regions (statistical region merging) | `js/engine/regions.js` |
| Build a graph of shared borders between regions | `js/engine/graph.js` |
| Fit shapes, lines, arcs and curves | `js/engine/fit.js`, `js/engine/curves.js` |
| Write files | `js/export/` |
| Page, editor and canvas | `index.html`, `js/app.js`, `js/viewer.js`, `js/worker.js` |

The engine has no dependencies and can be used by itself:

```js
import { vectorize } from './js/engine/index.js';
import { exportFile } from './js/export/index.js';

const result = vectorize({ data, width, height }); // RGBA pixels, as in ImageData
const blob = await exportFile(result, { format: 'svg' });
```

## Limits

Images over 3 megapixels are scaled down first, unless you raise the limit (up to 12) in Preferences. Tracing uses geometry, not a trained model, so photos become many small shapes, and very small or blurry text may need a larger source image.

AI files are PDF based, not the older native Illustrator format.

## Credits

Code is MIT licensed. The sample images are original and can be redrawn with `tools/make-samples.mjs`. The typeface is Schibsted Grotesk, under the SIL Open Font License (`fonts/OFL.txt`).

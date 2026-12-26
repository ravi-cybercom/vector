// Pencil, eraser and restore strokes on the picture itself. Strokes are kept as lists of
// points in the pixels of the opened file, so they survive cropping and resizing.

const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };

/** Takes the shake out of a hand-drawn stroke. Its ends stay where they are. */
export function calm(pts, size) {
  if (pts.length < 4) return pts;
  // Even spacing first, so that slow and fast parts are treated alike.
  const gap = Math.max(0.5, size / 4), p = [pts[0]];
  let left = gap;
  for (let i = 1; i < pts.length; i++) {
    let [x, y] = pts[i - 1];
    const [u, v] = pts[i];
    for (let d = Math.hypot(u - x, v - y); d >= left; d = Math.hypot(u - x, v - y)) { x += ((u - x) / d) * left; y += ((v - y) / d) * left; p.push([x, y]); left = gap; }
    left -= Math.hypot(u - x, v - y);
  }
  p.push(pts[pts.length - 1]);
  const r = 4;
  let q = p;
  for (let pass = 0; pass < 2; pass++) q = q.map((_, i) => {
    const m = Math.min(r, i, q.length - 1 - i);
    let x = 0, y = 0;
    for (let j = -m; j <= m; j++) { x += q[i + j][0]; y += q[i + j][1]; }
    return [x / (2 * m + 1), y / (2 * m + 1)];
  });
  return q;
}

export function tracePath(c, pts) {
  c.beginPath(); c.moveTo(...pts[0]);
  if (pts.length === 1) c.lineTo(pts[0][0] + 0.01, pts[0][1]);
  for (let i = 1; i < pts.length - 1; i++) c.quadraticCurveTo(...pts[i], (pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2);
  if (pts.length > 1) c.lineTo(...pts[pts.length - 1]);
}

/**
 * Draws strokes over a picture and returns the new canvas; the given one is left alone.
 * @param {HTMLCanvasElement} base the picture without strokes
 * @param {object[]} ops {k: 'pen' | 'erase' | 'restore', hex, size, pts, hard}; hex null erases to see-through
 * @param {object} at x, y: where the picture starts in the file; k: how much it was scaled
 */
export function drawStrokes(base, ops, { x, y, k }) {
  const out = canvas(base.width, base.height), c = out.getContext('2d', { willReadFrequently: true });
  c.drawImage(base, 0, 0);
  for (const op of ops) {
    const pts = op.pts.map((p) => [(p[0] - x) * k, (p[1] - y) * k]), size = Math.max(1, op.size * k), pad = size / 2 + 2;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [u, v] of pts) { x0 = Math.min(x0, u); y0 = Math.min(y0, v); x1 = Math.max(x1, u); y1 = Math.max(y1, v); }
    x0 = Math.max(0, Math.floor(x0 - pad)); y0 = Math.max(0, Math.floor(y0 - pad)); x1 = Math.min(out.width, Math.ceil(x1 + pad)); y1 = Math.min(out.height, Math.ceil(y1 + pad));
    const w = x1 - x0, h = y1 - y0;
    if (w < 1 || h < 1) continue;
    const mask = canvas(w, h), m = mask.getContext('2d');
    m.translate(-x0, -y0); m.lineCap = m.lineJoin = 'round'; m.lineWidth = size;
    tracePath(m, pts); m.stroke(); m.setTransform(1, 0, 0, 1, 0, 0);
    // A picture with pixel steps gets strokes with pixel steps, or it would gain colours it never had.
    if (op.hard) { const im = m.getImageData(0, 0, w, h), d = im.data; for (let i = 3; i < d.length; i += 4) d[i] = d[i] > 127 ? 255 : 0; m.putImageData(im, 0, 0); }
    if (op.k === 'restore' || op.hex === null) { c.globalCompositeOperation = 'destination-out'; c.drawImage(mask, x0, y0); }
    if (op.k !== 'restore' && op.hex === null) { c.globalCompositeOperation = 'source-over'; continue; }
    m.globalCompositeOperation = 'source-in';
    if (op.k === 'restore') m.drawImage(base, -x0, -y0); else { m.fillStyle = op.hex; m.fillRect(0, 0, w, h); }
    // What was cut out and what is put back add up exactly.
    c.globalCompositeOperation = op.k === 'restore' ? 'lighter' : 'source-over';
    c.drawImage(mask, x0, y0);
    c.globalCompositeOperation = 'source-over';
  }
  return out;
}

/** The paper: the most common colour along the edge of the picture, or null when that is see-through. */
export function paperOf({ data, width: w, height: h }) {
  const bins = new Map();
  const add = (i) => {
    const o = i * 4, clear = data[o + 3] < 128, key = clear ? -1 : ((data[o] >> 3) << 10) | ((data[o + 1] >> 3) << 5) | (data[o + 2] >> 3);
    const b = bins.get(key) || [0, 0, 0, 0];
    b[0]++; for (let c = 0; c < 3; c++) b[c + 1] += data[o + c];
    bins.set(key, b);
  };
  for (let x = 0; x < w; x++) { add(x); add((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { add(y * w); add(y * w + w - 1); }
  const [key, b] = [...bins].sort((p, q) => q[1][0] - p[1][0])[0];
  return key < 0 ? null : `#${[1, 2, 3].map((c) => Math.round(b[c] / b[0]).toString(16).padStart(2, '0')).join('')}`;
}

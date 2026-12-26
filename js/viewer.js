// Zoomable canvas that shows the source image, the vector result, or both.
import { calm, tracePath } from './draw.js';
import { buildScene, pathData, regionAt } from './export/scene.js';

export class Viewer {
  constructor(canvas, { onPick, interactive = true } = {}) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d'); this.onPick = onPick;
    this.mode = 'split'; this.split = 0.5; this.zoom = 1; this.x = 0; this.y = 0;
    this.selected = new Set(); this.showNodes = false; this.fitted = true; this.pointers = new Map();
    new ResizeObserver(() => this.resize()).observe(canvas);
    if (interactive) {
      canvas.addEventListener('wheel', (e) => { e.preventDefault(); const r = canvas.getBoundingClientRect(); this.zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0016)), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
    }
    this.pan = interactive;
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    for (const t of ['pointerup', 'pointercancel']) canvas.addEventListener(t, (e) => this.up(e, t === 'pointerup'));
  }

  setImage(bitmap, w, h) { this.image = bitmap; this.w = w; this.h = h; this.items = null; this.selected.clear(); this.fit(); }

  /** Swaps in an edited picture of the same size without moving the view. */
  replaceImage(bitmap) { this.image = bitmap; this.draw(); }

  setResult(result, options, edits) {
    this.result = result;
    const s = buildScene(result, { ...options, format: 'svg', svgVersion: '1.1', svgAdobe: false, sizeMode: 'same' }, edits);
    this.scene = s;
    this.items = s.groups.flatMap((g) => g.items).map((it) => ({ ...it, path: new Path2D(pathData(it.paths)) }));
    this.gaps = s.gaps.map((g) => ({ color: g.color, path: new Path2D(pathData(g.paths)) }));
    this.clip = null;
    if (s.clip) { this.clip = new Path2D(); for (const p of s.clip) this.clip.addPath(new Path2D(pathData([p]))); }
    this.segments = null;
    this.outlines = new Map(result.regions.map((r) => [r.id, null]));
    this.draw();
  }

  resize() {
    const r = this.canvas.getBoundingClientRect(), d = window.devicePixelRatio || 1;
    if (!r.width) return;
    this.cw = r.width; this.ch = r.height;
    this.canvas.width = Math.round(r.width * d); this.canvas.height = Math.round(r.height * d);
    if (this.fitted) this.fit(); else this.draw();
  }

  fit() {
    if (!this.w || !this.cw) return;
    const pad = this.pad ?? 28, cw = this.mode === 'side' ? this.cw / 2 : this.cw;
    this.zoom = Math.min((cw - pad * 2) / this.w, (this.ch - pad * 2) / this.h);
    if (this.cover) this.zoom = Math.max(this.cw / this.w, this.ch / this.h) * this.cover;
    this.x = (this.cw - this.w * this.zoom) / 2; this.y = (this.ch - this.h * this.zoom) / 2;
    this.fitted = true;
    this.draw();
  }

  zoomAt(f, cx = this.cw / 2, cy = this.ch / 2) {
    const z = Math.min(80, Math.max(0.05, this.zoom * f)), k = z / this.zoom;
    this.x = cx - (cx - this.x) * k; this.y = cy - (cy - this.y) * k; this.zoom = z; this.fitted = false;
    this.draw();
  }

  /** In side-by-side view each half shows the same place, shifted by a quarter of the width. */
  shift(px) { return this.mode === 'side' && !this.cropping ? (px < this.cw / 2 ? -this.cw / 4 : this.cw / 4) : 0; }

  toImage(e) { const r = this.canvas.getBoundingClientRect(), px = e.clientX - r.left; return [(px - this.x - this.shift(px)) / this.zoom, (e.clientY - r.top - this.y) / this.zoom]; }

  down(e) {
    this.canvas.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, [e.clientX, e.clientY]);
    const r = this.canvas.getBoundingClientRect();
    this.start = [e.clientX, e.clientY]; this.moved = false;
    this.dragSplit = this.mode === 'split' && Math.abs(e.clientX - r.left - this.split * this.cw) < 22;
    if (this.cropping) this.cropFrom = this.toImage(e);
    this.stroke = this.brush && !this.dragSplit && !this.cropping && !this.held && e.button === 0 ? [this.toImage(e)] : null;
    if (this.stroke) this.draw();
  }

  move(e) {
    const p = this.pointers.get(e.pointerId), r = this.canvas.getBoundingClientRect();
    this.cursorAt = this.toImage(e);
    if (!p) {
      if (this.brush) this.draw();
      this.canvas.style.cursor = this.cropping ? 'crosshair' : this.mode === 'split' && Math.abs(e.clientX - r.left - this.split * this.cw) < 22 ? 'ew-resize' : this.cursor || 'grab';
      return;
    }
    if (Math.hypot(e.clientX - this.start[0], e.clientY - this.start[1]) > 4) this.moved = true;
    if (this.pointers.size === 2 && this.pan) {
      this.stroke = null;
      const q = [...this.pointers].find(([id]) => id !== e.pointerId)[1];
      const before = Math.hypot(p[0] - q[0], p[1] - q[1]), after = Math.hypot(e.clientX - q[0], e.clientY - q[1]);
      if (before > 0) this.zoomAt(after / before, (e.clientX + q[0]) / 2 - r.left, (e.clientY + q[1]) / 2 - r.top);
    } else if (this.cropping) {
      const [x, y] = this.toImage(e), [a, b] = this.cropFrom, c = (v, m) => Math.round(Math.min(m, Math.max(0, v)));
      const x0 = c(Math.min(a, x), this.w), y0 = c(Math.min(b, y), this.h);
      this.crop = { x: x0, y: y0, w: c(Math.max(a, x), this.w) - x0, h: c(Math.max(b, y), this.h) - y0 };
      this.draw();
    } else if (this.stroke) {
      // Shift keeps the line straight.
      if (e.shiftKey) this.stroke.length = 1;
      for (const q of (!e.shiftKey && e.getCoalescedEvents?.()) || []) this.stroke.push(this.toImage(q));
      this.stroke.push(this.toImage(e)); this.draw();
    }
    else if (this.dragSplit) this.setSplit((e.clientX - r.left) / this.cw);
    else if (this.moved && this.pan) { this.x += e.clientX - p[0]; this.y += e.clientY - p[1]; this.fitted = false; this.draw(); }
    this.pointers.set(e.pointerId, [e.clientX, e.clientY]);
  }

  up(e, tap) {
    if (this.stroke) { const s = this.stroke; this.stroke = null; if (tap) this.onStroke?.(s); }
    else if (tap && !this.moved && !this.cropping && !this.dragSplit && this.pointers.size === 1) this.onPick?.(this.toImage(e), e);
    this.pointers.delete(e.pointerId);
    this.dragSplit = false;
  }

  setSplit(v) { this.split = Math.min(0.98, Math.max(0.02, v)); this.draw(); this.onSplit?.(this.split); }

  regionAt(x, y) {
    return this.result ? regionAt(this.result, x, y) : -1;
  }

  regionPath(id) {
    if (!this.outlines.get(id)) {
      const r = this.result, g = r.regions.find((q) => q.id === id);
      if (!g) return null;
      this.outlines.set(id, new Path2D([g.outer, ...g.holes].flat().map((e) => pathData([r.chains[e >> 1].path])).join('')));
    }
    return this.outlines.get(id);
  }

  draw() { if (!this.queued) { this.queued = true; requestAnimationFrame(() => { this.queued = false; this.paint(); }); } }

  paint() {
    const { ctx: c, cw, ch, zoom: z } = this;
    if (!cw || !this.w) return;
    const d = this.canvas.width / cw;
    const m = this.cropping || !this.items || this.flip ? 'source' : this.mode;
    let dx = 0;
    const view = () => c.setTransform(d * z, 0, 0, d * z, d * (this.x + dx), d * this.y);
    c.setTransform(d, 0, 0, d, 0, 0);
    c.clearRect(0, 0, cw, ch);
    if (m === 'side') {
      const q = cw / 4;
      for (const [x, off, f] of [[0, -q, () => this.source(c, z)], [cw / 2, q, () => this.vector(c, z)]]) {
        c.save(); c.setTransform(d, 0, 0, d, 0, 0); c.beginPath(); c.rect(x, 0, cw / 2, ch); c.clip();
        dx = off; this.checks(c, off); view(); f(); c.restore();
      }
      c.setTransform(d, 0, 0, d, 0, 0); c.fillStyle = '#17231f'; c.fillRect(cw / 2 - 1, 0, 2, ch);
    } else this.checks(c, 0);
    const src = () => { view(); this.source(c, z); };
    if (m === 'side') { /* Drawn above. */ } else if (m === 'source') src();
    else if (m === 'overlay') { src(); c.fillStyle = '#ffffff80'; c.fillRect(0, 0, this.w, this.h); this.wires(c, z, true); }
    else if (m === 'split') {
      const s = this.split * cw;
      const side = (x, w, f) => { c.save(); c.setTransform(d, 0, 0, d, 0, 0); c.beginPath(); c.rect(x, 0, w, ch); c.clip(); f(); c.restore(); };
      side(0, s, src); side(s, cw - s, () => { view(); this.vector(c, z); });
      c.setTransform(d, 0, 0, d, 0, 0);
      c.fillStyle = '#17231f'; c.fillRect(s - 1, 0, 2, ch);
      c.beginPath(); c.arc(s, ch / 2, 15, 0, 7); c.fill();
      c.strokeStyle = '#fff'; c.lineWidth = 2; c.lineCap = c.lineJoin = 'round'; c.beginPath();
      c.moveTo(s - 4, ch / 2 - 5); c.lineTo(s - 9, ch / 2); c.lineTo(s - 4, ch / 2 + 5); c.moveTo(s + 4, ch / 2 - 5); c.lineTo(s + 9, ch / 2); c.lineTo(s + 4, ch / 2 + 5); c.stroke();
    } else if (m === 'segments') { view(); c.imageSmoothingEnabled = false; c.drawImage(this.segmentImage(), 0, 0, this.w, this.h); }
    else if (m === 'outline') { view(); this.wires(c, z); } else { view(); this.vector(c, z); }

    if (m === 'side') dx = cw / 4;
    if (this.items && !this.cropping && this.selected.size) {
      view();
      for (const id of this.selected) {
        const p = this.regionPath(id);
        if (!p) continue;
        c.lineWidth = 4 / z; c.strokeStyle = '#fff'; c.stroke(p); c.lineWidth = 2 / z; c.strokeStyle = '#d92f6b'; c.stroke(p);
      }
    }
    if (this.showCorners && this.result && !this.cropping) {
      c.setTransform(d, 0, 0, d, 0, 0);
      for (const k of this.result.corners) {
        const x = k.x * z + this.x + dx, y = k.y * z + this.y;
        if (x < -9 || y < -9 || x > cw + 9 || y > ch + 9) continue;
        c.beginPath(); c.arc(x, y, k.key === this.corner ? 7 : 4.5, 0, 7);
        c.fillStyle = k.r > 0 ? '#d92f6b' : '#fff'; c.fill(); c.lineWidth = 2; c.strokeStyle = k.r > 0 ? '#fff' : '#d92f6b'; c.stroke();
      }
    }
    if (this.brush && !this.cropping) {
      const at = this.cursorAt, s = this.stroke, was = dx;
      for (const half of m === 'side' ? [0, 1] : [null]) {
        c.save();
        if (half !== null) { c.setTransform(d, 0, 0, d, 0, 0); c.beginPath(); c.rect((half * cw) / 2, 0, cw / 2, ch); c.clip(); dx = half ? cw / 4 : -cw / 4; }
        view();
        if (s) { c.lineCap = c.lineJoin = 'round'; c.lineWidth = this.brush.size; c.strokeStyle = this.brush.hex || '#ffffffcc'; tracePath(c, this.brush.calm ? calm(s, this.brush.size) : s); c.stroke(); }
        if (at) for (const [wide, color] of [[3, '#fff'], [1.5, '#d92f6b']]) { c.lineWidth = wide / z; c.strokeStyle = color; c.beginPath(); c.arc(at[0], at[1], this.brush.size / 2, 0, 7); c.stroke(); }
        c.restore();
      }
      dx = was;
    }
    if (this.showSpots && this.result && !this.cropping) {
      c.setTransform(d, 0, 0, d, 0, 0); c.lineWidth = 2; c.strokeStyle = '#d92f6b';
      for (const q of this.result.weak) { c.beginPath(); c.arc(q[0] * z + this.x + dx, q[1] * z + this.y, 9, 0, 7); c.stroke(); }
    }
    if (this.mark) {
      c.setTransform(d, 0, 0, d, 0, 0); c.lineWidth = 3; c.strokeStyle = '#d92f6b'; c.beginPath(); c.arc(this.mark[0] * z + this.x + dx, this.mark[1] * z + this.y, 26, 0, 7); c.stroke();
    }
    if (this.cropping && this.crop?.w) {
      const q = this.crop; view();
      c.fillStyle = 'rgba(23,35,31,.55)'; c.beginPath(); c.rect(0, 0, this.w, this.h); c.rect(q.x, q.y, q.w, q.h); c.fill('evenodd');
      c.lineWidth = 2 / z; c.strokeStyle = '#d92f6b'; c.strokeRect(q.x, q.y, q.w, q.h);
    }
  }

  /** The colour map behind the vector, one flat colour per region, with borders between regions. */
  segmentImage() {
    if (this.segments) return this.segments;
    const r = this.result, W = r.mapWidth, H = r.mapHeight, k = document.createElement('canvas');
    k.width = W; k.height = H;
    const c = k.getContext('2d'), im = c.createImageData(W, H), px = new Uint32Array(im.data.buffer), col = new Map();
    for (const g of r.regions) { const p = r.palette[g.color], [R, G, B] = [1, 3, 5].map((i) => parseInt(p.hex.slice(i, i + 2), 16)); col.set(g.id, ((Math.round(p.alpha * 255) << 24) | (B << 16) | (G << 8) | R) >>> 0); }
    for (let i = 0; i < px.length; i++) px[i] = col.get(r.map[i]) ?? 0;
    c.putImageData(im, 0, 0);
    return (this.segments = k);
  }

  /** Centres an image point at a useful zoom. */
  goTo(x, y, zoom = 8) { this.zoom = Math.max(this.zoom, zoom); this.x = this.cw / 2 - x * this.zoom; this.y = this.ch / 2 - y * this.zoom; this.fitted = false; this.mark = [x, y]; this.draw(); }

  vector(c, z) {
    const s = this.scene, o = s.options;
    paintScene(c, s, this.items, this.gaps, this.clip, { gap: o.gapNonScaling ? s.gapWidth / z : s.gapWidth, stroke: o.strokeNonScaling ? s.strokeWidth / z : s.strokeWidth });
    if (this.showNodes) this.nodes(c, z);
  }

  /** Checks behind see-through areas. */
  checks(c, off) {
    const { cw, ch, zoom: z } = this;
    c.save(); c.beginPath(); c.rect(this.x + off, this.y, this.w * z, this.h * z); c.clip();
    c.fillStyle = '#fff'; c.fillRect(0, 0, cw, ch); c.fillStyle = '#dfe5e0';
    for (let y = 0; y < ch; y += 10) for (let x = (y / 10) % 2 ? 10 : 0; x < cw; x += 20) c.fillRect(x, y, 10, 10);
    c.restore();
  }

  source(c, z) { c.imageSmoothingEnabled = z < 1; c.drawImage(this.image, 0, 0, this.w, this.h); }

  wires(c, z, clear) {
    if (!clear) { c.fillStyle = '#fff'; c.fillRect(0, 0, this.w, this.h); }
    c.lineWidth = 1.2 / z; c.strokeStyle = '#17231f';
    for (const it of this.items) c.stroke(it.path);
    this.nodes(c, z);
  }

  nodes(c, z) {
    const s = 2.4 / z;
    c.fillStyle = '#d92f6b';
    for (const it of this.items) for (const p of it.paths) for (const q of p.segs) c.fillRect(q.x - s, q.y - s, s * 2, s * 2);
  }
}

/** Canvas paint for a colour: the plain colour or its gradient. */
function paintOf(c, color) {
  const g = color.grad;
  if (!g) return color.hex;
  const [a, d, x, y] = g.m, p = g.kind === 'linear' ? c.createLinearGradient(g.x1, g.y1, g.x2, g.y2) : c.createRadialGradient(0, 0, 0, 0, 0, 1);
  for (const [t, hex] of g.stops) p.addColorStop(Math.min(1, Math.max(0, t)), hex);
  return { p, a, d, x, y };
}

/** Fills or strokes with a gradient stretched to its place. */
function draw(c, path, paint, how) {
  if (typeof paint === 'string') { if (how === 'fill') { c.fillStyle = paint; c.fill(path, 'evenodd'); } else { c.strokeStyle = paint; c.stroke(path); } return; }
  const { p, a, d, x, y } = paint, back = new Path2D();
  // Draw in the gradient's own space and undo that space for the outline.
  back.addPath(path, { a: 1 / a, b: 0, c: 0, d: 1 / d, e: -x / a, f: -y / d });
  c.save();
  if (how !== 'fill') c.lineWidth /= Math.sqrt(a * d);
  c.transform(a, 0, 0, d, x, y);
  if (how === 'fill') { c.fillStyle = p; c.fill(back, 'evenodd'); } else { c.strokeStyle = p; c.stroke(back); }
  c.restore();
}

export function paintScene(c, scene, items, gaps, clip, width) {
  if (gaps.length) {
    c.save();
    if (clip) c.clip(clip);
    c.lineWidth = width.gap; c.lineCap = 'butt';
    for (const g of gaps) draw(c, g.path, paintOf(c, g.color), 'stroke');
    c.restore();
  }
  c.lineWidth = width.stroke; c.lineJoin = c.lineCap = 'round';
  for (const it of items) {
    c.globalAlpha = it.color.alpha;
    draw(c, it.path, scene.fill || !scene.strokeColor ? paintOf(c, it.color) : scene.strokeColor, scene.fill ? 'fill' : 'stroke');
  }
  c.globalAlpha = 1;
}

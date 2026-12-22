// Zoomable canvas that shows the source image, the vector result, or both.
import { buildScene, pathData } from './export/scene.js';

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

  setResult(result, options, edits) {
    this.result = result;
    const s = buildScene(result, { ...options, format: 'svg', svgVersion: '1.1', svgAdobe: false, sizeMode: 'same' }, edits);
    this.scene = s;
    this.items = s.groups.flatMap((g) => g.items).map((it) => ({ ...it, path: new Path2D(pathData(it.paths)) }));
    this.gaps = s.gaps.map((g) => ({ color: g.color, path: new Path2D(pathData(g.paths)) }));
    this.clip = null;
    if (s.clip) { this.clip = new Path2D(); for (const p of s.clip) this.clip.addPath(new Path2D(pathData([p]))); }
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
    const pad = this.pad ?? 28;
    this.zoom = Math.min((this.cw - pad * 2) / this.w, (this.ch - pad * 2) / this.h);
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

  toImage(e) { const r = this.canvas.getBoundingClientRect(); return [(e.clientX - r.left - this.x) / this.zoom, (e.clientY - r.top - this.y) / this.zoom]; }

  down(e) {
    this.canvas.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, [e.clientX, e.clientY]);
    const r = this.canvas.getBoundingClientRect();
    this.start = [e.clientX, e.clientY]; this.moved = false;
    this.dragSplit = this.mode === 'split' && Math.abs(e.clientX - r.left - this.split * this.cw) < 22;
    if (this.cropping) this.cropFrom = this.toImage(e);
  }

  move(e) {
    const p = this.pointers.get(e.pointerId), r = this.canvas.getBoundingClientRect();
    if (!p) {
      this.canvas.style.cursor = this.cropping ? 'crosshair' : this.mode === 'split' && Math.abs(e.clientX - r.left - this.split * this.cw) < 22 ? 'ew-resize' : this.cursor || 'grab';
      return;
    }
    if (Math.hypot(e.clientX - this.start[0], e.clientY - this.start[1]) > 4) this.moved = true;
    if (this.pointers.size === 2 && this.pan) {
      const q = [...this.pointers].find(([id]) => id !== e.pointerId)[1];
      const before = Math.hypot(p[0] - q[0], p[1] - q[1]), after = Math.hypot(e.clientX - q[0], e.clientY - q[1]);
      if (before > 0) this.zoomAt(after / before, (e.clientX + q[0]) / 2 - r.left, (e.clientY + q[1]) / 2 - r.top);
    } else if (this.cropping) {
      const [x, y] = this.toImage(e), [a, b] = this.cropFrom, c = (v, m) => Math.round(Math.min(m, Math.max(0, v)));
      const x0 = c(Math.min(a, x), this.w), y0 = c(Math.min(b, y), this.h);
      this.crop = { x: x0, y: y0, w: c(Math.max(a, x), this.w) - x0, h: c(Math.max(b, y), this.h) - y0 };
      this.draw();
    } else if (this.dragSplit) this.setSplit((e.clientX - r.left) / this.cw);
    else if (this.moved && this.pan) { this.x += e.clientX - p[0]; this.y += e.clientY - p[1]; this.fitted = false; this.draw(); }
    this.pointers.set(e.pointerId, [e.clientX, e.clientY]);
  }

  up(e, tap) {
    if (tap && !this.moved && !this.cropping && !this.dragSplit && this.pointers.size === 1) this.onPick?.(this.toImage(e), e);
    this.pointers.delete(e.pointerId);
    this.dragSplit = false;
  }

  setSplit(v) { this.split = Math.min(0.98, Math.max(0.02, v)); this.draw(); this.onSplit?.(this.split); }

  regionAt(x, y) {
    const r = this.result;
    if (!r || x < 0 || y < 0 || x >= r.width || y >= r.height) return -1;
    return r.map[Math.floor((y * r.mapHeight) / r.height) * r.mapWidth + Math.floor((x * r.mapWidth) / r.width)];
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
    const view = () => c.setTransform(d * z, 0, 0, d * z, d * this.x, d * this.y);
    c.setTransform(d, 0, 0, d, 0, 0);
    c.clearRect(0, 0, cw, ch);
    // Checks behind see-through areas.
    c.save(); c.beginPath(); c.rect(this.x, this.y, this.w * z, this.h * z); c.clip();
    c.fillStyle = '#fff'; c.fillRect(0, 0, cw, ch); c.fillStyle = '#dfe5e0';
    for (let y = 0; y < ch; y += 10) for (let x = (y / 10) % 2 ? 10 : 0; x < cw; x += 20) c.fillRect(x, y, 10, 10);
    c.restore();
    const src = () => { view(); c.imageSmoothingEnabled = z < 1; c.drawImage(this.image, 0, 0, this.w, this.h); };
    const m = this.cropping || !this.items ? 'source' : this.mode;
    if (m === 'source') src();
    else if (m === 'split') {
      const s = this.split * cw;
      const side = (x, w, f) => { c.save(); c.setTransform(d, 0, 0, d, 0, 0); c.beginPath(); c.rect(x, 0, w, ch); c.clip(); f(); c.restore(); };
      side(0, s, src); side(s, cw - s, () => { view(); this.vector(c, z); });
      c.setTransform(d, 0, 0, d, 0, 0);
      c.fillStyle = '#17231f'; c.fillRect(s - 1, 0, 2, ch);
      c.beginPath(); c.arc(s, ch / 2, 15, 0, 7); c.fill();
      c.strokeStyle = '#fff'; c.lineWidth = 2; c.lineCap = c.lineJoin = 'round'; c.beginPath();
      c.moveTo(s - 4, ch / 2 - 5); c.lineTo(s - 9, ch / 2); c.lineTo(s - 4, ch / 2 + 5); c.moveTo(s + 4, ch / 2 - 5); c.lineTo(s + 9, ch / 2); c.lineTo(s + 4, ch / 2 + 5); c.stroke();
    } else if (m === 'outline') { view(); this.wires(c, z); } else { view(); this.vector(c, z); }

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
        const x = k.x * z + this.x, y = k.y * z + this.y;
        if (x < -9 || y < -9 || x > cw + 9 || y > ch + 9) continue;
        c.beginPath(); c.arc(x, y, k.key === this.corner ? 7 : 4.5, 0, 7);
        c.fillStyle = k.r > 0 ? '#d92f6b' : '#fff'; c.fill(); c.lineWidth = 2; c.strokeStyle = k.r > 0 ? '#fff' : '#d92f6b'; c.stroke();
      }
    }
    if (this.cropping && this.crop?.w) {
      const q = this.crop; view();
      c.fillStyle = 'rgba(23,35,31,.55)'; c.beginPath(); c.rect(0, 0, this.w, this.h); c.rect(q.x, q.y, q.w, q.h); c.fill('evenodd');
      c.lineWidth = 2 / z; c.strokeStyle = '#d92f6b'; c.strokeRect(q.x, q.y, q.w, q.h);
    }
  }

  vector(c, z) {
    const s = this.scene, o = s.options;
    paintScene(c, s, this.items, this.gaps, this.clip, { gap: o.gapNonScaling ? s.gapWidth / z : s.gapWidth, stroke: o.strokeNonScaling ? s.strokeWidth / z : s.strokeWidth });
    if (this.showNodes) this.nodes(c, z);
  }

  wires(c, z) {
    c.fillStyle = '#fff'; c.fillRect(0, 0, this.w, this.h);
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

export function paintScene(c, scene, items, gaps, clip, width) {
  if (gaps.length) {
    c.save();
    if (clip) c.clip(clip);
    c.lineWidth = width.gap; c.lineCap = 'butt';
    for (const g of gaps) { c.strokeStyle = g.color.hex; c.stroke(g.path); }
    c.restore();
  }
  c.lineWidth = width.stroke; c.lineJoin = c.lineCap = 'round';
  for (const it of items) {
    c.globalAlpha = it.color.alpha;
    if (scene.fill) { c.fillStyle = it.color.hex; c.fill(it.path, 'evenodd'); } else { c.strokeStyle = scene.strokeColor || it.color.hex; c.stroke(it.path); }
  }
  c.globalAlpha = 1;
}

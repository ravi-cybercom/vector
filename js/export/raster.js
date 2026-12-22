// Pixel file writers for formats browsers can't save themselves.

const get = (canvas) => canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);

/** 24-bit BMP. Clear areas become white, because BMP readers ignore opacity. */
export function toBMP(canvas) {
  const { data, width: w, height: h } = get(canvas), row = (w * 3 + 3) & ~3, out = new Uint8Array(54 + row * h), v = new DataView(out.buffer);
  v.setUint16(0, 0x424d); v.setUint32(2, out.length, true); v.setUint32(10, 54, true); v.setUint32(14, 40, true);
  v.setInt32(18, w, true); v.setInt32(22, h, true); v.setUint16(26, 1, true); v.setUint16(28, 24, true); v.setUint32(34, row * h, true);
  for (let y = 0; y < h; y++) for (let x = 0, p = 54 + (h - 1 - y) * row; x < w; x++, p += 3) {
    const i = (y * w + x) * 4, a = data[i + 3] / 255;
    for (let k = 0; k < 3; k++) out[p + k] = data[i + 2 - k] * a + 255 * (1 - a);
  }
  return out;
}

/** Uncompressed RGBA TIFF with its print resolution. */
export function toTIFF(canvas, dpi) {
  const { data, width: w, height: h } = get(canvas), tags = [
    [256, 4, 1, w], [257, 4, 1, h], [258, 3, 4, 8], [259, 3, 1, 1], [262, 3, 1, 2], [273, 4, 1, 0], [277, 3, 1, 4], [278, 4, 1, h],
    [279, 4, 1, data.length], [282, 5, 1, 16], [283, 5, 1, 16], [296, 3, 1, 2], [338, 3, 1, 2]];
  const ifd = 24, start = ifd + 2 + tags.length * 12 + 4, out = new Uint8Array(start + data.length), v = new DataView(out.buffer);
  v.setUint16(0, 0x4949); v.setUint16(2, 42, true); v.setUint32(4, ifd, true);
  for (let i = 0; i < 4; i++) v.setUint16(8 + i * 2, 8, true);
  v.setUint32(16, Math.round(dpi * 100), true); v.setUint32(20, 100, true);
  v.setUint16(ifd, tags.length, true);
  tags.forEach(([id, type, n, val], i) => {
    const p = ifd + 2 + i * 12;
    v.setUint16(p, id, true); v.setUint16(p + 2, type, true); v.setUint32(p + 4, n, true);
    if (id === 273) val = start;
    if (type === 3 && n === 1) v.setUint16(p + 8, val, true); else v.setUint32(p + 8, val, true);
  });
  out.set(data, start);
  return out;
}

/** GIF with up to 255 colours plus one see-through entry. */
export function toGIF(canvas) {
  const { data, width: w, height: h } = get(canvas), n = w * h, count = new Map();
  const key = (i, bits) => ((data[i] >> (8 - bits)) << 16) | ((data[i + 1] >> (8 - bits)) << 8) | (data[i + 2] >> (8 - bits));
  let bits = 8;
  for (; bits >= 4; bits--) { count.clear(); for (let i = 0; i < n; i++) if (data[i * 4 + 3] > 127) { const k = key(i * 4, bits); count.set(k, (count.get(k) || 0) + 1); } if (count.size <= 255 || bits === 4) break; }
  const pal = [...count].sort((a, b) => b[1] - a[1]).slice(0, 255).map(([k]) => [k >> 16, (k >> 8) & 255, k & 255].map((c) => (bits === 8 ? c : ((c + 0.5) * 255) / (1 << bits))));
  const seen = new Map(), px = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (data[i * 4 + 3] <= 127) { px[i] = 255; continue; }
    const k = key(i * 4, 6);
    let b = seen.get(k);
    if (b === undefined || bits === 8) {
      const full = bits === 8 ? key(i * 4, 8) + (1 << 24) : k;
      b = seen.get(full);
      if (b === undefined) { let d = Infinity; pal.forEach((c, j) => { const e = (c[0] - data[i * 4]) ** 2 + (c[1] - data[i * 4 + 1]) ** 2 + (c[2] - data[i * 4 + 2]) ** 2; if (e < d) { d = e; b = j; } }); seen.set(full, b); }
    }
    px[i] = b;
  }
  const out = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61, w & 255, w >> 8, h & 255, h >> 8, 0xf7, 0, 0];
  for (let i = 0; i < 256; i++) out.push(...(pal[i] || [0, 0, 0]).map((c) => Math.min(255, Math.round(c))));
  out.push(0x21, 0xf9, 4, 1, 0, 0, 255, 0, 0x2c, 0, 0, 0, 0, w & 255, w >> 8, h & 255, h >> 8, 0, 8);
  // LZW with variable code size.
  let dict = new Map(), next = 258, size = 9, acc = 0, have = 0, block = [];
  const flush = () => { if (block.length) { out.push(block.length); for (const b of block) out.push(b); block = []; } };
  const emit = (c) => { acc |= c << have; have += size; while (have >= 8) { block.push(acc & 255); acc >>>= 8; have -= 8; if (block.length === 255) flush(); } };
  emit(256);
  let cur = px[0];
  for (let i = 1; i < n; i++) {
    const k = (cur << 8) | px[i], hit = dict.get(k);
    if (hit !== undefined) { cur = hit; continue; }
    emit(cur);
    if (next < 4096) { if (next === 1 << size && size < 12) size++; dict.set(k, next++); } else { emit(256); dict = new Map(); next = 258; size = 9; }
    cur = px[i];
  }
  emit(cur); emit(257);
  if (have) block.push(acc & 255);
  flush(); out.push(0, 0x3b);
  return new Uint8Array(out);
}

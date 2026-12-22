/** Renders a colour function to an anti-aliased RGBA image. */
export function render(width, height, colorAt, samples = 8) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let i = 0; i < samples; i++) for (let j = 0; j < samples; j++) {
      const c = colorAt(x + (i + 0.5) / samples, y + (j + 0.5) / samples), al = c[3] ?? 255;
      r += c[0] * al; g += c[1] * al; b += c[2] * al; a += al;
    }
    data.set(a ? [r / a, g / a, b / a, a / samples / samples] : [0, 0, 0, 0], (y * width + x) * 4);
  }
  return { data, width, height };
}

const WHITE = [255, 255, 255];
export const inStar = (x, y, cx, cy, R, r, n) => {
  const h = Math.PI / n, d = Math.hypot(x - cx, y - cy);
  let t = (Math.atan2(y - cy, x - cx) + Math.PI / 2) % (2 * h);
  if (t < 0) t += 2 * h;
  if (t > h) t = 2 * h - t;
  const bx = r * Math.cos(h) - R, by = r * Math.sin(h);
  return bx * d * Math.sin(t) - by * (d * Math.cos(t) - R) > 0;
};

/** Circle, rotated rectangle, star, and two touching blocks at the edge. */
export const shapesImage = () => render(160, 120, (x, y) => {
  if (Math.hypot(x - 40.3, y - 40.7) < 25.2) return [220, 30, 40];
  const X = (x - 110) * Math.cos(0.3) + (y - 40) * Math.sin(0.3), Y = -(x - 110) * Math.sin(0.3) + (y - 40) * Math.cos(0.3);
  if (Math.abs(X) < 25 && Math.abs(Y) < 15) return [20, 60, 200];
  if (inStar(x, y, 60, 92, 22, 9, 5)) return [10, 150, 60];
  if (y > 100 && x > 90) return x > 120 ? [250, 200, 0] : [90, 20, 120];
  return WHITE;
});

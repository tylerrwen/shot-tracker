// ─────────────────────────────────────────────────────────────────────────────
// Orange-ball segmentation — the per-frame "eye".
//
// Given the raw pixels of one camera frame, find the basketball by isolating
// orange pixels and returning their centroid + an estimated radius, all
// NORMALIZED to [0, 1] (origin top-left, y down) so it lines up with the rim box
// and the tracker.
//
// This is a pure function so it can run inside a VisionCamera frame-processor
// worklet AND be unit-tested in plain Node. It classifies each sampled pixel in
// HSV space (hue/saturation/value), which is far more lighting-tolerant than a
// raw RGB threshold.
//
// `pixels` is expected to be RGBA 8-bit (4 bytes per pixel) — the format you get
// from VisionCamera when the frame is delivered as RGB. On some Android devices
// frames arrive as YUV; convert to RGB (pixelFormat="rgb") before calling this.
// ─────────────────────────────────────────────────────────────────────────────

export const DEFAULT_ORANGE = {
  minHue:      8,     // degrees — lower edge of "basketball orange"
  maxHue:      42,    // degrees — upper edge
  minSat:      0.35,  // reject washed-out / gray pixels
  minVal:      0.28,  // reject near-black pixels
  sampleCols:  96,    // horizontal sample density; the grid step derives from this
  minPixels:   12,    // fewest matched samples to call it a ball (rejects noise)
  maxFillFrac: 0.5,   // if this fraction of the whole frame is "orange", it's a
                      // background (orange wall/floor), not a ball → reject
  bytesPerPixel: 4,   // RGBA=4, RGB=3. The worklet derives this from the buffer.
};

// RGB (0-255) → hue(0-360), saturation(0-1), value(0-1). Inlined, allocation-free.
function rgbToHsv(r, g, b) {
  'worklet';
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = rn > gn ? (rn > bn ? rn : bn) : (gn > bn ? gn : bn);
  const min = rn < gn ? (rn < bn ? rn : bn) : (gn < bn ? gn : bn);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rn)      h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else                 h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : d / max;
  return { h, s, v: max };
}

// Scan the frame and return { x, y, r, count } normalized, or null if no ball.
export function detectOrange(pixels, width, height, opts) {
  'worklet';
  const o = opts || DEFAULT_ORANGE;
  const minHue = o.minHue, maxHue = o.maxHue, minSat = o.minSat, minVal = o.minVal;
  const bpp = o.bytesPerPixel || 4; // RGBA (4) or RGB (3); RGB channels are the first 3 either way

  // Derive an integer sampling step so we look at ~sampleCols columns. We only
  // inspect a sparse grid — a ball spans many pixels, so full resolution is
  // wasted work in a per-frame hot loop.
  const step = Math.max(1, Math.floor(width / o.sampleCols));

  let sumX = 0, sumY = 0, count = 0;
  let sampled = 0;

  for (let y = 0; y < height; y += step) {
    const row = y * width;
    for (let x = 0; x < width; x += step) {
      sampled++;
      const i = (row + x) * bpp; // RGBA (bpp 4) or RGB (bpp 3) — R,G,B are the first 3 bytes
      const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
      // Cheap pre-filter before the HSV math: orange is red-dominant.
      if (r <= g || g < b) continue;
      const hsv = rgbToHsv(r, g, b);
      if (hsv.h >= minHue && hsv.h <= maxHue && hsv.s >= minSat && hsv.v >= minVal) {
        sumX += x;
        sumY += y;
        count++;
      }
    }
  }

  if (count < o.minPixels) return null;
  // Too much of the frame is orange → it's a background, not a ball.
  if (sampled > 0 && count / sampled > o.maxFillFrac) return null;

  const cx = sumX / count;
  const cy = sumY / count;

  // Estimate radius from matched area. Each matched sample represents ~step²
  // pixels; matched area ≈ count·step², so r = sqrt(area/π).
  const area = count * step * step;
  const radiusPx = Math.sqrt(area / Math.PI);

  return {
    x: cx / width,
    y: cy / height,
    r: radiusPx / width,
    count,
  };
}

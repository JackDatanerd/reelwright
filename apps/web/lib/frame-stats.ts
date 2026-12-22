// Session 16: scopes. Pure functions on a picture's RGBA bytes, so they can be tested without a browser.

export interface Frame { width: number; height: number; data: Uint8ClampedArray }

export const luma = (r: number, g: number, b: number): number => Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);

/** 256-bin histograms of red, green, blue and luma (Rec. 709). Alpha is ignored. */
export function histogram(f: Frame): { r: number[]; g: number[]; b: number[]; luma: number[]; pixels: number } {
  const r = Array<number>(256).fill(0), g = Array<number>(256).fill(0), b = Array<number>(256).fill(0), y = Array<number>(256).fill(0);
  const n = Math.floor(f.data.length / 4);
  for (let i = 0; i < n; i++) {
    const R = f.data[i * 4]!, G = f.data[i * 4 + 1]!, B = f.data[i * 4 + 2]!;
    r[R]!++; g[G]!++; b[B]!++; y[luma(R, G, B)]!++;
  }
  return { r, g, b, luma: y, pixels: n };
}

/**
 * Luma waveform: for each of `cols` slices across the picture, how many pixels have each brightness, in `rows` bands
 * (row 0 = brightest). Returned as rows x cols counts.
 */
export function lumaWaveform(f: Frame, cols = 64, rows = 64): number[][] {
  const out = Array.from({ length: rows }, () => Array<number>(cols).fill(0));
  for (let y = 0; y < f.height; y++) for (let x = 0; x < f.width; x++) {
    const i = (y * f.width + x) * 4;
    const l = luma(f.data[i]!, f.data[i + 1]!, f.data[i + 2]!);
    const col = Math.min(cols - 1, Math.floor((x / f.width) * cols));
    const row = rows - 1 - Math.min(rows - 1, Math.floor((l / 256) * rows));
    out[row]![col]!++;
  }
  return out;
}

/** Share of pixels that are clipped to black (luma <= lo) or white (luma >= hi). */
export function clipping(f: Frame, lo = 5, hi = 250): { black: number; white: number } {
  const h = histogram(f);
  let black = 0, white = 0;
  for (let i = 0; i < 256; i++) { if (i <= lo) black += h.luma[i]!; if (i >= hi) white += h.luma[i]!; }
  return h.pixels === 0 ? { black: 0, white: 0 } : { black: black / h.pixels, white: white / h.pixels };
}

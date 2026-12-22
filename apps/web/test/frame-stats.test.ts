import { describe, expect, it } from "vitest";
import { clipping, histogram, lumaWaveform, luma, type Frame } from "../lib/frame-stats";

const solid = (w: number, h: number, r: number, g: number, b: number): Frame => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([r, g, b, 255], i * 4);
  return { width: w, height: h, data };
};
// left half black, right half white
const halves = (w: number, h: number): Frame => {
  const f = solid(w, h, 0, 0, 0);
  for (let y = 0; y < h; y++) for (let x = w / 2; x < w; x++) f.data.set([255, 255, 255, 255], (y * w + x) * 4);
  return f;
};

describe("histogram", () => {
  it("a solid red picture has every pixel in red bin 200 and none elsewhere in red", () => {
    const h = histogram(solid(10, 10, 200, 0, 0));
    expect(h.r[200]).toBe(100);
    expect(h.r.reduce((a, b) => a + b, 0)).toBe(100);
    expect(h.g[0]).toBe(100);
    expect(h.luma[luma(200, 0, 0)]).toBe(100);
    expect(h.pixels).toBe(100);
  });
  it("counts black and white halves in the two end bins", () => {
    const h = histogram(halves(8, 4));
    expect(h.luma[0]).toBe(16);
    expect(h.luma[255]).toBe(16);
  });
  it("ignores alpha and a partial last pixel", () => {
    const f = solid(2, 2, 10, 10, 10);
    f.data[3] = 0;
    expect(histogram(f).r[10]).toBe(4);
    expect(histogram({ width: 1, height: 1, data: new Uint8ClampedArray(6) }).pixels).toBe(1);
  });
});

describe("luma waveform", () => {
  it("shows black on the left columns at the bottom and white on the right at the top", () => {
    const w = lumaWaveform(halves(8, 8), 4, 4);
    expect(w).toHaveLength(4);
    expect(w[0]).toHaveLength(4);
    expect(w[3]![0]).toBe(16); // bottom row, left column: every pixel of that slice is black
    expect(w[0]![3]).toBe(16); // top row, right column: white
    expect(w[0]![0]).toBe(0);
    expect(w[3]![3]).toBe(0);
  });
  it("every pixel lands in exactly one cell", () => {
    const f = solid(13, 9, 90, 120, 30);
    expect(lumaWaveform(f, 7, 5).flat().reduce((a, b) => a + b, 0)).toBe(13 * 9);
  });
});

describe("clipping", () => {
  it("is half black and half white for the halves picture, none for mid grey", () => {
    expect(clipping(halves(8, 4))).toEqual({ black: 0.5, white: 0.5 });
    expect(clipping(solid(4, 4, 128, 128, 128))).toEqual({ black: 0, white: 0 });
    expect(clipping({ width: 0, height: 0, data: new Uint8ClampedArray(0) })).toEqual({ black: 0, white: 0 });
  });
});

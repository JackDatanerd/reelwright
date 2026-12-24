import { describe, expect, it } from "vitest";
import { speedPtsExpr, stretch, type StretchSource } from "../src";

// Session 22: the time stretch. Invented sounds only.
const R = 48_000;
const from = (x: Float32Array): StretchSource => ({ read: (at, count) => Float32Array.from({ length: count }, (_, i) => x[at + i] ?? 0) });
const run = (x: Float32Array, frames: number, sourceAt: (n: number) => number): Float32Array => {
  const out = new Float32Array(frames);
  let n = 0;
  for (const piece of stretch(from(x), 1, frames, sourceAt)) { out.set(piece, n); n += piece.length; }
  expect(n).toBe(frames); // exactly as long as asked
  return out;
};
const tone = (seconds: number, hz: number): Float32Array => Float32Array.from({ length: seconds * R }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / R));
/** Rising zero crossings per second. */
const pitch = (x: Float32Array): number => {
  let n = 0;
  for (let i = R / 10; i < x.length - R / 10; i++) if (x[i - 1]! < 0 && x[i]! >= 0) n++;
  return (n * R) / (x.length - R / 5);
};

describe("stretch", () => {
  it("at normal speed gives the sound back unchanged", () => {
    const x = tone(1, 220);
    const out = run(x, x.length - 2000, (n) => n);
    let worst = 0;
    for (let i = 0; i < out.length; i++) worst = Math.max(worst, Math.abs(out[i]! - x[i]!));
    expect(worst).toBeLessThan(1e-5);
  });

  it("keeps the pitch and the level from 0.5x to 2x", () => {
    const x = tone(4, 220);
    for (const speed of [0.5, 0.75, 1.5, 2]) {
      const out = run(x, Math.round((x.length - R / 2) / speed), (n) => n * speed);
      expect(Math.abs(pitch(out) - 220), `${speed}x pitch`).toBeLessThan(3);
      let peak = 0;
      for (let i = R / 10; i < out.length - R / 10; i++) peak = Math.max(peak, Math.abs(out[i]!));
      expect(peak, `${speed}x level`).toBeGreaterThan(0.45);
      expect(peak).toBeLessThan(0.55);
    }
  });

  it("puts every burst within one frame of where a changing speed says, with nothing adding up", () => {
    const x = new Float32Array(20 * R);
    for (let i = 0; i < x.length; i++) if (((i / R) + 0.25) % 0.5 < 0.02) x[i] = 0.8 * Math.sin((2 * Math.PI * 1000 * i) / R);
    // speed goes from 0.5x to 2x evenly over the source: output frame n <-> source s = (a/k)(e^(kn) - 1)
    const a = 0.5, k = 1.5 / x.length;
    const sourceAt = (n: number) => (a / k) * Math.expm1(k * n);
    const outputAt = (s: number) => Math.log1p((k * s) / a) / k;
    const out = run(x, Math.floor(outputAt(x.length - R)), sourceAt);
    const onsets = (y: Float32Array) => { const o: number[] = []; let last = -R; for (let i = 0; i < y.length; i++) if (Math.abs(y[i]!) > 0.3) { if (i - last > R / 10) o.push(i); last = i; } return o; };
    const src = onsets(x);
    const got = onsets(out);
    expect(got.length).toBeGreaterThan(30);
    got.forEach((g, i) => expect(Math.abs(g - outputAt(src[i]!)) / 48, `burst ${i}, ms off`).toBeLessThan(1000 / 30));
  });
});

describe("speedPtsExpr", () => {
  it("is the same curve as the pieces it is made from", () => {
    // 2x from 1000 ms of source on, 1x before: a source frame 500 ms after a start at 1000 plays at 250 ms
    const pieces = [{ from: 0, to: 1000, out: 0, v0: 1, slope: 0 }, { from: 1000, to: Infinity, out: 1000, v0: 2, slope: 0 }];
    const evaluate = (expr: string, T: number): number =>
      // the expression uses only if/lt/log and arithmetic
      Function("T", "TB", "lt", "iff", "log", `return ${expr.replaceAll("if(", "iff(")};`)(T, 1, (a: number, b: number) => a < b, (c: boolean, a: number, b: number) => (c ? a : b), Math.log) as number;
    expect(evaluate(speedPtsExpr(pieces, 1000), 0.5)).toBeCloseTo(0.25, 6);
    expect(evaluate(speedPtsExpr(pieces, 500), 0.25)).toBeCloseTo(0.25, 6);
    expect(evaluate(speedPtsExpr(pieces, 500), 1.5)).toBeCloseTo(1, 6);
  });
});

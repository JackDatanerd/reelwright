import { describe, expect, it } from "vitest";
import { buildTokens } from "../src";

const w = (text: string, startMs: number, endMs: number) => ({ text, startMs, endMs });

describe("buildTokens", () => {
  it("inserts gap tokens only for silence of 200 ms or more", () => {
    const t = buildTokens({ assetId: "a", words: [w("a", 0, 100), w("b", 300, 400), w("c", 599, 700)] });
    // 100->300 is exactly 200: gap. 400->599 is 199: no gap.
    expect(t.map((x) => [x.kind, x.start, x.end])).toEqual([
      ["word", 0, 100],
      ["gap", 100, 300],
      ["word", 300, 400],
      ["word", 599, 700],
    ]);
  });

  it("makes a leading gap from 0 and a trailing gap to the asset duration", () => {
    const t = buildTokens({ assetId: "a", words: [w("a", 500, 600)], durationMs: 1000 });
    expect(t.map((x) => [x.kind, x.start, x.end])).toEqual([
      ["gap", 0, 500],
      ["word", 500, 600],
      ["gap", 600, 1000],
    ]);
  });

  it("honours a custom gap threshold", () => {
    const t = buildTokens({ assetId: "a", gapMinMs: 50, words: [w("a", 0, 100), w("b", 160, 200)] });
    expect(t.some((x) => x.kind === "gap")).toBe(true);
  });

  it("rounds to integer ms, clamps overlaps and drops empty words", () => {
    const t = buildTokens({ assetId: "a", words: [w("a", 0.4, 100.6), w("b", 90, 200), w("  ", 300, 310), w("c", 205, 150)] });
    expect(t.map((x) => [x.text, x.start, x.end])).toEqual([
      ["a", 0, 101],
      ["b", 101, 200],
      ["c", 205, 205],
    ]);
    for (const x of t) expect(Number.isInteger(x.start) && Number.isInteger(x.end)).toBe(true);
  });

  it("gives deterministic ids and carries confidence", () => {
    const t = buildTokens({ assetId: "a", words: [{ ...w("x", 0, 10), conf: 0.5 }, w("y", 500, 600)] });
    expect(t.map((x) => x.id)).toEqual(["a-w0", "a-g0", "a-w1"]);
    expect(t[0]!.conf).toBe(0.5);
  });
});

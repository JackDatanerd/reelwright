import { describe, expect, it } from "vitest";
import { capRanges, FACES_MAX_RANGES, type Range } from "../src";

describe("capRanges", () => {
  it("joins the nearest neighbours until one search can take them, losing nothing asked for", () => {
    const asked: Range[] = Array.from({ length: 100 }, (_, i) => [i * 10_000, i * 10_000 + 1000]);
    const out = capRanges(asked);
    expect(out).toHaveLength(FACES_MAX_RANGES);
    expect(asked.every(([s, e]) => out.some(([a, b]) => a <= s && b >= e))).toBe(true);
    expect(asked[0]).toEqual([0, 1000]); // the input is left alone
  });
  it("picks the smallest gap", () => {
    expect(capRanges([[0, 1], [10, 11], [12, 13]], 2)).toEqual([[0, 1], [10, 13]]);
  });
});

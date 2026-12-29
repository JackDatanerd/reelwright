import { describe, expect, it } from "vitest";
import { trackPosition } from "../lib/music";

describe("where the preview is in the track", () => {
  it("starts part-way in, ends, or repeats", () => {
    expect(trackPosition(0, 2000, 10_000, false)).toBe(2000);
    expect(trackPosition(8000, 2000, 10_000, false)).toBeNull();
    expect(trackPosition(9000, 2000, 10_000, true)).toBe(1000);
    expect(trackPosition(5000, 0, Infinity, false)).toBe(5000);
  });
});

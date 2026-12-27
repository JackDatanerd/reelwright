// Section 12 audit: lane positions on the timeline.
import { describe, expect, it } from "vitest";
import { stripX } from "../lib/timeline";

describe("lanes under the clips", () => {
  // A short clip drawn wider than its share (56 px for 10% of 400 px of time).
  const boxes = [{ start: 0, end: 100, left: 0, width: 56 }, { start: 100, end: 1000, left: 59, width: 341 }];
  it("puts a time where its clip is drawn", () => {
    expect(stripX(boxes, 0)).toBe(0);
    expect(stripX(boxes, 100)).toBe(59);
    expect(stripX(boxes, 550)).toBe(59 + 341 / 2);
    expect(stripX(boxes, 1000)).toBe(400);
  });
});

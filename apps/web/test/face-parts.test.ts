import { describe, expect, it } from "vitest";
import type { Range } from "@reelwright/core";
import { findFaces, type FacesDeps } from "../lib/faces";

const frames = (from: number, to: number) => Array.from({ length: (to - from) / 200 }, (_, i) => ({ t: from + i * 200, faces: [] }));
const track = (parts: Range[]) => ({ v: 1, width: 1280, height: 720, durationMs: 3_600_000, sampleMs: 200, detector: "t", frames: parts.flatMap(([a, b]) => frames(a, b)) });

function deps(stored: Range[] | null) {
  const asked: Array<Range[] | undefined> = [];
  let parts = stored;
  const d: FacesDeps = {
    fetchTrack: async () => (parts ? track(parts) : null),
    start: async (_id, ranges) => { asked.push(ranges); parts = ranges ?? [[0, 3_600_000]]; },
    jobState: async () => ({ status: "done", error: null }),
    sleep: async () => {},
    now: () => 0,
  };
  return { d, asked };
}

describe("faces of a long recording", () => {
  it("reuses a search that covers what is needed", async () => {
    const { d, asked } = deps([[60_000, 120_000]]);
    expect((await findFaces("a", d, { cancelled: false }, false, undefined, [[70_000, 90_000]])).ok).toBe(true);
    expect(asked).toEqual([]);
  });
  it("searches again for a new part, keeping the old one", async () => {
    const { d, asked } = deps([[60_000, 120_000]]);
    await findFaces("a", d, { cancelled: false }, false, undefined, [[600_000, 660_000]]);
    expect(asked).toEqual([[[60_000, 120_000], [600_000, 660_000]]]);
  });
  it("asks for nothing when more is needed than one search covers", async () => {
    const { d, asked } = deps(null);
    const r = await findFaces("a", d, { cancelled: false }, false, undefined, [[0, 1_500_000]]);
    expect(r.ok).toBe(false);
    expect(asked).toEqual([]);
  });
});

describe("more lines than one search names", () => {
  it("joins neighbours rather than sending more parts than the API takes", async () => {
    const { d, asked } = deps(null);
    const need: Range[] = Array.from({ length: 90 }, (_, i) => [i * 20_000, i * 20_000 + 2000]);
    expect((await findFaces("a", d, { cancelled: false }, false, undefined, need)).ok).toBe(true);
    expect(asked[0]).toHaveLength(60);
  });
});

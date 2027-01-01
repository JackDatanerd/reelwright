import { describe, expect, it } from "vitest";
import { faceChoices, mergeRanges, searchedRanges, segmentOf, trackCovers, type FaceTrack } from "../src";

const face = { x: 100, y: 100, w: 100, h: 200, s: 0.9 };
const times = (from: number, to: number) => Array.from({ length: (to - from) / 200 }, (_, i) => ({ t: from + i * 200, faces: [face] }));
const track: FaceTrack = { v: 1, width: 1280, height: 720, durationMs: 3_600_000, sampleMs: 200, detector: "t", frames: [...times(60_000, 90_000), ...times(1_800_000, 1_830_000)] };

describe("a long recording searched in parts", () => {
  it("merges overlapping ranges", () => expect(mergeRanges([[50, 60], [0, 20], [10, 30]])).toEqual([[0, 30], [50, 60]]));
  it("knows what was searched", () => {
    expect(searchedRanges(track)).toEqual([[60_000, 90_000], [1_800_000, 1_830_000]]);
    expect(trackCovers(track, [[60_000, 90_000], [1_805_000, 1_820_000]])).toBe(true);
    expect(trackCovers(track, [[80_000, 100_000]])).toBe(false);
    expect(trackCovers(track, [[85_000, 1_805_000]])).toBe(false);
  });
  it("plans each part on its own", () => {
    const part = segmentOf(track, 1_810_000, 1_820_000);
    expect([part.frames[0]!.t, part.durationMs]).toEqual([1_800_000, 1_830_000]);
    expect(segmentOf(track, 61_000, 70_000).durationMs).toBe(90_000);
  });
  it("leaves a track with no holes alone", () => {
    const whole = { ...track, durationMs: 30_000, frames: times(0, 30_000) };
    expect(segmentOf(whole, 5000, 9000)).toBe(whole);
  });
  it("finds the faces at a moment by its time, and none where nothing was searched", () => {
    expect(faceChoices(track, 1_800_400, 1080, 1920)).toHaveLength(1);
    expect(faceChoices(track, 900_000, 1080, 1920)).toEqual([]);
  });
});

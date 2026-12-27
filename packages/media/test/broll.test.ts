import { describe, expect, it } from "vitest";
import { EXPORT_BATCH_SEGMENTS, batchStarts, chunkArgs, chunkFilterGraph, type ExportSegmentInput, type SegmentBroll } from "../src";

const shape = { width: 1080, height: 1920, fps: 30 };
const seg = (broll?: SegmentBroll[]): ExportSegmentInput => ({ path: "a.mp4", hasAudio: true, srcStartMs: 0, leadMs: 0, tailMs: 0, frames: 30, ...(broll ? { broll } : {}) });
const piece = (from: number, to: number): SegmentBroll => ({ path: `b${from}.mp4`, from, to, srcStartMs: 500 });

describe("B-roll in the FFmpeg command", () => {
  it("leaves a command without B-roll exactly as it was", () => {
    expect(chunkFilterGraph([seg([])], shape)).toBe(chunkFilterGraph([seg()], shape));
  });
  it("lists B-roll inputs after the segments', before the caption pipe, and never takes their sound", () => {
    const segs = [seg([piece(0, 10), piece(15, 30)]), seg(), seg([piece(5, 9)])];
    const args = chunkArgs(segs, "graph.txt", "v.mp4", "a.flac", { ...shape, frames: 90 });
    const inputs = args.flatMap((a, i) => (a === "-i" ? [args[i + 1]] : []));
    expect(inputs).toEqual(["a.mp4", "a.mp4", "a.mp4", "b0.mp4", "b15.mp4", "b5.mp4", "pipe:0"]);
    const graph = chunkFilterGraph(segs, shape);
    expect(graph).toContain("[6:v]scale=out_color_matrix=bt709");
    expect(graph).not.toMatch(/\[[345]:a/);
  });
  it("counts B-roll against the inputs of one run, and never splits a segment", () => {
    expect(batchStarts(Array.from({ length: 100 }, () => seg()))).toEqual([0, EXPORT_BATCH_SEGMENTS, 2 * EXPORT_BATCH_SEGMENTS]);
    const many = seg(Array.from({ length: 60 }, (_, i) => piece(i, i + 1)));
    expect(batchStarts([seg(), many, seg()])).toEqual([0, 1, 2]);
    const two = seg([piece(0, 1)]);
    expect(batchStarts(Array.from({ length: 25 }, () => two))).toEqual([0, 20]);
    expect(batchStarts([])).toEqual([]);
  });
});

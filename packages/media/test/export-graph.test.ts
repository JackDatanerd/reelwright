import { describe, expect, it } from "vitest";
import { balancedSum, chunkArgs, chunkFilterGraph, fxFilters, holdFrame, muxArgs, sourceMatrix, type ExportSegmentInput } from "../src";

const shape = { width: 1080, height: 1920, fps: 30 };
const seg = (extra: Partial<ExportSegmentInput> = {}): ExportSegmentInput => ({ path: "a.mp4", hasAudio: true, srcStartMs: 2000, leadMs: 15, tailMs: 0, frames: 30, ...extra });

describe("the frame on screen at a cut", () => {
  it("is found however long ago it began, and never one that comes later", () => {
    const times = [0, 2000, 4000.4];
    expect(holdFrame(times, 1500)).toBe(1500);
    expect(holdFrame(times, 2000)).toBe(0);
    expect(holdFrame(times, 4001)).toBe(1); // whole ms, rounded so the seek lands at or before the frame
    expect(holdFrame([500, 600], 100)).toBe(0); // nothing on screen yet
  });
  it("opens the input early, and leaves those milliseconds out of the sound", () => {
    const s = seg({ preMs: 985 });
    const args = chunkArgs([s], "g", "v", "a", { ...shape, frames: 30 });
    expect(args.slice(args.indexOf("-ss"), args.indexOf("-ss") + 2)).toEqual(["-ss", "1.000"]);
    const graph = chunkFilterGraph([s], shape);
    expect(graph).toContain("setpts='max(0,PTS-1.000/TB)'");
    expect(graph).toContain(`atrim=start_sample=${985 * 48}:end_sample=${985 * 48 + 15 * 48 + 48000}`);
  });
});

describe("colour", () => {
  const video = (color_space?: string, pix_fmt = "yuv420p", width = 1920, height = 1080) => ({ streams: [{ codec_type: "video", color_space, pix_fmt, width, height }] });
  it("knows which sources need converting", () => {
    expect(sourceMatrix(video("smpte170m"))).toBe("bt601");
    expect(sourceMatrix(video("bt470bg", "yuvj420p"))).toBe("bt601");
    expect(sourceMatrix(video("gbr", "gbrp"))).toBe("rgb");
    expect(sourceMatrix(video("bt709"))).toBeNull();
    // Untagged: by size.
    expect(sourceMatrix(video(undefined))).toBeNull();
    expect(sourceMatrix(video(undefined, "yuv420p", 720, 1280))).toBeNull();
    expect(sourceMatrix(video(undefined, "yuv420p", 640, 480))).toBe("bt601");
    expect(sourceMatrix(video("unknown", "yuv420p", 480, 848))).toBe("bt601");
  });
  it("draws the captions with the matrix the file is tagged with", () => {
    const graph = chunkFilterGraph([seg({ matrix: "bt601" })], shape);
    expect(graph).toContain("colormatrix=bt601:bt709");
    expect(graph).toContain("scale=out_color_matrix=bt709:out_range=tv,format=yuva420p");
    expect(graph).toContain("colorspace=bt709");
    expect(chunkFilterGraph([seg()], shape)).not.toContain("colormatrix");
  });
});

describe("the sound at the last step", () => {
  const l = { i: -23, tp: -3, lra: 0, thresh: -33, offset: 0 };
  const af = (o: Parameters<typeof muxArgs>[3]) => { const a = muxArgs("l", "a", "o", o); return a[a.indexOf("-af") + 1]!; };
  it("states the channel layout, which FFmpeg 5.1 cannot work out", () => {
    expect(af({ totalMs: 1000, loudness: l })).toContain("aresample=48000,aformat=channel_layouts=stereo,apad");
  });
  it("limits only when asked, without moving the sound", () => {
    expect(af({ totalMs: 1000, loudness: l })).not.toContain("alimiter");
    expect(af({ totalMs: 1000, loudness: l, ceilingDb: -2.5 })).toContain("alimiter=limit=0.749894:level=false:latency=true");
  });
});

describe("many bursts of an effect", () => {
  it("are summed in a tree FFmpeg's evaluator accepts (it stops at a depth of 100)", () => {
    const depth = (e: string): number => { let d = 0, max = 0; for (const c of e) { if (c === "(") max = Math.max(max, ++d); else if (c === ")") d--; } return max; };
    const terms = Array.from({ length: 2000 }, (_, i) => `between(n,${i * 3},${i * 3})`);
    expect(balancedSum(terms).match(/between/g)).toHaveLength(2000);
    expect(depth(balancedSum(terms))).toBeLessThan(20);
    const graph = fxFilters(Array.from({ length: 300 }, (_, i) => ({ frame: i * 3, zoom: 1, dx: 0, dy: 0, flash: 0.5, blur: 0 })), 1080);
    expect(depth(graph)).toBeLessThan(20);
  });
});

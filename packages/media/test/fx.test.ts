import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { chunkFilterGraph, fxFilters, type ExportSegmentInput, type SegmentFx } from "../src";

const still = { zoom: 1, dx: 0, dy: 0, flash: 0, blur: 0 };
const seg = (fx?: SegmentFx[]): ExportSegmentInput => ({ path: "x", hasAudio: false, srcStartMs: 0, leadMs: 0, tailMs: 0, frames: 30, ...(fx ? { fx } : {}) });

describe("effect filters", () => {
  it("add nothing to a segment without effects", () => {
    const shape = { width: 1080, height: 1920, fps: 30 };
    expect(chunkFilterGraph([seg()], shape)).toContain("format=yuv420p[v0]");
    expect(chunkFilterGraph([seg([])], shape)).toBe(chunkFilterGraph([seg()], shape));
  });
  it("switch on only for the frames that have an effect", () => {
    const g = fxFilters([{ frame: 3, ...still, zoom: 1.15 }, { frame: 4, ...still, zoom: 1.15 }, { frame: 9, ...still, flash: 0.5 }], 1080);
    expect(g).toContain("enable='between(n,3,4)'");
    expect(g).toContain("enable='between(n,9,9)'");
    expect(g).not.toContain("gblur");
  });
  it("FFmpeg accepts them with thousands of changing frames", () => {
    if (spawnSync("ffmpeg", ["-version"]).status !== 0) return;
    const fx: SegmentFx[] = Array.from({ length: 3000 }, (_, i) => ({ frame: i * 3, zoom: 1 + (i % 7) / 100, dx: (i % 5) / 1000, dy: 0, flash: (i % 3) / 10, blur: i % 9 === 0 ? 0.01 : 0 }));
    const dir = mkdtempSync(join(tmpdir(), "rw-fx-"));
    writeFileSync(join(dir, "g.txt"), `[0:v]format=yuv420p,${fxFilters(fx, 108)}[v]`);
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=108x192:r=30:d=0.5", "-filter_complex_script", join(dir, "g.txt"), "-map", "[v]", "-f", "null", "-"]);
    rmSync(dir, { recursive: true, force: true });
  });
});

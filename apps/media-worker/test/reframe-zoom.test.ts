import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chunkArgs, chunkFilterGraph, type ExportSegmentInput } from "@reelwright/media";

// The zoomed crop and the whole-picture stretches, made by the real FFmpeg: each quarter of an invented picture has its
// own grey, so what is on screen at a moment says where the window was.

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const W = 540, H = 960, FPS = 30;
let dir: string;
let source: string;
const run = (args: string[]) => {
  const r = spawnSync("ffmpeg", args, { maxBuffer: 1 << 29 });
  if (r.status !== 0) throw new Error(r.stderr.toString().slice(-3000));
  return r.stdout;
};

/** Renders one 4 s piece with these crop keys and returns the grey of a few places at each asked time. */
function render(crop: ExportSegmentInput["crop"], extra: Partial<ExportSegmentInput> = {}) {
  const seg: ExportSegmentInput = { path: source, hasAudio: false, srcStartMs: 0, leadMs: 0, tailMs: 0, frames: 120, ...(crop ? { crop } : {}), ...extra };
  const graph = join(dir, "g.txt"), video = join(dir, "v.mp4"), audio = join(dir, "a.wav");
  const shape = { width: W, height: H, fps: FPS };
  writeFileSync(graph, chunkFilterGraph([seg], shape));
  run(chunkArgs([seg], graph, video, audio, { ...shape, frames: 120 }));
  const raw = run(["-v", "error", "-i", video, "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"]);
  expect(raw.length).toBe(W * H * 120);
  const px = (sec: number, x: number, y: number) => raw[Math.round(sec * FPS) * W * H + Math.round(y * (H - 1)) * W + Math.round(x * (W - 1))]!;
  return (sec: number) => [px(sec, 0.1, 0.1), px(sec, 0.9, 0.1), px(sec, 0.1, 0.9), px(sec, 0.9, 0.9), px(sec, 0.5, 0.02)];
}
const near = (got: number[], want: number[]) => got.slice(0, want.length).forEach((v, i) => expect(Math.abs(v - want[i]!), `${got} against ${want}`).toBeLessThan(12));

describe.skipIf(!hasFfmpeg)("zoomed framing in the export", () => {
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "rw-zoom-"));
    source = join(dir, "s.mp4");
    const q = (c: string, x: number, y: number) => `drawbox=x=${x}:y=${y}:w=640:h=360:color=${c}:t=fill`;
    run(["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:s=1280x720:r=30:d=4.5", "-vf",
      [q("0x404040", 0, 0), q("0x707070", 640, 0), q("0xa0a0a0", 0, 360), q("0xd0d0d0", 640, 360)].join(","), "-pix_fmt", "yuv420p", "-c:v", "libx264", "-qp", "0", source]);
  }, 60_000);
  afterAll(() => dir && rmSync(dir, { recursive: true, force: true }));


  it("cuts from one tile to another, to the whole picture, and back", () => {
    const at = render([
      { t: 0, x: 2500, y: 2500, z: 200 }, { t: 999, x: 2500, y: 2500, z: 200 },
      { t: 1000, x: 7500, y: 7500, z: 200 }, { t: 1999, x: 7500, y: 7500, z: 200 },
      { t: 2000, x: 5000, z: 0 }, { t: 2999, x: 5000, z: 0 },
      { t: 3000, x: 7500, y: 2500, z: 250 }, { t: 3999, x: 7500, y: 2500, z: 250 },
    ]);
    const tl = at(0.5), br = at(1.5), whole = at(2.5), tr = at(3.5);
    // One tile fills the frame: every corner is its grey.
    for (const [got, one] of [[tl, tl[0]!], [br, br[0]!], [tr, tr[0]!]] as const) near(got, [one, one, one, one]);
    expect(br[0]! - tl[0]!).toBeGreaterThan(90);
    expect(tr[0]!).toBeGreaterThan(tl[0]! + 25);
    expect(tr[0]!).toBeLessThan(br[0]! - 45);
    // The whole picture has black bars above and below it.
    expect(whole[0]).toBeLessThan(25);
    expect(whole[4]).toBeLessThan(25);
    // The frames either side of each cut are already on their own side.
    near(at(29 / 30), tl); near(at(1), br); near(at(59 / 30), br); near(at(2), whole);
  }, 120_000);

  it("holds one zoom for a whole piece, and works on a piece that starts late in the video", () => {
    const at = render([{ t: 0, x: 2500, y: 7500, z: 200 }, { t: 9000, x: 2500, y: 7500, z: 200 }], { srcStartMs: 250 });
    const g = at(1);
    near(g, [g[0]!, g[0]!, g[0]!, g[0]!]);
    expect(g[0]!).toBeGreaterThan(130);
  }, 120_000);
});

import { execFileSync, spawnSync } from "node:child_process";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ExportPlan, PlanSegment } from "@reelwright/core";
import { keys, proxyArgs } from "@reelwright/media";
import { exportVideo } from "../src/export";
import { lastFrameOpen } from "../src/pipeline";
import type { Storage } from "../src/storage";

// Sources whose picture, sound and file do not end together, and mono sound. All invented.

const has = (args: string[]) => spawnSync(args[0]!, args.slice(1)).status === 0;
const FONTS = join(__dirname, "../../../packages/templates/fonts");
let dir: string;
const file = (name: string) => join(dir, name);
const ff = (args: string[]) => execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-y", ...args], { maxBuffer: 1 << 28 });

/** Mean brightness of every frame of a video. */
function lumas(path: string): number[] {
  const raw = ff(["-i", path, "-map", "0:v:0", "-vf", "scale=16:16,format=gray", "-fps_mode", "passthrough", "-f", "rawvideo", "pipe:1"]);
  const out: number[] = [];
  for (let i = 0; i + 256 <= raw.length; i += 256) out.push(Math.round(raw.subarray(i, i + 256).reduce((a, b) => a + b, 0) / 256));
  return out;
}
/** RMS level (dB) of each of a file's first two channels, from the second second. */
function levels(path: string): number[] {
  const r = spawnSync("ffmpeg", ["-nostdin", "-hide_banner", "-ss", "1", "-t", "1", "-i", path, "-map", "0:a:0", "-af", "astats=metadata=0", "-f", "null", "-"], { encoding: "utf8" });
  return [...r.stderr.matchAll(/RMS level dB: (-?[\d.]+)/g)].map((m) => Number(m[1])).slice(0, -1);
}

const seg = (assetId: string, srcStart: number, srcEnd: number, more: Partial<PlanSegment> = {}): PlanSegment => ({ assetId, srcStart, srcEnd, lead: 0, tail: 0, ...more });

async function render(segments: PlanSegment[], files: Record<string, string>, more: Partial<ExportPlan> = {}, durationMs?: number) {
  const id = "00000000-0000-4000-8000-000000000000";
  const prefix = `u/${id}/p/${id}/exports/${id}/`;
  const plan = { planVersion: 1, width: 1080, height: 1920, fps: 30, durationMs: durationMs ?? segments.reduce((n, s) => n + s.srcEnd - s.srcStart, 0), segments, captions: [], captionStyle: {}, ...more };
  const output = file(`out-${Math.random().toString(36).slice(2)}.mp4`);
  let report: unknown = null;
  const storage: Storage = {
    async download(key, dest) { if (key === keys.exportPlan(prefix)) await writeFile(dest, JSON.stringify(plan)); else await copyFile(files[key.slice(prefix.length)]!, dest); },
    async upload(_key, src) { await copyFile(src, output); },
    async uploadBytes(key, bytes) { if (key === keys.exportLoudness(prefix)) report = JSON.parse(Buffer.from(bytes).toString()); },
  };
  const res = await exportVideo({ exportId: id, prefix, planKey: keys.exportPlan(prefix), inputs: Object.keys(files).map((a) => ({ assetId: a, key: prefix + a })) }, storage, { fontDir: FONTS });
  if (!res.ok) throw new Error(res.error);
  return { output, report, frames: lumas(output) };
}

const colour = (c: string, seconds: number) => ["-f", "lavfi", "-i", `color=c=${c}:s=360x640:r=30:d=${seconds}`];
const tone = (seconds: number) => ["-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`];
const H264 = ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac"];

describe.skipIf(!has(["ffmpeg", "-version"]))("sources that end unevenly", () => {
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "rw-s7-"));
    ff([...colour("gray", 3), ...tone(6), ...H264, file("still-end.mp4")]);
    ff([...colour("white", 8), ...tone(8), ...H264, "-ac", "1", file("white.mp4")]);
    ff([...colour("white", 2), ...tone(6), ...H264, file("short-picture.mp4")]);
    ff([...colour("black", 8), ...tone(8), ...H264, file("voice.mp4")]);
    // A screen recording: three pictures (0 s, 1 s, 6 s) with no lengths of their own in MKV.
    for (const ext of ["mkv", "mp4"]) {
      ff([...["black", "gray", "white"].flatMap((c) => colour(c, 0.033333)), ...tone(8), "-filter_complex", "[0:v]setpts=0[a];[1:v]setpts=1/TB[b];[2:v]setpts=6/TB[c];[a][b][c]interleave=n=3[v]", "-map", "[v]", "-map", "3:a", "-fps_mode", "passthrough", "-enc_time_base", "1/1000", "-bf", "0", ...H264, file(`held.${ext}`)]);
    }
  }, 60_000);
  afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

  it("holds the last picture when it ends before its piece, so what follows stays with its sound", async () => {
    const r = await render([seg("a", 0, 6000), seg("b", 0, 1000)], { a: file("still-end.mp4"), b: file("white.mp4") });
    expect(r.frames).toHaveLength(210);
    expect(r.frames[179]).toBeLessThan(180);
    expect(r.frames[180]).toBeGreaterThan(200);
  }, 120_000);

  it("shows the held picture in a piece that starts after the picture ended", async () => {
    const r = await render([seg("a", 4000, 6000)], { a: file("still-end.mp4") });
    expect(r.frames).toHaveLength(60);
    expect(Math.abs(r.frames[0]! - r.frames[59]!)).toBeLessThan(3);
    expect(r.frames[0]).toBeGreaterThan(60);
  }, 120_000);

  it("does the same with a speed change and with a crop", async () => {
    const fast = await render([seg("a", 2000, 6000, { speed: [{ t: 2000, pct: 200 }] })], { a: file("still-end.mp4") }, {}, 2000);
    expect(fast.frames).toHaveLength(60);
    const cropped = await render([seg("a", 4000, 6000, { crop: [{ t: 4000, x: 0, y: 0, w: 1000, h: 1000 }] as never })], { a: file("still-end.mp4") });
    expect(cropped.frames).toHaveLength(60);
  }, 120_000);

  it("keeps a last picture that has no length, and ignores one an MP4 discards", async () => {
    const mkv = await render([seg("a", 0, 8000)], { a: file("held.mkv") });
    expect(mkv.frames).toHaveLength(240);
    expect(mkv.frames[200]).toBeGreaterThan(200);
    // The MP4's edit list ends at its last frame: a cut after it holds the picture before, at full length.
    const mp4 = await render([seg("a", 7000, 8000)], { a: file("held.mp4") });
    expect(mp4.frames).toHaveLength(30);
  }, 120_000);

  it("keeps that last picture in the preview copy too, and leaves ordinary files alone", async () => {
    for (const [name, open, last] of [["held.mkv", true, 200], ["voice.mp4", false, 0]] as const) {
      const holdLast = await lastFrameOpen(file(name));
      expect(holdLast).toBe(open);
      const out = file(`proxy-${name}.mp4`);
      execFileSync("ffmpeg", proxyArgs(file(name), out, { holdLast }));
      const frames = lumas(out);
      if (open) expect(frames.at(-1)).toBeGreaterThan(last);
      else expect(frames).toHaveLength(240);
    }
  }, 120_000);

  it("holds B-roll until its file ends, then gives the voice its picture back", async () => {
    const r = await render([seg("a", 0, 7000)], { a: file("voice.mp4"), b: file("short-picture.mp4") }, { broll: [{ assetId: "b", start: 0, end: 7000, srcStart: 0 }] });
    expect(r.frames).toHaveLength(210);
    expect(r.frames[150]).toBeGreaterThan(200);
    expect(r.frames[195]).toBeLessThan(20);
    const late = await render([seg("a", 0, 5000)], { a: file("voice.mp4"), b: file("short-picture.mp4") }, { broll: [{ assetId: "b", start: 0, end: 4000, srcStart: 3000 }] });
    expect(late.frames[45]).toBeGreaterThan(200);
    expect(late.frames[105]).toBeLessThan(20);
  }, 120_000);

  it("puts a mono voice on both sides at its own level, at normal and changed speed", async () => {
    const [source] = levels(file("white.mp4"));
    for (const [segments, ms] of [[[seg("a", 0, 6000)], 6000], [[seg("a", 0, 6000, { speed: [{ t: 0, pct: 200 }] })], 3000]] as const) {
      const out = levels((await render([...segments], { a: file("white.mp4") }, {}, ms)).output);
      expect(out).toHaveLength(2);
      for (const level of out) expect(Math.abs(level - source!)).toBeLessThan(0.6);
    }
  }, 120_000);

  it("writes no loudness report when the finished file cannot be measured", async () => {
    const real = execFileSync("sh", ["-c", "command -v ffmpeg"]).toString().trim();
    const fake = await mkdtemp(join(tmpdir(), "rw-fake-"));
    // Fails only the measurement of the finished export.
    await writeFile(join(fake, "ffmpeg"), `#!/bin/sh\nfor a in "$@"; do case "$a" in */export.mp4) case "$*" in *print_format=json*) exit 1;; esac;; esac; done\nexec ${real} "$@"\n`, { mode: 0o755 });
    const path = process.env.PATH;
    process.env.PATH = `${fake}:${path}`;
    try {
      expect((await render([seg("a", 0, 1000)], { a: file("white.mp4") })).report).toBeNull();
    } finally {
      process.env.PATH = path;
      await rm(fake, { recursive: true, force: true });
    }
    expect((await render([seg("a", 0, 1000)], { a: file("white.mp4") })).report).toMatchObject({ v: 1, silent: false });
  }, 120_000);
});

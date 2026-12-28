import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assetPrefix, exportPrefix, keys, type ExportRequest, type RunResult } from "@reelwright/media";
import { exportVideo } from "../src/export";
import { analyzeFaces } from "../src/faces";
import { processMedia } from "../src/pipeline";
import { LocalStorage, type Storage } from "../src/storage";

// Section 6 (media intake) audit: each case here failed before its fix.
const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const U = "11111111-1111-4111-8111-111111111111";
const P = "22222222-2222-4222-8222-222222222222";
const A = "33333333-3333-4333-8333-333333333333";
const J = "44444444-4444-4444-8444-444444444444";
const prefix = assetPrefix(U, P, A);
const FONTS = resolve(__dirname, "../../../packages/templates/fonts");

let root: string;
beforeAll(() => { root = mkdtempSync(join(tmpdir(), "rw-s6-")); });
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

const make = (name: string, args: string[]): string => {
  const p = join(root, name);
  execFileSync("ffmpeg", ["-v", "error", "-y", ...args, p]);
  return p;
};
const lavfi = (graph: string) => ["-f", "lavfi", "-i", graph];
const H264 = ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"];

/** Run intake on a file in a storage of its own; `reports` are the progress percentages written. */
async function intake(file: string, kind?: "audio") {
  const dir = mkdtempSync(join(root, "job-"));
  mkdirSync(join(dir, prefix), { recursive: true });
  copyFileSync(file, join(dir, prefix, "original"));
  const inner = new LocalStorage(dir, prefix);
  const reports: number[] = [];
  const storage: Storage = {
    download: (k, d) => inner.download(k, d),
    upload: (k, s) => inner.upload(k, s),
    uploadBytes: (k, b) => { if (k === keys.mediaProgress(prefix)) reports.push((JSON.parse(new TextDecoder().decode(b)) as { percent: number }).percent); return inner.uploadBytes(k, b); },
  };
  const result: RunResult = await processMedia({ jobId: J, prefix, originalKey: prefix + "original", ...(kind ? { kind } : {}) }, storage);
  return { result, reports, at: (key: string) => join(dir, key) };
}

const probe = (file: string, entries: string) =>
  execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", entries, "-of", "csv=p=0", file]).toString().trim().replace(/,$/, "");
const frames = (file: string) => Number(probe(file, "stream=nb_frames"));
const pixel = (file: string, sec: number, extra = "") =>
  [...execFileSync("ffmpeg", ["-v", "error", "-ss", String(sec), "-i", file, "-frames:v", "1", "-vf", `${extra}format=rgb24,crop=2:2:iw/2:ih/2`, "-f", "rawvideo", "pipe:1"]).subarray(0, 3)];

async function render(files: Record<string, string>, segments: Array<{ assetId: string; srcStart: number; srcEnd: number }>, broll?: object[]) {
  const id = "66666666-6666-4666-8666-666666666666";
  const own = exportPrefix(U, P, id);
  const durationMs = segments.reduce((n, s) => n + s.srcEnd - s.srcStart, 0);
  const plan = { planVersion: 1, width: 1080, height: 1920, fps: 30, durationMs, segments: segments.map((s) => ({ ...s, lead: 0, tail: 0 })), captions: [], captionStyle: {}, audio: { loudness: false, denoise: false }, ...(broll ? { broll } : {}) };
  const out = join(mkdtempSync(join(root, "out-")), "out.mp4");
  const storage: Storage = {
    async download(k, d) { if (k === keys.exportPlan(own)) (await import("node:fs")).writeFileSync(d, JSON.stringify(plan)); else copyFileSync(files[k.split("/").pop()!]!, d); },
    async upload(_k, s) { copyFileSync(s, out); },
    async uploadBytes() {},
  };
  const req: ExportRequest = { exportId: id, prefix: own, planKey: keys.exportPlan(own), inputs: Object.keys(files).map((a) => ({ assetId: a, key: own + a })) };
  const result = await exportVideo(req, storage, { fontDir: FONTS });
  expect(result.ok).toBe(true);
  return { out, frames: frames(out) };
}

describe.skipIf(!hasFfmpeg)("a picture that ends before its sound", () => {
  let red: string; let green: string; let webm: string;
  beforeAll(() => {
    red = make("red.mp4", [...lavfi("color=red:s=320x180:r=30:d=2"), ...lavfi("sine=d=8"), ...H264, "-c:a", "aac"]);
    green = make("green.mp4", [...lavfi("color=0x00ff00:s=320x180:r=30:d=12"), ...lavfi("sine=d=12"), ...H264, "-c:a", "aac"]);
    webm = make("still.webm", ["-i", red, "-c:v", "libvpx", "-deadline", "realtime", "-c:a", "libopus"]);
  }, 60_000);

  it("is processed into a proxy whose picture lasts as long as the clip", async () => {
    for (const source of [red, webm]) {
      const { result, at } = await intake(source);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(Math.abs(result.info.durationMs - 8000)).toBeLessThan(100);
      expect(frames(at(result.outputs.proxyKey!))).toBeGreaterThanOrEqual(238);
    }
  }, 120_000);

  it("exports every frame, straddling the picture's end, wholly after it, and on the last frame", async () => {
    expect((await render({ a: red }, [{ assetId: "a", srcStart: 500, srcEnd: 6000 }])).frames).toBe(165);
    expect((await render({ a: red }, [{ assetId: "a", srcStart: 4000, srcEnd: 7000 }])).frames).toBe(90);
    expect((await render({ a: red }, [{ assetId: "a", srcStart: 1933, srcEnd: 3933 }])).frames).toBe(60);
    expect((await render({ a: webm }, [{ assetId: "a", srcStart: 0, srcEnd: 8000 }])).frames).toBe(240);
  }, 180_000);

  it("keeps the next clip in step with its sound", async () => {
    const r = await render({ a: red, b: green }, [{ assetId: "a", srcStart: 0, srcEnd: 5000 }, { assetId: "b", srcStart: 0, srcEnd: 2000 }]);
    expect(r.frames).toBe(210);
    expect(pixel(r.out, 4.8)[0]).toBeGreaterThan(200);
    expect(pixel(r.out, 5.2)[1]).toBeGreaterThan(200);
  }, 120_000);

  it("as B-roll holds its last frame to the end of its file, then gives the voice back", async () => {
    const r = await render({ g: green, r: red }, [{ assetId: "g", srcStart: 0, srcEnd: 10_000 }], [
      { assetId: "r", start: 1000, end: 3000, srcStart: 5000 }, { assetId: "r", start: 5000, end: 6500, srcStart: 7200 },
    ]);
    expect(r.frames).toBe(300);
    expect(pixel(r.out, 2.5)[0]).toBeGreaterThan(200); // picture long over, sound still going
    expect(pixel(r.out, 5.5)[0]).toBeGreaterThan(200);
    expect(pixel(r.out, 6.3)[1]).toBeGreaterThan(200); // past the end of the file
  }, 120_000);
});

describe.skipIf(!hasFfmpeg)("intake", () => {
  it("accepts a short clip whose clock starts late", async () => {
    const base = make("base.mp4", [...lavfi("testsrc2=s=160x90:r=30:d=3"), ...H264]);
    for (const ext of ["mp4", "mkv"]) {
      const { result } = await intake(make(`late.${ext}`, ["-i", base, "-c", "copy", "-output_ts_offset", "1000"]));
      expect(result.ok && Math.abs(result.info.durationMs - 3000) < 100).toBe(true);
    }
  }, 60_000);

  it("accepts a sound a fraction over ten minutes and stores it as ten", async () => {
    const { result } = await intake(make("long.wav", [...lavfi("sine=r=8000:d=600.2"), "-c:a", "pcm_s16le"]), "audio");
    expect(result.ok && result.info.durationMs).toBe(600_000);
  }, 120_000);

  it("treats a sound track with nothing in it as no sound", async () => {
    // A track is declared, and every sample was trimmed away before it was written.
    const hollow = make("hollow.mkv", [...lavfi("testsrc2=s=160x90:r=30:d=2"), ...lavfi("sine=d=2"), "-af", "atrim=end=0", ...H264, "-c:a", "pcm_s16le"]);
    expect(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", hollow]).toString()).toContain("audio");
    const { result } = await intake(hollow);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.info).toMatchObject({ hasAudio: false, audioCodec: null });
      expect(result.outputs).toMatchObject({ audioKey: null, waveformKey: null });
    }
  }, 60_000);

  it("previews an RGB source in the colours it has", async () => {
    const rgb = make("rgb.mov", [...lavfi("color=0x20c040:s=640x360:r=30:d=1"), "-c:v", "png"]);
    const { result, at } = await intake(rgb);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const proxy = at(result.outputs.proxyKey!);
    expect(probe(proxy, "stream=color_space")).toBe("bt709");
    const [r, g, b] = pixel(proxy, 0, "scale=in_color_matrix=bt709:in_range=tv,");
    expect(Math.abs(r! - 32) + Math.abs(g! - 192) + Math.abs(b! - 64)).toBeLessThan(15);
  }, 60_000);

  it("reports how far it is, only forwards and never 100", async () => {
    const { result, reports } = await intake(make("p.mp4", [...lavfi("testsrc2=s=1280x720:r=30:d=8"), ...lavfi("sine=d=8"), ...H264, "-c:a", "aac"]));
    expect(result.ok).toBe(true);
    expect(reports[0]).toBe(10);
    expect(reports.length).toBeGreaterThan(1);
    expect([...reports].sort((x, y) => x - y)).toEqual(reports);
    expect(Math.max(...reports)).toBeLessThan(100);
  }, 60_000);
});

describe.skipIf(!hasFfmpeg)("face sampling", () => {
  const proxyKey = keys.proxy(prefix);
  const run = async (file: string, seen: number[] = []) => {
    const storage: Storage = { async download(_k, d) { copyFileSync(file, d); }, async upload() {}, async uploadBytes() {} };
    return analyzeFaces({ jobId: J, prefix, proxyKey, sampleMs: 200, durationMs: 2000 }, storage, {
      detector: { name: "t", async init() {}, async detect(rgb) { seen.push(rgb[0]!); return []; } }, log: () => {},
    });
  };

  it("gives the detector the picture on screen at the time it is labelled with", async () => {
    // Black, turning white at exactly 1.0 s.
    const step = make("step.mp4", [...lavfi("color=black:s=320x180:r=30:d=2"), "-vf", "drawbox=w=iw:h=ih:color=white:t=fill:enable='gte(t,1)'", ...H264]);
    const seen: number[] = [];
    expect((await run(step, seen)).ok).toBe(true);
    expect(seen.map((v) => (v > 128 ? 1 : 0))).toEqual([0, 0, 0, 0, 0, 1, 1, 1, 1, 1]);
  }, 60_000);

  it("does not blame the file when ffprobe cannot start", async () => {
    const file = make("ok.mp4", [...lavfi("testsrc2=s=320x180:r=30:d=1"), ...H264]);
    const path = process.env.PATH;
    process.env.PATH = "/nonexistent";
    try { expect(await run(file)).toEqual({ ok: false, error: "ffmpeg_failed" }); } finally { process.env.PATH = path; }
    expect(readFileSync(file).length).toBeGreaterThan(0);
  }, 60_000);
});

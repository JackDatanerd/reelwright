import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LIMITS, assetPrefix, chunkArgs, chunkFilterGraph, ffprobeArgs, pcmArgs, type ExportSegmentInput, type RunResult } from "@reelwright/media";
import { createJobRunner } from "../src/jobs";
import { processMedia } from "../src/pipeline";
import { LocalStorage, type Storage } from "../src/storage";

// What phones and browsers really send: streams that start late, files with no length in the header, odd and
// anamorphic sizes, HDR, and files that lie about themselves. All synthetic, all through real FFmpeg.

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const hasZscale = spawnSync("ffmpeg", ["-hide_banner", "-filters"], { encoding: "utf8" }).stdout?.includes(" zscale ") ?? false;
const prefix = assetPrefix("11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333");
const JOB = "44444444-4444-4444-8444-444444444444";

let root: string;
beforeAll(() => { root = mkdtempSync(join(tmpdir(), "rw-intake-")); mkdirSync(join(root, prefix), { recursive: true }); });
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

const file = (name: string) => join(root, prefix, name);
const ff = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { maxBuffer: 1 << 28 });
const video = (s: string, d: number, extra = "") => ["-f", "lavfi", "-i", `testsrc2=s=${s}:r=30:d=${d}${extra}`];
const tone = (d: number) => ["-f", "lavfi", "-i", `sine=f=440:d=${d}`];
const H264 = ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"];
const go = (name: string, kind?: "audio") => processMedia({ jobId: JOB, prefix, originalKey: `${prefix}${name}`, ...(kind ? { kind } : {}) }, new LocalStorage(root, prefix));
const probe = (path: string) => JSON.parse(spawnSync("ffprobe", ffprobeArgs(path), { encoding: "utf8" }).stdout) as { format: { duration: string }; streams: Array<Record<string, unknown>> };
const picture = (path: string) => probe(path).streams.find((s) => s.codec_type === "video")!;
function ok(r: RunResult) {
  expect(r).toMatchObject({ ok: true });
  if (!r.ok) throw new Error(r.error);
  return r;
}
const peaksOf = (r: RunResult) => (JSON.parse(readFileSync(join(root, ok(r).outputs.waveformKey!), "utf8")) as { peaks: number[] }).peaks;
/** Mean brightness (0..255) of the frame at `sec`. */
const lumaAt = (path: string, sec: number) => {
  const px = execFileSync("ffmpeg", ["-v", "error", "-ss", String(sec), "-i", path, "-frames:v", "1", "-vf", "scale=16:16,format=gray", "-f", "rawvideo", "pipe:1"]);
  return px.reduce((a, b) => a + b, 0) / px.length;
};

describe.skipIf(!hasFfmpeg)("streams that do not start together", () => {
  it("sound that starts late stays late in the waveform, the audio file and the export sound", async () => {
    ff(...video("320x240", 3), "-itsoffset", "1.5", ...tone(1.5), "-map", "0:v", "-map", "1:a", ...H264, "-c:a", "aac", file("late-audio.mp4"));
    const r = ok(await go("late-audio.mp4"));
    const first = peaksOf(r).findIndex((p) => p > 10);
    expect(first).toBeGreaterThan(70); // 1.5 s at 50 peaks a second
    expect(first).toBeLessThan(80);

    const onset = (args: (out: string) => string[]) => {
      const out = join(root, "onset.f32");
      execFileSync("ffmpeg", args(out));
      const b = readFileSync(out);
      const s = new Float32Array(b.buffer, b.byteOffset, b.length / 4);
      return s.findIndex((v) => Math.abs(v) > 0.05) / 2 / 48000;
    };
    expect(onset((out) => pcmArgs(file("late-audio.mp4"), out, { startMs: 0, durationMs: 3000 }))).toBeCloseTo(1.5, 1);
    // The audio file that goes to the transcriber: word times are counted from its first sample.
    expect(onset((out) => ["-v", "error", "-y", "-i", join(root, r.outputs.audioKey!), "-ac", "2", "-f", "f32le", out])).toBeCloseTo(1.5, 1);
  }, 60_000);

  it("a picture that starts late stays late in the export, with the sound where it was", () => {
    // Black for 1 s then white, and the whole picture starts 1.5 s into the file: white must appear at 2.5 s.
    ff("-itsoffset", "1.5", "-f", "lavfi", "-i", "color=black:s=320x240:r=30:d=1[a];color=white:s=320x240:r=30:d=1[b];[a][b]concat", ...tone(3.5), "-map", "0:v", "-map", "1:a", ...H264, "-c:a", "aac", file("late-video.mp4"));
    const shape = { width: 320, height: 240, fps: 30 };
    const seg: ExportSegmentInput = { path: file("late-video.mp4"), hasAudio: true, srcStartMs: 0, leadMs: 0, tailMs: 0, frames: 105 };
    const graph = join(root, "graph.txt");
    writeFileSync(graph, chunkFilterGraph([seg], shape));
    const out = join(root, "chunk.mp4");
    execFileSync("ffmpeg", chunkArgs([seg], graph, out, join(root, "chunk.wav"), { ...shape, frames: 105 }), { input: Buffer.alloc(320 * 240 * 4 * 105) });
    expect(lumaAt(out, 2.3)).toBeLessThan(40);
    expect(lumaAt(out, 2.7)).toBeGreaterThan(200);
    // A cut that begins inside the gap keeps the rest of it.
    const cut = { ...seg, srcStartMs: 1000, frames: 75 };
    writeFileSync(graph, chunkFilterGraph([cut], shape));
    execFileSync("ffmpeg", chunkArgs([cut], graph, out, join(root, "chunk.wav"), { ...shape, frames: 75 }), { input: Buffer.alloc(320 * 240 * 4 * 75) });
    expect(lumaAt(out, 1.3)).toBeLessThan(40);
    expect(lumaAt(out, 1.7)).toBeGreaterThan(200);
  }, 60_000);
});

describe.skipIf(!hasFfmpeg)("the length is measured, not believed", () => {
  it("a browser recording with no length in its header is accepted with its real length", async () => {
    // Written to a pipe, as a browser does it: the muxer cannot go back to put a duration in.
    writeFileSync(file("rec.webm"), ff(...video("320x240", 2), ...tone(2), "-c:v", "libvpx", "-b:v", "200k", "-c:a", "libopus", "-f", "webm", "pipe:1"));
    expect(probe(file("rec.webm")).format.duration).toBeUndefined();
    const r = ok(await go("rec.webm"));
    expect(Math.abs(r.info.durationMs - 2000)).toBeLessThan(150);
    expect(r.info.fps).toBeLessThanOrEqual(480);
  }, 60_000);

  it("a header that claims less than the file holds does not get a long video in", async () => {
    ff(...video("64x64", LIMITS.maxDurationSec + 5, ":r=2"), ...H264, "-movflags", "+faststart", file("liar.mp4"));
    // Patch the movie and track durations to 5 seconds.
    const b = readFileSync(file("liar.mp4"));
    for (const [box, at] of [["mvhd", 16], ["tkhd", 20], ["mdhd", 16]] as const) {
      const i = b.indexOf(box);
      const scale = box === "tkhd" ? b.readUInt32BE(b.indexOf("mvhd") + 16) : b.readUInt32BE(i + 16);
      b.writeUInt32BE(scale * 5, i + (box === "tkhd" ? at + 4 : at + 4));
    }
    writeFileSync(file("liar.mp4"), b);
    expect(await go("liar.mp4")).toEqual({ ok: false, error: "too_long" });
  }, 120_000);

  it("a truncated file is stored with the length that is really there", async () => {
    ff(...video("320x240", 20), ...H264, "-g", "30", "-movflags", "+faststart", file("whole.mp4"));
    const b = readFileSync(file("whole.mp4"));
    writeFileSync(file("cut.mp4"), b.subarray(0, Math.floor(b.length / 3)));
    const r = ok(await go("cut.mp4"));
    expect(r.info.durationMs).toBeLessThan(12_000);
    expect(Math.abs(r.info.durationMs - Number(probe(join(root, r.outputs.proxyKey!)).format.duration) * 1000)).toBeLessThan(2);
  }, 60_000);

  it("an mp3 whose length can only be guessed gets the length of its sound", async () => {
    // Variable bit rate and no Xing header: the loud first second makes the guess from the file size far too short.
    ff("-f", "lavfi", "-i", "aevalsrc=random(0):d=20:s=44100", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono:d=200", "-filter_complex", "[0][1]concat=n=2:v=0:a=1", "-c:a", "libmp3lame", "-q:a", "4", "-write_xing", "0", file("vbr.mp3"));
    const r = ok(await go("vbr.mp3", "audio"));
    expect(Math.abs(r.info.durationMs - 220_000)).toBeLessThan(500);
  }, 60_000);

  it("music longer than the limit is refused", async () => {
    ff(...tone(605), "-ar", "8000", "-b:a", "16k", file("long.mp3"));
    expect(await go("long.mp3", "audio")).toEqual({ ok: false, error: "too_long" });
  }, 60_000);
});

describe.skipIf(!hasFfmpeg)("shapes", () => {
  it.each([["640x479", 640], ["481x641", 481], ["719x719", 719], ["1921x1081", 1920]])("an odd size (%s) makes an even proxy", async (size) => {
    const [w, h] = size.split("x").map(Number) as [number, number];
    ff("-f", "lavfi", "-i", `testsrc2=s=${w + 2}x${h + 2}:r=30:d=1,format=yuv444p,crop=${w}:${h}:0:0:exact=1`, "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv444p", file("odd.mp4"));
    const r = ok(await go("odd.mp4"));
    const v = picture(join(root, r.outputs.proxyKey!)) as { width: number; height: number };
    expect(v.width % 2).toBe(0);
    expect(v.height % 2).toBe(0);
    expect(Math.min(v.width, v.height)).toBeLessThanOrEqual(720);
    expect(v.width / v.height).toBeCloseTo(w / h, 1);
  }, 60_000);

  it("anamorphic pixels are shown at their real shape, in the proxy, the size and the export", async () => {
    ff(...video("1440x1080", 1), "-vf", "setsar=4/3", ...H264, file("anamorphic.mp4"));
    const r = ok(await go("anamorphic.mp4"));
    expect(r.info).toMatchObject({ width: 1920, height: 1080 });
    expect(picture(join(root, r.outputs.proxyKey!))).toMatchObject({ width: 1280, height: 720 });

    const shape = { width: 1080, height: 1920, fps: 30 };
    const seg: ExportSegmentInput = { path: file("anamorphic.mp4"), hasAudio: false, srcStartMs: 0, leadMs: 0, tailMs: 0, frames: 15 };
    const graph = join(root, "graph.txt");
    writeFileSync(graph, chunkFilterGraph([seg], shape));
    const out = join(root, "chunk.mp4");
    execFileSync("ffmpeg", chunkArgs([seg], graph, out, join(root, "chunk.wav"), { ...shape, frames: 15 }), { input: Buffer.alloc(1080 * 1920 * 4 * 15), maxBuffer: 1 << 28 });
    // 16:9 in a 9:16 frame is 1080x608 with bars; squashed 4:3 would be 810 high.
    const column = execFileSync("ffmpeg", ["-v", "error", "-i", out, "-frames:v", "1", "-vf", "format=gray,crop=1:1920:540:0", "-f", "rawvideo", "pipe:1"]);
    const lit = [...column].filter((v) => v > 30).length;
    expect(lit).toBeGreaterThan(570);
    expect(lit).toBeLessThan(640);
  }, 60_000);

  it.skipIf(!hasZscale)("HDR footage is tone-mapped to ordinary BT.709", async () => {
    // HLG reference white (signal 0.75) as a phone tags it.
    ff("-f", "lavfi", "-i", "color=0xBFBFBF:s=640x360:r=30:d=1,format=yuv420p10le", "-c:v", "libx265", "-preset", "ultrafast",
      "-x265-params", "colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc:log-level=error", "-color_primaries", "bt2020", "-color_trc", "arib-std-b67", "-colorspace", "bt2020nc", file("hdr.mp4"));
    const r = ok(await go("hdr.mp4"));
    expect(r.info.hdr).toBe("arib-std-b67");
    const proxy = join(root, r.outputs.proxyKey!);
    expect(picture(proxy).color_transfer).toBe("bt709");
    expect(picture(proxy).pix_fmt).toBe("yuv420p");
    // Without tone mapping this patch stays at its HLG level (about 180); mapped, it is near SDR white.
    expect(lumaAt(proxy, 0.5)).toBeGreaterThan(195);
  }, 60_000);
});

describe.skipIf(!hasFfmpeg)("what may be read, and whose fault a failure is", () => {
  it("refuses a playlist dressed as a video before FFmpeg reads what it points at", () => {
    writeFileSync(file("list.mp4"), "#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXTINF:5,\nfile:///etc/passwd\n#EXT-X-ENDLIST\n");
    const r = spawnSync("ffprobe", ffprobeArgs(file("list.mp4")), { encoding: "utf8" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/whitelist|Invalid data/i);
  });

  const failing = (message: string): Storage => ({
    download: async () => { throw new Error(message); },
    upload: async () => {}, uploadBytes: async () => {},
  });
  const run = (s: Storage) => processMedia({ jobId: JOB, prefix, originalKey: `${prefix}original.mp4` }, s);

  it("a download that fails is not a broken file", async () => {
    expect(await run(failing("download_failed_503"))).toEqual({ ok: false, error: "storage_failed" });
    expect(await run(failing("download_failed_404"))).toEqual({ ok: false, error: "upload_missing" });
  });
});

describe("one job at a time", () => {
  const deferred = () => { let done!: (v: string) => void; const p = new Promise<string>((r) => { done = r; }); return { p, done }; };

  it("asking again joins the running job; another job is refused", async () => {
    const runner = createJobRunner();
    const d = deferred();
    let starts = 0;
    const work = () => { starts++; return d.p; };
    expect(await runner.run("a", work, 5)).toEqual({ state: "pending" });
    expect(await runner.run("b", work, 5)).toEqual({ state: "busy" });
    const joined = runner.run("a", work, 1000);
    d.done("result");
    expect(await joined).toEqual({ state: "done", result: "result" });
    expect(await runner.run("a", work, 5)).toEqual({ state: "done", result: "result" });
    expect(starts).toBe(1);
  });

  it("two requests arriving together start one job", async () => {
    const runner = createJobRunner();
    const d = deferred();
    const both = [runner.run("a", () => d.p, null), runner.run("b", () => d.p, null)];
    d.done("x");
    expect((await Promise.all(both)).map((r) => r.state)).toEqual(["done", "busy"]);
  });

  it("the next job runs once the first has finished", async () => {
    const runner = createJobRunner();
    await runner.run("a", async () => 1, null);
    expect(await runner.run("b", async () => 2, null)).toEqual({ state: "done", result: 2 });
  });
});

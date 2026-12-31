import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assetPrefix, chunkArgs, chunkFilterGraph } from "@reelwright/media";
import { hear } from "../src/audio";
import { processMedia } from "../src/pipeline";
import { LocalStorage } from "../src/storage";

// Section 6, round 4. Real files through the real intake.

const prefix = assetPrefix("11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333");
let dir = "";
const at = (name: string) => join(dir, name);
const ff = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { maxBuffer: 1 << 26 });
const picture = (size: string, s: number) => ["-f", "lavfi", "-i", `testsrc2=s=${size}:r=30:d=${s}`];
const tone = (hz: number, s: number) => ["-f", "lavfi", "-i", `sine=f=${hz}:r=48000:d=${s}`];

async function intake(name: string, more: { kind?: "audio"; soundTrack?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), "rw-s6r4-"));
  mkdirSync(join(root, prefix), { recursive: true });
  copyFileSync(at(name), join(root, prefix, "original"));
  const r = await processMedia({ jobId: "44444444-4444-4444-8444-444444444444", prefix, originalKey: `${prefix}original`, ...more }, new LocalStorage(root, prefix));
  if (r.ok) for (const [key, as] of [[r.outputs.proxyKey, `${name}.proxy.mp4`], [r.outputs.audioKey, `${name}.audio.m4a`]] as const) if (key) copyFileSync(join(root, key), at(as));
  rmSync(root, { recursive: true, force: true });
  return r;
}
const info = async (name: string, more: Parameters<typeof intake>[1] = {}) => {
  const r = await intake(name, more);
  if (!r.ok) throw new Error(r.error);
  return r.info;
};
const seconds = (path: string) => Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path]).toString());
/** Rough pitch of each half second (0 = silence). */
function pitches(path: string): number[] {
  const b = ff("-i", path, "-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1");
  const out: number[] = [];
  for (let i = 0; i + 8000 <= b.length; i += 8000) {
    let crossings = 0;
    for (let k = i + 2; k < i + 8000; k += 2) if ((b.readInt16LE(k) < 0) !== (b.readInt16LE(k - 2) < 0) && Math.abs(b.readInt16LE(k) - b.readInt16LE(k - 2)) > 100) crossings++;
    out.push(crossings);
  }
  return out;
}
/** How much of the middle row is not black, 0..1, at `t` seconds. */
function filled(path: string, t: number, width: number, height: number): number {
  const b = ff("-ss", String(t), "-i", path, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1");
  let lit = 0;
  for (let x = 0; x < width; x++) if (b[Math.floor(height / 2) * width + x]! > 10) lit++;
  return lit / width;
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "rw-s6r4-src-"));
  const part = (size: string, hz: number, pix: string, out: string) => ff(...picture(size, 3), ...tone(hz, 3), "-ac", "2", "-c:v", "libx264", "-pix_fmt", pix, "-c:a", "aac", "-shortest", "-f", "mpegts", at(out));
  part("640x360", 440, "yuv420p", "a.ts");
  part("360x640", 2000, "yuv420p", "b.ts");
  part("640x360", 2000, "yuv444p", "c.ts");
  ff("-i", `concat:${at("a.ts")}|${at("b.ts")}`, "-c", "copy", at("resize.mkv"));
  ff("-i", `concat:${at("a.ts")}|${at("c.ts")}`, "-c", "copy", at("pixels.mkv"));
}, 120_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("a picture that changes part way", () => {
  it("is fitted into the first shape in the preview, not stretched", async () => {
    expect(await info("resize.mkv")).toMatchObject({ width: 640, height: 360 });
    const proxy = at("resize.mkv.proxy.mp4");
    expect(filled(proxy, 1.5, 640, 360)).toBeGreaterThan(0.95);
    expect(filled(proxy, 4.5, 640, 360)).toBeLessThan(0.4); // 202 of 640, black bars beside it
  }, 120_000);

  it.each(["resize.mkv", "pixels.mkv"])("keeps the export's sound in step (%s)", (name) => {
    const o = { width: 270, height: 480, fps: 30 };
    const segs = [{ path: at(name), size: { width: 640, height: 360 }, hasAudio: true, srcStartMs: 0, leadMs: 0, tailMs: 0, frames: 180 }];
    writeFileSync(at("graph.txt"), chunkFilterGraph(segs, o));
    const run = spawnSync("ffmpeg", chunkArgs(segs, at("graph.txt"), at("out.mp4"), at("out.wav"), { ...o, frames: 180 }), { input: Buffer.alloc(270 * 480 * 4 * 180), maxBuffer: 1 << 26 });
    expect(run.status).toBe(0);
    expect(seconds(at("out.wav"))).toBeCloseTo(6, 1);
    const heard = pitches(at("out.wav"));
    expect(heard[2]).toBeGreaterThan(300);
    expect(heard[9]).toBeGreaterThan(1500);
  }, 120_000);
});

describe("warnings", () => {
  it("does not count a sound track that is not used", async () => {
    ff(...picture("320x240", 4), ...tone(300, 4), ...tone(600, 9), "-map", "0", "-map", "1", "-map", "2", "-c:v", "libx264", "-c:a", "aac", at("extra.mp4"));
    expect((await info("extra.mp4")).warning).toBeUndefined();
  }, 120_000);

  const sounds: Array<[string, string[]]> = [["wav", ["-c:a", "pcm_s16le"]], ["m4a", ["-c:a", "aac", "-movflags", "+faststart"]], ["ogg", ["-c:a", "libopus"]], ["mp3", ["-c:a", "libmp3lame"]]];
  it.each(sounds)("tells a cut-off %s from a whole one", async (ext, codec) => {
    ff(...tone(300, 20), ...codec, at(`whole.${ext}`));
    const b = readFileSync(at(`whole.${ext}`));
    writeFileSync(at(`cut.${ext}`), b.subarray(0, Math.floor(b.length * 0.4)));
    expect((await info(`whole.${ext}`, { kind: "audio" })).warning).toBeUndefined();
    expect((await info(`cut.${ext}`, { kind: "audio" })).warning).toBe("cut_short");
  }, 120_000);
});

describe("sound", () => {
  it("knows two sides that cancel from ordinary stereo", () => {
    const pcm = (l: number, r: number) => { const b = Buffer.alloc(400); for (let i = 0; i < 400; i += 4) { const s = i % 8 ? 1 : -1; b.writeInt16LE(s * l, i); b.writeInt16LE(s * r, i + 2); } return b; };
    expect(hear(pcm(8000, -8000))).toEqual({ audible: true, side: 0 });
    expect(hear(pcm(6000, -8000))).toEqual({ audible: true, side: 1 });
    expect(hear(pcm(8000, 8000))).toEqual({ audible: true, side: null });
    expect(hear(pcm(8000, 0))).toEqual({ audible: true, side: null });
    expect(hear(pcm(0, 0))).toEqual({ audible: false, side: null });
  });

  it("keeps out-of-phase stereo audible for transcription", async () => {
    ff(...picture("320x240", 3), "-f", "lavfi", "-i", "aevalsrc=0.5*sin(2*PI*300*t)|-0.5*sin(2*PI*300*t):s=48000:d=3", "-c:v", "libx264", "-c:a", "aac", at("phase.mp4"));
    await info("phase.mp4");
    expect(pitches(at("phase.mp4.audio.m4a"))[2]).toBeGreaterThan(200);
  }, 120_000);

  it("offers the tracks, and makes the clip from the one chosen", async () => {
    ff(...picture("320x240", 3), ...tone(300, 3), ...tone(2000, 3), "-map", "0", "-map", "1", "-map", "2", "-c:v", "libx264", "-c:a", "aac", "-metadata:s:a:1", "title=Mic", at("two.mkv"));
    const first = await info("two.mkv");
    expect(first).toMatchObject({ soundUsed: 0, soundTracks: [{ index: 0 }, { index: 1, name: "Mic" }] });
    expect(pitches(at("two.mkv.audio.m4a"))[2]).toBeLessThan(900);
    expect((await info("two.mkv", { soundTrack: 1 })).soundUsed).toBe(1);
    expect(pitches(at("two.mkv.audio.m4a"))[2]).toBeGreaterThan(1500);
    expect(await intake("two.mkv", { soundTrack: 5 })).toEqual({ ok: false, error: "no_audio_stream" });
  }, 180_000);
});

describe("a file whose data is bad", () => {
  it("is refused once, not treated as a passing fault", async () => {
    ff(...picture("320x240", 4), ...tone(300, 4), "-c:v", "libx264", "-c:a", "aac", "-movflags", "+faststart", at("good.mp4"));
    const b = Buffer.from(readFileSync(at("good.mp4")));
    let seed = 1;
    for (let i = b.indexOf("mdat") + 4; i < b.length; i++) { seed = (seed * 48271) % 2147483647; b[i] = seed & 255; }
    writeFileSync(at("junk.mp4"), b);
    expect(await intake("junk.mp4")).toEqual({ ok: false, error: "probe_failed" });
  }, 120_000);
});

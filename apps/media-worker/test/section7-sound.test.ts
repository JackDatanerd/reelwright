import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assetPrefix, keys } from "@reelwright/media";
import { exportVideo } from "../src/export";
import { processMedia } from "../src/pipeline";
import { LocalStorage, type Storage } from "../src/storage";

// Section 7, round 4. A file whose sound changes format part way (two recordings joined without re-encoding)
// came out twice as long, went silent, or failed.

const U = "11111111-1111-4111-8111-111111111111";
const prefix = assetPrefix(U, "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333");
const fontDir = join(__dirname, "../../../packages/templates/fonts");
let dir = "";
const at = (name: string) => join(dir, name);
const ff = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { maxBuffer: 1 << 26 });

/** 8 kHz mono samples. */
const samples = (path: string) => {
  const b = ff("-i", path, "-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1");
  return Int16Array.from({ length: b.length / 2 }, (_, i) => b.readInt16LE(i * 2));
};
/** Pitch (Hz) and peak of the 400 ms around `t` seconds. */
function heard(s: Int16Array, t: number): { hz: number; peak: number } {
  const from = Math.round((t - 0.2) * 8000);
  let ups = 0;
  let peak = 0;
  for (let i = from + 1; i < from + 3200; i++) {
    if (s[i - 1]! < 0 && s[i]! >= 0) ups++;
    peak = Math.max(peak, Math.abs(s[i]!));
  }
  return { hz: ups / 0.4, peak };
}
const near = (hz: number, want: number) => expect(Math.abs(hz - want)).toBeLessThan(want * 0.04);

async function intake(name: string, kind?: "audio") {
  const root = mkdtempSync(join(tmpdir(), "rw-s7s-"));
  mkdirSync(join(root, prefix), { recursive: true });
  copyFileSync(at(name), join(root, prefix, "original"));
  const r = await processMedia({ jobId: "44444444-4444-4444-8444-444444444444", prefix, originalKey: `${prefix}original`, ...(kind ? { kind } : {}) }, new LocalStorage(root, prefix));
  if (r.ok && r.outputs.audioKey) copyFileSync(join(root, r.outputs.audioKey), at(`${name}.audio.m4a`));
  rmSync(root, { recursive: true, force: true });
  if (!r.ok) throw new Error(r.error);
  return r.info;
}

const exportPrefix = `u/${U}/p/22222222-2222-4222-8222-222222222222/exports/55555555-5555-4555-8555-555555555555/`;
const V = "66666666-6666-4666-8666-666666666666";
const M = "77777777-7777-4777-8777-777777777777";
async function render(plan: object, files: Record<string, string>): Promise<Int16Array> {
  const out = at(`out-${Math.random().toString(36).slice(2)}.mp4`);
  const full = { planVersion: 1, width: 1080, height: 1920, fps: 30, captions: [], captionStyle: {}, audio: { loudness: false, denoise: false }, ...plan };
  const storage: Storage = {
    async download(key, dest) {
      if (key === keys.exportPlan(exportPrefix)) writeFileSync(dest, JSON.stringify(full));
      else copyFileSync(at(files[key.slice(exportPrefix.length)]!), dest);
    },
    async upload(_k, f) { copyFileSync(f, out); },
    async uploadBytes() {},
  };
  const r = await exportVideo({ exportId: "55555555-5555-4555-8555-555555555555", prefix: exportPrefix, planKey: keys.exportPlan(exportPrefix), inputs: Object.keys(files).map((assetId) => ({ assetId, key: exportPrefix + assetId })) }, storage, { fontDir });
  if (!r.ok) throw new Error(r.error);
  return samples(out);
}
const seg = (srcStart: number, srcEnd: number, more: object = {}) => ({ assetId: V, srcStart, srcEnd, lead: 0, tail: 0, ...more });

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "rw-s7s-src-"));
  const mp3 = (out: string, hz: number, rate: number, channels: number) => ff("-f", "lavfi", "-i", `sine=f=${hz}:r=${rate}:d=2`, "-ac", String(channels), "-c:a", "libmp3lame", "-b:a", "128k", "-write_xing", "0", "-id3v2_version", "0", at(out));
  const join2 = (out: string, a: string, b: string) => writeFileSync(at(out), Buffer.concat([readFileSync(at(a)), readFileSync(at(b))]));
  mp3("a.mp3", 440, 48000, 1);
  mp3("b.mp3", 900, 44100, 2);
  mp3("c.mp3", 900, 48000, 1);
  join2("both.mp3", "a.mp3", "b.mp3");
  join2("rate.mp3", "b.mp3", "c.mp3");
  const video = (out: string, sound: string, seconds: number, delay = 0) => ff("-f", "lavfi", "-i", `testsrc2=s=320x240:r=30:d=${seconds}`, "-itsoffset", String(delay), "-i", at(sound), "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "copy", at(out));
  video("change.mkv", "both.mp3", 4);
  video("late.mkv", "both.mp3", 5, 1);
  ff("-f", "lavfi", "-i", "sine=f=200:r=48000:d=4", at("quiet.wav"));
}, 120_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("sound that changes format part way", () => {
  it("is processed at its own length, both halves in place and at full level", async () => {
    const info = await intake("change.mkv");
    expect(info.durationMs).toBeGreaterThan(3900);
    expect(info.durationMs).toBeLessThan(4200);
    const s = samples(at("change.mkv.audio.m4a"));
    near(heard(s, 1).hz, 440);
    near(heard(s, 3).hz, 900);
    // The mono half is not turned down beside the stereo one (lavfi's sine peaks at an eighth of full scale).
    expect(heard(s, 1).peak).toBeGreaterThan(3600);
  }, 120_000);

  it("keeps the silence before a sound that starts late", async () => {
    await intake("late.mkv");
    const s = samples(at("late.mkv.audio.m4a"));
    expect(heard(s, 0.5).peak).toBeLessThan(100);
    near(heard(s, 2).hz, 440);
    near(heard(s, 4).hz, 900);
  }, 120_000);

  it("is exported in step, at the start, part way in and sped up", async () => {
    const s = await render({ durationMs: 4000, segments: [seg(0, 4000)] }, { [V]: "change.mkv" });
    near(heard(s, 1).hz, 440);
    near(heard(s, 3).hz, 900);
    const later = await render({ durationMs: 2000, segments: [seg(1000, 3000)] }, { [V]: "change.mkv" });
    near(heard(later, 0.5).hz, 440);
    near(heard(later, 1.5).hz, 900);
    const fast = await render({ durationMs: 2000, segments: [seg(0, 4000, { speed: [{ t: 0, pct: 200 }] })] }, { [V]: "change.mkv" });
    near(heard(fast, 0.5).hz, 440);
    near(heard(fast, 1.5).hz, 900);
  }, 240_000);

  it("is processed as music, when only the sample rate changes", async () => {
    const info = await intake("rate.mp3", "audio");
    expect(info.durationMs).toBeGreaterThan(3900);
    expect(info.durationMs).toBeLessThan(4200);
  }, 120_000);

  it("is mixed under a video as music, both halves in place", async () => {
    ff("-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-f", "lavfi", "-i", "testsrc2=s=320x240:r=30", "-t", "4", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", at("mute.mp4"));
    const s = await render({ durationMs: 4000, segments: [seg(0, 4000)], music: { assetId: M, gainDb: 0, duck: { on: false, amountDb: 12 }, blocks: [] } }, { [V]: "mute.mp4", [M]: "both.mp3" });
    near(heard(s, 1).hz, 440);
    near(heard(s, 3).hz, 900);
  }, 120_000);
});

describe("repeating AAC music", () => {
  it("comes round on time", async () => {
    // A click at the start of each second-long round.
    ff("-f", "lavfi", "-i", "aevalsrc=if(lt(t\\,0.005)\\,0.8\\,0):s=48000:d=1", "-c:a", "aac", "-b:a", "192k", at("click.m4a"));
    ff("-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-f", "lavfi", "-i", "testsrc2=s=320x240:r=30", "-t", "10", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", at("silent.mp4"));
    const s = await render({ durationMs: 10000, segments: [seg(0, 10000)], music: { assetId: M, gainDb: 0, duck: { on: false, amountDb: 12 }, blocks: [], loop: true } }, { [V]: "silent.mp4", [M]: "click.m4a" });
    const firstLoud = (from: number) => { for (let i = Math.max(0, from - 400); i < from + 400; i++) if (Math.abs(s[i]!) > 3000) return i; return -1; };
    const drift = firstLoud(8 * 8000) - firstLoud(0) - 8 * 8000;
    expect(Math.abs(drift)).toBeLessThan(80); // 10 ms
  }, 240_000);
});

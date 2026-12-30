import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ExportPlan } from "@reelwright/core";
import { keys, musicPreviewArgs } from "@reelwright/media";
import { pickOf, usableTracks } from "../src/audio";
import { exportVideo } from "../src/export";

// Section 7, round 3: how loud added sound comes out. Real FFmpeg, synthetic tones.
const FONTS = resolve(__dirname, "../../../packages/templates/fonts");
const id = "00000000-0000-4000-8000-000000000000";
const prefix = `u/${id}/p/${id}/exports/${id}/`;
let dir = "";
const at = (name: string) => join(dir, name);
const ff = (args: string[]) => execFileSync("ffmpeg", ["-y", "-v", "error", ...args]);

/** The highest sample of a file's sound, per the decoder (full scale = 1). */
function peak(file: string): number {
  ff(["-i", file, "-map", "0:a:0", "-f", "f32le", at("peak.raw")]);
  const b = readFileSync(at("peak.raw"));
  let m = 0;
  for (let i = 0; i + 4 <= b.length; i += 4) m = Math.max(m, Math.abs(b.readFloatLE(i)));
  return m;
}
const tone = (name: string, amp: number, channels: 1 | 2, sec = 3) => {
  const one = `${amp}*sin(2*PI*440*t)`;
  ff(["-f", "lavfi", "-i", `aevalsrc=${channels === 2 ? `${one}|${one}` : one}:s=48000:d=${sec}`, at(name)]);
};
/** A two second export of a clip whose voice is a tone of `voice` (0 = silent). */
async function render(voice: number, sound: string | null, extra: Partial<ExportPlan>): Promise<string> {
  const clip = at("clip.mp4");
  ff(["-f", "lavfi", "-i", "color=c=black:s=320x240:r=30:d=3", "-f", "lavfi", "-i", `aevalsrc=${voice}*sin(2*PI*300*t):s=48000:d=3`, "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", clip]);
  const plan: ExportPlan = { planVersion: 1, width: 1080, height: 1920, fps: 30, durationMs: 2000, segments: [{ assetId: "v", srcStart: 0, srcEnd: 2000, lead: 0, tail: 0 }], captions: [], captionStyle: {}, audio: { loudness: false, denoise: false }, ...extra };
  const out = at("out.mp4");
  const result = await exportVideo(
    { exportId: id, prefix, planKey: keys.exportPlan(prefix), inputs: ["v", "s"].map((assetId) => ({ assetId, key: `${prefix}${assetId}` })) },
    {
      async download(key, dest) {
        if (key === keys.exportPlan(prefix)) writeFileSync(dest, JSON.stringify(plan));
        else copyFileSync(key.endsWith("/v") ? clip : at(sound!), dest);
      },
      async upload(_key, src) { copyFileSync(src, out); },
      async uploadBytes() {},
    },
    { fontDir: FONTS },
  );
  expect(result.ok).toBe(true);
  return out;
}
const music = (gainDb = 0): Partial<ExportPlan> => ({ music: { assetId: "s", gainDb, duck: { on: false, amountDb: 0 }, blocks: [] } });
const effect: Partial<ExportPlan> = { sfx: [{ assetId: "s", atMs: 500, hitMs: 0, gainDb: 0 }] };

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "rw-level-"));
  tone("mono.wav", 0.5, 1);
  tone("stereo.wav", 0.5, 2);
  tone("loud.wav", 0.9, 2);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("added sound at its own level", () => {
  it.each([["music", music()], ["a sound effect", effect]] as const)("a mono file as %s is as loud as the same in stereo", async (_name, plan) => {
    const mono = peak(await render(0, "mono.wav", plan));
    const stereo = peak(await render(0, "stereo.wav", plan));
    expect(mono).toBeGreaterThan(0.45);
    expect(Math.abs(mono - stereo)).toBeLessThan(0.02);
  }, 60_000);

  it("the preview copy of a mono file keeps its level", () => {
    const probed = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", at("mono.wav")]).toString());
    ff(musicPreviewArgs(at("mono.wav"), at("preview.m4a"), pickOf(usableTracks(probed)[0]!)).filter((a) => a !== "-y"));
    expect(peak(at("preview.m4a"))).toBeGreaterThan(0.47);
  });
});

describe("levelling off", () => {
  it("holds voice plus music under the limit without squashing it", async () => {
    const p = peak(await render(0.9, "loud.wav", music()));
    expect(p).toBeLessThan(0.87); // -1.5 dB is 0.84
    expect(p).toBeGreaterThan(0.7);
  }, 60_000);

  it("leaves a clip with nothing added as it was recorded", async () => {
    expect(peak(await render(0.95, null, {}))).toBeGreaterThan(0.92);
  }, 60_000);
});

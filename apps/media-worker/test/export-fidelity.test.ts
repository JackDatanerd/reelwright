import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ExportPlan } from "@reelwright/core";
import { exportPrefix, keys } from "@reelwright/media";
import { drawFrame, registerFonts } from "@reelwright/renderer/node";
import { exportVideo } from "../src/export";
import type { Storage } from "../src/storage";

// What an export must keep true of its sources: the frame on screen at a cut, the colours, and sound that passes the
// app's own loudness check. Real exporter, real FFmpeg, synthetic sources.

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const FONTS = join(__dirname, "../../../packages/templates/fonts");
const E = "66666666-6666-4666-8666-666666666666";
const prefix = exportPrefix("11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", E);
const W = 1080;
const H = 1920;

let dir: string;
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "rw-fidelity-")); registerFonts(FONTS); });
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

function ff(args: string[], input?: Buffer): Buffer {
  const r = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { input, maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(r.stderr.toString());
  return r.stdout;
}
const at = (name: string): string => join(dir, name);

async function render(plan: Partial<ExportPlan> & Pick<ExportPlan, "durationMs" | "segments">, files: Record<string, string>) {
  const full: ExportPlan = { planVersion: 1, width: W, height: H, fps: 30, captions: [], captionStyle: {}, audio: { loudness: false, denoise: false }, ...plan };
  const out = at(`out-${Math.random().toString(36).slice(2)}.mp4`);
  let report: { integratedLufs: number; truePeakDb: number } | null = null;
  const storage: Storage = {
    async download(key, dest) {
      if (key === keys.exportPlan(prefix)) writeFileSync(dest, JSON.stringify(full));
      else copyFileSync(files[key.slice(prefix.length)]!, dest);
    },
    async upload(_key, src) { copyFileSync(src, out); },
    async uploadBytes(key, bytes) {
      if (key === keys.exportLoudness(prefix)) report = JSON.parse(Buffer.from(bytes).toString("utf8"));
      else if (key === keys.exportVideo(prefix)) writeFileSync(out, bytes);
    },
  };
  const result = await exportVideo({ exportId: E, prefix, planKey: keys.exportPlan(prefix), inputs: Object.keys(files).map((id) => ({ assetId: id, key: `${prefix}${id}` })) }, storage, { fontDir: FONTS });
  return { result, out, report: report as { integratedLufs: number; truePeakDb: number } | null };
}

/** One pixel of a video at `second`, decoded the way a player decodes HD: BT.709. */
function pixel(file: string, second: number, x: number, y: number): number[] {
  return [...ff(["-ss", String(second), "-i", file, "-frames:v", "1", "-vf", `scale=in_color_matrix=bt709:in_range=tv,format=rgb24,crop=2:2:${x}:${y}`, "-f", "rawvideo", "pipe:1"]).subarray(0, 3)];
}
const near = (got: number[], want: number[], within: number): void => {
  got.forEach((v, c) => expect(Math.abs(v - want[c]!), `got rgb(${got}), want rgb(${want})`).toBeLessThanOrEqual(within));
};
const seg = (assetId: string, srcStart: number, srcEnd: number) => ({ assetId, srcStart, srcEnd, lead: 0, tail: 0 });

describe.skipIf(!hasFfmpeg)("what an export keeps of its sources (real FFmpeg)", () => {
  it("shows the frame on screen at a cut of a picture that stands still, not the next one", async () => {
    // Red from 0 s, green from 2 s, blue from 4 s: one frame each, like a screen recording.
    const colours: Array<[string, number[]]> = [["red", [255, 0, 0]], ["green", [0, 255, 0]], ["blue", [0, 0, 255]]];
    for (const [name, c] of colours) ff(["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "64x64", "-i", "pipe:0", at(`${name}.png`)], Buffer.from(Array(64 * 64).fill(c).flat()));
    writeFileSync(at("vfr.txt"), "file red.png\nduration 2\nfile green.png\nduration 2\nfile blue.png\nduration 1\nfile blue.png\n");
    ff(["-f", "concat", "-safe", "0", "-i", at("vfr.txt"), "-vsync", "vfr", "-vf", "scale=1280:720:out_color_matrix=bt709,format=yuv420p,setparams=colorspace=bt709", "-c:v", "libx264", at("vfr.mp4")]);
    const r = await render({ durationMs: 2000, segments: [seg("v", 1000, 2000), seg("v", 3000, 4000)] }, { v: at("vfr.mp4") });
    expect(r.result.ok).toBe(true);
    near(pixel(r.out, 0.5, 540, 960), [255, 0, 0], 12);
    near(pixel(r.out, 1.5, 540, 960), [0, 255, 0], 12);
  }, 120_000);

  it("keeps the colours of a BT.601 source and of the captions", async () => {
    ff(["-f", "lavfi", "-i", "color=c=0x3080c0:size=1280x720:rate=30:duration=1", "-vf", "scale=out_color_matrix=bt601,format=yuv420p,setparams=colorspace=smpte170m", "-c:v", "libx264", at("sd.mp4")]);
    const captions = [{ start: 0, end: 1000, words: [{ text: "COLOUR", start: 0, end: 1000 }] }];
    const captionStyle = { templateId: "lime-bar" };
    const drawn = drawFrame(captions, captionStyle, 700).rgba;
    // A solid, strongly coloured patch of the caption layer, well inside whatever it belongs to.
    let spot: { x: number; y: number; rgb: number[] } | null = null;
    for (let y = 4; y < H - 4 && !spot; y += 2) for (let x = 4; x < W - 4 && !spot; x += 2) {
      const i = (y * W + x) * 4;
      const rgb = [drawn[i]!, drawn[i + 1]!, drawn[i + 2]!];
      if (drawn[i + 3] !== 255 || Math.max(...rgb) - Math.min(...rgb) < 120) continue;
      const flat = [-4, 4].every((dy) => [-4, 4].every((dx) => { const j = ((y + dy) * W + x + dx) * 4; return drawn[j + 3] === 255 && rgb.every((v, c) => drawn[j + c] === v); }));
      if (flat) spot = { x, y, rgb };
    }
    expect(spot, "the template draws a coloured patch").not.toBeNull();
    const r = await render({ durationMs: 1000, segments: [seg("v", 0, 1000)], captions, captionStyle }, { v: at("sd.mp4") });
    expect(r.result.ok).toBe(true);
    near(pixel(r.out, 0.7, spot!.x, spot!.y), spot!.rgb, 7);
    near(pixel(r.out, 0.7, 540, 100), [0, 0, 0], 4); // the letterbox
    near(pixel(r.out, 0.7, 40, 700), [0x30, 0x80, 0xc0], 7); // the picture
  }, 120_000);

  it("finishes with loudnorm in its dynamic mode, and the file passes the loudness check", async () => {
    // Quiet bursts with sharp peaks: the peaks leave no room for a straight gain, as with most phone speech.
    ff(["-f", "lavfi", "-i", "testsrc2=size=320x240:rate=30:duration=8", "-f", "lavfi", "-i", "anoisesrc=d=8:c=pink:a=0.5:r=48000:seed=7,volume='if(lt(mod(t,0.4),0.28),1,0.02)*if(lt(mod(t,4),2),0.5,0.2)':eval=frame,aeval='val(0)+0.7*eq(mod(n,96000),500)'",
      "-t", "8", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", at("loud.mp4")]);
    const r = await render({ durationMs: 8000, segments: [seg("v", 0, 8000)], audio: { loudness: true, denoise: false } }, { v: at("loud.mp4") });
    expect(r.result.ok).toBe(true);
    expect(r.report!.truePeakDb).toBeLessThanOrEqual(-1.4);
    expect(Math.abs(r.report!.integratedLufs + 14)).toBeLessThanOrEqual(1);
  }, 180_000);

  it("judges an mp3 effect by its sound, not by its header's guess", async () => {
    ff(["-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo:d=1.5", "-f", "lavfi", "-i", "anoisesrc=r=44100:d=6:a=0.8", "-filter_complex", "[0][1]concat=n=2:v=0:a=1", "-ac", "2", "-c:a", "libmp3lame", "-q:a", "0", "-write_xing", "0", "-id3v2_version", "0", at("fx.mp3")]);
    const claimed = Number(spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", at("fx.mp3")]).stdout.toString());
    expect(claimed, "the header is badly wrong, or this proves nothing").toBeGreaterThan(11);
    ff(["-f", "lavfi", "-i", "testsrc2=size=320x240:rate=30:duration=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", at("s.mp4")]);
    const r = await render({ durationMs: 1000, segments: [seg("v", 0, 1000)], sfx: [{ assetId: "s", atMs: 0, hitMs: 0, gainDb: -6 }] }, { v: at("s.mp4"), s: at("fx.mp3") });
    expect(r.result).toMatchObject({ ok: true });
    expect(statSync(r.out).size).toBeGreaterThan(0);
  }, 120_000);
});

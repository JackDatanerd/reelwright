import { execFileSync, spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assetPrefix, keys, type RunResult } from "@reelwright/media";
import { exportVideo } from "../src/export";
import { analyzeFaces } from "../src/faces";
import { processMedia } from "../src/pipeline";
import { LocalStorage, type Storage } from "../src/storage";

// Uploads with unusual sound, formats that cannot be decoded, and files that are not whole. All invented.

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const FONTS = join(__dirname, "../../../packages/templates/fonts");
const ID = "33333333-3333-4333-8333-333333333333";
const prefix = assetPrefix("11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", ID);

let dir: string;
const file = (name: string) => join(dir, name);
const ff = (args: string[]) => execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-y", ...args]);
const picture = (seconds: number) => ["-f", "lavfi", "-i", `testsrc2=size=360x640:rate=30:duration=${seconds}`];
const H264 = ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"];

async function take(name: string): Promise<{ result: RunResult; made: (key: string) => string }> {
  const root = await mkdtemp(join(dir, "bucket-"));
  await mkdir(join(root, prefix), { recursive: true });
  const originalKey = keys.original(prefix, name.split(".").pop()!);
  await copyFile(file(name), join(root, originalKey));
  const result = await processMedia({ jobId: ID, prefix, originalKey }, new LocalStorage(root, prefix));
  return { result, made: (key) => join(root, key) };
}
const channels = (path: string) => Number(execFileSync("ffprobe", ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=channels", "-of", "csv=p=0", path]).toString().trim());
const loudest = async (path: string) => Math.max(...(JSON.parse(await readFile(path, "utf8")) as { peaks: number[] }).peaks);
/** Loudest sample of a file's sound, in dB. */
const maxDb = (path: string) => Number(/max_volume: (-?[\d.]+) dB/.exec(spawnSync("ffmpeg", ["-nostdin", "-hide_banner", "-i", path, "-vn", "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" }).stderr)?.[1] ?? NaN);

async function render(source: string): Promise<string> {
  const id = "00000000-0000-4000-8000-000000000000";
  const out = `u/${id}/p/${id}/exports/${id}/`;
  const plan = { planVersion: 1, width: 1080, height: 1920, fps: 30, durationMs: 1000, segments: [{ assetId: ID, srcStart: 500, srcEnd: 1500, lead: 0, tail: 0 }], captions: [], captionStyle: {} };
  const output = file(`out-${source}.mp4`);
  const storage: Storage = {
    async download(key, dest) { if (key === keys.exportPlan(out)) await writeFile(dest, JSON.stringify(plan)); else await copyFile(file(source), dest); },
    async upload(_key, src) { await copyFile(src, output); },
    async uploadBytes() {},
  };
  const res = await exportVideo({ exportId: id, prefix: out, planKey: keys.exportPlan(out), inputs: [{ assetId: ID, key: `${out}in` }] }, storage, { fontDir: FONTS });
  if (!res.ok) throw new Error(res.error);
  return output;
}

describe.skipIf(!hasFfmpeg)("media intake: sound, formats and broken files", () => {
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "rw-intake-"));
    for (const n of [9, 16]) {
      const tones = Array.from({ length: n }, () => "0.3*sin(2000*t)").join("|");
      ff([...picture(2), "-f", "lavfi", "-i", `aevalsrc=exprs=${tones}:d=2`, ...H264, "-c:a", "pcm_s16le", file(`ch${n}.mkv`)]);
    }
    ff([...picture(2), "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-f", "lavfi", "-i", "sine=duration=2", "-map", "0:v", "-map", "1:a", "-map", "2:a", "-t", "2", ...H264, "-c:a", "aac", file("second-track.mkv")]);
    ff([...picture(2), "-f", "lavfi", "-i", "sine=duration=2", ...H264, "-c:a", "aac", file("plain.mkv")]);
    const plain = await readFile(file("plain.mkv"), "latin1");
    await writeFile(file("no-video-codec.mkv"), plain.replace("V_MPEG4/ISO/AVC", "V_ZZZZZ/ZZZ/ZZZ"), "latin1");
    await writeFile(file("no-audio-codec.mkv"), plain.replace("A_AAC", "A_ZZZ"), "latin1");
    ff([...picture(12), "-f", "lavfi", "-i", "sine=duration=12", ...H264, "-c:a", "aac", "-movflags", "+faststart", file("whole.mp4")]);
    const whole = await readFile(file("whole.mp4"));
    await writeFile(file("cut.mp4"), whole.subarray(0, Math.floor(whole.length / 3)));
  }, 120_000);
  afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

  it("brings many channels, named or not, down to stereo in the preview and the export", async () => {
    for (const n of [9, 16]) {
      const { result, made } = await take(`ch${n}.mkv`);
      expect(result.ok).toBe(true);
      expect(channels(made(keys.proxy(prefix)))).toBe(2);
      expect(await loudest(made(keys.waveform(prefix)))).toBeGreaterThan(30);
      expect(maxDb(await render(`ch${n}.mkv`))).toBeGreaterThan(-30);
    }
  }, 120_000);

  it("reads the first track with sound, in the upload and in the export", async () => {
    const { result, made } = await take("second-track.mkv");
    expect(result.ok).toBe(true);
    expect(await loudest(made(keys.waveform(prefix)))).toBeGreaterThan(20);
    expect(maxDb(made(keys.audio(prefix)))).toBeGreaterThan(-30);
    expect(maxDb(await render("second-track.mkv"))).toBeGreaterThan(-30);
  }, 120_000);

  it("says a format it cannot decode is unsupported", async () => {
    for (const name of ["no-video-codec.mkv", "no-audio-codec.mkv"]) {
      expect((await take(name)).result).toEqual({ ok: false, error: "unsupported_codec" });
    }
  }, 60_000);

  it("warns when less could be read than the file holds, and not for a whole one", async () => {
    const cut = (await take("cut.mp4")).result;
    expect(cut.ok && cut.info.warning).toBe("cut_short");
    const whole = (await take("whole.mp4")).result;
    expect(whole.ok && whole.info.warning).toBeUndefined();
  }, 60_000);

  it("reports how far face finding is", async () => {
    const { made } = await take("plain.mkv");
    const root = await mkdtemp(join(dir, "faces-"));
    await mkdir(join(root, prefix), { recursive: true });
    await copyFile(made(keys.proxy(prefix)), join(root, keys.proxy(prefix)));
    const r = await analyzeFaces({ jobId: ID, prefix, proxyKey: keys.proxy(prefix), sampleMs: 200, durationMs: 2000 }, new LocalStorage(root, prefix), { detector: { name: "none", async init() {}, async detect() { return []; } }, log: () => {} });
    expect(r.ok).toBe(true);
    const { percent } = JSON.parse(await readFile(join(root, keys.mediaProgress(prefix)), "utf8")) as { percent: number };
    expect(percent).toBeGreaterThanOrEqual(10);
  }, 60_000);
});

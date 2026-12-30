import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DUCK_TIMING, MUSIC_FADE_OUT_MS, buildExportPlan, buildTokens, createClip, emptyProject, removeTokens, setMusicLevels, setMusicTrack, type ExportPlan, type Project } from "@reelwright/core";
import { assetPrefix, exportPrefix, handleExportGate, keys, type BucketLike, type ExportRequest } from "@reelwright/media";
import { exportVideo } from "../src/export";
import { GateStorage } from "../src/storage";

// Session 13: music under the voice, through the real export pipeline with real FFmpeg. The sound is synthetic:
// the voice is a 1000 Hz tone that exists only where the project has words, the music is a 200 Hz tone, so each can be
// measured on its own in the finished file (a single-frequency amplitude, not a loudness guess).

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const FONTS = join(__dirname, "../../../packages/templates/fonts");
const U = "11111111-1111-4111-8111-111111111111";
const P = "22222222-2222-4222-8222-222222222222";
const E = "66666666-6666-4666-8666-666666666666";
const CLIP = "33333333-3333-4333-8333-333333333333";
const MUSIC = "44444444-4444-4444-8444-444444444444";
const RATE = 48000;
const SECONDS = 12;
const MUSIC_LEVEL = 0.5; // peak amplitude of the music tone in its file

let dir: string;

function fakeBucket() {
  const store = new Map<string, Uint8Array>();
  const bucket: BucketLike = {
    async get(k) { const v = store.get(k); return v ? { body: new Blob([v]).stream(), size: v.length } : null; },
    async put(k, v) { store.set(k, new Uint8Array(v instanceof ReadableStream ? await new Response(v).arrayBuffer() : (v as Uint8Array))); },
    async createMultipartUpload() { throw new Error("not used"); },
    resumeMultipartUpload() { throw new Error("not used"); },
  };
  return { bucket, store };
}

interface Inputs { clip: string; music?: { file: string; ext: string } }
async function renderRaw(plan: ExportPlan, inp: Inputs): Promise<{ ok: true; file: string } | { ok: false; error: string }> {
  const { bucket, store } = fakeBucket();
  const prefix = exportPrefix(U, P, E);
  const planKey = keys.exportPlan(prefix);
  const clipKey = `${assetPrefix(U, P, CLIP)}original.mp4`;
  const inputs: ExportRequest["inputs"] = [{ assetId: CLIP, key: clipKey }];
  const keyList = [clipKey];
  store.set(planKey, new TextEncoder().encode(JSON.stringify(plan)));
  store.set(clipKey, readFileSync(inp.clip));
  if (inp.music) {
    const mk = `${assetPrefix(U, P, MUSIC)}original.${inp.music.ext}`;
    store.set(mk, readFileSync(inp.music.file));
    inputs.push({ assetId: MUSIC, key: mk });
    keyList.push(mk);
  }
  const fetchImpl: typeof fetch = async (input, init) => handleExportGate(new Request(input as string, init as RequestInit), bucket, prefix, planKey, keyList);
  const out = await exportVideo({ exportId: E, prefix, planKey, inputs }, new GateStorage("http://storage.internal", fetchImpl), { fontDir: FONTS, log: () => {} });
  if (!out.ok) return { ok: false, error: out.error };
  const file = join(dir, `out-${Math.random().toString(36).slice(2)}.mp4`);
  writeFileSync(file, store.get(out.outputs.videoKey)!);
  return { ok: true, file };
}
async function render(plan: ExportPlan, inp: Inputs): Promise<string> {
  const r = await renderRaw(plan, inp);
  if (!r.ok) throw new Error(`export failed: ${r.error}`);
  return r.file;
}

// One channel, not a mix of both: folding two equal channels down adds 3 dB, which once hid a 3 dB loss.
function samples(file: string): Float32Array {
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-vn", "-af", "pan=mono|c0=c0", "-ar", String(RATE), "-f", "f32le", "pipe:1"], { maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(r.stderr.toString());
  const b = r.stdout;
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
}

/** Amplitude of one frequency in [fromMs, toMs): a single-bin DFT over a whole number of periods (the windows below are). */
function amp(x: Float32Array, freq: number, fromMs: number, toMs: number): number {
  const a = Math.round((fromMs * RATE) / 1000);
  const b = Math.round((toMs * RATE) / 1000);
  let re = 0, im = 0;
  for (let i = a; i < b; i++) { const w = (2 * Math.PI * freq * i) / RATE; re += x[i]! * Math.cos(w); im += x[i]! * Math.sin(w); }
  return (2 * Math.hypot(re, im)) / (b - a);
}
const toDb = (v: number) => 20 * Math.log10(Math.max(v, 1e-9));
const lufs = (file: string): number => {
  const r = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-i", file, "-vn", "-af", "ebur128", "-f", "null", "-"]);
  return Number([...r.stderr.toString().matchAll(/I:\s+(-?[\d.]+) LUFS/g)].pop()![1]);
};

function clipFile(): string {
  const file = join(dir, "voice.mp4");
  // 1000 Hz at 0.3 only inside the two speech windows.
  const audio = `aevalsrc='0.3*sin(2*PI*1000*t)*(between(t,3,5)+between(t,8,9))':s=${RATE}`;
  const g = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc2=size=320x240:rate=30:duration=${SECONDS}`, "-f", "lavfi", "-i", audio, "-t", String(SECONDS),
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", file]);
  expect(g.status, g.stderr.toString()).toBe(0);
  return file;
}
function musicFile(seconds: number, ext: "wav" | "mp3" | "m4a" = "wav"): string {
  const file = join(dir, `music-${seconds}.${ext}`);
  const codec = ext === "wav" ? [] : ext === "mp3" ? ["-c:a", "libmp3lame", "-b:a", "192k"] : ["-c:a", "aac", "-b:a", "192k"];
  const g = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `aevalsrc='${MUSIC_LEVEL}*sin(2*PI*200*t)':s=${RATE}:d=${seconds}`, ...codec, file]);
  expect(g.status, g.stderr.toString()).toBe(0);
  return file;
}

function project(): Project {
  const words = [3000, 3500, 4000, 4500, 8000, 8500].map((s, i) => ({ text: `w${i}`, startMs: s, endMs: s + 500 }));
  const t = buildTokens({ assetId: CLIP, words, durationMs: SECONDS * 1000 });
  return createClip({ ...emptyProject(), tokens: t }, { id: "c", firstTokenId: t[0]!.id, lastTokenId: t[t.length - 1]!.id });
}
function planOf(p: Project, audio = { loudness: false, denoise: false }): ExportPlan {
  const r = buildExportPlan(p);
  if (!r.ok) throw new Error(r.error);
  return { ...r.plan, captions: [], audio };
}

describe.skipIf(!hasFfmpeg)("music under the voice (real FFmpeg, synthetic sound)", () => {
  let clip: string;
  let music: string;
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "rw-music-")); clip = clipFile(); music = musicFile(SECONDS + 5); });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("the music is at its own level away from speech and 12 dB lower under it; the voice is untouched", async () => {
    const p = setMusicLevels(setMusicTrack(project(), MUSIC), { gainDb: -12, duckAmountDb: 12 });
    const x = samples(await render(planOf(p), { clip, music: { file: music, ext: "wav" } }));
    const full = MUSIC_LEVEL * 10 ** (-12 / 20);
    const quiet = [[500, 2000], [5600, 7500], [9700, 10800]] as const;
    for (const [a, b] of quiet) expect(Math.abs(toDb(amp(x, 200, a, b)) - toDb(full)), `quiet ${a}-${b}`).toBeLessThan(0.6);
    for (const [a, b] of [[3200, 4800], [8200, 8800]] as const) expect(Math.abs(toDb(amp(x, 200, a, b)) - toDb(full * 10 ** (-12 / 20))), `speech ${a}-${b}`).toBeLessThan(0.6);
    // the voice carries on at its own amplitude, with or without music
    const without = samples(await render(planOf(project()), { clip }));
    for (const [a, b] of [[3200, 4800], [8200, 8800]] as const) {
      expect(Math.abs(toDb(amp(x, 1000, a, b)) - toDb(amp(without, 1000, a, b))), `voice ${a}-${b}`).toBeLessThan(0.4);
      expect(toDb(amp(without, 200, a, b))).toBeLessThan(-70); // and no music leaks into a render without it
    }
    expect(Math.abs(x.length - SECONDS * RATE)).toBeLessThan(2400);
  }, 200_000);

  it("the ramps sit where the word times say: falling for 150 ms before the first word, rising for 300 ms after the last", async () => {
    const p = setMusicLevels(setMusicTrack(project(), MUSIC), { gainDb: -12, duckAmountDb: 12 });
    const x = samples(await render(planOf(p), { clip, music: { file: music, ext: "wav" } }));
    const full = toDb(MUSIC_LEVEL * 10 ** (-12 / 20));
    const at = (a: number, b: number) => toDb(amp(x, 200, a, b)) - full; // dB relative to the music's own level
    const w = 25; // ms: 5 periods of 200 Hz
    // before the ramp: untouched
    expect(Math.abs(at(2780, 2780 + w))).toBeLessThan(0.7);
    // halfway down the ramp (word at 3000, ramp from 2850): about -6 dB at 2925
    expect(at(2925 - w / 2, 2925 + w / 2)).toBeGreaterThan(-8);
    expect(at(2925 - w / 2, 2925 + w / 2)).toBeLessThan(-4);
    // at the first word: fully down
    expect(Math.abs(at(3010, 3010 + w) + 12)).toBeLessThan(1.2);
    // still down just before the last word of the block ends (5000), and halfway up at 5150
    expect(Math.abs(at(4950, 4950 + w) + 12)).toBeLessThan(0.7);
    expect(at(5150 - w / 2, 5150 + w / 2)).toBeGreaterThan(-8);
    expect(at(5150 - w / 2, 5150 + w / 2)).toBeLessThan(-4);
    // back to full by 300 ms after
    expect(Math.abs(at(5000 + DUCK_TIMING.releaseMs + 40, 5000 + DUCK_TIMING.releaseMs + 40 + w))).toBeLessThan(0.7);
  }, 200_000);

  it("a cut word lets the music come back: the pause where it used to be is at full level", async () => {
    // cut the two middle words of the first block (4000-5000): the block now ends at 4000 in source time
    const base = setMusicLevels(setMusicTrack(project(), MUSIC), { gainDb: -12, duckAmountDb: 12 });
    const ids = base.tokens.filter((t) => t.kind === "word" && (t.text === "w2" || t.text === "w3")).map((t) => t.id);
    const cut = removeTokens(base, "c", ids);
    const x = samples(await render(planOf(cut), { clip, music: { file: music, ext: "wav" } }));
    const full = toDb(MUSIC_LEVEL * 10 ** (-12 / 20));
    // speech now spans 3.0-4.0 and the next block starts later by 1.0 s; the quiet stretch after 4.4 s is at full level
    expect(Math.abs(toDb(amp(x, 200, 4500, 4900)) - full)).toBeLessThan(0.7);
    expect(Math.abs(toDb(amp(x, 200, 3200, 3800)) - (full - 12))).toBeLessThan(0.7);
  }, 200_000);

  it("duck off or amount 0 keeps the music steady; the level follows gainDb", async () => {
    const steady = async (p: Project, expectedDb: number) => {
      const x = samples(await render(planOf(p), { clip, music: { file: music, ext: "wav" } }));
      for (const [a, b] of [[500, 2000], [3200, 4800], [8200, 8800]] as const) expect(Math.abs(toDb(amp(x, 200, a, b)) - expectedDb), `${a}-${b}`).toBeLessThan(0.6);
    };
    const on = setMusicTrack(project(), MUSIC);
    await steady(setMusicLevels(on, { gainDb: -6, duckOn: false }), toDb(MUSIC_LEVEL * 10 ** (-6 / 20)));
    await steady(setMusicLevels(on, { gainDb: -24, duckAmountDb: 0 }), toDb(MUSIC_LEVEL * 10 ** (-24 / 20)));
  }, 200_000);

  it("fades out over the last second and the picture length does not change", async () => {
    const p = setMusicLevels(setMusicTrack(project(), MUSIC), { gainDb: -12, duckAmountDb: 12 });
    const file = await render(planOf(p), { clip, music: { file: music, ext: "wav" } });
    const x = samples(file);
    const full = MUSIC_LEVEL * 10 ** (-12 / 20);
    const endMs = SECONDS * 1000;
    expect(Math.abs(toDb(amp(x, 200, endMs - MUSIC_FADE_OUT_MS - 400, endMs - MUSIC_FADE_OUT_MS - 200)) - toDb(full))).toBeLessThan(0.6);
    const mid = toDb(amp(x, 200, endMs - 525, endMs - 475)) - toDb(full); // half way: about -6 dB
    expect(mid).toBeGreaterThan(-8);
    expect(mid).toBeLessThan(-4.5);
    expect(toDb(amp(x, 200, endMs - 100, endMs - 50)) - toDb(full)).toBeLessThan(-18);
    const dur = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]).stdout.toString();
    expect(Math.abs(parseFloat(dur) - SECONDS)).toBeLessThan(0.1);
  }, 200_000);

  it("a track shorter than the video ends (it does not loop) and the rest is voice only", async () => {
    const short = musicFile(5);
    const p = setMusicLevels(setMusicTrack(project(), MUSIC), { gainDb: -12, duckAmountDb: 12 });
    const x = samples(await render(planOf(p), { clip, music: { file: short, ext: "wav" } }));
    const full = toDb(MUSIC_LEVEL * 10 ** (-12 / 20));
    expect(Math.abs(toDb(amp(x, 200, 500, 2000)) - full)).toBeLessThan(0.6);
    expect(toDb(amp(x, 200, 5600, 7500))).toBeLessThan(-60);
    expect(toDb(amp(x, 200, 9700, 10800))).toBeLessThan(-60);
    expect(toDb(amp(x, 1000, 8200, 8800))).toBeGreaterThan(-12); // the voice is still there
    expect(Math.abs(x.length - SECONDS * RATE)).toBeLessThan(2400);
  }, 200_000);

  it("the music goes in before loudness: the file is -14 LUFS with it, and the voice is not left behind", async () => {
    const p = setMusicLevels(setMusicTrack(project(), MUSIC), { gainDb: -12, duckAmountDb: 12 });
    const withMusic = await render(planOf(p, { loudness: true, denoise: false }), { clip, music: { file: music, ext: "wav" } });
    expect(Math.abs(lufs(withMusic) + 14)).toBeLessThan(1);
    const without = await render(planOf(project(), { loudness: true, denoise: false }), { clip });
    expect(Math.abs(lufs(without) + 14)).toBeLessThan(1);
  }, 200_000);

  it("mp3 and m4a music work too", async () => {
    const p = setMusicLevels(setMusicTrack(project(), MUSIC), { gainDb: -12, duckAmountDb: 12 });
    for (const ext of ["mp3", "m4a"] as const) {
      const f = musicFile(SECONDS + 1, ext);
      const x = samples(await render(planOf(p), { clip, music: { file: f, ext } }));
      expect(Math.abs(toDb(amp(x, 200, 500, 2000)) - toDb(MUSIC_LEVEL * 10 ** (-12 / 20))), ext).toBeLessThan(1);
      expect(Math.abs(toDb(amp(x, 200, 3200, 4800)) - toDb(MUSIC_LEVEL * 10 ** (-24 / 20))), ext).toBeLessThan(1);
    }
  }, 200_000);

  it("refuses a music file that is really a video, and a plan that uses the music as a clip", async () => {
    const p = setMusicLevels(setMusicTrack(project(), MUSIC), { gainDb: -12, duckAmountDb: 12 });
    const asVideo = await renderRaw(planOf(p), { clip, music: { file: clip, ext: "wav" } });
    expect(asVideo).toEqual({ ok: false, error: "input_failed" });
    const plan = planOf(p);
    const clash = { ...plan, music: { ...plan.music!, assetId: CLIP } };
    expect(await renderRaw(clash, { clip })).toEqual({ ok: false, error: "plan_invalid" });
    // a plan that names a music asset the request did not supply
    expect(await renderRaw(planOf(p), { clip })).toEqual({ ok: false, error: "plan_invalid" });
  }, 200_000);
});

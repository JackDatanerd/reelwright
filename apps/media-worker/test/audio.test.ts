import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildExportPlan, buildTokens, createClip, emptyProject, removeTokens, type ExportPlan, type Project } from "@reelwright/core";
import { assetPrefix, exportPrefix, handleExportGate, keys, type BucketLike, type ExportRequest } from "@reelwright/media";
import { exportVideo } from "../src/export";
import { GateStorage } from "../src/storage";

// Session 10: loudness, noise reduction and exports with more cuts than one FFmpeg batch, through the real pipeline.
// Everything is synthetic: tones and generated noise.

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const FONTS = join(__dirname, "../../../packages/templates/fonts");
const U = "11111111-1111-4111-8111-111111111111";
const P = "22222222-2222-4222-8222-222222222222";
const E = "66666666-6666-4666-8666-666666666666";
const ASSET = "33333333-3333-4333-8333-333333333333";
const FREQS = [180, 260, 440, 700, 1100];
const RATE = 48000;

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

async function render(plan: ExportPlan, source: string): Promise<string> {
  const { bucket, store } = fakeBucket();
  const prefix = exportPrefix(U, P, E);
  const planKey = keys.exportPlan(prefix);
  const inputKey = `${assetPrefix(U, P, ASSET)}original.mp4`;
  store.set(planKey, new TextEncoder().encode(JSON.stringify(plan)));
  store.set(inputKey, readFileSync(source));
  const fetchImpl: typeof fetch = async (input, init) => handleExportGate(new Request(input as string, init as RequestInit), bucket, prefix, planKey, [inputKey]);
  const req: ExportRequest = { exportId: E, prefix, planKey, inputs: [{ assetId: ASSET, key: inputKey }] };
  const out = await exportVideo(req, new GateStorage("http://storage.internal", fetchImpl), { fontDir: FONTS, log: () => {} });
  if (!out.ok) throw new Error(`export failed: ${out.error}`);
  const file = join(dir, `out-${Math.random().toString(36).slice(2)}.mp4`);
  writeFileSync(file, store.get(out.outputs.videoKey)!);
  return file;
}

function samples(file: string): Float32Array {
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", String(RATE), "-f", "f32le", "pipe:1"], { maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(r.stderr.toString());
  const b = r.stdout;
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
}

/** Positions where two neighbouring samples are further apart than a pure tone at this frequency and level can make them. */
function clicks(x: Float32Array, freq: number, level: number): number[] {
  const natural = level * 2 * Math.PI * (freq / RATE);
  const limit = natural * 2 + 0.002; // allowance for the AAC codec's own noise
  const out: number[] = [];
  for (let i = 2400; i < x.length - 2400; i++) if (Math.abs(x[i]! - x[i - 1]!) > limit) out.push(i);
  return out;
}

function source(name: string, audio: string, seconds: number): string {
  const file = join(dir, `${name}.mp4`);
  const g = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc2=size=320x240:rate=30:duration=${seconds}`, "-f", "lavfi", "-i", audio,
    "-t", String(seconds), "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", file]);
  expect(g.status, g.stderr.toString()).toBe(0);
  return file;
}

// A mono file is measured as it plays, on both speakers ("dualmono"), which is how the export holds it.
const lufs = (file: string): number => {
  const r = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-i", file, "-vn", "-af", "ebur128=dualmono=true", "-f", "null", "-"]);
  return Number([...r.stderr.toString().matchAll(/I:\s+(-?[\d.]+) LUFS/g)].pop()![1]);
};
const rmsDb = (x: Float32Array, fromSec: number, toSec: number): number => {
  const part = x.subarray(Math.round(fromSec * RATE), Math.round(toSec * RATE));
  return 10 * Math.log10(part.reduce((n, v) => n + v * v, 0) / part.length);
};

const wholeFile = (seconds: number, audio: { loudness: boolean; denoise: boolean }): ExportPlan => ({
  planVersion: 1, width: 1080, height: 1920, fps: 30, durationMs: seconds * 1000, captions: [], captionStyle: {}, audio,
  segments: [{ assetId: ASSET, srcStart: 0, srcEnd: seconds * 1000, lead: 0, tail: 0 }],
});

// A tone that swells and fades like syllables, with short louder peaks, well below the target level.
const VOICE = `aevalsrc='0.05*sin(2*PI*220*t)*(0.6+0.4*sin(2*PI*3*t))+0.12*sin(2*PI*900*t)*lt(mod(t,1.3),0.03)':s=${RATE}`;
// The same, silent for the first two seconds, over steady white noise.
const NOISY = `aevalsrc='0.2*sin(2*PI*300*t)*gte(t,2)+0.01*(random(0)-0.5)':s=${RATE}`;

describe.skipIf(!hasFfmpeg)("export sound (real FFmpeg, synthetic sound)", () => {
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "rw-audio-")); });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("brings quiet sound to -14 LUFS, and leaves it alone when switched off", async () => {
    const src = source("voice", VOICE, 8);
    expect(lufs(src)).toBeLessThan(-22);
    const on = await render(wholeFile(8, { loudness: true, denoise: false }), src);
    const off = await render(wholeFile(8, { loudness: false, denoise: false }), src);
    expect(Math.abs(lufs(on) + 14)).toBeLessThan(1);
    expect(Math.abs(lufs(off) - lufs(src))).toBeLessThan(0.7);
    expect(Math.abs(samples(on).length - 8 * RATE)).toBeLessThan(2400);
  }, 120_000);

  it("copes with a silent clip", async () => {
    const out = await render(wholeFile(3, { loudness: true, denoise: true }), source("silent", `anullsrc=r=${RATE}:cl=mono`, 3));
    expect(samples(out).every((v) => Math.abs(v) < 0.001)).toBe(true);
  }, 120_000);

  it("noise reduction lowers steady noise and keeps the tone, without moving it in time", async () => {
    const src = source("noisy", NOISY, 6);
    const off = samples(await render(wholeFile(6, { loudness: false, denoise: false }), src));
    const on = samples(await render(wholeFile(6, { loudness: false, denoise: true }), src));
    expect(rmsDb(off, 0.5, 1.8) - rmsDb(on, 0.5, 1.8)).toBeGreaterThan(6);
    expect(Math.abs(rmsDb(off, 3, 5) - rmsDb(on, 3, 5))).toBeLessThan(1);
    const onset = (x: Float32Array) => x.findIndex((v) => Math.abs(v) > 0.05);
    expect(Math.abs(onset(on) - onset(off))).toBeLessThan(RATE / 200);
  }, 120_000);

  it("100 cuts (three batches): right length, every frame in place, no click at any join", async () => {
    const seconds = 41;
    const words = Array.from({ length: 200 }, (_, i) => ({ text: `w${i}`, startMs: i * 200, endMs: (i + 1) * 200 }));
    const t = buildTokens({ assetId: ASSET, words, durationMs: seconds * 1000 });
    let p: Project = { ...emptyProject(), tokens: t };
    p = createClip(p, { id: "c", firstTokenId: t[0]!.id, lastTokenId: t[199]!.id });
    p = removeTokens(p, "c", t.filter((_, i) => i % 2 === 1 && i < 199).map((x) => x.id));
    const r = buildExportPlan(p);
    if (!r.ok) throw new Error(r.error);
    expect(r.plan.segments.length).toBe(100);
    const src = source("long", `sine=frequency=440:sample_rate=${RATE}`, seconds);
    const out = await render({ ...r.plan, captions: [], audio: { loudness: false, denoise: false } }, src);
    // The file is as long as the plan says (to the nearest frame): rounding each of the 100 pieces alone lost 40 frames.
    const frames = Math.round((r.plan.durationMs * 30) / 1000);
    const probe = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v", "-show_entries", "packet=pts_time", "-of", "csv=p=0", out]);
    const pts = probe.stdout.toString().trim().split("\n").map(parseFloat).sort((a, b) => a - b);
    expect(pts.length).toBe(frames);
    pts.forEach((v, i) => expect(Math.abs(v - pts[0]! - i / 30), `frame ${i}`).toBeLessThan(0.002));
    const sound = samples(out);
    let level = 0;
    for (const v of samples(src)) level = Math.max(level, Math.abs(v));
    expect(Math.abs(sound.length - (frames * RATE) / 30)).toBeLessThan(2400);
    expect(clicks(sound, 440, level)).toEqual([]);
  }, 200_000);
});

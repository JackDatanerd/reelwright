import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildExportPlan, buildTokens, createClip, emptyProject, removeTokens, type ExportPlan, type Project } from "@reelwright/core";
import { assetPrefix, exportPrefix, handleExportGate, keys, type BucketLike, type ExportRequest } from "@reelwright/media";
import { exportVideo } from "../src/export";
import { GateStorage } from "../src/storage";

// Session 9 "Done when": no clicks at the joins. Invented clips: a pure tone, so a click is easy to define as a
// jump between two neighbouring samples that the tone itself can never make. Five clips with five cuts each go
// through the real export; the same plans with the crossfade removed are the negative control and must click.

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

/** 12 half-second words from 300 ms; every second one is cut from the 2nd on: five cuts. */
function projectFor(): Project {
  const words = Array.from({ length: 12 }, (_, i) => ({ text: `w${i}`, startMs: 300 + i * 500, endMs: 800 + i * 500 }));
  const t = buildTokens({ assetId: ASSET, words, durationMs: 7000 });
  let p: Project = { ...emptyProject(), tokens: t, captionStyle: { templateId: "subtitle" } };
  p = createClip(p, { id: "c1", firstTokenId: t[0]!.id, lastTokenId: t[t.length - 1]!.id });
  const ws = t.filter((x) => x.kind === "word");
  return removeTokens(p, "c1", [1, 3, 5, 7, 9].map((i) => ws[i]!.id));
}

describe.skipIf(!hasFfmpeg)("no clicks at the joins (real FFmpeg, invented tones)", () => {
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "rw-clicks-")); });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("five clips, five cuts each: the crossfade leaves no click, and without it the same cuts click", async () => {
    const r = buildExportPlan(projectFor());
    if (!r.ok) throw new Error(r.error);
    // Joins only: loudness would change the level the click detector is set from (it has its own test, audio.test.ts).
    const plan: ExportPlan = { ...r.plan, captions: [], audio: { loudness: false, denoise: false } };
    expect(plan.segments.length).toBe(6);
    expect(plan.segments.slice(0, -1).every((s) => s.tail > 0) && plan.segments.slice(1).every((s) => s.lead > 0)).toBe(true);
    const hard: ExportPlan = { ...plan, segments: plan.segments.map((s) => ({ ...s, lead: 0, tail: 0 })) };

    const report: string[] = [];
    for (const f of FREQS) {
      const src = join(dir, `tone-${f}.mp4`);
      const g = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=30:duration=7.5", "-f", "lavfi", "-i", `sine=frequency=${f}:sample_rate=${RATE}:duration=7.5`,
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-shortest", src]);
      expect(g.status, g.stderr.toString()).toBe(0);
      let level = 0;
      for (const v of samples(src)) level = Math.max(level, Math.abs(v));

      const smooth = await render(plan, src);
      const bare = await render(hard, src);
      const smoothClicks = clicks(samples(smooth), f, level);
      const hardClicks = clicks(samples(bare), f, level);
      report.push(`${f} Hz: with crossfade ${smoothClicks.length} clicks, without ${hardClicks.length}`);
      expect(smoothClicks, `${f} Hz with crossfade`).toEqual([]);
      expect(hardClicks.length, `${f} Hz without crossfade must click (the test can see clicks)`).toBeGreaterThanOrEqual(2);
      // The sound is as long as the picture: nothing was added or lost by the fades.
      const dur = (file: string) => Number(spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]).stdout.toString());
      expect(Math.abs(dur(smooth) - dur(bare))).toBeLessThan(0.05);
    }
    if (process.env.RW_VERBOSE) console.log(report.join("\n"));
  }, 240_000);
});

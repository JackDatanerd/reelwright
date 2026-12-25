import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildExportPlan, buildOpening, buildTokens, builtinSound, createClip, createTimeMap, emptyProject, openingLines, type ExportPlan, type Project } from "@reelwright/core";
import { assetPrefix, exportPrefix, handleExportGate, keys, type BucketLike } from "@reelwright/media";
import { exportVideo } from "../src/export";
import { GateStorage } from "../src/storage";

// Session 24: a Hook lab opening through the real exporter and real FFmpeg, on synthetic sound. The moved line must be
// what is heard first, and the hit of the "command" opening must land on 0:00.

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const FONTS = join(__dirname, "../../../packages/templates/fonts");
const U = "11111111-1111-4111-8111-111111111111";
const P = "22222222-2222-4222-8222-222222222222";
const E = "66666666-6666-4666-8666-666666666666";
const CLIP = "33333333-3333-4333-8333-333333333333";
const RATE = 48000;
let dir: string;

async function render(plan: ExportPlan, clip: string): Promise<string> {
  const store = new Map<string, Uint8Array>();
  const bucket: BucketLike = {
    async get(k) { const v = store.get(k); return v ? { body: new Blob([v]).stream(), size: v.length } : null; },
    async put(k, v) { store.set(k, new Uint8Array(v instanceof ReadableStream ? await new Response(v).arrayBuffer() : (v as Uint8Array))); },
    async createMultipartUpload() { throw new Error("not used"); },
    resumeMultipartUpload() { throw new Error("not used"); },
  };
  const prefix = exportPrefix(U, P, E);
  const planKey = keys.exportPlan(prefix);
  const clipKey = `${assetPrefix(U, P, CLIP)}original.mp4`;
  store.set(planKey, new TextEncoder().encode(JSON.stringify(plan)));
  store.set(clipKey, readFileSync(clip));
  const fetchImpl: typeof fetch = async (input, init) => handleExportGate(new Request(input as string, init as RequestInit), bucket, prefix, planKey, [clipKey]);
  const out = await exportVideo({ exportId: E, prefix, planKey, inputs: [{ assetId: CLIP, key: clipKey }] }, new GateStorage("http://storage.internal", fetchImpl), { fontDir: FONTS, log: () => {} });
  if (!out.ok) throw new Error(`export failed: ${out.error}`);
  const file = join(dir, `out-${Math.random().toString(36).slice(2)}.mp4`);
  writeFileSync(file, store.get(out.outputs.videoKey)!);
  return file;
}
function samples(file: string): Float32Array {
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", String(RATE), "-f", "f32le", "pipe:1"], { maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(r.stderr.toString());
  return new Float32Array(r.stdout.buffer.slice(r.stdout.byteOffset, r.stdout.byteOffset + r.stdout.length));
}
/** Six seconds: a 500 Hz tone in the first three, 2000 Hz in the last three, so it is plain which line plays first. */
function clipFile(): string {
  const file = join(dir, "voice.mp4");
  const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=30:duration=6", "-f", "lavfi", "-i", `aevalsrc='0.2*sin(2*PI*(500+1500*gte(t,3))*t)':s=${RATE}`,
    "-t", "6", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", file]);
  expect(r.status, r.stderr.toString()).toBe(0);
  return file;
}
function project(): Project {
  const words = [["Welcome", 200, 900], ["back.", 900, 2600], ["Put", 3100, 3900], ["it", 3900, 4500], ["down.", 4500, 5700]] as const;
  const t = buildTokens({ assetId: CLIP, words: words.map(([text, startMs, endMs]) => ({ text, startMs, endMs })), durationMs: 6000 });
  return createClip({ ...emptyProject(), tokens: t }, { id: "c", firstTokenId: t[0]!.id, lastTokenId: t[t.length - 1]!.id });
}
function planOf(p: Project): ExportPlan {
  const r = buildExportPlan(p);
  if (!r.ok) throw new Error(r.error);
  return { ...r.plan, captions: [], audio: { loudness: false, denoise: false } };
}
/** How much of one frequency is in a stretch of samples (amplitude). */
function level(x: Float32Array, fromMs: number, toMs: number, hz: number): number {
  const a = Math.round((fromMs * RATE) / 1000), b = Math.round((toMs * RATE) / 1000);
  let s = 0, c = 0;
  for (let i = a; i < b; i++) { const w = (2 * Math.PI * hz * i) / RATE; s += (x[i] ?? 0) * Math.sin(w); c += (x[i] ?? 0) * Math.cos(w); }
  return (2 * Math.hypot(s, c)) / (b - a);
}

describe.skipIf(!hasFfmpeg)("a Hook lab opening, exported", () => {
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "rw-openings-")); });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("starts with the moved line, and its hit is at 0:00", async () => {
    const p = project();
    const { clipId, firstTokenId, lastTokenId } = openingLines(p)[1]!;
    const made = buildOpening(p, { kind: "command", line: { clipId, firstTokenId, lastTokenId }, sound: true });
    if (!made.ok) throw new Error(made.reason);
    const clip = clipFile();
    const withHit = samples(await render(planOf(made.project), clip));
    const { sfx: _sfx, ...plain } = made.project;
    const without = samples(await render(planOf(plain), clip));

    // The line "Put it down." (2000 Hz in the source) is what plays first.
    expect(level(without, 100, 1100, 2000)).toBeGreaterThan(0.1);
    expect(level(without, 100, 1100, 500)).toBeLessThan(0.02);
    const firstLine = createTimeMap(made.project).clipEnd(made.hookClipId);
    expect(level(without, firstLine + 300, firstLine + 900, 500)).toBeGreaterThan(0.1);

    // What the export with the sound has on top of the one without is the hit, from the first sample.
    const added = withHit.map((v, i) => v - (without[i] ?? 0));
    const hit = builtinSound("hit");
    let best = { at: 0, match: -1 };
    for (let at = -1200; at <= 1200; at++) {
      let dot = 0, a = 0, b = 0;
      for (let i = Math.max(0, -at); i < 4800; i++) { const v = added[at + i] ?? 0; dot += v * hit[i]!; a += v * v; b += hit[i]! * hit[i]!; }
      const match = a && b ? dot / Math.sqrt(a * b) : 0;
      if (match > best.match) best = { at, match };
    }
    console.log(`hit found at ${((best.at * 1000) / RATE).toFixed(2)} ms, match ${best.match.toFixed(3)}`);
    expect(best.match).toBeGreaterThan(0.9);
    expect(Math.abs((best.at * 1000) / RATE)).toBeLessThan(10);
  }, 120_000);
});

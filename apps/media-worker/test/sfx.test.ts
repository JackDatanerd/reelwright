import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addSfx, buildExportPlan, buildTokens, builtinSound, createClip, createTimeMap, cutsOf, emptyProject, frameSchedule, removeTokens, sfxMarkMs, type ExportPlan, type Project, type SfxAnchor } from "@reelwright/core";
import { assetPrefix, exportPrefix, handleExportGate, keys, type BucketLike, type ExportRequest } from "@reelwright/media";
import { exportVideo } from "../src/export";
import { GateStorage } from "../src/storage";

// Session 23 "Done when": exported loudness is still -14 LUFS and each sound sits on its beat. Real export pipeline,
// real FFmpeg, synthetic sound. The sound effects are found in the finished file by taking away an export without them
// (loudness off), or by a tone of their own (loudness on).

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const FONTS = join(__dirname, "../../../packages/templates/fonts");
const U = "11111111-1111-4111-8111-111111111111";
const P = "22222222-2222-4222-8222-222222222222";
const E = "66666666-6666-4666-8666-666666666666";
const CLIP = "33333333-3333-4333-8333-333333333333";
const BOOM = "55555555-5555-4555-8555-555555555555";
const RATE = 48000;
const SECONDS = 30;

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

async function renderRaw(plan: ExportPlan, clip: string, boom?: string): Promise<{ ok: true; file: string } | { ok: false; error: string }> {
  const { bucket, store } = fakeBucket();
  const prefix = exportPrefix(U, P, E);
  const planKey = keys.exportPlan(prefix);
  const clipKey = `${assetPrefix(U, P, CLIP)}original.mp4`;
  const inputs: ExportRequest["inputs"] = [{ assetId: CLIP, key: clipKey }];
  const keyList = [clipKey];
  store.set(planKey, new TextEncoder().encode(JSON.stringify(plan)));
  store.set(clipKey, readFileSync(clip));
  if (boom) {
    const k = `${assetPrefix(U, P, BOOM)}original.wav`;
    store.set(k, readFileSync(boom));
    inputs.push({ assetId: BOOM, key: k });
    keyList.push(k);
  }
  const fetchImpl: typeof fetch = async (input, init) => handleExportGate(new Request(input as string, init as RequestInit), bucket, prefix, planKey, keyList);
  const out = await exportVideo({ exportId: E, prefix, planKey, inputs }, new GateStorage("http://storage.internal", fetchImpl), { fontDir: FONTS, log: () => {} });
  if (!out.ok) return { ok: false, error: out.error };
  const file = join(dir, `out-${Math.random().toString(36).slice(2)}.mp4`);
  writeFileSync(file, store.get(out.outputs.videoKey)!);
  return { ok: true, file };
}
async function render(plan: ExportPlan, clip: string, boom?: string): Promise<string> {
  const r = await renderRaw(plan, clip, boom);
  if (!r.ok) throw new Error(`export failed: ${r.error}`);
  return r.file;
}

function samples(file: string): Float32Array {
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", String(RATE), "-f", "f32le", "pipe:1"], { maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(r.stderr.toString());
  const b = r.stdout;
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
}
const lufs = (file: string): number => {
  const r = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-i", file, "-vn", "-af", "ebur128", "-f", "null", "-"]);
  return Number([...r.stderr.toString().matchAll(/I:\s+(-?[\d.]+) LUFS/g)].pop()![1]);
};
function make(name: string, args: string[]): string {
  const file = join(dir, name);
  const g = spawnSync("ffmpeg", ["-v", "error", "-y", ...args, file]);
  expect(g.status, g.stderr.toString()).toBe(0);
  return file;
}
/** A voice-like 1000 Hz tone, on for 700 ms of every second. */
const clipFile = () => make("voice.mp4", ["-f", "lavfi", "-i", `testsrc2=size=320x240:rate=30:duration=${SECONDS}`, "-f", "lavfi", "-i", `aevalsrc='0.2*sin(2*PI*1000*t)*lt(mod(t,1),0.7)':s=${RATE}`,
  "-t", String(SECONDS), "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k"]);
/** An uploaded effect: silence for 250 ms, then a 3000 Hz burst. Its hit point is 250 ms. */
const boomFile = () => make("boom.wav", ["-f", "lavfi", "-i", `aevalsrc='0.5*sin(2*PI*3000*t)*between(t,0.25,0.4)':s=${RATE}:d=0.6`]);

/** 29 cuts: the word after each second's first is removed, so each piece is 1.0 to 1.1 s and not a whole number of frames. */
function project(): Project {
  const words = Array.from({ length: SECONDS }, (_, s) => [{ text: `a${s}`, startMs: s * 1000, endMs: s * 1000 + 330 }, { text: `b${s}`, startMs: s * 1000 + 350, endMs: s * 1000 + 701 }]).flat();
  const t = buildTokens({ assetId: CLIP, words, durationMs: SECONDS * 1000 });
  const p = createClip({ ...emptyProject(), tokens: t }, { id: "c", firstTokenId: t[0]!.id, lastTokenId: t[t.length - 1]!.id });
  return removeTokens(p, "c", t.filter((x) => x.text?.startsWith("b")).map((x) => x.id));
}
const BEATS = [2000, 5500, 9250, 13_000, 16_750, 20_500];
const cutAnchors = (p: Project): SfxAnchor[] => cutsOf(createTimeMap(p), p).map((c) => ({ on: "cut", clipId: c.clipId, wordId: c.wordId! }));
function planOf(p: Project, loudness = false): ExportPlan {
  const r = buildExportPlan(p);
  if (!r.ok) throw new Error(r.error);
  return { ...r.plan, captions: [], audio: { loudness, denoise: false } };
}

/** Where `what` sits in `x`, to the sample, looking `reach` either side of `near`: the best match. */
function findAt(x: Float32Array, what: Float32Array, near: number, reach = 2400): { at: number; match: number } {
  let best = { at: 0, match: -1 };
  let own = 0;
  for (const v of what) own += v * v;
  for (let at = near - reach; at <= near + reach; at++) {
    let dot = 0, other = 0;
    for (let i = 0; i < what.length; i++) { const v = x[at + i] ?? 0; dot += v * what[i]!; other += v * v; }
    const match = dot / Math.sqrt(own * other || 1);
    if (match > best.match) best = { at, match };
  }
  return best;
}
const minus = (a: Float32Array, b: Float32Array) => a.map((v, i) => v - (b[i] ?? 0));

describe.skipIf(!hasFfmpeg)("sound effects (real FFmpeg, synthetic sound)", () => {
  let clip: string, boom: string;
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "rw-sfx-")); clip = clipFile(); boom = boomFile(); });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("every hit point lands on its beat or on the frame its cut falls on, within 10 ms", async () => {
    const base = project();
    const cuts = cutAnchors(base);
    expect(cuts.length).toBeGreaterThanOrEqual(29);
    // Hits on every third cut, between them nothing; whooshes would overlap, so beats get the hit too.
    const onCuts = cuts.filter((_, i) => i % 4 === 1);
    const p = addSfx(addSfx(base, { builtin: "hit" }, onCuts, 0).project, { builtin: "hit" }, BEATS.map((atMs) => ({ on: "beat" as const, atMs })), 0).project;
    const plan = planOf(p);
    const sched = frameSchedule(plan);
    const only = minus(samples(await render(plan, clip)), samples(await render(planOf(base), clip)));
    const hit = builtinSound("hit").slice(0, 4800);
    let worst = 0;
    for (const s of plan.sfx!) {
      const mark = sfxMarkMs(plan, sched, s);
      if (s.cut) expect(Math.abs(mark - s.atMs), "a cut in the file is within half a frame of the plan").toBeLessThanOrEqual(1000 / 60 + 0.001);
      else expect(mark).toBe(s.atMs);
      const found = findAt(only, hit, Math.round((mark * RATE) / 1000));
      expect(found.match, `sound at ${mark}`).toBeGreaterThan(0.8);
      worst = Math.max(worst, Math.abs((found.at * 1000) / RATE - mark));
    }
    console.log(`${plan.sfx!.length} effects, worst offset ${worst.toFixed(2)} ms`);
    expect(worst).toBeLessThan(10);
  }, 280_000);

  it("an uploaded sound lands by its hit point, and the whoosh and riser by theirs", async () => {
    const base = project();
    let p = addSfx(base, { assetId: BOOM, licence: "test tone", hitMs: 250 }, [{ on: "beat", atMs: 4000 }], 0).project;
    p = addSfx(p, { builtin: "riser" }, [{ on: "beat", atMs: 12_000 }], 0).project;
    p = addSfx(p, { builtin: "whoosh" }, [{ on: "beat", atMs: 20_000 }], 0).project;
    const only = minus(samples(await render(planOf(p), clip, boom)), samples(await render(planOf(base), clip)));
    const burst = new Float32Array(3000).map((_, i) => 0.5 * Math.sin((2 * Math.PI * 3000 * (i - 480 + 12_000)) / RATE) * (i >= 480 ? 1 : 0));
    const at = findAt(only, burst, (4000 * RATE) / 1000 - 480, 1200);
    expect(Math.abs(((at.at + 480) * 1000) / RATE - 4000), "uploaded").toBeLessThan(10);
    for (const [name, mark, hitMs] of [["riser", 12_000, 1970], ["whoosh", 20_000, 300]] as const) {
      const found = findAt(only, builtinSound(name), ((mark - hitMs) * RATE) / 1000, 1200);
      expect(found.match, name).toBeGreaterThan(0.8);
      expect(Math.abs((found.at * 1000) / RATE + hitMs - mark), name).toBeLessThan(10);
    }
  }, 280_000);

  it("the file is -14 LUFS with many loud effects on top, and they are still where they belong", async () => {
    const base = project();
    const p = addSfx(addSfx(base, { builtin: "hit" }, cutAnchors(base), 6).project, { assetId: BOOM, licence: "test tone", hitMs: 250 }, [{ on: "beat", atMs: 15_500 }], 6).project;
    const file = await render(planOf(p, true), clip, boom);
    const without = await render(planOf(base, true), clip);
    console.log(`loudness with effects ${lufs(file)}, without ${lufs(without)}`);
    expect(Math.abs(lufs(file) + 14)).toBeLessThan(1);
    expect(Math.abs(lufs(without) + 14)).toBeLessThan(1);
    // The 3000 Hz burst starts where it should.
    const x = samples(file);
    const power = (from: number) => { let re = 0, im = 0; for (let i = from; i < from + 480; i++) { const w = (2 * Math.PI * 3000 * i) / RATE; re += x[i]! * Math.cos(w); im += x[i]! * Math.sin(w); } return Math.hypot(re, im) / 240; };
    const mark = (15_500 * RATE) / 1000;
    expect(power(mark + 480)).toBeGreaterThan(5 * power(mark - 960));
  }, 280_000);

  it("refuses an effect file longer than 10 s, and a plan that uses a clip as an effect", async () => {
    const long = make("long.wav", ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-t", "11"]);
    const p = addSfx(project(), { assetId: BOOM, licence: "test", hitMs: 0 }, [{ on: "beat", atMs: 1000 }]).project;
    expect(await renderRaw(planOf(p), clip, long)).toEqual({ ok: false, error: "input_failed" });
    const plan = planOf(p);
    expect(await renderRaw({ ...plan, sfx: [{ ...plan.sfx![0]!, assetId: CLIP }] }, clip)).toEqual({ ok: false, error: "plan_invalid" });
    expect(await renderRaw(plan, clip)).toEqual({ ok: false, error: "plan_invalid" }); // the file was not supplied
  }, 200_000);

});

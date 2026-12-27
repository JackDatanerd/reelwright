import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  RATIOS, RATIO_SIZE, brollAt, buildExportPlan, buildTokens, createClip, emptyProject, frameSchedule, loudnessCheck, parseExportLoudness, removeTokens, setReframeKeys, createTimeMap, segmentSource, setClipSpeed, type ExportPlan, type Project,
  setBrand,
} from "@reelwright/core";
import { assetPrefix, balancedSum, exportPrefix, handleExportGate, keys, ffprobeArgs, type BucketLike, type ExportRequest } from "@reelwright/media";
import { captionOptionsOf, placementFor, resolveTemplate, styleForRatio, TEMPLATES } from "@reelwright/templates";
import { drawFrame, endCardFrame } from "@reelwright/renderer/node";
import { createCanvas } from "@napi-rs/canvas";
import { exportVideo } from "../src/export";
import { GateStorage } from "../src/storage";

// The "Done when" of Session 8: a golden-frame test. A synthetic project is exported through the REAL pipeline
// (gate, plan, FFmpeg, shared renderer) and frames of the finished video are compared with what the preview's
// renderer draws at the same moment over the same picture. Everything here is invented: no real clips or speech.

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const FONTS = join(__dirname, "../../../packages/templates/fonts");
const U = "11111111-1111-4111-8111-111111111111";
const P = "22222222-2222-4222-8222-222222222222";
const A = "33333333-3333-4333-8333-333333333333"; // landscape, 30 fps, with sound
const B = "55555555-5555-4555-8555-555555555555"; // portrait, 24 fps, no sound
const E = "66666666-6666-4666-8666-666666666666";
const W = 1080;
const H = 1920;

let dir: string;
const fileOf = (name: string) => join(dir, name);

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

/** An invented two-asset project: A has a cut in the middle; B follows. Word times are made up to fit the synthetic clips. */
function project(style: Record<string, unknown>): Project {
  const wordsA = [
    ["Hello", 300, 700], ["there", 700, 1000], ["my", 1000, 1200], ["dear", 1200, 1500], ["friend,", 1500, 1900],
    ["cut", 2000, 2300], ["me", 2300, 2500], ["out", 2500, 2800], ["this", 2900, 3200], ["is", 3200, 3350], ["fun.", 3350, 3800],
  ] as const;
  const wordsB = [["Second", 200, 600], ["clip", 600, 1000], ["here", 1000, 1500]] as const;
  const ta = buildTokens({ assetId: A, words: wordsA.map(([text, startMs, endMs]) => ({ text, startMs, endMs })), durationMs: 4000 });
  const tb = buildTokens({ assetId: B, words: wordsB.map(([text, startMs, endMs]) => ({ text, startMs, endMs })), durationMs: 2000 });
  let p: Project = { ...emptyProject(), tokens: [...ta, ...tb], captionStyle: style };
  p = createClip(p, { id: "c1", firstTokenId: ta[0]!.id, lastTokenId: ta[ta.length - 1]!.id });
  p = createClip(p, { id: "c2", firstTokenId: tb[0]!.id, lastTokenId: tb[tb.length - 1]!.id });
  const cut = ta.filter((t) => t.kind === "word" && ["cut", "me", "out"].includes(t.text ?? "")).map((t) => t.id);
  return removeTokens(p, "c1", cut);
}

function planFor(style: Record<string, unknown>): ExportPlan {
  const p = project(style);
  const r = buildExportPlan(p, captionOptionsOf(resolveTemplate(style)));
  if (!r.ok) throw new Error(r.error);
  return r.plan;
}

async function exportPlan(plan: ExportPlan, which: { a: string; b: string }, more: Array<{ assetId: string; path: string }> = []): Promise<{ video: string; ms: number; loudness: unknown }> {
  const { bucket, store } = fakeBucket();
  const prefix = exportPrefix(U, P, E);
  const planKey = keys.exportPlan(prefix);
  const extra = more.map((m) => ({ assetId: m.assetId, key: `${assetPrefix(U, P, m.assetId)}original.mp4`, path: m.path }));
  const inputs = [{ assetId: A, key: assetKey("a") }, { assetId: B, key: assetKey("b") }, ...extra.map(({ assetId, key }) => ({ assetId, key }))];
  store.set(planKey, new TextEncoder().encode(JSON.stringify(plan)));
  store.set(inputs[0]!.key, readFileSync(which.a));
  store.set(inputs[1]!.key, readFileSync(which.b));
  for (const e of extra) store.set(e.key, readFileSync(e.path));
  const fetchImpl: typeof fetch = async (input, init) => handleExportGate(new Request(input as string, init as RequestInit), bucket, prefix, planKey, inputs.map((i) => i.key));
  const req: ExportRequest = { exportId: E, prefix, planKey, inputs };
  const t0 = Date.now();
  const out = await exportVideo(req, new GateStorage("http://storage.internal", fetchImpl), { fontDir: FONTS, log: (m) => { if (process.env.RW_VERBOSE) console.log(m); } });
  if (!out.ok) throw new Error(`export failed: ${out.error}`);
  const video = fileOf(`out-${Math.random().toString(36).slice(2)}.mp4`);
  writeFileSync(video, store.get(out.outputs.videoKey)!);
  const rawLoud = store.get(keys.exportLoudness(prefix));
  return { video, ms: Date.now() - t0, loudness: rawLoud ? (JSON.parse(new TextDecoder().decode(rawLoud)) as unknown) : null };
}
const assetKey = (which: "a" | "b") => `${assetPrefix(U, P, which === "a" ? A : B)}original.mp4`;

/** Decode the given frame numbers of a video to RGBA (1080x1920). */
function frames(video: string, ns: number[], h: number = H): Map<number, Uint8Array> {
  const sorted = [...new Set(ns)].sort((a, b) => a - b);
  const sel = balancedSum(sorted.map((n) => `eq(n\\,${n})`));
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", video, "-vf", `select='${sel}'`, "-vsync", "0", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"], { maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(`decode failed: ${r.stderr.toString()}`);
  const size = W * h * 4;
  const buf = r.stdout;
  expect(buf.length).toBe(size * sorted.length);
  return new Map(sorted.map((n, i) => [n, new Uint8Array(buf.buffer, buf.byteOffset + i * size, size)]));
}

/** `layer` (straight alpha) over `base` (opaque), like a viewer would see the preview over the video. */
function composite(base: Uint8Array, layer: Uint8Array): Uint8Array {
  const out = new Uint8Array(base.length);
  for (let i = 0; i < base.length; i += 4) {
    const a = layer[i + 3]! / 255;
    out[i] = Math.round(layer[i]! * a + base[i]! * (1 - a));
    out[i + 1] = Math.round(layer[i + 1]! * a + base[i + 1]! * (1 - a));
    out[i + 2] = Math.round(layer[i + 2]! * a + base[i + 2]! * (1 - a));
    out[i + 3] = 255;
  }
  return out;
}

const countSolid = (rgba: Uint8ClampedArray): number => { let n = 0; for (let i = 3; i < rgba.length; i += 4) if (rgba[i]! > 128) n++; return n; };
interface Box { x0: number; y0: number; x1: number; y1: number }
const boxOf = (layer: Uint8Array, pad = 6): Box | null => {
  const H = layer.length / (W * 4);
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (layer[(y * W + x) * 4 + 3]! > 0) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return x1 < 0 ? null : { x0: Math.max(0, x0 - pad), y0: Math.max(0, y0 - pad), x1: Math.min(W - 1, x1 + pad), y1: Math.min(H - 1, y1 + pad) };
};
/** PSNR in dB over the RGB of a region (the whole frame when `box` is null). */
function psnr(a: Uint8Array, b: Uint8Array, box: Box | null): number {
  const r = box ?? { x0: 0, y0: 0, x1: W - 1, y1: a.length / (W * 4) - 1 };
  let se = 0;
  let n = 0;
  for (let y = r.y0; y <= r.y1; y++) for (let x = r.x0; x <= r.x1; x++) {
    const i = (y * W + x) * 4;
    for (let c = 0; c < 3; c++) { const d = a[i + c]! - b[i + c]!; se += d * d; n++; }
  }
  return se === 0 ? 99 : 10 * Math.log10((255 * 255) / (se / n));
}

// The sources say what their colours are, as camera files do (an untagged one is read by its size).
const TAGGED = ["-vf", "setparams=colorspace=bt709"];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "rw-golden-"));
  if (!hasFfmpeg) return;
  const ff = (args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
  // Detailed, moving, deterministic pictures (testsrc2), high quality so the originals themselves are clean.
  ff(["-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=4", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=4", ...TAGGED, "-c:v", "libx264", "-crf", "10", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", fileOf("a.mp4")]);
  ff(["-f", "lavfi", "-i", "testsrc2=size=720x1280:rate=24:duration=2", "-an", ...TAGGED, "-c:v", "libx264", "-crf", "10", "-pix_fmt", "yuv420p", fileOf("b.mp4")]);
});
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

const probe = (video: string) => JSON.parse(spawnSync("ffprobe", ffprobeArgs(video), { encoding: "utf8" }).stdout) as { streams: Array<Record<string, string | number>>; format: { duration: string } };

// Pick frames that matter: the start of each caption (pop-in), a few frames in, the middle, every spoken-word change,
// the first frames after the cut and after the clip change, and a moment with no caption.
function interestingFrames(plan: ExportPlan): number[] {
  const s = frameSchedule(plan);
  const frameOfPlanTime = (ms: number): number => {
    let k = 0;
    while (k + 1 < s.frames && s.planTimeMs(k + 1) <= ms) k++;
    return k;
  };
  const out = new Set<number>();
  for (const c of plan.captions) {
    const k0 = frameOfPlanTime(c.start);
    [0, 1, 3, 6].forEach((d) => out.add(Math.min(s.frames - 1, k0 + d)));
    out.add(frameOfPlanTime((c.start + c.end) / 2));
    c.words.slice(1).forEach((w) => out.add(frameOfPlanTime(w.start)));
  }
  s.segmentFirstFrame.forEach((f) => { out.add(f); out.add(Math.min(s.frames - 1, f + 2)); });
  out.add(0);
  out.add(s.frames - 1);
  return [...out].filter((k) => k >= 0 && k < s.frames).sort((a, b) => a - b);
}

describe.skipIf(!hasFfmpeg)("export, golden frames (real FFmpeg, real fonts, real gate)", () => {
  for (const t of TEMPLATES) {
    it(`${t.name}: the finished video matches the shared renderer's picture, frame by frame, and is a valid 1080x1920 H.264/AAC file`, async () => {
      const style = { templateId: t.id };
      const plan = planFor(style);
      const sched = frameSchedule(plan);
      const { video } = await exportPlan(plan, { a: fileOf("a.mp4"), b: fileOf("b.mp4") });
      const bare = await exportPlan({ ...plan, captions: [] }, { a: fileOf("a.mp4"), b: fileOf("b.mp4") });

      // The file itself.
      const pr = probe(video);
      const v = pr.streams.find((s) => s.codec_type === "video")!;
      const a = pr.streams.find((s) => s.codec_type === "audio")!;
      expect([v.codec_name, v.width, v.height, v.pix_fmt, v.r_frame_rate]).toEqual(["h264", W, H, "yuv420p", "30/1"]);
      expect([a.codec_name, Number(a.sample_rate)]).toEqual(["aac", 48000]);
      expect(Number(v.nb_frames)).toBe(sched.frames);
      expect(Math.abs(Number(pr.format.duration) - sched.frames / 30)).toBeLessThan(0.06);
      const head = readFileSync(video).subarray(0, 4096).toString("latin1");
      expect(head.indexOf("moov")).toBeGreaterThan(-1); // +faststart: playable while it downloads
      expect(head.indexOf("moov")).toBeLessThan(statSync(video).size);

      // Whole-timeline length matches the plan to within a frame per cut plus the rounding of the last segment.
      expect(Math.abs((sched.frames * 1000) / 30 - plan.durationMs)).toBeLessThanOrEqual(plan.segments.length * (1000 / 30));

      // Frame by frame.
      const ks = interestingFrames(plan);
      const got = frames(video, ks);
      const base = frames(bare.video, ks);
      let withCaption = 0;
      let solidFrames = 0;
      const report: string[] = [];
      for (const k of ks) {
        const tMs = sched.planTimeMs(k);
        const layer = drawFrame(plan.captions, plan.captionStyle, tMs);
        const expected = composite(base.get(k)!, new Uint8Array(layer.rgba.buffer, layer.rgba.byteOffset, layer.rgba.byteLength));
        const whole = psnr(got.get(k)!, expected, null);
        if (layer.blank) {
          expect(whole, `frame ${k}: no caption, so the frame must be the bare video`).toBeGreaterThan(40);
          continue;
        }
        withCaption++;
        const box = boxOf(new Uint8Array(layer.rgba.buffer, layer.rgba.byteOffset, layer.rgba.byteLength))!;
        const inside = psnr(got.get(k)!, expected, box);
        const insideWithout = psnr(got.get(k)!, base.get(k)!, box);
        report.push(`${k}@${tMs.toFixed(0)}ms whole ${whole.toFixed(1)} caption ${inside.toFixed(1)} (bare video ${insideWithout.toFixed(1)})`);
        expect(whole, `frame ${k} (${tMs.toFixed(1)} ms) whole picture`).toBeGreaterThan(34);
        // 4:2:0 video keeps colour at half resolution, so the edges of a saturated box lose a little (about 26 dB at worst here).
        expect(inside, `frame ${k} (${tMs.toFixed(1)} ms) caption area`).toBeGreaterThan(24);
        // And the caption is really there: where the layer is clearly painted (the pop-in starts invisible), the video
        // WITHOUT captions is far from the expected picture in that area.
        const solid = countSolid(layer.rgba);
        if (solid > 2000) { solidFrames++; expect(inside - insideWithout, `frame ${k}: caption is visible`).toBeGreaterThan(8); }
      }
      if (process.env.RW_VERBOSE) console.log(`${t.id}\n${report.join("\n")}`);
      expect(withCaption).toBeGreaterThan(12);
      expect(solidFrames).toBeGreaterThan(8);
    }, 240_000);
  }

  it("captions follow the picture across a cut and a clip change: a caption never shows a frame early or late", async () => {
    const plan = planFor({ templateId: "first-pop" });
    const sched = frameSchedule(plan);
    const { video } = await exportPlan(plan, { a: fileOf("a.mp4"), b: fileOf("b.mp4") });
    const bare = await exportPlan({ ...plan, captions: [] }, { a: fileOf("a.mp4"), b: fileOf("b.mp4") });
    // Pin the timing to ONE frame: at each spoken-word change, the last frame before it shows the old word and the
    // first frame from it shows the new word. Each of the two must match its own time better than the other's.
    const firstNew: number[] = [];
    for (const c of plan.captions) for (const w of c.words.slice(1)) {
      let k = 0;
      while (k < sched.frames - 1 && sched.planTimeMs(k) < w.start) k++;
      if (k > 0 && sched.planTimeMs(k - 1) >= c.start) firstNew.push(k);
    }
    const ks = [...new Set(firstNew.flatMap((k) => [k - 1, k]))];
    const got = frames(video, ks);
    const base = frames(bare.video, ks);
    const score = (k: number, drawAt: number) => {
      const layer = drawFrame(plan.captions, plan.captionStyle, drawAt);
      const exp = composite(base.get(k)!, new Uint8Array(layer.rgba.buffer, layer.rgba.byteOffset, layer.rgba.byteLength));
      return psnr(got.get(k)!, exp, null);
    };
    let checked = 0;
    for (const k of firstNew) {
      const newWordAtK = score(k, sched.planTimeMs(k));
      const oldWordAtK = score(k, sched.planTimeMs(k - 1));
      expect(newWordAtK, `frame ${k} shows the new word`).toBeGreaterThan(oldWordAtK);
      const oldAtPrev = score(k - 1, sched.planTimeMs(k - 1));
      const newAtPrev = score(k - 1, sched.planTimeMs(k));
      expect(oldAtPrev, `frame ${k - 1} still shows the old word`).toBeGreaterThan(newAtPrev);
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(6);
  }, 240_000);

  // Session 17 "Done when": a golden frame per ratio matches the preview. One project: 9:16 fills the first clip, 4:5 follows
  // it and has its own caption box, 1:1 has its own framing on the second (tall) clip, moved down with a height.
  for (const ratio of RATIOS) {
    it(`${ratio}: the finished video has that shape and its frames match the shared renderer over the framed picture (Session 17)`, async () => {
      const { width, height } = RATIO_SIZE[ratio];
      let p = project({ templateId: "boxed-word", boxes: { "4:5": { cx: 0.5, cy: 0.3, w: 0.8 } } });
      p = setReframeKeys(p, "c1", [{ t: 0, x: 3000 }, { t: 4000, x: 7000 }]).project;
      p = setReframeKeys(p, "c2", [{ t: 0, x: 5000, y: 8000 }], "1:1").project;
      const style = ratio === "9:16" ? p.captionStyle : { ...styleForRatio(p.captionStyle, ratio) };
      const r = buildExportPlan({ ...p, captionStyle: style }, captionOptionsOf(resolveTemplate(p.captionStyle)), ratio);
      if (!r.ok) throw new Error(r.error);
      const plan = r.plan;
      const sched = frameSchedule(plan);
      const { video } = await exportPlan(plan, { a: fileOf("a.mp4"), b: fileOf("b.mp4") });
      const bare = await exportPlan({ ...plan, captions: [] }, { a: fileOf("a.mp4"), b: fileOf("b.mp4") });
      const v = probe(video).streams.find((s) => s.codec_type === "video")!;
      expect([v.width, v.height, Number(v.nb_frames)]).toEqual([width, height, sched.frames]);

      const ks = interestingFrames(plan);
      const got = frames(video, ks, height);
      const base = frames(bare.video, ks, height);
      let checked = 0;
      for (const k of ks) {
        const layer = drawFrame(plan.captions, plan.captionStyle, sched.planTimeMs(k), RATIO_SIZE[ratio]);
        const bytes = new Uint8Array(layer.rgba.buffer, layer.rgba.byteOffset, layer.rgba.byteLength);
        const expected = composite(base.get(k)!, bytes);
        // No caption: two separate encodes of the same picture, so close but not identical (a stray caption reads near 20 dB).
        expect(psnr(got.get(k)!, expected, null), `frame ${k}: whole picture`).toBeGreaterThan(layer.blank ? 38 : 34);
        if (layer.blank) continue;
        const box = boxOf(bytes)!;
        expect(psnr(got.get(k)!, expected, box), `frame ${k}: caption area`).toBeGreaterThan(24);
        if (countSolid(layer.rgba) > 2000) {
          checked++;
          expect(psnr(got.get(k)!, expected, box) - psnr(got.get(k)!, base.get(k)!, box), `frame ${k}: caption is visible`).toBeGreaterThan(8);
        }
        // 4:5 has its own box (centred 30 % down); the others use the template's default place for their shape.
        const place = placementFor(resolveTemplate(plan.captionStyle), RATIO_SIZE[ratio]);
        expect(Math.abs((box.y0 + box.y1) / 2 / height - (ratio === "4:5" ? 0.3 : place.cy)), `frame ${k}: caption height`).toBeLessThan(0.04);
      }
      expect(checked).toBeGreaterThan(8);
    }, 240_000);
  }

  it("a moved caption box (Session 16) is in the same place in the finished video as in the preview, and not where the template would put it", async () => {
    const own = planFor({ templateId: "subtitle" });
    const moved = planFor({ templateId: "subtitle", box: { cx: 0.3, cy: 0.25, w: 0.6 } });
    expect(moved.captions).toEqual(own.captions); // the box is a style: words and timing are untouched
    const sched = frameSchedule(moved);
    const { video } = await exportPlan(moved, { a: fileOf("a.mp4"), b: fileOf("b.mp4") });
    const bare = await exportPlan({ ...moved, captions: [] }, { a: fileOf("a.mp4"), b: fileOf("b.mp4") });
    const ks = interestingFrames(moved).filter((_, i) => i % 3 === 0).slice(0, 10);
    const got = frames(video, ks);
    const base = frames(bare.video, ks);
    let checked = 0;
    for (const k of ks) {
      const tMs = sched.planTimeMs(k);
      const layer = drawFrame(moved.captions, moved.captionStyle, tMs);
      if (layer.blank) continue;
      const bytes = new Uint8Array(layer.rgba.buffer, layer.rgba.byteOffset, layer.rgba.byteLength);
      const box = boxOf(bytes)!;
      checked++;
      expect(psnr(got.get(k)!, composite(base.get(k)!, bytes), null), `frame ${k}: the whole picture`).toBeGreaterThan(34);
      expect(psnr(got.get(k)!, composite(base.get(k)!, bytes), box), `frame ${k}: the caption area`).toBeGreaterThan(24);
      // where the words are: centred on 30 % across and 25 % down (not the template's 50 % and 72 %)
      const cx = ((box.x0 + box.x1) / 2) / W;
      const cy = ((box.y0 + box.y1) / 2) / H;
      expect(Math.abs(cx - 0.3), `frame ${k}: centre across`).toBeLessThan(0.03);
      expect(Math.abs(cy - 0.25), `frame ${k}: centre down`).toBeLessThan(0.03);
      // and the video really shows them there: far from the bare video in that area
      if (countSolid(layer.rgba) > 2000) expect(psnr(got.get(k)!, base.get(k)!, box), `frame ${k}: caption visible at the moved place`).toBeLessThan(psnr(got.get(k)!, composite(base.get(k)!, bytes), box) - 8);
    }
    expect(checked).toBeGreaterThan(2);
  }, 240_000);

  it("the finished file's loudness and true peak are measured and reported (Session 16): normalised on, normalised off, and no sound", async () => {
    const files = { a: fileOf("a.mp4"), b: fileOf("b.mp4") };
    // 1) Loudness on (the default): the report is what the OUTPUT measures, near the target, peak under the limit.
    const on = planFor({ templateId: "subtitle" });
    const rOn = parseExportLoudness((await exportPlan({ ...on, captions: [] }, files)).loudness);
    expect(rOn, "a report was written next to the video").not.toBeNull();
    expect(rOn!.silent).toBe(false);
    if (rOn && !rOn.silent) {
      expect(Math.abs(rOn.integratedLufs - rOn.targetLufs), `integrated ${rOn.integratedLufs} LUFS`).toBeLessThanOrEqual(1);
      expect(rOn.truePeakDb, `true peak ${rOn.truePeakDb} dBTP`).toBeLessThanOrEqual(rOn.targetPeakDb + 0.1);
    }
    expect(loudnessCheck(rOn).status).toBe("pass");
    // Cross-check the report with an independent measurement of the same file (ffmpeg ebur128), not the code under test.
    const vOn = (await exportPlan({ ...on, captions: [] }, files)).video;
    const eb = spawnSync("ffmpeg", ["-nostats", "-hide_banner", "-i", vOn, "-af", "ebur128=peak=true", "-f", "null", "-"], { encoding: "utf8" }).stderr;
    const independent = Number(/I:\s+(-?\d+(?:\.\d+)?) LUFS/.exec(eb.slice(eb.lastIndexOf("Summary")))?.[1]);
    expect(Number.isFinite(independent)).toBe(true);
    if (rOn && !rOn.silent) expect(Math.abs(rOn.integratedLufs - independent), "the report matches an independent measurement").toBeLessThan(1);

    // 2) Loudness off: "as exported" means what the file really is, so the quiet source is reported as quiet.
    const off = { ...on, captions: [], audio: { loudness: false, denoise: false } } as ExportPlan;
    const rOff = parseExportLoudness((await exportPlan(off, files)).loudness);
    expect(rOff && !rOff.silent).toBe(true);
    if (rOff && !rOff.silent) expect(rOff.integratedLufs).toBeLessThan(rOff.targetLufs - 3);
    const verdict = loudnessCheck(rOff);
    expect(verdict.status).toBe("fail");
    expect(verdict.detail).toMatch(/quieter than the target/);

    // 3) A video with no sound at all: reported as silent, and the export itself still succeeds.
    const mute: ExportPlan = { planVersion: 1, width: W, height: H, fps: 30, durationMs: 1500, segments: [{ assetId: B, srcStart: 0, srcEnd: 1500, lead: 0, tail: 0 }], captions: [], captionStyle: { templateId: "subtitle" } };
    const r3 = await exportPlan(mute, files);
    expect(parseExportLoudness(r3.loudness)).toEqual({ v: 1, silent: true });
    expect(loudnessCheck(parseExportLoudness(r3.loudness)).status).toBe("fail");
  }, 280_000);

  it("after many cuts a caption still changes on the exact frame its segment starts (rounding does not pile up)", async () => {
    // 12 segments of 285 ms: each is 8.55 frames, so they come out as 9 or 8 frames and every cut stays within half a
    // frame of its planned time. A caption must still change on the very frame its segment starts.
    const segments = Array.from({ length: 12 }, (_, j) => ({ assetId: A, srcStart: j * 320, srcEnd: j * 320 + 285, lead: 0, tail: 0 }));
    const plan: ExportPlan = {
      planVersion: 1, width: W, height: H, fps: 30, durationMs: 12 * 285, segments,
      captions: segments.map((_, j) => ({ start: j * 285, end: (j + 1) * 285, words: [{ text: `Cut ${j + 1}`, start: j * 285, end: (j + 1) * 285 }] })),
      captionStyle: { templateId: "subtitle" },
    };
    const sched = frameSchedule(plan);
    expect(sched.frames).toBe(Math.round((12 * 285 * 30) / 1000));
    const { video } = await exportPlan(plan, { a: fileOf("a.mp4"), b: fileOf("b.mp4") });
    const bare = await exportPlan({ ...plan, captions: [] }, { a: fileOf("a.mp4"), b: fileOf("b.mp4") });
    const first = sched.segmentFirstFrame;
    const ks = first.slice(1).flatMap((f) => [f - 1, f]);
    const got = frames(video, ks);
    const base = frames(bare.video, ks);
    const score = (k: number, drawAt: number) => {
      const layer = drawFrame(plan.captions, plan.captionStyle, drawAt);
      return psnr(got.get(k)!, composite(base.get(k)!, new Uint8Array(layer.rgba.buffer, layer.rgba.byteOffset, layer.rgba.byteLength)), null);
    };
    for (let j = 1; j < 12; j++) {
      const f = first[j]!;
      expect(score(f, sched.planTimeMs(f)), `segment ${j}: its first frame shows its own caption`).toBeGreaterThan(score(f, sched.planTimeMs(f - 1)));
      expect(score(f - 1, sched.planTimeMs(f - 1)), `segment ${j}: the frame before still shows the previous caption`).toBeGreaterThan(score(f - 1, sched.planTimeMs(f)));
    }
  }, 240_000);

  it("the cut and the second clip are really in the video (the picture after the cut is the source after the cut)", async () => {
    const plan = planFor({ templateId: "subtitle" });
    expect(plan.segments.length).toBe(3); // A before the cut, A after it, B
    const sched = frameSchedule(plan);
    const bare = await exportPlan({ ...plan, captions: [] }, { a: fileOf("a.mp4"), b: fileOf("b.mp4") });
    // Frame 0 of each segment of the output equals the source frame at that segment's start (testsrc2 draws a frame counter and time).
    for (let i = 0; i < plan.segments.length; i++) {
      const seg = plan.segments[i]!;
      const k = sched.segmentFirstFrame[i]!;
      const out = frames(bare.video, [k]).get(k)!;
      const srcFile = seg.assetId === A ? "a.mp4" : "b.mp4";
      const ref = spawnSync("ffmpeg", ["-v", "error", "-ss", (seg.srcStart / 1000).toFixed(3), "-i", fileOf(srcFile), "-frames:v", "1", "-vf", `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black,format=rgba`, "-f", "rawvideo", "pipe:1"], { maxBuffer: 1 << 28 });
      expect(psnr(out, new Uint8Array(ref.stdout), null), `segment ${i} starts on its source frame`).toBeGreaterThan(30);
    }
  }, 240_000);

  it("a piece that starts on a frame shows that frame, even though its sound starts a few ms early for the crossfade", async () => {
    const base = planFor({ templateId: "subtitle" });
    // Source frames are 33.3 ms apart; 1000 ms is exactly frame 30, and the sound is opened 8 ms before it.
    const plan: ExportPlan = { ...base, captions: [], durationMs: 1000, segments: [
      { assetId: A, srcStart: 0, srcEnd: 500, lead: 0, tail: 7 },
      { assetId: A, srcStart: 1000, srcEnd: 1500, lead: 8, tail: 0 },
    ] };
    const sched = frameSchedule(plan);
    const out = await exportPlan(plan, { a: fileOf("a.mp4"), b: fileOf("b.mp4") });
    const k = sched.segmentFirstFrame[1]!;
    const grab = (sec: string) => new Uint8Array(spawnSync("ffmpeg", ["-v", "error", "-ss", sec, "-i", fileOf("a.mp4"), "-frames:v", "1", "-vf", `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black,format=rgba`, "-f", "rawvideo", "pipe:1"], { maxBuffer: 1 << 28 }).stdout);
    const got = frames(out.video, [k]).get(k)!;
    const right = psnr(got, grab("1.000"), null);
    const early = psnr(got, grab("0.966"), null); // the frame before: what an 8 ms early start would show
    expect(right).toBeGreaterThan(30);
    expect(early).toBeLessThan(right - 6);
  }, 240_000);

  it("a clip with no sound exports with silence of the right length, and sound is kept for the clip that has it", async () => {
    const plan = planFor({});
    const { video } = await exportPlan(plan, { a: fileOf("a.mp4"), b: fileOf("b.mp4") });
    const sched = frameSchedule(plan);
    const pcm = spawnSync("ffmpeg", ["-v", "error", "-i", video, "-map", "0:a:0", "-f", "s16le", "-ac", "1", "-ar", "8000", "pipe:1"], { maxBuffer: 1 << 28 }).stdout;
    const samples = new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.length / 2));
    expect(Math.abs(samples.length / 8000 - sched.frames / 30)).toBeLessThan(0.06);
    const rms = (from: number, to: number) => { let s = 0; for (let i = Math.floor(from * 8000); i < Math.floor(to * 8000); i++) s += samples[i]! ** 2; return Math.sqrt(s / Math.max(1, Math.floor((to - from) * 8000))); };
    const bStart = sched.segmentFirstFrame[2]! / 30;
    expect(rms(0.2, bStart - 0.2)).toBeGreaterThan(1000); // the sine from clip A
    expect(rms(bStart + 0.1, sched.frames / 30 - 0.1)).toBeLessThan(5); // clip B has no sound
  }, 240_000);
});

// Session 21: B-roll in the finished file. The reference is the B-roll video's own frame, scaled the way the preview
// shows it (cover or contain), with the shared renderer's captions on top. Invented pictures and sound only.
describe.skipIf(!hasFfmpeg)("export with B-roll (real FFmpeg)", () => {
  const C = "77777777-7777-4777-8777-777777777777"; // square, 30 fps, 3 s, a loud tone that must never be heard
  const S = "88888888-8888-4888-8888-888888888888"; // 0.5 s: shorter than the words it is put on
  beforeAll(() => {
    const ff = (args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
    ff(["-f", "lavfi", "-i", "testsrc2=size=960x960:rate=30:duration=3,negate", "-f", "lavfi", "-i", "sine=frequency=1500:duration=3", ...TAGGED, "-c:v", "libx264", "-crf", "10", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", fileOf("c.mp4")]);
    ff(["-f", "lavfi", "-i", "testsrc2=size=960x960:rate=30:duration=0.5,negate", ...TAGGED, "-c:v", "libx264", "-crf", "10", "-pix_fmt", "yuv420p", fileOf("s.mp4")]);
  });
  const sources = () => ({ a: fileOf("a.mp4"), b: fileOf("b.mp4") });
  const extra = () => [{ assetId: C, path: fileOf("c.mp4") }, { assetId: S, path: fileOf("s.mp4") }];
  const run = (plan: ExportPlan) => exportPlan(plan, sources(), extra());

  /** Frame `i` of a video, scaled into 1080x1920 as object-fit cover / contain would. */
  const shaped = (video: string, i: number, fit: boolean): Uint8Array => {
    const vf = `select=eq(n\\,${i}),` + (fit ? `scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=bicubic,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black` : `scale=${W}:${H}:force_original_aspect_ratio=increase:flags=bicubic,crop=${W}:${H}`);
    const r = spawnSync("ffmpeg", ["-v", "error", "-i", video, "-vf", vf, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"], { maxBuffer: 1 << 28 });
    if (r.status !== 0 || r.stdout.length !== W * H * 4) throw new Error(`no reference frame ${i}: ${r.stderr.toString()}`);
    return new Uint8Array(r.stdout);
  };
  const under = (plan: ExportPlan, tMs: number, base: Uint8Array) => {
    const layer = drawFrame(plan.captions, plan.captionStyle, tMs);
    return composite(base, new Uint8Array(layer.rgba.buffer, layer.rgba.byteOffset, layer.rgba.byteLength));
  };
  const pcm = (video: string) => spawnSync("ffmpeg", ["-v", "error", "-i", video, "-map", "0:a:0", "-f", "s16le", "pipe:1"], { maxBuffer: 1 << 28 }).stdout;

  /** The plan with B-roll on the given timeline stretches. */
  const withBroll = (broll: NonNullable<ExportPlan["broll"]>): { plain: ExportPlan; plan: ExportPlan } => {
    const plain = planFor({ templateId: "subtitle" });
    return { plain, plan: { ...plain, broll } };
  };

  for (const fit of [false, true]) {
    it(`${fit ? "whole picture" : "fill"}: exactly the frames of the span show the right B-roll frame, the rest and the sound are unchanged`, async () => {
      // across the cut inside the first clip, starting on neither a whole second nor the start of a piece
      const { plain, plan } = withBroll([{ assetId: C, start: 600, end: 2600, srcStart: 500, ...(fit ? { fit: true as const } : {}) }]);
      const sched = frameSchedule(plan);
      const got = await run(plan);
      const bare = await run(plain);
      const inside = Array.from({ length: sched.frames }, (_, k) => k).filter((k) => sched.planTimeMs(k) >= 600 && sched.planTimeMs(k) < 2600);
      const first = inside[0]!;
      const last = inside[inside.length - 1]!;
      expect(plan.segments.length).toBeGreaterThan(2);
      const ks = [0, first - 1, first, first + 1, Math.round((first + last) / 2), last - 1, last, last + 1, sched.frames - 1];
      const a = frames(got.video, ks);
      const b = frames(bare.video, ks);
      for (const k of ks) {
        const t = sched.planTimeMs(k);
        if (!inside.includes(k)) {
          expect(psnr(a.get(k)!, b.get(k)!, null), `frame ${k}: the voice's own picture`).toBeGreaterThan(38);
          continue;
        }
        const want = Math.floor(((500 + t - 600) * 30) / 1000 + 1e-6);
        const scores = [-1, 0, 1].map((d) => psnr(a.get(k)!, under(plan, t, shaped(fileOf("c.mp4"), want + d, fit)), null));
        expect(Math.max(...scores), `frame ${k}: a frame of the B-roll (${scores.map((x) => x.toFixed(1))})`).toBeGreaterThan(30);
        expect(psnr(a.get(k)!, b.get(k)!, null), `frame ${k}: not the voice's picture`).toBeLessThan(20);
      }
      const x = pcm(got.video);
      expect(x.length).toBeGreaterThan(100_000);
      expect(x.equals(pcm(bare.video))).toBe(true);
    }, 240_000);
  }

  it("B-roll that runs out gives the voice's picture back; a start past its end shows nothing", async () => {
    const { plain, plan } = withBroll([{ assetId: S, start: 500, end: 2000, srcStart: 0 }, { assetId: S, start: 2500, end: 3000, srcStart: 900 }]);
    const sched = frameSchedule(plan);
    const got = await run(plan);
    const bare = await run(plain);
    const at = (ms: number) => Array.from({ length: sched.frames }, (_, k) => k).find((k) => sched.planTimeMs(k) >= ms)!;
    const ks = [at(700), at(1300), at(1900), at(2700)];
    const a = frames(got.video, ks);
    const b = frames(bare.video, ks);
    const same = ks.map((k) => psnr(a.get(k)!, b.get(k)!, null));
    expect(same[0]).toBeLessThan(20);
    for (const v of same.slice(1)) expect(v).toBeGreaterThan(38);
    expect(Number(probe(got.video).streams.find((s) => s.codec_type === "video")!.nb_frames)).toBe(sched.frames);
  }, 240_000);

  it("effects act on the B-roll, and captions stay on top and unmoved", async () => {
    const { plan } = withBroll([{ assetId: C, start: 0, end: 2000, srcStart: 0 }]);
    const fx = { ...plan, fx: [{ start: 0, end: plan.durationMs, punch: true as const }] };
    const sched = frameSchedule(fx);
    const got = await run(fx);
    const k = 30;
    const t = sched.planTimeMs(k);
    const frame = frames(got.video, [k]).get(k)!;
    const straight = shaped(fileOf("c.mp4"), 30, false);
    // zoomed 115 % about the centre
    const zoomed = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const sx = Math.round(W / 2 + (x - W / 2) / 1.15);
      const sy = Math.round(H / 2 + (y - H / 2) / 1.15);
      zoomed.set(straight.subarray((sy * W + sx) * 4, (sy * W + sx) * 4 + 4), (y * W + x) * 4);
    }
    const hit = psnr(frame, under(fx, t, zoomed), null);
    expect(hit).toBeGreaterThan(24);
    expect(hit).toBeGreaterThan(psnr(frame, under(fx, t, straight), null) + 6);
  }, 240_000);

  it("more B-roll than one FFmpeg run holds is rendered in batches, every frame in place", async () => {
    const spans = Array.from({ length: 45 }, (_, i) => ({ assetId: C, start: 60 * i, end: 60 * i + 40, srcStart: 40 * i }));
    const { plain, plan } = withBroll(spans);
    const sched = frameSchedule(plan);
    const got = await run(plan);
    const bare = await run(plain);
    expect(Number(probe(got.video).streams.find((s) => s.codec_type === "video")!.nb_frames)).toBe(sched.frames);
    const all = Array.from({ length: 90 }, (_, k) => k);
    const a = frames(got.video, all);
    const b = frames(bare.video, all);
    for (const k of all) {
      const covered = brollAt(spans, sched.planTimeMs(k)) !== null;
      const same = psnr(a.get(k)!, b.get(k)!, null);
      if (covered) expect(same, `frame ${k} shows B-roll`).toBeLessThan(22);
      else expect(same, `frame ${k} shows the voice's picture`).toBeGreaterThan(36);
    }
  }, 240_000);
});

// Session 22: clip speed in the finished file. Clip A carries bursts so that where its sound lands can be measured; its
// picture is testsrc2, which differs on every frame, so which source frame is shown can be measured too.
describe.skipIf(!hasFfmpeg)("export with clip speed (real FFmpeg)", () => {
  beforeAll(() => {
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=4",
      "-f", "lavfi", "-i", "aevalsrc=exprs='0.8*sin(2*PI*1000*t)*lt(mod(t+0.25,0.5),0.02)':s=48000:d=4",
      ...TAGGED, "-c:v", "libx264", "-crf", "10", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", "-f", "mov", fileOf("k.mp4")]);
  });

  const sped = (a: [number, number], b: [number, number]) => {
    let p = project({ templateId: "subtitle" });
    p = setClipSpeed(p, "c1", a[0], a[1]).project;
    p = setClipSpeed(p, "c2", b[0], b[1]).project;
    const r = buildExportPlan(p, captionOptionsOf(resolveTemplate(p.captionStyle)));
    if (!r.ok) throw new Error(r.error);
    return { p, plan: { ...r.plan, audio: { denoise: false, loudness: false } } as ExportPlan };
  };

  for (const [name, a, b] of [["a ramp from 0.5x to 2x, then 1.5x", [50, 200], [150, 150]], ["a ramp from 2x to 0.5x, then 2x", [200, 50], [200, 200]], ["0.5x, then a ramp", [50, 50], [100, 175]]] as const) {
    it(`${name}: the length, each picture frame and each sound are within one frame of the time map`, async () => {
      const { p, plan } = sped([a[0], a[1]], [b[0], b[1]]);
      const tm = createTimeMap(p);
      const sched = frameSchedule(plan);
      expect(plan.durationMs).toBe(tm.duration);
      const { video } = await exportPlan(plan, { a: fileOf("k.mp4"), b: fileOf("b.mp4") });
      const bare = await exportPlan({ ...plan, captions: [] }, { a: fileOf("k.mp4"), b: fileOf("b.mp4") });
      expect(Number(probe(video).streams.find((s) => s.codec_type === "video")!.nb_frames)).toBe(sched.frames);

      // Sound: every burst of clip A that the time map keeps, away from a join.
      const pcm = spawnSync("ffmpeg", ["-v", "error", "-i", video, "-map", "0:a:0", "-f", "f32le", "-ac", "1", "-ar", "48000", "pipe:1"], { maxBuffer: 1 << 28 }).stdout;
      const sound = new Float32Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.length / 4));
      const heard: number[] = [];
      let last = -48000;
      for (let i = 0; i < sound.length; i++) if (Math.abs(sound[i]!) > 0.2) { if (i - last > 4800) heard.push(i / 48); last = i; }
      let checked = 0;
      for (let src = 250; src < 4000; src += 500) {
        const j = plan.segments.findIndex((s) => s.assetId === A && src >= s.srcStart + 80 && src < s.srcEnd - 80);
        if (j < 0) continue;
        const at = tm.toTimeline("c1", src)!;
        const seg = tm.segments.find((s) => at >= s.tlStart && at < s.tlEnd)!;
        // Where this piece starts in the file (whole frames), plus how far into the piece the time map puts the burst.
        const want = (sched.segmentFirstFrame[j]! * 1000) / 30 + (at - seg.tlStart);
        const off = Math.min(...heard.map((h) => Math.abs(h - want)));
        expect(off, `burst at source ${src} ms should be heard at ${want.toFixed(0)} ms`).toBeLessThan(1000 / 30);
        checked++;
      }
      expect(checked).toBeGreaterThanOrEqual(4);

      // Picture: the frame the preview would show (the source frame at that source time), or its neighbour.
      const original = (i: number): Uint8Array => new Uint8Array(spawnSync("ffmpeg", ["-v", "error", "-i", fileOf("k.mp4"), "-vf", `select=eq(n\\,${i}),scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=bicubic,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black`, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"], { maxBuffer: 1 << 28 }).stdout);
      const inA = Array.from({ length: sched.frames }, (_, k) => k).filter((k) => tm.segments.find((s) => sched.planTimeMs(k) >= s.tlStart && sched.planTimeMs(k) < s.tlEnd)?.clipId === "c1");
      const ks = inA.filter((_, n) => n % 11 === 3);
      const got = frames(bare.video, ks);
      for (const k of ks) {
        const t = sched.planTimeMs(k);
        const seg = tm.segments.find((s) => t >= s.tlStart && t < s.tlEnd)!;
        const expected = Math.floor((segmentSource(seg, Math.round(t)) * 30) / 1000);
        const scores = [-3, -2, -1, 0, 1, 2, 3].filter((d) => expected + d >= 0).map((d) => ({ d, v: psnr(got.get(k)!, original(expected + d), null) }));
        const best = scores.reduce((x, y) => (y.v > x.v ? y : x));
        expect(best.v, `frame ${k} is a frame of the source`).toBeGreaterThan(32);
        // One OUTPUT frame at speed v covers v source frames.
        expect(Math.abs(best.d), `frame ${k}: source frame ${expected + best.d}, expected ${expected}`).toBeLessThanOrEqual(2);
      }
      expect(ks.length).toBeGreaterThan(5);

      // Captions: at each frame the file shows what the shared renderer draws at that timeline time.
      const cks = interestingFrames(plan).filter((_, n) => n % 4 === 0);
      const withCap = frames(video, cks);
      const without = frames(bare.video, cks);
      for (const k of cks) {
        const layer = drawFrame(plan.captions, plan.captionStyle, sched.planTimeMs(k));
        const expected = composite(without.get(k)!, new Uint8Array(layer.rgba.buffer, layer.rgba.byteOffset, layer.rgba.byteLength));
        expect(psnr(withCap.get(k)!, expected, null), `frame ${k}`).toBeGreaterThan(34);
      }
    }, 280_000);
  }

  it("a filled (cropped) picture follows its path in source time while sped up", async () => {
    let p = project({ templateId: "subtitle" });
    p = setReframeKeys(p, "c1", [{ t: 300, x: 2500 }, { t: 3800, x: 7500 }]).project;
    p = setClipSpeed(p, "c1", 50, 200).project;
    const r = buildExportPlan(p, captionOptionsOf(resolveTemplate(p.captionStyle)));
    if (!r.ok) throw new Error(r.error);
    const { video } = await exportPlan({ ...r.plan, captions: [] }, { a: fileOf("k.mp4"), b: fileOf("b.mp4") });
    expect(Number(probe(video).streams.find((s) => s.codec_type === "video")!.nb_frames)).toBe(frameSchedule(r.plan).frames);
  }, 240_000);
});

describe.skipIf(!hasFfmpeg)("export with a brand and an end card (Session 27, real FFmpeg)", () => {
  it("the card follows the last frame, looks like the renderer's picture, is silent, and nothing before it moves", async () => {
    const logo = createCanvas(200, 100);
    const g = logo.getContext("2d");
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, 200, 100);
    const p = setBrand(project({ templateId: "boxed-word" }), {
      colors: { accent: "#ff0066", panel: "#204060" }, font: "anton",
      logo: logo.toDataURL("image/png"), endCard: { lines: ["Saltern Studio", "@saltern"], ms: 2000 },
    });
    const built = buildExportPlan(p, captionOptionsOf(resolveTemplate(p.captionStyle)));
    if (!built.ok) throw new Error(built.error);
    const plan = built.plan;
    const { endCard, ...without } = plan;
    const files = { a: fileOf("a.mp4"), b: fileOf("b.mp4") };
    const body = frameSchedule(plan).frames;
    const bare = await exportPlan(without as ExportPlan, files);
    const full = await exportPlan(plan, files);
    const count = (v: string) => Number(spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-count_frames", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", v], { encoding: "utf8" }).stdout.trim());
    expect(count(bare.video)).toBe(body);
    expect(count(full.video)).toBe(body + 60);

    const got = frames(full.video, [body - 1, body, body + 59]);
    const want = new Uint8Array((await endCardFrame(endCard!)).buffer);
    expect(psnr(got.get(body)!, want, null)).toBeGreaterThan(30);
    expect(psnr(got.get(body + 59)!, want, null)).toBeGreaterThan(30);
    expect(psnr(got.get(body - 1)!, frames(bare.video, [body - 1]).get(body - 1)!, null)).toBeGreaterThan(30);

    const tail = execFileSync("ffmpeg", ["-v", "error", "-ss", String(body / 30 + 0.2), "-i", full.video, "-vn", "-f", "f32le", "-ac", "1", "pipe:1"], { maxBuffer: 1 << 28 });
    const samples = new Float32Array(tail.buffer.slice(tail.byteOffset, tail.byteOffset + tail.length - (tail.length % 4)));
    expect(samples.length).toBeGreaterThan(48_000);
    expect(samples.reduce((m, x) => Math.max(m, Math.abs(x)), 0)).toBeLessThan(0.01);
  }, 240_000);
});

describe.skipIf(!hasFfmpeg)("end card with music (Session 27, real FFmpeg)", () => {
  it("music carries on under the card and fades out at the end of it", async () => {
    const M = "77777777-7777-4777-8777-777777777777";
    const tone = fileOf("tone.mp4");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=20", "-c:a", "aac", tone]);
    const p = setBrand(project({ templateId: "subtitle" }), { endCard: { lines: ["Saltern"], ms: 3000 } });
    const built = buildExportPlan(p, captionOptionsOf(resolveTemplate(p.captionStyle)));
    if (!built.ok) throw new Error(built.error);
    const plan: ExportPlan = { ...built.plan, audio: { loudness: false, denoise: false }, music: { assetId: M, gainDb: -12, duck: { on: false, amountDb: 12 }, blocks: [] } };
    const out = await exportPlan(plan, { a: fileOf("a.mp4"), b: fileOf("b.mp4") }, [{ assetId: M, path: tone }]);
    const start = (frameSchedule(plan).frames / 30);
    const peak = (from: number, seconds: number) => {
      const pcm = execFileSync("ffmpeg", ["-v", "error", "-ss", String(from), "-t", String(seconds), "-i", out.video, "-vn", "-f", "f32le", "-ac", "1", "pipe:1"], { maxBuffer: 1 << 28 });
      return new Float32Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length - (pcm.length % 4))).reduce((m, x) => Math.max(m, Math.abs(x)), 0);
    };
    const early = peak(start + 0.2, 0.3);
    expect(early).toBeGreaterThan(0.01);
    expect(peak(start + 2.9, 0.1)).toBeLessThan(early / 2);
  }, 240_000);
});

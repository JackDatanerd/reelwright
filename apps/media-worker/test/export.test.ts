import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  RATIOS, RATIO_SIZE, buildExportPlan, buildTokens, createClip, emptyProject, frameSchedule, loudnessCheck, parseExportLoudness, removeTokens, setReframeKeys, type ExportPlan, type Project,
} from "@reelwright/core";
import { assetPrefix, exportPrefix, handleExportGate, keys, ffprobeArgs, type BucketLike, type ExportRequest } from "@reelwright/media";
import { captionOptionsOf, resolveTemplate, styleForRatio, TEMPLATES } from "@reelwright/templates";
import { drawFrame } from "@reelwright/renderer/node";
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

async function exportPlan(plan: ExportPlan, which: { a: string; b: string }): Promise<{ video: string; ms: number; loudness: unknown }> {
  const { bucket, store } = fakeBucket();
  const prefix = exportPrefix(U, P, E);
  const planKey = keys.exportPlan(prefix);
  const inputs = [{ assetId: A, key: assetKey("a") }, { assetId: B, key: assetKey("b") }];
  store.set(planKey, new TextEncoder().encode(JSON.stringify(plan)));
  store.set(inputs[0]!.key, readFileSync(which.a));
  store.set(inputs[1]!.key, readFileSync(which.b));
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
  const sel = sorted.map((n) => `eq(n\\,${n})`).join("+");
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

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "rw-golden-"));
  if (!hasFfmpeg) return;
  const ff = (args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
  // Detailed, moving, deterministic pictures (testsrc2), high quality so the originals themselves are clean.
  ff(["-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=4", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=4", "-c:v", "libx264", "-crf", "10", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", fileOf("a.mp4")]);
  ff(["-f", "lavfi", "-i", "testsrc2=size=720x1280:rate=24:duration=2", "-an", "-c:v", "libx264", "-crf", "10", "-pix_fmt", "yuv420p", fileOf("b.mp4")]);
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
        // 4:5 has its own box (centred 30 % down); the others use the template's place (64 %).
        expect(Math.abs((box.y0 + box.y1) / 2 / height - (ratio === "4:5" ? 0.3 : 0.64)), `frame ${k}: caption height`).toBeLessThan(0.04);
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
    // 12 segments of 285 ms: each is 8.55 frames, rendered as 9, so each cut moves everything after it by 15 ms.
    // Drawn at plain frame/30 s the last caption would come about 5 frames early.
    const segments = Array.from({ length: 12 }, (_, j) => ({ assetId: A, srcStart: j * 320, srcEnd: j * 320 + 285, lead: 0, tail: 0 }));
    const plan: ExportPlan = {
      planVersion: 1, width: W, height: H, fps: 30, durationMs: 12 * 285, segments,
      captions: segments.map((_, j) => ({ start: j * 285, end: (j + 1) * 285, words: [{ text: `Cut ${j + 1}`, start: j * 285, end: (j + 1) * 285 }] })),
      captionStyle: { templateId: "subtitle" },
    };
    const sched = frameSchedule(plan);
    expect(sched.frames).toBe(12 * 9);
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

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RATIO_SIZE, buildExportPlan, buildTokens, clipSourceRange, createClip, cropOrigin, emptyProject, pathAt, pathYAt, setReframeKeys, splitClip, type ExportPlan, type Project, type ReframeKey } from "@reelwright/core";
import { assetPrefix, balancedSum, cropCentreExpr, exportPrefix, handleExportGate, keys, type BucketLike, type ExportRequest } from "@reelwright/media";
import { captionOptionsOf, resolveTemplate } from "@reelwright/templates";
import { exportVideo } from "../src/export";
import { GateStorage } from "../src/storage";

// Session 14: the picture the exporter makes follows the SAME crop function the preview uses (core's pathAt + cropOrigin).
// An invented 1920x1080 clip has white bars at known places. It goes through the REAL export (gate, plan, FFmpeg); then each
// bar's place in the finished 1080x1920 video is measured and compared with where core says the crop puts it.

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const FONTS = join(__dirname, "../../../packages/templates/fonts");
const U = "11111111-1111-4111-8111-111111111111";
const P = "22222222-2222-4222-8222-222222222222";
const A = "33333333-3333-4333-8333-333333333333";
const E = "66666666-6666-4666-8666-666666666666";
const W = 1080, H = 1920, SRC_W = 1920, SRC_H = 1080, FPS = 30;
const EDGE = 50;
const BAR_X = Array.from({ length: 12 }, (_, i) => 100 + 160 * i); // bars 40 wide
let dir: string;
let source: string;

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

async function exportPlan(plan: ExportPlan): Promise<string> {
  const { bucket, store } = fakeBucket();
  const prefix = exportPrefix(U, P, E);
  const planKey = keys.exportPlan(prefix);
  const inputs = [{ assetId: A, key: `${assetPrefix(U, P, A)}original.mp4` }];
  store.set(planKey, new TextEncoder().encode(JSON.stringify(plan)));
  store.set(inputs[0]!.key, readFileSync(source));
  const fetchImpl: typeof fetch = async (input, init) => handleExportGate(new Request(input as string, init as RequestInit), bucket, prefix, planKey, inputs.map((i) => i.key));
  const req: ExportRequest = { exportId: E, prefix, planKey, inputs };
  const out = await exportVideo(req, new GateStorage("http://storage.internal", fetchImpl), { fontDir: FONTS, log: () => {} });
  if (!out.ok) throw new Error(`export failed: ${out.error}`);
  const video = join(dir, `out-${Math.random().toString(36).slice(2)}.mp4`);
  writeFileSync(video, store.get(out.outputs.videoKey)!);
  return video;
}

/** A one-clip project over 4 s of the synthetic picture. Words are hidden from the captions so nothing is drawn over the bars. */
function baseProject(): Project {
  const words = [["one", 300, 900], ["two", 900, 1500], ["three", 1500, 2100], ["four", 2100, 2700], ["five", 2700, 3400]] as const;
  const tokens = buildTokens({ assetId: A, words: words.map(([text, startMs, endMs]) => ({ text, startMs, endMs })), durationMs: 4000 });
  const hidden = tokens.map((t) => (t.kind === "word" ? { ...t, captionHidden: true } : t));
  return createClip({ ...emptyProject(), tokens: hidden }, { id: "c1", firstTokenId: hidden[0]!.id, lastTokenId: hidden[hidden.length - 1]!.id });
}
function planOf(p: Project): ExportPlan {
  const r = buildExportPlan(p, captionOptionsOf(resolveTemplate({})));
  if (!r.ok) throw new Error(r.error);
  return r.plan;
}

/** Gray frames (1080x1920) of the given output frame numbers. */
function grayFrames(video: string, ns: number[], h: number = H): Map<number, Uint8Array> {
  const sorted = [...new Set(ns)].sort((a, b) => a - b);
  const sel = balancedSum(sorted.map((n) => `eq(n\\,${n})`));
  const r = spawnSync("ffmpeg", ["-v", "error", "-i", video, "-vf", `select='${sel}'`, "-vsync", "0", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"], { maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(`decode failed: ${r.stderr.toString()}`);
  const buf = new Uint8Array(r.stdout);
  const size = W * h;
  if (buf.length !== size * sorted.length) throw new Error(`expected ${sorted.length} frames, got ${buf.length / size}`);
  return new Map(sorted.map((n, i) => [n, buf.subarray(i * size, (i + 1) * size)]));
}

/** Centres of the bright runs on one row of a frame, with sub-pixel accuracy, for bars that are fully inside the frame. */
function barCentres(frame: Uint8Array, row = 200): number[] {
  const line = frame.subarray(row * W, (row + 1) * W);
  const out: number[] = [];
  let i = 0;
  while (i < W) {
    if (line[i]! > 100) {
      let j = i; let sum = 0; let wsum = 0;
      while (j < W && line[j]! > 40 || (j < W && j === i)) { const w = Math.max(0, line[j]! - 16); sum += w * (j + 0.5); wsum += w; j++; }
      const c = sum / wsum;
      if (c > EDGE && c < W - EDGE) out.push(c); // the same margin as `predicted`: a bar near the edge is not counted on either side
      i = j + 1;
    } else i++;
  }
  return out;
}

/** Where the bars should be in output frame n, from core's own crop function. */
function predicted(keysSrc: readonly ReframeKey[], srcStartMs: number, n: number): number[] {
  const c = pathAt(keysSrc, srcStartMs + (n * 1000) / FPS);
  const o = cropOrigin(SRC_W, SRC_H, c, W, H);
  const s = o.sw / SRC_W;
  return BAR_X.map((x) => (x + 20) * s - o.left).filter((v) => v > EDGE && v < W - EDGE);
}
/** Largest distance between a measured bar and the predicted one nearest to it. Fails loudly if the counts differ. */
function worstError(measured: number[], expected: number[]): number {
  expect(measured.length).toBe(expected.length);
  return Math.max(...expected.map((e, i) => Math.abs(measured[i]! - e)));
}

beforeAll(() => {
  if (!hasFfmpeg) return;
  dir = mkdtempSync(join(tmpdir(), "reframe-"));
  source = join(dir, "bars.mp4");
  const boxes = BAR_X.map((x) => `drawbox=x=${x}:y=0:w=40:h=${SRC_H}:color=white:t=fill`).join(",");
  const r = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `color=c=black:s=${SRC_W}x${SRC_H}:r=${FPS}:d=4,${boxes}`, "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "30", source]);
  if (r.status !== 0) throw new Error(`source failed: ${r.stderr.toString()}`);
});
afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

describe.skipIf(!hasFfmpeg)("reframe through the real export", () => {
  it("cropCentreExpr is the same function as core's pathAt (checked by evaluating it)", () => {
    const k: ReframeKey[] = [{ t: 100, x: 1000 }, { t: 600, x: 1000 }, { t: 1100, x: 9000 }, { t: 1100, x: 3000 }, { t: 2000, x: 7000 }];
    const expr = cropCentreExpr(k, 100);
    const js = (t: number) => Function("t", `const lt=(a,b)=>a<b?1:0, if_=(c,a,b)=>c?a:b; return ${expr.replace(/\bif\(/g, "if_(")}`)(t) as number;
    for (let ms = 0; ms <= 2200; ms += 25) expect(js(ms / 1000)).toBeCloseTo(pathAt(k, 100 + ms), 3);
  });

  it("a pan with holds lands every bar where core's crop says, on frames from start to end", async () => {
    const p0 = baseProject();
    const r0 = clipSourceRange(p0, p0.sequence[0]!)!;
    const path: ReframeKey[] = [{ t: r0.start, x: 2000 }, { t: r0.start + 700, x: 2000 }, { t: r0.start + 2200, x: 8000 }, { t: r0.end, x: 8000 }];
    const p = setReframeKeys(p0, "c1", path).project;
    const plan = planOf(p);
    const seg = plan.segments[0]!;
    const video = await exportPlan(plan);
    const total = Math.floor(((seg.srcEnd - seg.srcStart) / 1000) * FPS);
    const picks = [0, 10, 20, 25, 40, 55, 70, 80, 90, total - 3];
    const got = grayFrames(video, picks);
    const worst: number[] = [];
    for (const n of picks) worst.push(worstError(barCentres(got.get(n)!), predicted(plan.segments[0]!.crop!, seg.srcStart, n)));
    expect(Math.max(...worst)).toBeLessThan(3); // output pixels
    // the scenario really pans: the crop window at the end is far from the one at the start (the check above is what proves the picture follows it)
    expect(cropOrigin(SRC_W, SRC_H, pathAt(seg.crop!, seg.srcEnd), W, H).left - cropOrigin(SRC_W, SRC_H, pathAt(seg.crop!, seg.srcStart), W, H).left).toBeGreaterThan(1500);
  }, 120_000);

  it("a jump (a split whose halves are cropped differently) steps between two frames and nowhere else", async () => {
    const p0 = baseProject();
    const split = splitClip(p0, "c1", p0.tokens.find((t) => t.kind === "word" && t.text === "three")!.id, "c2");
    expect(split.changed).toBe(true);
    let p = split.project;
    const r1 = clipSourceRange(p, p.sequence[0]!)!;
    const r2 = clipSourceRange(p, p.sequence[1]!)!;
    p = setReframeKeys(p, "c1", [{ t: r1.start, x: 2500 }]).project;
    p = setReframeKeys(p, "c2", [{ t: r2.start, x: 7000 }]).project;
    const plan = planOf(p);
    expect(plan.segments).toHaveLength(1); // one piece: the picture plays straight on
    const seg = plan.segments[0]!;
    const video = await exportPlan(plan);
    const nb = Math.round(((r2.start - seg.srcStart) / 1000) * FPS);
    const picks = [2, nb - 3, nb - 1, nb + 2, nb + 5, 100];
    const got = grayFrames(video, picks);
    for (const n of picks) expect(worstError(barCentres(got.get(n)!), predicted(seg.crop!, seg.srcStart, n))).toBeLessThan(3);
    // the jump is 4500/10000 of the covered picture (1536 px), not a whole number of bar spacings, so it shows as a shift of the bars
    const spacing = 160 * (W === 1080 ? 1920 / 1080 : 1);
    const shift = Math.abs(barCentres(got.get(nb - 1)!)[0]! - barCentres(got.get(nb + 2)!)[0]!);
    expect(Math.min(shift % spacing, spacing - (shift % spacing))).toBeGreaterThan(30);
    // and the picture holds still on each side of it
    expect(barCentres(got.get(nb - 3)!)[0]).toBeCloseTo(barCentres(got.get(nb - 1)!)[0]!, 0);
    expect(barCentres(got.get(nb + 2)!)[0]).toBeCloseTo(barCentres(got.get(nb + 5)!)[0]!, 0);
  }, 120_000);

  it("a slow pan moves one pixel at a time, not in two-pixel steps (no shimmer)", async () => {
    const p0 = baseProject();
    const r0 = clipSourceRange(p0, p0.sequence[0]!)!;
    // 30/10000 of the covered picture (3413 px) over the clip is about 10 px.
    const p = setReframeKeys(p0, "c1", [{ t: r0.start, x: 5000 }, { t: r0.end, x: 5030 }]).project;
    const plan = planOf(p);
    const seg = plan.segments[0]!;
    const video = await exportPlan(plan);
    const n = Math.floor(((seg.srcEnd - seg.srcStart) / 1000) * FPS) - 2;
    const all = Array.from({ length: n }, (_, i) => i);
    const got = grayFrames(video, all);
    const first = all.map((i) => barCentres(got.get(i)!)[0]!);
    const steps = first.slice(1).map((v, i) => Math.abs(v - first[i]!));
    expect(Math.max(...steps)).toBeLessThan(1.6);
    expect(first[0]! - first[first.length - 1]!).toBeGreaterThan(5);
  }, 120_000);

  it("a path of 400 keys is accepted by FFmpeg and followed", async () => {
    const p0 = baseProject();
    const r0 = clipSourceRange(p0, p0.sequence[0]!)!;
    const span = r0.end - r0.start;
    const path: ReframeKey[] = Array.from({ length: 400 }, (_, i) => ({ t: r0.start + Math.floor((i * span) / 399), x: Math.round(5000 + 3000 * Math.sin(i / 25)) }));
    const p = setReframeKeys(p0, "c1", path).project;
    const plan = planOf(p);
    const seg = plan.segments[0]!;
    const video = await exportPlan(plan);
    const picks = [3, 25, 50, 77, 100];
    const got = grayFrames(video, picks);
    for (const n of picks) expect(worstError(barCentres(got.get(n)!), predicted(seg.crop!, seg.srcStart, n))).toBeLessThan(3);
  }, 120_000);

  it("a picture taller than 9:16 is cropped top and bottom, centred (nothing to pan sideways)", async () => {
    // 1080x2400 with a white bar across rows 1000..1040: the crop keeps rows 240..2160, so the bar lands at 760..800.
    const tall = join(dir, "tall.mp4");
    const r = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `color=c=black:s=1080x2400:r=${FPS}:d=4,drawbox=x=0:y=1000:w=1080:h=40:color=white:t=fill`, "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "30", tall]);
    expect(r.status).toBe(0);
    const p0 = baseProject();
    const r0 = clipSourceRange(p0, p0.sequence[0]!)!;
    const plan = planOf(setReframeKeys(p0, "c1", [{ t: r0.start, x: 5000 }]).project);
    const prev = source;
    source = tall;
    try {
      const video = await exportPlan(plan);
      const f = grayFrames(video, [5]).get(5)!;
      const col = Array.from({ length: H }, (_, y) => f[y * W + 540]!);
      const rows = col.map((v, y) => (v > 100 ? y : -1)).filter((y) => y >= 0);
      expect(rows[0]).toBeGreaterThanOrEqual(758);
      expect(rows[0]).toBeLessThanOrEqual(762);
      expect(rows[rows.length - 1]).toBeGreaterThanOrEqual(797);
      expect(rows[rows.length - 1]).toBeLessThanOrEqual(801);
    } finally { source = prev; }
  }, 120_000);

  // Session 17: the crop at 4:5 and 1:1 lands where core's crop says, sideways on a wide video and up/down on a tall one.
  for (const ratio of ["4:5", "1:1"] as const) {
    const { width, height } = RATIO_SIZE[ratio];

    it(`${ratio}: a pan on a wide video lands every bar where core's crop says`, async () => {
      const p0 = baseProject();
      const r0 = clipSourceRange(p0, p0.sequence[0]!)!;
      const p = setReframeKeys(p0, "c1", [{ t: r0.start, x: 2000 }, { t: r0.end, x: 8000 }], ratio).project;
      const r = buildExportPlan(p, captionOptionsOf(resolveTemplate({})), ratio);
      if (!r.ok) throw new Error(r.error);
      const seg = r.plan.segments[0]!;
      const video = await exportPlan(r.plan);
      const picks = [0, 25, 55, 90];
      const got = grayFrames(video, picks, height);
      for (const n of picks) {
        const o = cropOrigin(SRC_W, SRC_H, pathAt(seg.crop!, seg.srcStart + (n * 1000) / FPS), width, height);
        const expected = BAR_X.map((x) => (x + 20) * (o.sw / SRC_W) - o.left).filter((v) => v > EDGE && v < width - EDGE);
        expect(worstError(barCentres(got.get(n)!), expected)).toBeLessThan(3);
      }
    }, 120_000);

    it(`${ratio}: a tall video is cut at the height in the keys, moving with them`, async () => {
      // 1080x1920 with a white bar on rows 800..840.
      const tall = join(dir, `tall-${height}.mp4`);
      const made = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `color=c=black:s=1080x1920:r=${FPS}:d=4,drawbox=x=0:y=800:w=1080:h=40:color=white:t=fill`, "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "30", tall]);
      expect(made.status).toBe(0);
      const p0 = baseProject();
      const r0 = clipSourceRange(p0, p0.sequence[0]!)!;
      const p = setReframeKeys(p0, "c1", [{ t: r0.start, x: 5000, y: 3600 }, { t: r0.end, x: 5000, y: 4800 }], ratio).project;
      const r = buildExportPlan(p, captionOptionsOf(resolveTemplate({})), ratio);
      if (!r.ok) throw new Error(r.error);
      const seg = r.plan.segments[0]!;
      const prev = source;
      source = tall;
      try {
        const video = await exportPlan(r.plan);
        const picks = [0, 45, 90];
        const got = grayFrames(video, picks, height);
        const measured: number[] = [];
        for (const n of picks) {
          const rows = Array.from({ length: height }, (_, y) => (got.get(n)![y * W + 540]! > 100 ? y : -1)).filter((y) => y >= 0);
          const centre = (rows[0]! + rows[rows.length - 1]! + 1) / 2;
          const o = cropOrigin(1080, 1920, 5000, width, height, pathYAt(seg.crop!, seg.srcStart + (n * 1000) / FPS));
          expect(Math.abs(centre - (820 - o.top))).toBeLessThan(2.5);
          measured.push(centre);
        }
        expect(measured[0]! - measured[2]!).toBeGreaterThan(100); // it really moved
      } finally { source = prev; }
    }, 120_000);
  }
});

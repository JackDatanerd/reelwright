import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseFaceTrack, type FaceBox } from "@reelwright/core";
import { assetPrefix, handleFacesGate, keys, type BucketLike, type FacesRequest } from "@reelwright/media";
import { analyzeFaces } from "../src/faces";
import type { FaceDetector } from "../src/face-detector";
import { LocalStorage } from "../src/storage";

// Session 14. The pipeline is tested with a stand-in detector that "finds" a white square in the decoded frame, so the
// decoding, timing, scaling and the file that is written are all real. The real model is exercised by the opt-in test at the end.

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const U = "11111111-1111-4111-8111-111111111111";
const P = "22222222-2222-4222-8222-222222222222";
const A = "33333333-3333-4333-8333-333333333333";
const J = "44444444-4444-4444-8444-444444444444";
const prefix = assetPrefix(U, P, A);

let root: string;
let proxy: string;
beforeAll(() => {
  if (!hasFfmpeg) return;
  root = mkdtempSync(join(tmpdir(), "faces-"));
  proxy = join(root, "proxy.mp4");
  // A 160x160 white square moves left to right over 4 s on a 1280x720 black picture: left edge at 100 + 250 t.
  const r = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=black:s=1280x720:r=30:d=4", "-f", "lavfi", "-i", "color=white:s=160x160:r=30:d=4", "-filter_complex", "[0][1]overlay=x='100+t*250':y=200", "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", proxy]);
  if (r.status !== 0) throw new Error(r.stderr.toString());
});
afterAll(() => { if (root) rmSync(root, { recursive: true, force: true }); });

class SquareDetector implements FaceDetector {
  name = "test-square";
  calls = 0;
  constructor(private fail: "init" | "detect" | null = null) {}
  async init() { if (this.fail === "init") throw new Error("no model"); }
  async detect(rgb: Uint8Array, w: number, h: number): Promise<FaceBox[]> {
    this.calls++;
    if (this.fail === "detect" && this.calls > 3) throw new Error("boom");
    let x0 = w, x1 = -1, y0 = h, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 3; if (rgb[i]! > 200 && rgb[i + 1]! > 200 && rgb[i + 2]! > 200) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
    if (x1 < 0) return [];
    return [{ x: Math.round((x0 / w) * 1000), y: Math.round((y0 / h) * 1000), w: Math.round(((x1 - x0 + 1) / w) * 1000), h: Math.round(((y1 - y0 + 1) / h) * 1000), s: 0.9 }];
  }
}

async function storageWithProxy(): Promise<LocalStorage> {
  const { copyFile, mkdir } = await import("node:fs/promises");
  const s = new LocalStorage(join(root, "bucket"), prefix);
  await mkdir(join(root, "bucket", prefix), { recursive: true });
  await copyFile(proxy, join(root, "bucket", keys.proxy(prefix)));
  return s;
}
const req = (over: Partial<FacesRequest> = {}): FacesRequest => ({ jobId: J, prefix, proxyKey: keys.proxy(prefix), sampleMs: 200, durationMs: 4000, ...over });

describe.skipIf(!hasFfmpeg)("analyzeFaces", () => {
  it("writes a valid track whose boxes follow the square: right times, right places", async () => {
    const storage = await storageWithProxy();
    const det = new SquareDetector();
    const r = await analyzeFaces(req(), storage, { detector: det, log: () => {} });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.outputs.facesKey).toBe(keys.faces(prefix));
    const parsed = parseFaceTrack(JSON.parse(readFileSync(join(root, "bucket", r.outputs.facesKey), "utf8")));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const t = parsed.track;
    expect(t.detector).toBe("test-square");
    expect(t.width).toBe(640);
    expect(t.height).toBe(360);
    expect(t.sampleMs).toBe(200);
    expect(t.frames.length).toBeGreaterThanOrEqual(19);
    expect(t.frames.length).toBeLessThanOrEqual(21);
    t.frames.forEach((f, i) => {
      expect(f.t).toBe(i * 200);
      expect(f.faces).toHaveLength(1);
      expect(Math.abs(f.faces[0]!.x - ((100 + 250 * (f.t / 1000)) / 1280) * 1000)).toBeLessThan(15); // permille
      expect(Math.abs(f.faces[0]!.w - (160 / 1280) * 1000)).toBeLessThan(10);
    });
    expect(r.info.framesWithFace).toBe(t.frames.length);
  }, 60_000);

  it("a coarser rate gives fewer frames, still on whole multiples of the sample time", async () => {
    const r = await analyzeFaces(req({ sampleMs: 1000 }), await storageWithProxy(), { detector: new SquareDetector(), log: () => {} });
    expect(r.ok && r.info.frames).toBeGreaterThanOrEqual(4);
    expect(r.ok && r.info.frames).toBeLessThanOrEqual(5);
  }, 60_000);

  it("refuses requests that name another key, a bad rate or a bad id, before touching anything", async () => {
    const storage = await storageWithProxy();
    const det = new SquareDetector();
    for (const bad of [
      req({ proxyKey: keys.original(prefix, "mp4") }),
      req({ proxyKey: keys.proxy(assetPrefix(U, P, "55555555-5555-4555-8555-555555555555")) }),
      req({ sampleMs: 5 }), req({ sampleMs: 1.5 }), req({ jobId: "nope" }), req({ durationMs: -1 }),
    ]) expect(await analyzeFaces(bad, storage, { detector: det, log: () => {} })).toEqual({ ok: false, error: "bad_request" });
    expect(det.calls).toBe(0);
  });

  it("says so when the proxy is missing, the model cannot start, the model fails part way, or time runs out", async () => {
    const empty = new LocalStorage(join(root, "empty"), prefix);
    expect(await analyzeFaces(req(), empty, { detector: new SquareDetector(), log: () => {} })).toEqual({ ok: false, error: "proxy_missing" });
    const down = new LocalStorage(join(root, "down"), prefix);
    down.download = async () => { throw new Error("download_failed_503"); };
    expect(await analyzeFaces(req(), down, { detector: new SquareDetector(), log: () => {} })).toEqual({ ok: false, error: "storage_failed" });
    const storage = await storageWithProxy();
    expect(await analyzeFaces(req(), storage, { detector: new SquareDetector("init"), log: () => {} })).toEqual({ ok: false, error: "detector_failed" });
    expect(await analyzeFaces(req(), storage, { detector: new SquareDetector("detect"), log: () => {} })).toEqual({ ok: false, error: "detector_failed" });
    const slow = new SquareDetector();
    const inner = slow.detect.bind(slow);
    slow.detect = async (...a) => { await new Promise((r) => setTimeout(r, 300)); return inner(...a); };
    expect(await analyzeFaces(req(), storage, { detector: slow, log: () => {}, timeoutMs: 1200 })).toEqual({ ok: false, error: "timeout" });
  }, 60_000);

  it("writes nothing when it fails", async () => {
    const { existsSync } = await import("node:fs");
    const storage = await storageWithProxy();
    const { rmSync: rm } = await import("node:fs");
    rm(join(root, "bucket", keys.faces(prefix)), { force: true });
    await analyzeFaces(req(), storage, { detector: new SquareDetector("detect"), log: () => {} });
    expect(existsSync(join(root, "bucket", keys.faces(prefix)))).toBe(false);
  }, 60_000);
});

describe("the face job's storage gate", () => {
  const store = new Map<string, Uint8Array>();
  const bucket: BucketLike = {
    async get(k) { const v = store.get(k); return v ? { body: new Blob([v]).stream(), size: v.length } : null; },
    async put(k, v) { store.set(k, v as Uint8Array); },
    async createMultipartUpload() { throw new Error("no"); },
    resumeMultipartUpload() { throw new Error("no"); },
  };
  const call = (method: string, key: string) => handleFacesGate(new Request(`http://storage.internal/o/${key}`, { method, ...(method === "PUT" ? { body: new Uint8Array([1]) } : {}) }), bucket, prefix, keys.proxy(prefix));
  it("lets the container read the proxy and write the faces file, and nothing else", async () => {
    store.set(keys.proxy(prefix), new Uint8Array([9]));
    store.set(keys.original(prefix, "mp4"), new Uint8Array([8]));
    expect((await call("GET", keys.proxy(prefix))).status).toBe(200);
    expect((await call("GET", keys.original(prefix, "mp4"))).status).toBe(403);
    expect((await call("GET", keys.faces(prefix))).status).toBe(403);
    expect((await call("PUT", keys.faces(prefix))).status).toBe(200);
    expect((await call("PUT", keys.proxy(prefix))).status).toBe(403);
    expect((await call("PUT", keys.waveform(prefix))).status).toBe(403);
    expect((await call("PUT", `${assetPrefix(U, P, "55555555-5555-4555-8555-555555555555")}faces.json`)).status).toBe(403);
  });
  it("refuses a proxy key that is not this asset's proxy", async () => {
    const r = await handleFacesGate(new Request(`http://storage.internal/o/${keys.original(prefix, "mp4")}`), bucket, prefix, keys.original(prefix, "mp4"));
    expect(r.status).toBe(403);
  });
});

// Opt-in: the real model on a real photo. Not part of the normal run (no real faces are committed; see docs/PROGRESS.md).
//   RW_FACE_PHOTO=/path/portrait.png pnpm --filter @reelwright/media-worker exec vitest run test/faces.test.ts -t "real model"
describe.skipIf(!hasFfmpeg || !process.env.RW_FACE_PHOTO)("real model", () => {
  it("finds a photographed face as it is moved across a landscape picture", async () => {
    const { TinyFaceDetector } = await import("../src/face-detector");
    const photo = process.env.RW_FACE_PHOTO!;
    const video = join(root, "real.mp4");
    // The photo (scaled to the picture's full height, so the face is about 20% of it, like a talking head) slides right at 130 px/s on a 1280x720 grey picture.
    const r = spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=gray:s=1280x720:r=30:d=4", "-i", photo, "-filter_complex", "[1]scale=-2:720[p];[0][p]overlay=x='t*130':y=0", "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", video]);
    expect(r.status).toBe(0);
    const { copyFile, mkdir } = await import("node:fs/promises");
    await mkdir(join(root, "real", prefix), { recursive: true });
    await copyFile(video, join(root, "real", keys.proxy(prefix)));
    const out = await analyzeFaces(req(), new LocalStorage(join(root, "real"), prefix), { detector: new TinyFaceDetector(), log: () => {} });
    expect(out.ok).toBe(true);
    const t = parseFaceTrack(JSON.parse(readFileSync(join(root, "real", keys.faces(prefix)), "utf8")));
    if (!t.ok) throw new Error("track");
    const seen = t.track.frames.filter((f) => f.faces.length > 0);
    expect(seen.length / t.track.frames.length).toBeGreaterThan(0.9);
    // The face centre moves right by 800 px / 4 s: the measured centre follows it (the photo's own face is left of its middle, so compare change).
    const c = (f: (typeof seen)[number]) => f.faces[0]!.x + f.faces[0]!.w / 2;
    const first = c(seen[0]!); const last = c(seen[seen.length - 1]!);
    const expectedShift = ((130 * (seen[seen.length - 1]!.t - seen[0]!.t)) / 1000 / 1280) * 1000;
    expect(Math.abs(last - first - expectedShift)).toBeLessThan(40);
  }, 120_000);
});

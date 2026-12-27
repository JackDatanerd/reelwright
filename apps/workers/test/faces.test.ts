import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assetPrefix, keys, type FacesRunResult } from "@reelwright/media";
import type { FaceTrack } from "@reelwright/core";
import { createApi } from "../src/api";
import { handleJob } from "../src/consumer";
import { FACES_MAX_ATTEMPTS } from "../src/faces";
import type { JobRow } from "../src/env";
import { auth, makeWorld, P1, U1, U2 } from "./fakes";

type JobWithError = JobRow & { error?: string | null };

let w: ReturnType<typeof makeWorld>;
let assetId: string;
let prefix: string;
const track = (): FaceTrack => ({ v: 1, width: 640, height: 360, durationMs: 400, sampleMs: 200, detector: "t", frames: [{ t: 0, faces: [{ x: 400, y: 100, w: 100, h: 160, s: 0.9 }] }, { t: 200, faces: [] }] });

async function setup(over: Partial<{ status: "ready" | "processing"; kind: "audio" }> = {}) {
  w = makeWorld();
  const a = w.addAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4", ...(over.kind ? { kind: over.kind } : {}) });
  await w.deps.db.updateAsset(a.id, { status: over.status ?? "ready", has_audio: true, duration_ms: 20_000 });
  assetId = a.id; prefix = assetPrefix(U1, P1, a.id);
}
const app = () => createApi(() => w.deps, () => []);
const post = (uid = U1, id = assetId) => app().request(`/api/assets/${id}/faces`, { method: "POST", headers: auth(uid) });
const get = (uid = U1, id = assetId) => app().request(`/api/assets/${id}/faces`, { headers: auth(uid) });

beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());

describe("starting a face job", () => {
  beforeEach(() => setup());
  it("queues one job and a second click while it is live does not queue another", async () => {
    const r = await post();
    expect(r.status).toBe(202);
    expect(w.jobs.filter((j) => j.kind === "faces")).toHaveLength(1);
    expect(w.queue).toHaveLength(1);
    const again = await post();
    expect(again.status).toBe(202);
    expect((await again.json() as { status: string }).status).toBe("already_running");
    expect(w.queue).toHaveLength(1);
  });
  it("is refused for another person's clip, an unknown clip, a clip not processed yet, music, and without a login", async () => {
    expect((await post(U2)).status).toBe(404);
    expect((await post(U1, "99999999-9999-4999-8999-999999999999")).status).toBe(404);
    expect((await post(U1, "nope")).status).toBe(404);
    expect((await app().request(`/api/assets/${assetId}/faces`, { method: "POST" })).status).toBe(401);
    await setup({ status: "processing" });
    expect((await post()).status).toBe(409);
    await setup({ kind: "audio" });
    expect((await post()).status).toBe(409);
    expect(w.jobs).toHaveLength(0);
  });
});

describe("running a face job", () => {
  const start = async () => { await post(); return w.jobs.find((j) => j.kind === "faces")! as JobWithError; };
  beforeEach(() => setup());
  it("asks the container for exactly this clip's proxy, with the sampling rule, and finishes the job", async () => {
    const j = await start();
    w.setFaceRunner(async () => ({ ok: true, info: { frames: 2, framesWithFace: 1, width: 640, height: 360, detector: "t" }, outputs: { facesKey: keys.faces(prefix) } }));
    expect(await handleJob({ jobId: j.id }, w.deps)).toBe("ack");
    expect(w.faceRuns).toEqual([{ jobId: j.id, prefix, proxyKey: keys.proxy(prefix), sampleMs: 200, durationMs: 20_000 }]);
    expect(j.status).toBe("done");
  });
  it("tries again for trouble that may pass, up to three times, then fails with the reason", async () => {
    const j = await start();
    w.setFaceRunner(async () => ({ ok: false, error: "ffmpeg_failed" }) as FacesRunResult);
    for (let i = 1; i < FACES_MAX_ATTEMPTS; i++) { expect(await handleJob({ jobId: j.id }, w.deps)).toBe("retry"); expect(j.status).toBe("queued"); }
    expect(await handleJob({ jobId: j.id }, w.deps)).toBe("ack");
    expect(j.status).toBe("failed");
    expect(j.error).toBe("ffmpeg_failed");
    expect(w.faceRuns).toHaveLength(FACES_MAX_ATTEMPTS);
  });
  it("fails at once for trouble that will not pass", async () => {
    for (const error of ["detector_failed", "timeout", "proxy_missing", "not_video"] as const) {
      await setup();
      const j = await start();
      w.setFaceRunner(async () => ({ ok: false, error }));
      expect(await handleJob({ jobId: j.id }, w.deps)).toBe("ack");
      expect(j.status).toBe("failed");
      expect(j.error).toBe(error);
      expect(w.faceRuns).toHaveLength(1);
    }
  });
  it("a container that crashes counts as a failed try, never as success", async () => {
    const j = await start();
    w.setFaceRunner(async () => { throw new Error("container gone"); });
    expect(await handleJob({ jobId: j.id }, w.deps)).toBe("retry");
    expect(j.error).toBe("ffmpeg_failed");
  });
  it("fails without calling the container when the clip is not ready, and ignores a job that is already finished", async () => {
    const j = await start();
    await w.deps.db.updateAsset(assetId, { status: "processing" });
    expect(await handleJob({ jobId: j.id }, w.deps)).toBe("ack");
    expect(j.error).toBe("not_ready");
    expect(w.faceRuns).toHaveLength(0);
    expect(await handleJob({ jobId: j.id }, w.deps)).toBe("ack");
    expect(w.faceRuns).toHaveLength(0);
  });
});

describe("reading the faces back", () => {
  beforeEach(() => setup());
  const store = (v: unknown) => { const b = new TextEncoder().encode(typeof v === "string" ? v : JSON.stringify(v)); w.blobs.set(keys.faces(prefix), b); w.objects.set(keys.faces(prefix), b.length); };
  it("returns the track to its owner, only the owner, and 404 until a job has written one", async () => {
    expect((await get()).status).toBe(404);
    store(track());
    const r = await get();
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual(track());
    expect((await get(U2)).status).toBe(404);
  });
  it("never passes on a damaged file: it is checked and rebuilt first", async () => {
    store("not json");
    expect((await get()).status).toBe(502);
    store({ ...track(), v: 2 });
    expect((await get()).status).toBe(502);
    store({ ...track(), evil: "x" });
    const r = await get();
    expect(JSON.stringify(await r.json())).not.toContain("evil");
  });
});

describe("stopping a face job", () => {
  beforeEach(() => setup());
  const cancel = (uid = U1) => app().request(`/api/assets/${assetId}/faces/cancel`, { method: "POST", headers: auth(uid) });
  it("fails the live job, which then does not run", async () => {
    await post();
    const j = w.jobs.find((x) => x.kind === "faces")! as JobWithError;
    expect((await cancel()).status).toBe(200);
    expect(j.status).toBe("failed");
    expect(j.error).toBe("cancelled");
    expect(await handleJob({ jobId: j.id }, w.deps)).toBe("ack");
    expect(w.faceRuns).toHaveLength(0);
  });
  it("is refused when nothing is running and for another person's clip", async () => {
    expect((await cancel()).status).toBe(409);
    await post();
    expect((await cancel(U2)).status).toBe(404);
    expect(w.jobs.find((x) => x.kind === "faces")!.status).toBe("queued");
  });
});

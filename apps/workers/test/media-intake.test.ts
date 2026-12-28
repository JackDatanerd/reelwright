import { beforeEach, describe, expect, it } from "vitest";
import { LIMITS, assetPrefix, keys } from "@reelwright/media";
import { createApi } from "../src/api";
import { handleJob } from "../src/consumer";
import { handleExport } from "../src/export";
import { P1, U1, U2, auth, makeWorld } from "./fakes";

let w: ReturnType<typeof makeWorld>;
let app: ReturnType<typeof createApi>;
beforeEach(() => { w = makeWorld(); app = createApi(() => w.deps, () => ["https://app.test"]); });

const clip = (over: Record<string, unknown> = {}) => {
  const a = w.addAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" });
  Object.assign(a, { status: "uploaded" }, over);
  w.objects.set(keys.original(assetPrefix(U1, P1, a.id), "mp4"), 10);
  return a;
};
const okResult = { ok: true as const, info: { durationMs: 1000, width: 10, height: 10, fps: 30, hasAudio: false, rotation: 0, videoCodec: "h264", audioCodec: null }, outputs: { proxyKey: "p", audioKey: null, waveformKey: null } };
const jobFor = async (assetId: string) => (await w.deps.db.createJobIfNone(assetId, U1))!;

describe("a job longer than one queue delivery", () => {
  it("is handed to the next delivery without counting another attempt, then finishes", async () => {
    const a = clip(); const job = await jobFor(a.id);
    let calls = 0;
    w.setRunner(async () => (++calls < 3 ? { pending: true as const } : okResult));
    expect(await handleJob({ jobId: job.id }, w.deps)).toBe("ack");
    expect(w.queue.at(-1)).toEqual({ jobId: job.id, cont: true, attempt: 1, hop: 1 });
    expect(await handleJob({ jobId: job.id, cont: true }, w.deps)).toBe("ack");
    expect(await handleJob({ jobId: job.id, cont: true }, w.deps)).toBe("ack");
    expect(calls).toBe(3);
    expect(w.jobs[0]).toMatchObject({ status: "done", attempts: 1 });
    expect(w.assets[0]!.status).toBe("ready");
  });

  it("a second copy of the first message does not start the work again while it is running", async () => {
    const a = clip(); const job = await jobFor(a.id);
    w.setRunner(async () => ({ pending: true as const }));
    await handleJob({ jobId: job.id }, w.deps);
    await handleJob({ jobId: job.id }, w.deps);
    expect(w.runs).toHaveLength(1);
  });

  it("is a timeout once the attempt has had its whole time, and is not run again", async () => {
    const a = clip(); const job = await jobFor(a.id);
    let now = Date.parse("2026-12-26T10:00:00Z");
    w.deps.now = () => now;
    w.setRunner(async () => ({ pending: true as const }));
    await handleJob({ jobId: job.id }, w.deps);
    now += LIMITS.maxJobSec * 1000;
    expect(await handleJob({ jobId: job.id, cont: true }, w.deps)).toBe("ack");
    expect(w.jobs[0]).toMatchObject({ status: "failed", error: "timeout" });
    expect(w.assets[0]).toMatchObject({ status: "failed", error: "timeout" });
  });

  it("an export is handed over the same way", async () => {
    const row = (await w.deps.db.createExportIfNone({ projectId: P1, ownerId: U1, docVersion: 1, ratio: "9:16", document: {} }))!;
    // An unreadable snapshot fails before the container: enough to see that a continuation of a finished row is ignored.
    await handleExport({ exportId: row.id }, w.deps);
    expect(await handleExport({ exportId: row.id, cont: true }, w.deps)).toBe("ack");
    expect(w.exportRows[0]!.attempts).toBe(1);
  });
});

describe("try a failed clip again", () => {
  const retry = (id: string, uid = U1) => app.request(`/api/assets/${id}/retry`, { method: "POST", headers: auth(uid) });

  it("queues a new job for a failure that was not the file's fault", async () => {
    const a = clip({ status: "failed", error: "storage_failed" });
    const r = await retry(a.id);
    expect(r.status).toBe(202);
    expect(a).toMatchObject({ status: "uploaded", error: null });
    expect(w.queue).toHaveLength(1);
  });

  it("refuses a bad file, a clip that did not fail, a missing file and another person's clip", async () => {
    expect((await retry(clip({ status: "failed", error: "not_video" }).id)).status).toBe(409);
    expect((await retry(clip({ status: "ready" }).id)).status).toBe(409);
    const gone = clip({ status: "failed", error: "timeout" }); w.objects.clear();
    expect(await (await retry(gone.id)).json()).toEqual({ error: "upload_missing" });
    expect((await retry(clip({ status: "failed", error: "timeout" }).id, U2)).status).toBe(404);
    expect(w.queue).toHaveLength(0);
  });

  it("has a daily limit", async () => {
    const a = clip();
    for (let i = 0; i < LIMITS.maxMediaRetriesPerDay; i++) {
      Object.assign(a, { status: "failed", error: "timeout" }); w.jobs.length = 0;
      expect((await retry(a.id)).status).toBe(202);
    }
    Object.assign(a, { status: "failed", error: "timeout" });
    expect((await retry(a.id)).status).toBe(429);
  });
});

// Section 4 (background jobs), round 3: room for containers, containers that never start, one bad row in the sweep,
// messages delivered twice, and writes that close a job.
import { LIMITS } from "@reelwright/media";
import { describe, expect, it } from "vitest";
import { handleJob } from "../src/consumer";
import { sweep } from "../src/sweep";
import { handleExport } from "../src/export";
import { P1, P2, U1, U2, makeWorld } from "./fakes";

type World = ReturnType<typeof makeWorld>;
const clip = (w: World, owner = U1, project = P1) => {
  const a = w.addAsset({ project_id: project, owner_id: owner, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" });
  a.status = "uploaded";
  return a;
};
async function job(w = makeWorld(), owner = U1, project = P1) {
  const a = clip(w, owner, project);
  const jobId = (await w.deps.db.createJobIfNone(a.id, owner))!.id;
  return { w, a, jobId, row: () => w.jobs.find((j) => j.id === jobId)! };
}
const next = (w: World) => w.queue.shift() as never as { jobId: string; cont?: true; attempt?: number; hop?: number };
const unstarted = async () => ({ unstarted: true as const });
const pending = async () => ({ pending: true as const });

describe("room for containers", () => {
  it("makes one user's work wait past their limit, at no cost, and runs it when a place is free", async () => {
    const w = makeWorld();
    w.deps.runMedia = pending;
    const busy = [];
    for (let i = 0; i < LIMITS.maxContainersPerUser; i++) busy.push(await job(w));
    for (const b of busy) await handleJob({ jobId: b.jobId }, w.deps);
    w.queue.length = 0;
    const late = await job(w);
    expect(await handleJob({ jobId: late.jobId }, w.deps)).toBe("ack");
    expect(late.row()).toMatchObject({ status: "queued", attempts: 0 });
    expect(late.a.status).toBe("uploaded");
    const message = next(w);
    expect(message).toEqual({ jobId: late.jobId, hop: 1 });

    const other = await job(w, U2, P2);
    await handleJob({ jobId: other.jobId }, w.deps);
    expect(other.row().status).toBe("running");
    w.queue.length = 0;

    busy[0]!.row().status = "done";
    await handleJob(message, w.deps);
    expect(late.row()).toMatchObject({ status: "running", attempts: 1 });
  });

  it("keeps one chain of messages for waiting work", async () => {
    const w = makeWorld();
    w.deps.db.startContainerWork = async () => "full";
    const { jobId } = await job(w);
    await handleJob({ jobId }, w.deps);
    const message = next(w);
    await handleJob(message, w.deps);
    await handleJob(message, w.deps); // the same message again
    expect(w.queue).toHaveLength(1);
  });

  it("does not count an attempt whose container never started", async () => {
    const { w, a, jobId, row } = await job();
    w.deps.runMedia = unstarted;
    let message: { jobId: string; hop?: number } = { jobId };
    for (let i = 0; i < 5; i++) { expect(await handleJob(message, w.deps)).toBe("ack"); message = next(w); }
    expect(row()).toMatchObject({ status: "queued", attempts: 5, attempt_base: 5, refused: 5 });
    expect(a.status).toBe("uploaded");
    w.deps.runMedia = async () => ({ ok: false, error: "ffmpeg_failed" });
    expect(await handleJob(message, w.deps)).toBe("retry"); // the first attempt that counts
    expect(row().status).toBe("queued");
  });

  it("gives up after too many refusals, and gives a paid run back", async () => {
    const { w, a, jobId, row } = await job();
    const spent = (await w.deps.db.spend(U1, "retry", 1, 5))!;
    const back: string[] = [];
    w.deps.db.unspend = async (id) => { back.push(id); };
    Object.assign(row(), { refused: LIMITS.maxStartRefusals - 1, spend_id: spent });
    w.deps.runMedia = unstarted;
    await handleJob({ jobId }, w.deps);
    expect(row()).toMatchObject({ status: "failed", error: "ffmpeg_failed" });
    expect(a.status).toBe("failed");
    expect(back).toEqual([spent]);
    expect(w.queue).toHaveLength(0);
  });

  it("does the same for exports", async () => {
    const w = makeWorld();
    const a = clip(w);
    Object.assign(a, { status: "ready", has_audio: true, duration_ms: 4000 });
    const { emptyProject, serializeDocument } = await import("@reelwright/core");
    const document = serializeDocument({ ...emptyProject(), tokens: [{ id: "w0", assetId: a.id, kind: "word", start: 0, end: 1000, text: "hi" }], sequence: [{ id: "c1", assetId: a.id, firstTokenId: "w0", lastTokenId: "w0", removed: [] }] });
    const made = (await w.deps.db.createExportIfNone({ projectId: P1, ownerId: U1, docVersion: 1, document, ratio: "9:16" }))!;
    w.deps.runExport = unstarted;
    expect(await handleExport({ exportId: made.id }, w.deps)).toBe("ack");
    expect(w.exportRows[0]).toMatchObject({ status: "queued", attempts: 1, attempt_base: 1, refused: 1, error: null });
  });
});

describe("messages and writes", () => {
  it("lets only one of two copies of a message reach the container", async () => {
    const { w, jobId } = await job();
    let calls = 0;
    w.deps.runMedia = async () => { calls++; return { pending: true }; };
    await handleJob({ jobId }, w.deps);
    const message = next(w);
    await Promise.all([handleJob(message, w.deps), handleJob(message, w.deps)]);
    expect(calls).toBe(2);
    expect(w.queue).toHaveLength(1);
  });

  it("still accepts the redelivery of a continuation that failed on a blip", async () => {
    const { w, a, jobId, row } = await job();
    a.source_etag = "e";
    w.deps.storage.head = async () => ({ size: 10, etag: "e" });
    w.deps.runMedia = pending;
    await handleJob({ jobId }, w.deps);
    const message = next(w);
    const real = w.deps.storage.head;
    w.deps.storage.head = async () => { w.deps.storage.head = real; throw new Error("r2_503"); };
    await expect(handleJob(message, w.deps)).rejects.toThrow("r2_503");
    expect(await handleJob(message, w.deps)).toBe("ack");
    expect(w.queue).toHaveLength(1);
    expect(row()).toMatchObject({ status: "running", attempts: 1 });
  });

  it("closes a transcription on its last attempt despite a blip", async () => {
    const { w, a, row } = await job();
    Object.assign(row(), { kind: "transcribe", attempts: 2, params: {} });
    Object.assign(a, { status: "ready", has_audio: true, duration_ms: 1000 });
    w.deps.db.hasTranscript = async () => true;
    const real = w.deps.db.updateIfUnchanged;
    let failed = false;
    w.deps.db.updateIfUnchanged = async (t, r, p) => { if (!failed) { failed = true; throw new Error("db_503"); } return real(t, r, p); };
    await handleJob({ jobId: row().id }, w.deps);
    expect(row().status).toBe("done");
  });
});

describe("the sweep", () => {
  it("carries on past an export row that fails", async () => {
    const w = makeWorld();
    const first = (await w.deps.db.createExportIfNone({ projectId: P1, ownerId: U1, docVersion: 1, document: {}, ratio: "9:16" }))!;
    w.exportRows.push({ ...w.exportRows[0]!, id: "99999999-0000-4000-8000-000000000000" });
    w.exportRows.forEach((e) => w.stale.add(e.id));
    const real = w.deps.db.updateIfUnchanged;
    w.deps.db.updateIfUnchanged = async (t, r, p) => { if (r.id === first.id) throw new Error("db_500"); return real(t, r, p); };
    await sweep(w.deps);
    expect(w.queue).toEqual([{ exportId: "99999999-0000-4000-8000-000000000000" }]);
  });

  it("closes the job of a finished clip as done, and pays nothing back", async () => {
    const { w, a, jobId, row } = await job();
    Object.assign(row(), { status: "running", attempts: 3, spend_id: "s" });
    a.status = "ready"; w.stale.add(jobId);
    const back: string[] = [];
    w.deps.db.unspend = async (id) => { back.push(id); };
    await sweep(w.deps);
    expect(row()).toMatchObject({ status: "done" });
    expect(back).toEqual([]);
  });
});

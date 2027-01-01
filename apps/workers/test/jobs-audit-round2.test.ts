// Section 4 (background jobs), round 2: blips that are not the job's failure, orphaned containers, doubled messages,
// refunds for failures on our side, and files an export still needs.
import { describe, expect, it } from "vitest";
import { buildTokens, createClip, emptyProject } from "@reelwright/core";
import { LIMITS, assetPrefix, exportPrefix, keys, type QueueMessage } from "@reelwright/media";
import { createApi } from "../src/api";
import { handleJob } from "../src/consumer";
import { handleExport } from "../src/export";
import { sweep } from "../src/sweep";
import { P1, U1, auth, makeWorld } from "./fakes";

const info = { durationMs: 4000, width: 720, height: 1280, fps: 30, hasAudio: true, rotation: 0, videoCodec: "h264", audioCodec: "aac" };
const ok = { ok: true as const, info, outputs: { proxyKey: "", audioKey: null, waveformKey: null } };
const pending = async () => ({ pending: true as const });

async function job(kind: "process_media" | "faces" = "process_media", spend?: "retry" | "faces") {
  const w = makeWorld();
  const a = w.addAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" });
  a.status = kind === "faces" ? "ready" : "uploaded"; a.duration_ms = 4000; a.has_audio = true;
  const spent = spend ? (await w.deps.db.spend(U1, spend, 1, 10))! : undefined;
  const jobId = (await w.deps.db.createJobIfNone(a.id, U1, kind, undefined, spent))!.id;
  return { w, a, jobId };
}

async function exporting() {
  const w = makeWorld();
  const a = w.addAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" });
  await w.deps.db.updateAsset(a.id, { status: "ready", duration_ms: 2000 });
  const tokens = buildTokens({ assetId: a.id, words: [{ text: "Hello", startMs: 300, endMs: 700 }, { text: "friend.", startMs: 700, endMs: 1500 }], durationMs: 2000 });
  const project = createClip({ ...emptyProject(), version: 1, tokens }, { id: "c1", firstTokenId: tokens[0]!.id, lastTokenId: tokens[1]!.id });
  const spendId = (await w.deps.db.spend(U1, "export", 1, 10))!;
  const row = (await w.deps.db.createExportIfNone({ projectId: P1, ownerId: U1, docVersion: 1, document: { schemaVersion: 1, project }, ratio: "9:16", spendId }))!;
  const own = exportPrefix(U1, P1, row.id);
  const done = async () => { w.objects.set(keys.exportVideo(own), 5); return { ok: true as const, info: { durationMs: 2000, frames: 60, bytes: 5 }, outputs: { videoKey: keys.exportVideo(own) } }; };
  return { w, a, row, own, done, project };
}

/** The first `times` writes whose patch matches throw, as a database blip would. */
function blip(w: ReturnType<typeof makeWorld>, match: (p: Record<string, unknown>) => boolean, times = 1) {
  const real = w.deps.db.updateIfUnchanged;
  let n = 0;
  w.deps.db.updateIfUnchanged = async (t, r, p) => { if (match(p) && n++ < times) throw new Error("db_503"); return real(t, r, p); };
}
const failPassOn = (w: ReturnType<typeof makeWorld>) => { w.deps.db.passOn = async () => { throw new Error("db_503"); }; };
const next = (w: ReturnType<typeof makeWorld>) => w.queue.shift()! as QueueMessage & { jobId: string; exportId: string };

describe("a database blip while the container is working", () => {
  for (const kind of ["process_media", "faces"] as const) {
    it(`is not a failure of a ${kind} job, even on its last attempt`, async () => {
      const { w, jobId } = await job(kind);
      w.jobs[0]!.attempts = 2;
      w.setRunner(pending); w.setFaceRunner(pending); failPassOn(w);
      expect(await handleJob({ jobId }, w.deps)).toBe("ack");
      expect(w.jobs[0]).toMatchObject({ status: "running", attempts: 3 });
      expect(w.queue).toEqual([{ jobId, cont: true, attempt: 3 }]);
      expect(w.stopped).toEqual([]);
    });
  }

  it("is not a failure of an export", async () => {
    const { w, row } = await exporting();
    w.setExportRunner(pending); failPassOn(w);
    expect(await handleExport({ exportId: row.id }, w.deps)).toBe("ack");
    expect(w.exportRows[0]).toMatchObject({ status: "running", attempts: 1 });
    expect(w.queue).toEqual([{ exportId: row.id, cont: true, attempt: 1 }]);
  });

  it("while re-checking an export costs no attempt: the message is delivered again", async () => {
    const { w, row, done } = await exporting();
    w.setExportRunner(pending); await handleExport({ exportId: row.id }, w.deps);
    const message = next(w);
    const real = w.deps.db.getAsset;
    w.deps.db.getAsset = async () => { throw new Error("db_503"); };
    await expect(handleExport(message, w.deps)).rejects.toThrow("db_503");
    expect(w.exportRows[0]).toMatchObject({ status: "running", attempts: 1 });
    w.deps.db.getAsset = real;
    w.setExportRunner(done);
    await handleExport(message, w.deps);
    expect(w.exportRows[0]).toMatchObject({ status: "done", attempts: 1 });
  });

  it("while re-checking a clip's original costs no attempt", async () => {
    const { w, a, jobId } = await job();
    a.source_etag = "etag-10"; w.objects.set(keys.original(assetPrefix(U1, P1, a.id), "mp4"), 10);
    w.setRunner(pending); await handleJob({ jobId }, w.deps);
    w.deps.storage.head = async () => { throw new Error("r2"); };
    await expect(handleJob(next(w), w.deps)).rejects.toThrow("r2");
    expect(w.jobs[0]).toMatchObject({ status: "running", attempts: 1 });
    expect(a.status).toBe("processing");
  });

  it("after a successful render does not render it again", async () => {
    const { w, row, done } = await exporting();
    w.setExportRunner(done);
    const real = w.deps.storage.head;
    let n = 0;
    w.deps.storage.head = async (k) => { if (k.endsWith("export.mp4") && n++ === 0) throw new Error("r2"); return real(k); };
    blip(w, (p) => p.status === "done");
    expect(await handleExport({ exportId: row.id }, w.deps)).toBe("ack");
    expect(w.exportRows[0]!.status).toBe("done");
    expect(w.exportRuns).toHaveLength(1);
  });
});

describe("a later delivery whose job row could not be closed", () => {
  it("leaves a ready clip ready", async () => {
    const { w, a, jobId } = await job();
    w.setRunner(pending); await handleJob({ jobId }, w.deps);
    const message = next(w);
    w.setRunner(async () => ok);
    blip(w, (p) => p.status === "done", 3); // outlasts the tries
    expect(await handleJob(message, w.deps)).toBe("ack"); // the answer goes with the next message
    await handleJob(next(w), w.deps);
    expect(a.status).toBe("ready");
    expect(w.jobs[0]).toMatchObject({ status: "done", attempts: 1 });
    expect(w.runs).toHaveLength(2);
  });

  it("keeps the real reason of a failed clip", async () => {
    const { w, a, jobId } = await job();
    w.setRunner(pending); await handleJob({ jobId }, w.deps);
    const message = next(w);
    w.setRunner(async () => ({ ok: false, error: "too_long" }));
    blip(w, (p) => p.status === "failed", 3);
    expect(await handleJob(message, w.deps)).toBe("ack"); // the answer goes with the next message
    await handleJob(next(w), w.deps);
    expect(a.error).toBe("too_long");
    expect(w.jobs[0]).toMatchObject({ status: "failed", error: "too_long" });
  });
});

describe("containers, messages and progress", () => {
  it("stops the render when its clip has gone while it ran", async () => {
    const { w, row } = await exporting();
    w.setExportRunner(pending); await handleExport({ exportId: row.id }, w.deps);
    w.assets.splice(0, 1);
    await handleExport(next(w), w.deps);
    expect(w.exportRows[0]).toMatchObject({ status: "failed", error: "asset_not_ready" });
    expect(w.stopped).toEqual([row.id]);
  });

  it("does not start a second chain from a message delivered twice", async () => {
    const { w, jobId } = await job();
    w.setRunner(pending); await handleJob({ jobId }, w.deps);
    const message = next(w);
    await handleJob(message, w.deps);
    await handleJob(message, w.deps);
    expect(w.queue).toEqual([{ jobId, cont: true, attempt: 1, hop: 3 }]);
    expect(w.stopped).toEqual([]);
  });

  it("does not start a second chain when both copies are in hand at once", async () => {
    const { w, jobId } = await job();
    w.setRunner(pending); await handleJob({ jobId }, w.deps);
    const message = next(w);
    await Promise.all([handleJob(message, w.deps), handleJob(message, w.deps)]);
    expect(w.queue).toHaveLength(1);
  });

  it("clears the old percentage when a new attempt starts from a follow-up message", async () => {
    const { w, row, own, done } = await exporting();
    w.objects.set(keys.exportProgress(own), 1);
    w.exportRows[0]!.attempts = 1;
    w.setExportRunner(done);
    await handleExport({ exportId: row.id, cont: true, attempt: 1 }, w.deps);
    expect(w.deleted).toContain(keys.exportProgress(own));
  });
});

describe("edges of a delivery", () => {
  it("does not throw away a redelivery when the time is up and a later write fails", async () => {
    let now = Date.parse("2027-01-10T00:00:00Z");
    const { w, jobId } = await job();
    w.deps.now = () => now;
    w.setRunner(pending); await handleJob({ jobId }, w.deps);
    const message = next(w);
    now += (LIMITS.maxJobSec + 60) * 1000;
    const real = w.deps.db.getAsset;
    let calls = 0;
    w.deps.db.failUnfinishedAsset = ((original) => async (id: string, error: string) => {
      if (calls++ < 3) throw new Error("db_503");
      return original(id, error);
    })(w.deps.db.failUnfinishedAsset);
    await expect(handleJob(message, w.deps)).rejects.toThrow("db_503");
    w.deps.db.getAsset = real;
    await handleJob(message, w.deps);
    expect(w.jobs[0]).toMatchObject({ status: "failed", error: "timeout", attempts: 1 });
  });

  it("keeps a clip a second copy has finished", async () => {
    const { w, a, jobId } = await job();
    w.jobs[0]!.attempts = 2;
    w.setRunner(async () => { a.status = "ready"; throw new Error("container_destroyed"); });
    await handleJob({ jobId }, w.deps);
    await handleJob(w.queue.shift() as never, w.deps); // the call failed, so it is asked again
    expect(a.status).toBe("ready");
    expect(w.jobs[0]!.status).toBe("done");
  });

  it("does not have the sweeper refund a failure that was the file's", async () => {
    const { w, a, jobId } = await job("process_media", "retry");
    Object.assign(w.jobs[0]!, { status: "running", attempts: 3, touched_at: "2000-01-01T00:00:00Z" });
    await w.deps.db.updateAsset(a.id, { status: "failed", error: "too_long" });
    w.stale.add(jobId);
    await sweep(w.deps);
    expect(w.jobs.find((j) => j.id === jobId)!.status).toBe("failed");
    expect(w.spends).toHaveLength(1);
  });
});

describe("processing progress", () => {
  it("does not start a new attempt with the report of a run that died", async () => {
    const { w, a, jobId } = await job();
    const report = keys.mediaProgress(assetPrefix(U1, P1, a.id));
    w.objects.set(report, 1);
    w.setRunner(pending);
    await handleJob({ jobId }, w.deps);
    expect(w.deleted).toContain(report);
    w.objects.set(report, 1); // the new run's own
    w.deleted.length = 0;
    await handleJob(next(w), w.deps);
    expect(w.deleted).not.toContain(report);
  });
});

describe("the day's allowance", () => {
  const left = (w: ReturnType<typeof makeWorld>) => w.spends.length;

  it("comes back when an export fails on our side", async () => {
    const { w, row } = await exporting();
    w.exportRows[0]!.attempts = 2;
    w.setExportRunner(async () => ({ ok: false, error: "output_failed" }));
    await handleExport({ exportId: row.id }, w.deps);
    expect(w.exportRows[0]!.status).toBe("failed");
    expect(left(w)).toBe(0);
  });

  it("does not come back for a failure the project can cause", async () => {
    const { w, row } = await exporting();
    w.exportRows[0]!.attempts = 2;
    w.setExportRunner(async () => ({ ok: false, error: "ffmpeg_failed" }));
    await handleExport({ exportId: row.id }, w.deps);
    expect(left(w)).toBe(1);
  });

  it("comes back when the container could not be reached at all", async () => {
    const { w, jobId } = await job("faces", "faces");
    w.jobs[0]!.attempts = 2;
    w.setFaceRunner(async () => { throw new Error("container_not_healthy"); });
    await handleJob({ jobId }, w.deps);
    expect(w.jobs[0]!.status).toBe("running"); // the container may be working: asked again until the attempt's time is up
    const now = w.deps.now;
    w.deps.now = () => now() + LIMITS.maxJobSec * 1000 + 1;
    await handleJob(w.queue.shift() as never, w.deps);
    expect(w.jobs[0]!.status).toBe("failed");
    expect(left(w)).toBe(0);
    expect(w.stopped).toEqual([jobId]);
  });

  it("comes back for a media retry that could not be stored", async () => {
    const { w, jobId } = await job("process_media", "retry");
    w.jobs[0]!.attempts = 2;
    w.deps.runMedia = async () => ok; // writes nothing: output_failed
    await handleJob({ jobId }, w.deps);
    expect(left(w)).toBe(0);
  });

  it("comes back when the sweeper gives up on a run that died", async () => {
    const { w, row } = await exporting();
    Object.assign(w.exportRows[0]!, { status: "running", attempts: 3 });
    w.stale.add(row.id);
    await sweep(w.deps);
    expect(w.exportRows[0]).toMatchObject({ status: "failed", error: "timeout" });
    expect(left(w)).toBe(0);
  });

  it("is remembered by the API for exports, face runs and retries", async () => {
    const { w, a, project } = await exporting();
    w.exportRows.length = 0; w.spends.length = 0;
    w.documents.push({ project_id: P1, owner_id: U1, version: 1, document: { schemaVersion: 1, project } });
    const app = createApi(() => w.deps, () => []);
    const post = (path: string) => app.request(path, { method: "POST", headers: auth(U1) });
    expect((await post(`/api/projects/${P1}/exports`)).status).toBe(202);
    expect(w.exportRows[0]!.spend_id).toBe(w.spends[0]!.id);
    w.exportRows[0]!.status = "failed";
    expect((await post(`/api/exports/${w.exportRows[0]!.id}/retry`)).status).toBe(202);
    expect(w.exportRows[0]!.spend_id).toBe(w.spends[1]!.id);
    expect((await post(`/api/assets/${a.id}/faces`)).status).toBe(202);
    expect(w.jobs[0]!.spend_id).toBe(w.spends[2]!.id);
    a.status = "failed"; a.error = "storage_failed"; a.source_etag = null;
    w.objects.set(keys.original(assetPrefix(U1, P1, a.id), "mp4"), 10);
    w.jobs.length = 0;
    expect((await post(`/api/assets/${a.id}/retry`)).status).toBe(202);
    expect(w.jobs[0]!.spend_id).toBe(w.spends[3]!.id);
  });
});

describe("deleting a file an export is using", () => {
  it("is refused, leaves the project as it was, and works once the export is over", async () => {
    const { w, a, project } = await exporting();
    // Taken off the timeline since Export was pressed: only words are left over.
    w.documents.push({ project_id: P1, owner_id: U1, version: 2, document: { schemaVersion: 1, project: { ...project, version: 2, sequence: [] } } });
    const app = createApi(() => w.deps, () => []);
    const remove = () => app.request(`/api/assets/${a.id}`, { method: "DELETE", headers: auth(U1) });
    const refused = await remove();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "asset_in_export" });
    expect(w.documents[0]!.version).toBe(2);
    w.exportRows[0]!.status = "done";
    expect((await remove()).status).toBe(200);
  });
});

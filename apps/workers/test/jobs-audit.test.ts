// Section 4 (background jobs): late and repeated runs, cancelling, progress, outputs, and keeping containers alive.
import { describe, expect, it } from "vitest";
import { LIMITS, exportPrefix, keys } from "@reelwright/media";
import { createApi } from "../src/api";
import { handleJob } from "../src/consumer";
import { handleExport } from "../src/export";
import { P1, U1, U2, auth, makeWorld } from "./fakes";

const info = { durationMs: 4000, width: 720, height: 1280, fps: 30, hasAudio: true, rotation: 0, videoCodec: "h264", audioCodec: "aac" };
const ok = { ok: true as const, info, outputs: { proxyKey: "", audioKey: null, waveformKey: null } };

async function media() {
  const w = makeWorld();
  const a = w.addAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" });
  a.status = "uploaded";
  const jobId = (await w.deps.db.createJobIfNone(a.id, U1))!.id;
  return { w, jobId };
}
async function exporting() {
  const w = makeWorld();
  const row = (await w.deps.db.createExportIfNone({ projectId: P1, ownerId: U1, docVersion: 1, document: {}, ratio: "9:16" }))!;
  const app = createApi(() => w.deps, () => []);
  const cancel = (uid = U1) => app.request(`/api/exports/${row.id}/cancel`, { method: "POST", headers: auth(uid) });
  return { w, row, app, cancel };
}

describe("media jobs", () => {
  it("never processes a finished clip again after the job row failed to close", async () => {
    const { w, jobId } = await media();
    w.setRunner(async () => ok);
    const real = w.deps.db.updateIfUnchanged;
    let failures = 0;
    w.deps.db.updateIfUnchanged = async (t, r, p) => { if (p.status === "done" && failures++ === 0) throw new Error("db_503"); return real(t, r, p); };
    expect(await handleJob({ jobId }, w.deps)).toBe("ack"); // the answer goes with the next message
    w.setRunner(async () => ({ ok: false, error: "probe_failed" }));
    await handleJob(w.queue.at(-1) as { jobId: string }, w.deps);
    expect(w.assets[0]!.status).toBe("ready");
    expect(w.jobs[0]!.status).toBe("done");
    expect(w.runs).toHaveLength(1);
  });

  it("ignores the answer of a superseded attempt, for the job and for the clip", async () => {
    const { w, jobId } = await media();
    w.setRunner(async () => { w.jobs[0]!.attempts = 2; return { ok: false, error: "probe_failed" }; });
    expect(await handleJob({ jobId }, w.deps)).toBe("ack");
    expect(w.jobs[0]!.status).toBe("running");
    expect(w.assets[0]!.status).toBe("processing");
  });

  it("does not call a clip ready when the files are not there", async () => {
    const { w, jobId } = await media();
    w.deps.runMedia = async () => ok; // says ok, writes nothing
    expect(await handleJob({ jobId }, w.deps)).toBe("retry");
    expect(w.jobs[0]).toMatchObject({ status: "queued", error: "output_failed" });
    expect(w.assets[0]!.status).toBe("uploaded");
  });

  it("stops the container when an attempt has had its whole time", async () => {
    const { w, jobId } = await media();
    let clock = 1_000_000;
    w.deps.now = () => clock;
    w.setRunner(async () => { clock += (LIMITS.maxJobSec + 1) * 1000; return { pending: true }; });
    await handleJob({ jobId }, w.deps);
    expect(w.stopped).toEqual([jobId]);
  });
});

describe("cancelling an export", () => {
  it("closes a queued export, so its message does nothing", async () => {
    const { w, row, cancel } = await exporting();
    expect((await cancel()).status).toBe(200);
    expect(w.exportRows[0]).toMatchObject({ status: "failed", error: "cancelled" });
    expect(w.stopped).toEqual([row.id]);
    expect(await handleExport({ exportId: row.id }, w.deps)).toBe("ack");
    expect(w.exportRows[0]!.status).toBe("failed");
  });

  it("is only for the owner, and only while the export is live", async () => {
    const { w, cancel } = await exporting();
    expect((await cancel(U2)).status).toBe(404);
    w.exportRows[0]!.status = "done";
    const res = await cancel();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "not_running" });
    expect(w.stopped).toEqual([]);
  });
});

describe("export progress", () => {
  it("is reported for a running export from the renderer's file, and ignored when unreadable", async () => {
    const { w, row, app } = await exporting();
    Object.assign(w.exportRows[0]!, { status: "running", attempts: 1 });
    const key = keys.exportProgress(exportPrefix(U1, P1, row.id));
    const read = async () => ((await (await app.request(`/api/projects/${P1}/exports`, { headers: auth(U1) })).json()) as { exports: { progress: number | null }[] }).exports[0]!.progress;
    expect(await read()).toBeNull();
    await w.deps.storage.putBytes(key, JSON.stringify({ percent: 42 }), "application/json");
    expect(await read()).toBe(42);
    await w.deps.storage.putBytes(key, "not json", "application/json");
    expect(await read()).toBeNull();
  });
});

describe("cancelling work that has not run", () => {
  it("gives the export back, but not once an attempt has used a container", async () => {
    for (const [attempts, refunds] of [[0, 1], [1, 0]] as const) {
      const { w, row, cancel } = await exporting();
      Object.assign(w.exportRows[0]!, { status: "queued", attempts, spend_id: "paid" });
      const back: string[] = [];
      w.deps.db.unspend = async (id) => { back.push(id); };
      expect((await cancel()).status).toBe(200);
      expect(back).toHaveLength(refunds);
      expect(row.id).toBeTruthy();
    }
  });
});

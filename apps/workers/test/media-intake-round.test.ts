import { beforeEach, describe, expect, it } from "vitest";
import { assetPrefix, keys, type RunResult } from "@reelwright/media";
import { createApi } from "../src/api";
import { handleJob } from "../src/consumer";
import { P1, U1, auth, makeWorld } from "./fakes";

let w: ReturnType<typeof makeWorld>;
let assetId: string;
let report: string;
beforeEach(() => {
  w = makeWorld();
  const a = w.addAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" });
  assetId = a.id;
  report = keys.mediaProgress(assetPrefix(U1, P1, a.id));
});
const app = () => createApi(() => w.deps, () => ["https://app.test"]);
const asset = () => w.assets.find((a) => a.id === assetId)!;
const write = (percent: number) => w.blobs.set(report, new TextEncoder().encode(JSON.stringify({ percent })));
const progress = async () => (await app().request(`/api/assets/${assetId}/progress`, { headers: auth(U1) })).json();

async function processed(result: RunResult) {
  await w.deps.db.updateAsset(assetId, { status: "uploaded" });
  const job = (await w.deps.db.createJobIfNone(assetId, U1))!;
  w.setRunner(async () => result);
  return { job, outcome: await handleJob({ jobId: job.id }, w.deps) };
}

describe("media intake results", () => {
  it("does not try an unsupported format a second time", async () => {
    const { job, outcome } = await processed({ ok: false, error: "unsupported_codec" });
    expect(outcome).toBe("ack");
    expect(asset()).toMatchObject({ status: "failed", error: "unsupported_codec" });
    expect(w.jobs.find((j) => j.id === job.id)).toMatchObject({ status: "failed", attempts: 1 });
  });

  it("keeps the warning about a file that could only be partly read", async () => {
    await processed({ ok: true, info: { durationMs: 1000, width: 10, height: 10, fps: 30, hasAudio: true, rotation: 0, videoCodec: "h264", audioCodec: "aac", warning: "cut_short" }, outputs: { proxyKey: "p", audioKey: "a", waveformKey: "w" } });
    expect(asset()).toMatchObject({ status: "ready", warning: "cut_short" });
  });
});

describe("face finding progress", () => {
  beforeEach(async () => { await w.deps.db.updateAsset(assetId, { status: "ready", duration_ms: 1000 }); });
  const start = () => app().request(`/api/assets/${assetId}/faces`, { method: "POST", headers: auth(U1) });

  it("is shown only while a search is live", async () => {
    write(40);
    expect(await progress()).toEqual({ percent: null });
    await start();
    expect(await progress()).toEqual({ percent: 40 });
  });

  it("is removed when a search ends or is stopped", async () => {
    await start();
    w.setFaceRunner(async () => { write(70); return { ok: false, error: "timeout" }; });
    await handleJob({ jobId: w.jobs.find((j) => j.kind === "faces")!.id }, w.deps);
    expect(w.blobs.has(report)).toBe(false);

    await start();
    write(55);
    await app().request(`/api/assets/${assetId}/faces/cancel`, { method: "POST", headers: auth(U1) });
    expect(w.blobs.has(report)).toBe(false);
  });
});

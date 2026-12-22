import { beforeEach, describe, expect, it } from "vitest";
import { assetPrefix, keys, type RunResult } from "@reelwright/media";
import { MAX_ATTEMPTS, handleJob } from "../src/consumer";
import { P1, U1, makeWorld } from "./fakes";

let w: ReturnType<typeof makeWorld>;
let jobId: string;
const okResult = (prefix: string): RunResult => ({
  ok: true,
  info: { durationMs: 4000, width: 720, height: 1280, fps: 30, hasAudio: true, rotation: 90, videoCodec: "h264", audioCodec: "aac" },
  outputs: { proxyKey: keys.proxy(prefix), audioKey: keys.audio(prefix), waveformKey: keys.waveform(prefix) },
});
beforeEach(async () => {
  w = makeWorld();
  const a = await w.deps.db.createAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" });
  await w.deps.db.updateAsset(a.id, { status: "uploaded" });
  jobId = (await w.deps.db.createJobIfNone(a.id, U1))!.id;
});

describe("queue consumer", () => {
  it("success: asset ready with probe info, job done; container gets ids-derived prefix only", async () => {
    w.setRunner(async (r) => okResult(r.prefix));
    expect(await handleJob({ jobId }, w.deps)).toBe("ack");
    const a = w.assets[0]!;
    expect(a).toMatchObject({ status: "ready", duration_ms: 4000, width: 720, height: 1280, has_audio: true });
    expect(w.jobs[0]).toMatchObject({ status: "done", attempts: 1 });
    expect(w.runs[0]).toEqual({ jobId, prefix: assetPrefix(U1, P1, a.id), originalKey: keys.original(assetPrefix(U1, P1, a.id), "mp4") });
  });
  it("permanent failure (not a video): failed, acknowledged, no retry", async () => {
    w.setRunner(async () => ({ ok: false, error: "not_video" }));
    expect(await handleJob({ jobId }, w.deps)).toBe("ack");
    expect(w.assets[0]).toMatchObject({ status: "failed", error: "not_video" });
    expect(w.jobs[0]).toMatchObject({ status: "failed", error: "not_video" });
  });
  it("transient failure retries, then fails after the last attempt", async () => {
    w.setRunner(async () => ({ ok: false, error: "ffmpeg_failed" }));
    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      expect(await handleJob({ jobId }, w.deps)).toBe("retry");
      expect(w.assets[0]!.status).toBe("uploaded");
      expect(w.jobs[0]!.status).toBe("queued");
    }
    expect(await handleJob({ jobId }, w.deps)).toBe("ack");
    expect(w.assets[0]).toMatchObject({ status: "failed", error: "ffmpeg_failed" });
    expect(w.jobs[0]!.attempts).toBe(MAX_ATTEMPTS);
  });
  it("a thrown runner (container crash, timeout) counts as transient", async () => {
    w.setRunner(async () => { throw new Error("container_not_healthy"); });
    expect(await handleJob({ jobId }, w.deps)).toBe("retry");
  });
  it("retry then success ends ready", async () => {
    let n = 0;
    w.setRunner(async (r) => (++n === 1 ? { ok: false, error: "timeout" } : okResult(r.prefix)));
    expect(await handleJob({ jobId }, w.deps)).toBe("retry");
    expect(await handleJob({ jobId }, w.deps)).toBe("ack");
    expect(w.assets[0]!.status).toBe("ready");
  });
  it("duplicate delivery of a finished job and unknown jobs are acknowledged without running anything", async () => {
    w.setRunner(async (r) => okResult(r.prefix));
    await handleJob({ jobId }, w.deps);
    expect(await handleJob({ jobId }, w.deps)).toBe("ack");
    expect(await handleJob({ jobId: "99999999-9999-4999-8999-999999999999" }, w.deps)).toBe("ack");
    expect(w.runs).toHaveLength(1);
  });
});

import type { JobMessage, RunResult } from "@reelwright/media";
import { assetPrefix, isPending, keys } from "@reelwright/media";
import type { AssetRow, Deps, JobRow } from "./env";
import { handleFaces } from "./faces";
import { handleTranscribe } from "./transcribe";
import { carryOn, releasing, settle, stopContainer, take } from "./dispatch";

const PERMANENT = new Set(["probe_failed", "not_video", "not_audio", "no_video_stream", "no_audio_stream", "too_long", "too_big_dimensions", "upload_missing",
  "timeout", // a second run of the same file would take just as long
]);
export const MAX_ATTEMPTS = 3;

export type Outcome = "ack" | "retry";

/** Process one queue message. Returns whether the message should be acknowledged or retried. */
export async function handleJob(msg: JobMessage, d: Deps): Promise<Outcome> {
  const job = await d.db.getJob(msg.jobId);
  // Deleted meanwhile (e.g. the project, straight from the browser) or closed: nothing may be left running for it.
  if (!job || job.status === "failed") {
    if (msg.cont) await stopContainer(d, msg.jobId);
    return "ack";
  }
  if (job.status === "done") return "ack"; // duplicate delivery
  if (job.kind === "transcribe") return handleTranscribe(job, d);
  if (job.kind === "faces") return handleFaces(job, d, msg.cont === true, msg.attempt);
  const asset = await d.db.getAsset(job.asset_id);
  if (!asset) return "ack";

  const held = await take("jobs", job, msg.cont === true, d, msg.attempt);
  if (!held) return "ack"; // another delivery has it; the sweeper picks up a dead one
  return releasing("jobs", job.id, held.attempt, held.claimed && held.attempt < MAX_ATTEMPTS, d, () => process(job, asset, held, d));
}

async function process(job: JobRow, asset: AssetRow, held: { attempt: number; startedMs: number }, d: Deps): Promise<Outcome> {
  const { attempt } = held;
  // An earlier run stored the result and then could not close the job: a finished clip is never processed again.
  if (asset.status === "ready" && attempt > 1) {
    await settle("jobs", job.id, attempt, { status: "done", error: null, finished_at: new Date(d.now()).toISOString() }, d);
    return "ack";
  }
  // Likewise a clip that was already given up on, by a run that then could not close the job.
  if (asset.status === "failed" && attempt > 1) {
    await settle("jobs", job.id, attempt, { status: "failed", error: asset.error ?? "ffmpeg_failed", finished_at: new Date(d.now()).toISOString() }, d);
    return "ack";
  }
  await d.db.updateAsset(asset.id, { status: "processing" });
  const prefix = assetPrefix(asset.owner_id, asset.project_id, asset.id);

  let result: RunResult;
  try {
    // A storage blip here is not FFmpeg's failure.
    const current = asset.source_etag ? await d.storage.head(keys.original(prefix, asset.ext)).catch(() => "unknown" as const) : null;
    if (current === "unknown") result = { ok: false as const, error: "storage_failed" as const };
    else if (asset.source_etag && current?.etag !== asset.source_etag) {
      result = { ok: false as const, error: "probe_failed" as const }; // swapped or gone since the upload was accepted
    } else {
      const out = await d.runMedia({ jobId: job.id, prefix, originalKey: keys.original(prefix, asset.ext), ...(asset.kind === "audio" ? { kind: "audio" as const } : {}) });
      if (!isPending(out)) result = out;
      else if (!(await settle("jobs", job.id, attempt, {}, d))) { await stopContainer(d, job.id); return "ack"; }
      else if (await carryOn({ jobId: job.id, attempt }, held.startedMs, d)) return "ack";
      else { await stopContainer(d, job.id); result = { ok: false, error: "timeout" }; }
    }
  } catch (e) {
    result = { ok: false as const, error: "ffmpeg_failed" as const };
    console.error("runMedia threw", e instanceof Error ? e.message : "unknown");
  }

  // Is this attempt still the current one? If not, its answer must not touch the clip either.
  if (!(await settle("jobs", job.id, attempt, {}, d))) return "ack";
  // The report was only for while it ran: a later attempt must not start by showing this one's.
  await d.storage.delete(keys.mediaProgress(prefix)).catch(() => {});
  // The files the answer promises must be there.
  let derivedBytes = 0;
  if (result.ok) {
    const wanted = asset.kind === "audio" ? [keys.audio(prefix), keys.waveform(prefix)] : [keys.proxy(prefix), ...(result.info.hasAudio ? [keys.audio(prefix), keys.waveform(prefix)] : [])];
    for (const key of wanted) {
      const made = await d.storage.head(key);
      if (!made?.size) { result = { ok: false, error: "output_failed" }; break; }
      derivedBytes += made.size;
    }
  }

  const finished = new Date(d.now()).toISOString();
  if (result.ok) {
    const i = result.info;
    const audioOnly = asset.kind === "audio";
    await d.db.updateAsset(asset.id, { status: "ready", error: null, duration_ms: i.durationMs, width: audioOnly ? null : i.width, height: audioOnly ? null : i.height, fps: audioOnly ? null : i.fps, has_audio: i.hasAudio, derived_bytes: derivedBytes });
    await settle("jobs", job.id, attempt, { status: "done", error: null, finished_at: finished }, d);
    return "ack";
  }
  const permanent = PERMANENT.has(result.error);
  if (!permanent && attempt < MAX_ATTEMPTS) {
    await d.db.updateAsset(asset.id, { status: "uploaded" });
    return (await settle("jobs", job.id, attempt, { status: "queued", error: result.error }, d)) ? "retry" : "ack";
  }
  await d.db.updateAsset(asset.id, { status: "failed", error: result.error });
  await settle("jobs", job.id, attempt, { status: "failed", error: result.error, finished_at: finished }, d);
  return "ack";
}

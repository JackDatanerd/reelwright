import type { JobMessage, RunResult } from "@reelwright/media";
import { assetPrefix, isPending, keys } from "@reelwright/media";
import type { Deps } from "./env";
import { handleFaces } from "./faces";
import { handleTranscribe } from "./transcribe";
import { carryOn, take } from "./dispatch";

const PERMANENT = new Set(["probe_failed", "not_video", "not_audio", "no_video_stream", "no_audio_stream", "too_long", "too_big_dimensions", "upload_missing",
  "timeout", // a second run of the same file would take just as long
]);
export const MAX_ATTEMPTS = 3;

export type Outcome = "ack" | "retry";

/** Process one queue message. Returns whether the message should be acknowledged or retried. */
export async function handleJob(msg: JobMessage, d: Deps): Promise<Outcome> {
  const job = await d.db.getJob(msg.jobId);
  if (!job) return "ack"; // deleted meanwhile (e.g. project removed)
  if (job.status === "done" || job.status === "failed") return "ack"; // duplicate delivery
  if (job.kind === "transcribe") return handleTranscribe(job, d);
  if (job.kind === "faces") return handleFaces(job, d, msg.cont === true);
  const asset = await d.db.getAsset(job.asset_id);
  if (!asset) return "ack";

  const held = await take("jobs", job, msg.cont === true, d);
  if (!held) return "ack"; // another delivery has it; the sweeper picks up a dead one
  const { attempt } = held;
  await d.db.updateAsset(asset.id, { status: "processing" });
  const prefix = assetPrefix(asset.owner_id, asset.project_id, asset.id);

  let result: RunResult;
  try {
    if (asset.source_etag && (await d.storage.head(keys.original(prefix, asset.ext)))?.etag !== asset.source_etag) {
      result = { ok: false as const, error: "probe_failed" as const }; // swapped or gone since the upload was accepted
    } else {
      const out = await d.runMedia({ jobId: job.id, prefix, originalKey: keys.original(prefix, asset.ext), ...(asset.kind === "audio" ? { kind: "audio" as const } : {}) });
      if (!isPending(out)) result = out;
      else if (await carryOn({ jobId: job.id }, held.startedMs, d)) return "ack";
      else result = { ok: false, error: "timeout" };
    }
  } catch (e) {
    result = { ok: false as const, error: "ffmpeg_failed" as const };
    console.error("runMedia threw", e instanceof Error ? e.message : "unknown");
  }

  const finished = new Date(d.now()).toISOString();
  if (result.ok) {
    const i = result.info;
    const audioOnly = asset.kind === "audio";
    await d.db.updateAsset(asset.id, { status: "ready", error: null, duration_ms: i.durationMs, width: audioOnly ? null : i.width, height: audioOnly ? null : i.height, fps: audioOnly ? null : i.fps, has_audio: i.hasAudio });
    await d.db.updateJob(job.id, { status: "done", error: null, finished_at: finished });
    return "ack";
  }
  const permanent = PERMANENT.has(result.error);
  if (!permanent && attempt < MAX_ATTEMPTS) {
    await d.db.updateJob(job.id, { status: "queued", error: result.error });
    await d.db.updateAsset(asset.id, { status: "uploaded" });
    return "retry";
  }
  await d.db.updateAsset(asset.id, { status: "failed", error: result.error });
  await d.db.updateJob(job.id, { status: "failed", error: result.error, finished_at: finished });
  return "ack";
}

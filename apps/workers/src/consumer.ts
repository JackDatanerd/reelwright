import type { JobMessage, RunResult } from "@reelwright/media";
import { assetPrefix, isPending, isUnstarted, keys } from "@reelwright/media";
import type { AssetRow, Deps, JobRow } from "./env";
import { handleFaces } from "./faces";
import { handleTranscribe } from "./transcribe";
import { firmly, handOver, refund, releasing, settle, stopContainer, take, tries, notStarted, waitForRoom, type Held } from "./dispatch";

const PERMANENT = new Set(["probe_failed", "not_video", "not_audio", "no_video_stream", "no_audio_stream", "unsupported_codec", "too_long", "too_big_dimensions", "upload_missing",
  "timeout", // a second run of the same file would take just as long
]);
export const MAX_ATTEMPTS = 3;
/**
 * Failures that are the platform's own: a retry that ends in one gives its allowance back. `ffmpeg_failed` and
 * `timeout` can be caused by the file, so they do not, or one bad file could be retried for ever.
 */
export const MEDIA_REFUNDED = new Set(["storage_failed", "output_failed"]);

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
  if (job.kind === "faces") return handleFaces(job, d, msg.cont === true, msg.attempt, msg.hop);
  const asset = await d.db.getAsset(job.asset_id);
  if (!asset) return "ack";

  const held = await take("jobs", job, msg.cont === true, d, msg.attempt, msg.hop);
  if (!held) return "ack"; // another delivery has it; the sweeper picks up a dead one
  if (held === "full") { await waitForRoom("jobs", job, d); return "ack"; }
  const used = held.attempt - (job.attempt_base ?? 0);
  return releasing("jobs", job.id, held, held.claimed && used < MAX_ATTEMPTS, d, () => process(job, asset, held, used, d));
}

async function process(job: JobRow, asset: AssetRow, held: Held, used: number, d: Deps): Promise<Outcome> {
  const { attempt } = held;
  const firm = <T>(work: () => Promise<T>) => firmly(held, MAX_ATTEMPTS, used, work);
  // An earlier run stored the result and then could not close the job: a finished clip is never processed again.
  if (asset.status === "ready") {
    await settle("jobs", job.id, attempt, { status: "done", error: null, finished_at: new Date(d.now()).toISOString() }, d);
    return "ack";
  }
  // Likewise a clip that was already given up on, by a run that then could not close the job.
  if (asset.status === "failed") {
    const error = asset.error ?? "ffmpeg_failed";
    if ((await settle("jobs", job.id, attempt, { status: "failed", error, finished_at: new Date(d.now()).toISOString() }, d)) && MEDIA_REFUNDED.has(error)) await refund(d, job.spend_id);
    return "ack";
  }
  await firm(() => d.db.updateAsset(asset.id, { status: "processing" }));
  const prefix = assetPrefix(asset.owner_id, asset.project_id, asset.id);
  // A run that died left its report behind: a new attempt must not start by showing it.
  if (held.claimed) await d.storage.delete(keys.mediaProgress(prefix)).catch(() => {});

  let result: RunResult | undefined;
  /** The container gave its answer (and was destroyed). Without one it may still be working. */
  let answered = false;
  /** The call to the container itself failed: not the file's doing. */
  let threw = false;
  /** No container could be had, too many times over. */
  let gaveUp = false;
  if (asset.source_etag) {
    try {
      if ((await d.storage.head(keys.original(prefix, asset.ext)))?.etag !== asset.source_etag) result = { ok: false, error: "probe_failed" }; // swapped or gone since the upload was accepted
    } catch (e) {
      // While a container is working, a blip costs nothing: the message is delivered again.
      if (!held.claimed) throw e;
      result = { ok: false, error: "storage_failed" }; // a storage blip here is not FFmpeg's failure
    }
  }
  if (!result) {
    let out: Awaited<ReturnType<Deps["runMedia"]>>;
    try {
      out = await d.runMedia({ jobId: job.id, prefix, originalKey: keys.original(prefix, asset.ext), ...(asset.kind === "audio" ? { kind: "audio" as const } : {}) });
      answered = !isPending(out);
    } catch (e) {
      out = { ok: false, error: "ffmpeg_failed" };
      threw = true;
      console.error("runMedia threw", job.id, e instanceof Error ? e.message : "unknown");
    }
    if (isUnstarted(out)) {
      if (!(await firm(() => settle("jobs", job.id, attempt, {}, d)))) return "ack";
      await firm(() => d.db.updateAsset(asset.id, { status: "uploaded" })); // waiting again, not being worked on
      if ((await notStarted("jobs", job, held, d)) === "waiting") return "ack";
      gaveUp = threw = true;
      result = { ok: false, error: "ffmpeg_failed" };
    } else if (isPending(out)) {
      if ((await handOver("jobs", job.id, held, d)) === "waiting") return "ack";
      await stopContainer(d, job.id);
      answered = true; // stopped just now
      result = { ok: false, error: "timeout" };
    } else result = out;
  }

  // Is this attempt still the current one? If not, its answer must not touch the clip either.
  if (!(await firm(() => settle("jobs", job.id, attempt, {}, d)))) return "ack";
  // The report was only for while it ran: a later attempt must not start by showing this one's.
  await d.storage.delete(keys.mediaProgress(prefix)).catch(() => {});
  // The files the answer promises must be there.
  let derivedBytes = 0;
  if (result.ok) {
    const wanted = asset.kind === "audio" ? [keys.audio(prefix), keys.waveform(prefix)] : [keys.proxy(prefix), ...(result.info.hasAudio ? [keys.audio(prefix), keys.waveform(prefix)] : [])];
    for (const key of wanted) {
      const made = await tries(() => d.storage.head(key));
      if (!made?.size) { result = { ok: false, error: "output_failed" }; break; }
      derivedBytes += made.size;
    }
  }

  const finished = new Date(d.now()).toISOString();
  if (result.ok) {
    const i = result.info;
    const audioOnly = asset.kind === "audio";
    await firm(() => d.db.updateAsset(asset.id, { status: "ready", error: null, duration_ms: i.durationMs, width: audioOnly ? null : i.width, height: audioOnly ? null : i.height, fps: audioOnly ? null : i.fps, has_audio: i.hasAudio, derived_bytes: derivedBytes, ...(i.warning ? { warning: i.warning } : {}) }));
    await firm(() => settle("jobs", job.id, attempt, { status: "done", error: null, finished_at: finished }, d));
    return "ack";
  }
  const permanent = PERMANENT.has(result.error);
  if (!gaveUp && !permanent && used < MAX_ATTEMPTS) {
    await d.db.updateAsset(asset.id, { status: "uploaded" });
    return (await settle("jobs", job.id, attempt, { status: "queued", error: result.error }, d)) ? "retry" : "ack";
  }
  if (!answered) await stopContainer(d, job.id);
  const { error } = result;
  // Only a clip that is still waiting: a second copy of this delivery may have finished it meanwhile.
  await firm(() => d.db.failUnfinishedAsset(asset.id, error));
  if ((await firm(() => d.db.getAsset(asset.id)))?.status === "ready") {
    await firm(() => settle("jobs", job.id, attempt, { status: "done", error: null, finished_at: finished }, d));
    return "ack";
  }
  if ((await firm(() => settle("jobs", job.id, attempt, { status: "failed", error, finished_at: finished }, d))) && (threw || MEDIA_REFUNDED.has(error))) await refund(d, job.spend_id);
  return "ack";
}

import type { FacesRunResult, JobMessage, RunResult } from "@reelwright/media";
import { assetPrefix, isPending, isUnstarted, keys } from "@reelwright/media";
import type { AssetRow, Deps, JobRow } from "./env";
import { handleFaces } from "./faces";
import { handleTranscribe } from "./transcribe";
import { firmly, handOver, refund, recording, releasing, settle, stopContainer, take, tries, notStarted, waitForRoom, type Held } from "./dispatch";

const PERMANENT = new Set(["probe_failed", "not_video", "not_audio", "no_video_stream", "no_audio_stream", "unsupported_codec", "too_long", "too_big_dimensions", "upload_missing",
  "timeout", // a second run of the same file would take just as long
]);
export const MAX_ATTEMPTS = 3;
/**
 * Failures that are the platform's own: a retry that ends in one gives its allowance back. `ffmpeg_failed` and
 * `timeout` can be caused by the file, so they do not, or one bad file could be retried for ever.
 */
export const MEDIA_REFUNDED = new Set(["storage_failed", "output_failed", "unavailable"]);

export type Outcome = "ack" | "retry";

/**
 * A process_media job that carries a sound track makes a ready clip again from that track. The clip stays ready all the
 * way through, and a failure leaves it as it was: only the job says what happened.
 */
export const soundChange = (job: JobRow): number | undefined =>
  job.kind === "process_media" && typeof job.params?.soundTrack === "number" ? job.params.soundTrack : undefined;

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
  if (job.kind === "faces") return handleFaces(job, d, msg.cont === true, msg.attempt, msg.hop, msg.answer as FacesRunResult | undefined);
  const asset = await d.db.getAsset(job.asset_id);
  if (!asset) return "ack";

  const held = await take("jobs", job, msg.cont === true, d, msg.attempt, msg.hop);
  if (!held) return "ack"; // another delivery has it; the sweeper picks up a dead one
  if (held === "full") { await waitForRoom("jobs", job, d); return "ack"; }
  const used = held.attempt - (job.attempt_base ?? 0);
  // A kept answer belongs to the attempt that got it: a new one does the work afresh.
  const kept = held.claimed ? undefined : (msg.answer as RunResult | undefined);
  return releasing("jobs", job.id, held, held.claimed && used < MAX_ATTEMPTS, d, () => process(job, asset, held, used, d, kept));
}

async function process(job: JobRow, asset: AssetRow, held: Held, used: number, d: Deps, kept?: RunResult): Promise<Outcome> {
  const { attempt } = held;
  const firm = <T>(work: () => Promise<T>) => firmly(held, MAX_ATTEMPTS, used, work);
  const change = soundChange(job);
  // Only a ready clip can have its sound changed, and it stays ready while that happens.
  if (change !== undefined && asset.status !== "ready") {
    if (await settle("jobs", job.id, attempt, { status: "failed", error: "storage_failed", finished_at: new Date(d.now()).toISOString() }, d)) await refund(d, job.spend_id);
    return "ack";
  }
  // An earlier run stored the result and then could not close the job: a finished clip is never processed again.
  // (A change of sound is always run: asking for the track already in use is how a half-written one is put right.)
  if (asset.status === "ready" && change === undefined) {
    await settle("jobs", job.id, attempt, { status: "done", error: null, finished_at: new Date(d.now()).toISOString() }, d);
    return "ack";
  }
  // Likewise a clip that was already given up on, by a run that then could not close the job.
  if (asset.status === "failed") {
    const error = asset.error ?? "ffmpeg_failed";
    if ((await settle("jobs", job.id, attempt, { status: "failed", error, finished_at: new Date(d.now()).toISOString() }, d)) && MEDIA_REFUNDED.has(error)) await refund(d, job.spend_id);
    return "ack";
  }
  if (change === undefined) await firm(() => d.db.updateAsset(asset.id, { status: "processing" }));
  const prefix = assetPrefix(asset.owner_id, asset.project_id, asset.id);
  // A run that died left its report behind: a new attempt must not start by showing it.
  if (held.claimed) await d.storage.delete(keys.mediaProgress(prefix)).catch(() => {});

  let result: RunResult | undefined;
  /** What the container itself said, to be carried on if it cannot be recorded. */
  let said: RunResult | undefined;
  /** The container gave its answer (and was destroyed). Without one it may still be working. */
  let answered = false;
  /** The call to the container itself failed: not the file's doing. */
  let threw = false;
  /** No container could be had, too many times over. */
  let gaveUp = false;
  // With the answer in hand the run is over, and storage is asked only about what it made.
  if (!kept && asset.source_etag) {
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
    if (kept) { out = said = kept; answered = true; }
    else try {
      const track = change ?? asset.sound_track;
      out = await d.runMedia({ jobId: job.id, prefix, originalKey: keys.original(prefix, asset.ext), ...(asset.kind === "audio" ? { kind: "audio" as const } : {}), ...(typeof track === "number" ? { soundTrack: track } : {}) }, attempt);
      answered = !isPending(out);
    } catch (e) {
      out = { ok: false, error: "unavailable" };
      threw = true;
      console.error("runMedia threw", job.id, e instanceof Error ? e.message : "unknown");
      // The container may well be working: ask again. Only an early attempt's first call is better begun afresh.
      if (!held.claimed || used >= MAX_ATTEMPTS) {
        if ((await handOver("jobs", job.id, held, d)) === "waiting") return "ack";
        await stopContainer(d, job.id);
        answered = true; // stopped just now
      }
    }
    if (isUnstarted(out)) {
      if (!(await firm(() => settle("jobs", job.id, attempt, {}, d)))) return "ack";
      if (change === undefined) await firm(() => d.db.updateAsset(asset.id, { status: "uploaded" })); // waiting again, not being worked on
      if ((await notStarted("jobs", job, held, d)) === "waiting") return "ack";
      gaveUp = threw = true;
      result = { ok: false, error: "unavailable" };
    } else if (isPending(out)) {
      if ((await handOver("jobs", job.id, held, d)) === "waiting") return "ack";
      await stopContainer(d, job.id);
      answered = true; // stopped just now
      result = { ok: false, error: "timeout" };
    } else {
      result = out;
      if (!threw) said = out;
    }
  }

  let final: RunResult = result;
  return recording("jobs", job.id, held, d, said, async (): Promise<Outcome> => {
    // Is this attempt still the current one? If not, its answer must not touch the clip either.
    if (!(await firm(() => settle("jobs", job.id, attempt, {}, d)))) return "ack";
    // The report was only for while it ran: a later attempt must not start by showing this one's.
    await d.storage.delete(keys.mediaProgress(prefix)).catch(() => {});
    // The files the answer promises must be there.
    let derivedBytes = 0;
    if (final.ok) {
      const wanted = asset.kind === "audio" ? [keys.audio(prefix), keys.waveform(prefix)] : [keys.proxy(prefix), ...(final.info.hasAudio ? [keys.audio(prefix), keys.waveform(prefix)] : [])];
      try {
        for (const key of wanted) {
          const made = await tries(() => d.storage.head(key));
          if (!made?.size) { final = { ok: false, error: "output_failed" }; break; }
          derivedBytes += made.size;
        }
      } catch (e) {
        console.error("output check", job.id, e instanceof Error ? e.message : "unknown");
        // The files may well be there. Look again shortly, without doing the work again.
        if ((await handOver("jobs", job.id, held, d, final.ok ? final : undefined)) === "waiting") return "ack";
        final = { ok: false, error: "storage_failed" };
      }
    }

    const finished = new Date(d.now()).toISOString();
    if (final.ok) {
      const i = final.info;
      const audioOnly = asset.kind === "audio";
      const sound = i.soundTracks ? { sound_tracks: i.soundTracks, sound_used: i.soundUsed ?? null } : {};
      // A change of sound leaves the clip's length and picture as they are: the project already counts on them.
      await firm(() => d.db.updateAsset(asset.id, change !== undefined
        ? { ...sound, sound_track: change, has_audio: i.hasAudio, derived_bytes: derivedBytes, warning: i.warning ?? null }
        : { status: "ready", error: null, duration_ms: i.durationMs, width: audioOnly ? null : i.width, height: audioOnly ? null : i.height, fps: audioOnly ? null : i.fps, has_audio: i.hasAudio, derived_bytes: derivedBytes, ...sound, ...(i.warning ? { warning: i.warning } : {}) }));
      await firm(() => settle("jobs", job.id, attempt, { status: "done", error: null, finished_at: finished }, d));
      return "ack";
    }
    const permanent = PERMANENT.has(final.error);
    if (!gaveUp && !permanent && used < MAX_ATTEMPTS) {
      if (change === undefined) await d.db.updateAsset(asset.id, { status: "uploaded" });
      return (await settle("jobs", job.id, attempt, { status: "queued", error: final.error }, d)) ? "retry" : "ack";
    }
    if (!answered) await stopContainer(d, job.id);
    const { error } = final;
    if (change !== undefined) {
      if ((await firm(() => settle("jobs", job.id, attempt, { status: "failed", error, finished_at: finished }, d))) && (threw || MEDIA_REFUNDED.has(error))) await refund(d, job.spend_id);
      return "ack";
    }
    // Only a clip that is still waiting: a second copy of this delivery may have finished it meanwhile.
    await firm(() => d.db.failUnfinishedAsset(asset.id, error));
    if ((await firm(() => d.db.getAsset(asset.id)))?.status === "ready") {
      await firm(() => settle("jobs", job.id, attempt, { status: "done", error: null, finished_at: finished }, d));
      return "ack";
    }
    if ((await firm(() => settle("jobs", job.id, attempt, { status: "failed", error, finished_at: finished }, d))) && (threw || MEDIA_REFUNDED.has(error))) await refund(d, job.spend_id);
    return "ack";
  });
}

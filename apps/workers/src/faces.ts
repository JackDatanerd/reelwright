import { faceSampleMs } from "@reelwright/core";
import { assetPrefix, isPending, keys, type FacesError } from "@reelwright/media";
import { carryOn, releasing, settle, stopContainer, take } from "./dispatch";
import type { AssetRow, Deps, JobRow } from "./env";

// Session 14: the queue handler for kind = "faces". Same shape as the media and transcription handlers: three tries for
// trouble that may pass, an immediate failure for trouble that will not.

export const FACES_MAX_ATTEMPTS = 3;
const PERMANENT = new Set<FacesError>(["not_ready", "not_video", "proxy_missing", "bad_request", "timeout", "detector_failed"]);

export async function handleFaces(job: JobRow, d: Deps, cont = false, continuing?: number): Promise<"ack" | "retry"> {
  const asset = await d.db.getAsset(job.asset_id);
  if (!asset) return "ack";
  const held = await take("jobs", job, cont, d, continuing);
  if (!held) return "ack"; // another delivery has it; the sweeper picks up a dead one
  return releasing("jobs", job.id, held.attempt, held.claimed && held.attempt < FACES_MAX_ATTEMPTS, d, () => find(job, asset, held, d));
}

async function find(job: JobRow, asset: AssetRow, held: { attempt: number; startedMs: number }, d: Deps): Promise<"ack" | "retry"> {
  const { attempt } = held;

  let error: FacesError | null = null;
  if (asset.status !== "ready") error = "not_ready";
  else if (asset.kind === "audio") error = "not_video";
  else {
    const prefix = assetPrefix(asset.owner_id, asset.project_id, asset.id);
    const durationMs = asset.duration_ms ?? 0;
    try {
      const r = await d.runFaces({ jobId: job.id, prefix, proxyKey: keys.proxy(prefix), sampleMs: faceSampleMs(durationMs), durationMs });
      if (isPending(r)) {
        if (!(await settle("jobs", job.id, attempt, {}, d))) { await stopContainer(d, job.id); return "ack"; }
        if (await carryOn({ jobId: job.id, attempt }, held.startedMs, d)) return "ack";
        await stopContainer(d, job.id);
        error = "timeout";
      } else if (!r.ok) error = r.error;
      else if (!(await d.storage.head(keys.faces(prefix)))?.size) error = "output_failed"; // believe the file, not the message
    } catch (e) {
      error = "ffmpeg_failed";
      console.error("runFaces threw", e instanceof Error ? e.message : "unknown");
    }
  }

  const finished = new Date(d.now()).toISOString();
  if (error === null) {
    await settle("jobs", job.id, attempt, { status: "done", error: null, finished_at: finished }, d);
    return "ack";
  }
  if (!PERMANENT.has(error) && attempt < FACES_MAX_ATTEMPTS) return (await settle("jobs", job.id, attempt, { status: "queued", error }, d)) ? "retry" : "ack";
  await settle("jobs", job.id, attempt, { status: "failed", error, finished_at: finished }, d);
  return "ack";
}

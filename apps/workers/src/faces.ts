import { faceSampleMs } from "@reelwright/core";
import { assetPrefix, isPending, keys, type FacesError } from "@reelwright/media";
import { carryOn, take } from "./dispatch";
import type { Deps, JobRow } from "./env";

// Session 14: the queue handler for kind = "faces". Same shape as the media and transcription handlers: three tries for
// trouble that may pass, an immediate failure for trouble that will not.

export const FACES_MAX_ATTEMPTS = 3;
const PERMANENT = new Set<FacesError>(["not_ready", "not_video", "proxy_missing", "bad_request", "timeout", "detector_failed"]);

export async function handleFaces(job: JobRow, d: Deps, cont = false): Promise<"ack" | "retry"> {
  const asset = await d.db.getAsset(job.asset_id);
  if (!asset) return "ack";
  const held = await take("jobs", job, cont, d);
  if (!held) return "ack"; // another delivery has it; the sweeper picks up a dead one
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
        if (await carryOn({ jobId: job.id }, held.startedMs, d)) return "ack";
        error = "timeout";
      } else if (!r.ok) error = r.error;
    } catch (e) {
      error = "ffmpeg_failed";
      console.error("runFaces threw", e instanceof Error ? e.message : "unknown");
    }
  }

  const finished = new Date(d.now()).toISOString();
  if (error === null) {
    await d.db.updateJob(job.id, { status: "done", error: null, finished_at: finished });
    return "ack";
  }
  if (!PERMANENT.has(error) && attempt < FACES_MAX_ATTEMPTS) {
    await d.db.updateJob(job.id, { status: "queued", error });
    return "retry";
  }
  await d.db.updateJob(job.id, { status: "failed", error, finished_at: finished });
  return "ack";
}

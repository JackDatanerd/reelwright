import { faceSampleMs, rangesLength, type Range } from "@reelwright/core";
import { assetPrefix, isPending, isUnstarted, keys, type FacesError, type FacesRunResult } from "@reelwright/media";
import { firmly, handOver, refund, recording, releasing, settle, stopContainer, take, tries, notStarted, waitForRoom, type Held } from "./dispatch";
import type { AssetRow, Deps, JobRow } from "./env";

// Session 14: the queue handler for kind = "faces". Same shape as the media and transcription handlers: three tries for
// trouble that may pass, an immediate failure for trouble that will not.

export const FACES_MAX_ATTEMPTS = 3;
const PERMANENT = new Set<FacesError>(["not_ready", "not_video", "proxy_missing", "bad_request", "timeout", "detector_failed"]);
/** The platform's own failures give the run back. `ffmpeg_failed` and `timeout` can come from the file. */
const REFUNDED = new Set<FacesError>(["proxy_missing", "bad_request", "detector_failed", "storage_failed", "output_failed", "unavailable"]);

export async function handleFaces(job: JobRow, d: Deps, cont = false, continuing?: number, hop?: number, kept?: FacesRunResult): Promise<"ack" | "retry"> {
  const asset = await d.db.getAsset(job.asset_id);
  if (!asset) return "ack";
  const held = await take("jobs", job, cont, d, continuing, hop);
  if (!held) return "ack"; // another delivery has it; the sweeper picks up a dead one
  if (held === "full") { await waitForRoom("jobs", job, d); return "ack"; }
  const used = held.attempt - (job.attempt_base ?? 0);
  return releasing("jobs", job.id, held, held.claimed && used < FACES_MAX_ATTEMPTS, d, () => find(job, asset, held, used, d, held.claimed ? undefined : kept));
}

async function find(job: JobRow, asset: AssetRow, held: Held, used: number, d: Deps, kept?: FacesRunResult): Promise<"ack" | "retry"> {
  const { attempt } = held;

  let error: FacesError | null = null;
  let answered = false;
  let threw = false;
  let gaveUp = false;
  let said: FacesRunResult | undefined;
  if (asset.status !== "ready") error = "not_ready";
  else if (asset.kind === "audio") error = "not_video";
  else {
    const prefix = assetPrefix(asset.owner_id, asset.project_id, asset.id);
    const durationMs = asset.duration_ms ?? 0;
    // A run that died left its report behind: a new attempt must not start by showing it.
    if (held.claimed) await d.storage.delete(keys.mediaProgress(prefix)).catch(() => {});
    let r: Awaited<ReturnType<Deps["runFaces"]>>;
    if (kept) { r = said = kept; answered = true; }
    else try {
      const ranges = (job.params as { ranges?: Range[] }).ranges;
      r = await d.runFaces({ jobId: job.id, prefix, proxyKey: keys.proxy(prefix), sampleMs: faceSampleMs(ranges ? rangesLength(ranges) : durationMs), durationMs, ...(ranges ? { ranges } : {}) }, attempt);
      answered = !isPending(r);
    } catch (e) {
      r = { ok: false, error: "unavailable" };
      threw = true;
      console.error("runFaces threw", job.id, e instanceof Error ? e.message : "unknown");
      // The container may well be working: ask again. Only an early attempt's first call is better begun afresh.
      if (!held.claimed || used >= FACES_MAX_ATTEMPTS) {
        if ((await handOver("jobs", job.id, held, d)) === "waiting") return "ack";
        await stopContainer(d, job.id);
        answered = true; // stopped just now
      }
    }
    if (isUnstarted(r)) {
      if ((await notStarted("jobs", job, held, d)) === "waiting") return "ack";
      gaveUp = threw = answered = true;
      error = "unavailable";
    } else if (isPending(r)) {
      if ((await handOver("jobs", job.id, held, d)) === "waiting") return "ack";
      await stopContainer(d, job.id);
      answered = true; // stopped just now
      error = "timeout";
    } else if (!r.ok) {
      error = r.error;
      if (!threw) said = r;
    } else {
      said = r;
      // Believe the file, not the message.
      try { if (!(await tries(() => d.storage.head(keys.faces(prefix))))?.size) error = "output_failed"; }
      catch {
        // The file may well be there. Look again shortly, without searching again.
        if ((await handOver("jobs", job.id, held, d, r)) === "waiting") return "ack";
        error = "storage_failed";
      }
    }
  }

  // The report is only for while it runs: however this run ended, the next must not start by showing it.
  if (asset.status === "ready") await d.storage.delete(keys.mediaProgress(assetPrefix(asset.owner_id, asset.project_id, asset.id))).catch(() => {});

  return recording("jobs", job.id, held, d, said, async (): Promise<"ack" | "retry"> => {
    const finished = new Date(d.now()).toISOString();
    if (error === null) {
      await firmly(held, FACES_MAX_ATTEMPTS, used, () => settle("jobs", job.id, attempt, { status: "done", error: null, finished_at: finished }, d));
      return "ack";
    }
    if (!gaveUp && !PERMANENT.has(error) && used < FACES_MAX_ATTEMPTS) return (await settle("jobs", job.id, attempt, { status: "queued", error }, d)) ? "retry" : "ack";
    if (!answered) await stopContainer(d, job.id);
    if ((await firmly(held, FACES_MAX_ATTEMPTS, used, () => settle("jobs", job.id, attempt, { status: "failed", error, finished_at: finished }, d))) && (threw || REFUNDED.has(error))) await refund(d, job.spend_id);
    return "ack";
  });
}

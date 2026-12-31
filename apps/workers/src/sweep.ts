import { lostMidCall, transcribed } from "./transcribe";
import { LIMITS } from "@reelwright/media";
import { MAX_ATTEMPTS, MEDIA_REFUNDED, soundChange } from "./consumer";
import { EXPORT_MAX_ATTEMPTS, dropVideo } from "./export";
import { dispatch, refund, stopContainer } from "./dispatch";
import { dropUpload, finishUpload } from "./uploads";
import type { AssetRow, Deps } from "./env";

/** A queued row untouched this long has lost its message (or waits in a long backlog: a second message is harmless). */
const QUEUED_STALE_SEC = 10 * 60;
/** Begun over a day ago and not worked on since. */
const ABANDONED_UPLOAD_SEC = 24 * 60 * 60;
/** How long a failed export can still be tried again. */
const FAILED_EXPORT_KEEP_SEC = 7 * 24 * 60 * 60;
const BATCH = 20;
const UPLOAD_BATCH = 100;
/** Deleting a large account lists thousands of folders, and each takes one quick call. */
const FILE_BATCH = 100;
/** How long a removal that failed waits before it is tried again. */
const DELETION_RETRY_SEC = 60 * 60;

/** Objects looked at per run: 144,000 a day at one run every five minutes. */
const SCAN_PAGE = 500;
/** Younger files may belong to work that is still being set up, or are already queued for a second look. */
const ORPHAN_AGE_MS = 48 * 60 * 60 * 1000;
const FOLDER = /^u\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/(exports\/)?[0-9a-f-]{36}\//;

/** Compares one page of the bucket with the database, for files that every other way of removing them missed. */
async function scanForOrphans(d: Deps): Promise<void> {
  const page = await d.storage.list(await d.db.sweepCursor("orphans"), SCAN_PAGE);
  const youngest = new Map<string, number>();
  for (const o of page.objects) {
    const folder = FOLDER.exec(o.key)?.[0];
    if (folder) youngest.set(folder, Math.max(youngest.get(folder) ?? 0, o.uploadedMs));
  }
  const old = [...youngest].filter(([, at]) => at < d.now() - ORPHAN_AGE_MS).map(([folder]) => folder);
  if (old.length) {
    const found = await d.db.orphanPrefixes(old, d.removeOrphans === true);
    if (found.length) console.warn("sweep orphans", d.removeOrphans ? "queued" : "found (ORPHAN_CLEANUP is not \"delete\")", found.length, found.slice(0, 10).join(" "));
  }
  // Only after the page has been dealt with, so a failure looks at it again.
  await d.db.setSweepCursor("orphans", page.more ? page.objects.at(-1)!.key : "");
}

/**
 * Runs on a schedule. Each part stands alone, so one failure does not stop the others, and everything it does is safe
 * to do twice.
 */
export async function sweep(d: Deps): Promise<void> {
  const ago = (sec: number) => new Date(d.now() - sec * 1000).toISOString();
  const step = async (name: string, run: () => Promise<void>, id = "") => {
    try { await run(); } catch (e) { console.error("sweep", name, id, e instanceof Error ? e.message : "unknown"); }
  };

  await step("jobs", async () => {
    for (const job of await d.db.staleJobs(ago(QUEUED_STALE_SEC), ago(LIMITS.runningLeaseSec), BATCH)) {
      // Each row on its own: one that fails must not hold up the rest.
      await step("job", async () => {
        if (job.status === "running" && job.attempts - (job.attempt_base ?? 0) >= MAX_ATTEMPTS) {
          // A clip that was stored, with only the closing of the job lost, is finished: nothing is paid back.
          const made = job.kind === "process_media" ? await d.db.getAsset(job.asset_id) : null;
          const change = soundChange(job);
          if (made?.status === "ready" && (change === undefined || made.sound_track === change)) {
            if (await d.db.updateIfUnchanged("jobs", job, { status: "done", error: null, finished_at: ago(0) })) await stopContainer(d, job.id);
            return;
          }
          // A transcription has its own words for this: "timeout" reads as the processing of a video.
          const error = job.kind === "transcribe" ? "transcribe_stopped" : "timeout";
          if (!(await d.db.updateIfUnchanged("jobs", job, { status: "failed", error, finished_at: ago(0) }))) return;
          await stopContainer(d, job.id);
          // Read first: a clip already given up on for the file's own fault (and only the job left open) pays nothing back.
          const asset = job.kind === "process_media" ? await d.db.getAsset(job.asset_id) : null;
          const fileFault = asset?.status === "failed" && !MEDIA_REFUNDED.has(asset.error ?? "");
          if (job.kind === "process_media") await d.db.failUnfinishedAsset(job.asset_id, "timeout");
          // The run died on our side, so what was paid for it goes back (unless the transcript did arrive).
          if (!fileFault && (job.kind !== "transcribe" || !(await transcribed(job, d)))) {
            await refund(d, job.spend_id);
            if (job.kind === "transcribe" && (await lostMidCall(job, d))) await d.db.updateJob(job.id, { error: "transcribe_interrupted" });
          }
        } else if (await d.db.updateIfUnchanged("jobs", job, { status: "queued" })) await dispatch(d, { jobId: job.id });
      }, job.id);
    }
  });

  await step("exports", async () => {
    for (const row of await d.db.staleExports(ago(QUEUED_STALE_SEC), ago(LIMITS.runningLeaseSec), BATCH)) {
      await step("export", async () => {
        if (row.status === "running" && row.attempts - (row.attempt_base ?? 0) >= EXPORT_MAX_ATTEMPTS) {
          if (!(await d.db.updateIfUnchanged("exports", row, { status: "failed", error: "timeout", finished_at: ago(0) }))) return;
          await stopContainer(d, row.id);
          const gone = await d.db.getExport(row.id).catch(() => null);
          if (gone) await dropVideo(d, gone);
          await refund(d, row.spend_id);
        } else if (await d.db.updateIfUnchanged("exports", row, { status: "queued" })) await dispatch(d, { exportId: row.id });
      }, row.id);
    }
  });

  // An upload that was accepted but never got its job (the call stopped half way).
  await step("uploaded", async () => {
    for (const a of await d.db.uploadedAssets(ago(QUEUED_STALE_SEC), BATCH)) {
      await step("upload", async () => {
        const job = await d.db.createJobIfNone(a.id, a.owner_id);
        if (job) await dispatch(d, { jobId: job.id });
        // It has one, waiting its turn: to the back of the line, so that a long wait cannot hide an upload with none.
        else await d.db.touchUploaded(a.id);
      }, a.id);
    }
  });

  // A clip left "processing" with no job behind it (the second of two writes failed): fail it, so Try again is offered.
  await step("stranded", async () => {
    for (const a of await d.db.processingAssets(ago(LIMITS.runningLeaseSec), BATCH)) {
      await step("stranded clip", async () => {
        if (!(await d.db.liveJob(a.id, "process_media"))) await d.db.failUnfinishedAsset(a.id, "timeout");
      }, a.id);
    }
  });

  // The file arrived but the page never said so (closed, or lost the connection).
  const arrived = async (a: AssetRow) => {
    const done = await finishUpload(d, a);
    if (done === "uploaded") {
      const job = await d.db.createJobIfNone(a.id, a.owner_id);
      if (job) await dispatch(d, { jobId: job.id });
    }
    return done;
  };
  await step("arrived", async () => {
    for (const a of await d.db.uploadingAssets(ago(QUEUED_STALE_SEC), UPLOAD_BATCH)) await step("arrival", async () => { await arrived(a); });
  });

  await step("abandoned", async () => {
    const idleBefore = ago(ABANDONED_UPLOAD_SEC);
    for (const a of await d.db.abandonedUploads(idleBefore, UPLOAD_BATCH)) {
      await step("abandoned upload", async () => {
        // Looked at once more: a whole file is never thrown away.
        const done = await arrived(a);
        if (done !== "missing" && done !== "incomplete") return;
        // The row first: if the person has just come back to it, it stays, and so do its parts.
        if (await d.db.deleteAbandonedUpload(a.id, idleBefore)) await dropUpload(d, a);
      });
    }
  });
  await step("usage", () => d.db.deleteUsageBefore(ago(2 * 24 * 60 * 60)));

  // Before "files", so what is found now is removed in the same run. A download link lives an hour.
  await step("retention", () => d.db.pruneExports(ago(LIMITS.playbackTtlSec), ago(FAILED_EXPORT_KEEP_SEC), BATCH));

  // Before "files", so what is found now is removed in the same run.
  await step("orphans", () => scanForOrphans(d));

  await step("files", async () => {
    for (const x of await d.db.dueDeletions(ago(0), FILE_BATCH)) {
      // One bad entry is put back for later: kept at the head of the queue, enough of them would stop every removal.
      await step("file", async () => {
        try {
          if (x.upload_id && x.upload_key) await d.storage.abortMultipart(x.upload_key, x.upload_id);
          await d.storage.deletePrefix(x.prefix);
        } catch (e) {
          await d.db.deferDeletion(x.id, ago(-DELETION_RETRY_SEC));
          throw e;
        }
        await d.db.finishDeletion(x.id);
      });
    }
  });
}

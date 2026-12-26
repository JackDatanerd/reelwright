import { LIMITS, type QueueMessage } from "@reelwright/media";
import type { Deps, ExportRow, JobRow } from "./env";

/** The row is already saved, so a queue that refuses is not the person's problem: the sweeper sends it again. */
export async function dispatch(d: Deps, message: QueueMessage): Promise<void> {
  try { await d.enqueue(message); } catch (e) { console.error("enqueue", e instanceof Error ? e.message : "unknown"); }
}

const times = (d: Deps) => [new Date(d.now() - LIMITS.runningLeaseSec * 1000).toISOString(), new Date(d.now()).toISOString()] as const;

/** Takes the row for this delivery. False when another delivery holds it. */
export const claimJob = (job: JobRow, d: Deps) => d.db.claimJob(job.id, job.attempts, ...times(d));
export const claimExport = (row: ExportRow, d: Deps) => d.db.claimExport(row.id, row.attempts, ...times(d));

/** Seconds before the next delivery asks the container again. */
const ASK_AGAIN_SEC = 5;

/**
 * The delivery's right to work on a row. A new attempt claims it. A continuation (`cont`) picks up the attempt that is
 * already running: nothing is counted again. Null = not ours.
 */
export async function take(table: "jobs" | "exports", row: JobRow | ExportRow, cont: boolean, d: Deps): Promise<{ attempt: number; startedMs: number } | null> {
  if (cont && row.status === "running") {
    // Touches the row, so the sweeper sees it is alive.
    if (!(await d.db.updateIfUnchanged(table, row, { status: "running" }))) return null;
    return { attempt: row.attempts, startedMs: row.started_at ? Date.parse(row.started_at) : d.now() };
  }
  const attempt = row.attempts + 1; // read once: the row may be updated in place by the store
  const ok = table === "jobs" ? await claimJob(row as JobRow, d) : await claimExport(row as ExportRow, d);
  return ok ? { attempt, startedMs: d.now() } : null;
}

/**
 * The container is still working. Hands the wait to a new queue message and returns true; returns false when the
 * attempt has had its whole time.
 */
export async function carryOn(message: QueueMessage, startedMs: number, d: Deps): Promise<boolean> {
  if (d.now() - startedMs >= LIMITS.maxJobSec * 1000) return false;
  // A queue that refuses is not fatal: the row stops being touched and the sweeper takes over.
  try { await d.enqueue({ ...message, cont: true }, ASK_AGAIN_SEC); } catch (e) { console.error("enqueue", e instanceof Error ? e.message : "unknown"); }
  return true;
}

/**
 * The outcome of one attempt, written only if that attempt still owns the row. A late answer (the row was cancelled,
 * recovered by the sweeper, or already closed by another delivery) changes nothing. Also used to check ownership and
 * show life, with an empty patch.
 */
export const settle = (table: "jobs" | "exports", id: string, attempt: number, patch: Partial<JobRow> & Partial<ExportRow>, d: Deps): Promise<boolean> =>
  d.db.updateIfUnchanged(table, { id, status: "running", attempts: attempt } as JobRow, patch as Partial<JobRow>);

/** Destroy the job's container. Never fatal: one that cannot be reached stops by itself after its idle time. */
export async function stopContainer(d: Deps, id: string): Promise<void> {
  try { await d.stopTask(id); } catch (e) { console.error("stop", e instanceof Error ? e.message : "unknown"); }
}

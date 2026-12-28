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
export async function take(table: "jobs" | "exports", row: JobRow | ExportRow, cont: boolean, d: Deps, continuing?: number): Promise<{ attempt: number; startedMs: number; claimed: boolean } | null> {
  if (cont && row.status === "running") {
    if (continuing !== undefined && continuing !== row.attempts) return null; // a message of an earlier attempt
    // Touches the row, so the sweeper sees it is alive.
    if (!(await d.db.updateIfUnchanged(table, row, { status: "running" }))) return null;
    return { attempt: row.attempts, startedMs: row.started_at ? Date.parse(row.started_at) : d.now(), claimed: false };
  }
  const attempt = row.attempts + 1; // read once: the row may be updated in place by the store
  const ok = table === "jobs" ? await claimJob(row as JobRow, d) : await claimExport(row as ExportRow, d);
  return ok ? { attempt, startedMs: d.now(), claimed: true } : null;
}

/**
 * Runs the work of a claimed attempt. If it throws (a database or storage blip), the claim is given back so that the
 * queue's own retry can take the row at once, instead of finding it `running` and leaving it to the sweeper.
 * `again` is false for a continuation (its redelivery simply continues) and for the last attempt (the sweeper ends it).
 */
export async function releasing<T>(table: "jobs" | "exports", id: string, attempt: number, again: boolean, d: Deps, work: () => Promise<T>): Promise<T> {
  try { return await work(); } catch (e) {
    if (again) await settle(table, id, attempt, { status: "queued" }, d).catch(() => false);
    throw e;
  }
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

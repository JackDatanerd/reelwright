import { LIMITS, type KeptAnswer, type QueueMessage } from "@reelwright/media";
import type { Deps, ExportRow, JobRow } from "./env";

/** The row is already saved, so a queue that refuses is not the person's problem: the sweeper sends it again. */
export async function dispatch(d: Deps, message: QueueMessage): Promise<void> {
  try { await d.enqueue(message); } catch (e) { console.error("enqueue", "exportId" in message ? message.exportId : message.jobId, why(e)); }
}

const times = (d: Deps) => [new Date(d.now() - LIMITS.runningLeaseSec * 1000).toISOString(), new Date(d.now()).toISOString()] as const;

/** Takes a transcription job for this delivery. False when another delivery holds it. Work in a container uses `take`. */
export const claimJob = (job: JobRow, d: Deps) => d.db.claimJob(job.id, job.attempts, ...times(d));

const about = (table: "jobs" | "exports", id: string) => (table === "jobs" ? { jobId: id } : { exportId: id });
/** For the logs: which row an error was about. */
const why = (e: unknown) => (e instanceof Error ? e.message : "unknown");

/** Seconds before the next delivery asks the container again. */
const ASK_AGAIN_SEC = 15;

/** One delivery's hold on a row. `hop` counts the times the wait was handed to another message. */
export interface Held { attempt: number; startedMs: number; claimed: boolean; hop: number }

/**
 * The delivery's right to work on a row. A new attempt claims it. A continuation (`cont`) picks up the attempt that is
 * already running: nothing is counted again. Null = not ours. "full" = no container is free: see `waitForRoom`.
 */
export async function take(table: "jobs" | "exports", row: JobRow | ExportRow, cont: boolean, d: Deps, continuing?: number, hop?: number): Promise<Held | "full" | null> {
  const at = row.hop ?? 0;
  if (cont && row.status === "running") {
    if (continuing !== undefined && continuing !== row.attempts) return null; // a message of an earlier attempt
    if (hop !== undefined && hop < at) return null; // a second copy of a message that was already taken
    // Moves `hop` on before anything is done: of two copies of one message only one gets past here, so neither can
    // destroy the container under the other. It also touches the row, so the sweeper sees it is alive.
    if (!(await d.db.passOn(table, row.id, row.attempts, at))) return null;
    return { attempt: row.attempts, startedMs: row.started_at ? Date.parse(row.started_at) : d.now(), claimed: false, hop: at + 1 };
  }
  // A second chain of messages for work that is waiting for room ends here.
  if (!cont && row.status === "queued" && hop !== undefined && hop < at) return null;
  const attempt = row.attempts + 1; // read once: the row may be updated in place by the store
  const got = await d.db.startContainerWork(table, row.id, row.attempts, ...times(d), LIMITS.maxContainers, LIMITS.maxContainersPerUser);
  if (got === "full") return "full";
  return got === "claimed" ? { attempt, startedMs: d.now(), claimed: true, hop: at } : null;
}

/** No container is free. The row stays queued, at no cost, and a new message asks again shortly. */
export async function waitForRoom(table: "jobs" | "exports", row: JobRow | ExportRow, d: Deps): Promise<void> {
  const hop = row.hop ?? 0;
  // Only a queued row, and only one delivery: a stale running one is the sweeper's.
  if (!(await d.db.passOn(table, row.id, row.attempts, hop, "queued"))) return;
  try { await d.enqueue({ ...about(table, row.id), hop: hop + 1 }, LIMITS.startAgainSec); }
  catch (e) { console.error("enqueue", row.id, why(e)); } // the sweeper sends it again
}

/**
 * The container could not be started, so nothing has touched the file: the attempt does not count, and the work waits.
 * "gave_up" after too many times, for the caller to end as a platform failure.
 */
export async function notStarted(table: "jobs" | "exports", row: JobRow | ExportRow, held: Held, d: Deps): Promise<"waiting" | "gave_up"> {
  const refused = (row.refused ?? 0) + 1;
  if (refused >= LIMITS.maxStartRefusals) return "gave_up";
  const hop = held.hop + 1;
  const patch = { status: "queued" as const, error: null, started_at: null, attempt_base: (row.attempt_base ?? 0) + 1, refused, hop };
  if (await tries(() => settle(table, row.id, held.attempt, patch, d))) {
    try { await d.enqueue({ ...about(table, row.id), hop }, LIMITS.startAgainSec); }
    catch (e) { console.error("enqueue", row.id, why(e)); }
  }
  return "waiting";
}

/**
 * Runs the work of a claimed attempt. If it throws (a database or storage blip), the claim is given back so that the
 * queue's own retry can take the row at once, instead of finding it `running` and leaving it to the sweeper.
 * `again` is false for a continuation and for the last attempt (the sweeper ends it). A continuation gives back the
 * `hop` that `take` moved, so that the redelivery of its message is not taken for a second copy.
 */
export async function releasing<T>(table: "jobs" | "exports", id: string, held: Held, again: boolean, d: Deps, work: () => Promise<T>): Promise<T> {
  try { return await work(); } catch (e) {
    if (again) await settle(table, id, held.attempt, { status: "queued" }, d).catch(() => false);
    else if (!held.claimed) await tries(() => settle(table, id, held.attempt, { hop: held.hop - 1 }, d)).catch(() => false);
    throw e;
  }
}

/**
 * The container is still working: hand the wait to a new queue message. "waiting": nothing more for this delivery to
 * do. "out_of_time": the attempt has had its whole time. A database blip here is not the job's failure: the next
 * delivery checks ownership again. `answer` goes with the message: a finished result whose files are still to be checked.
 */
export async function handOver(table: "jobs" | "exports", id: string, held: Held, d: Deps, answer?: KeptAnswer): Promise<"waiting" | "out_of_time"> {
  // Before `hop` moves: nothing after it may fail, or a redelivery of this message would be taken for a second copy.
  if (d.now() - held.startedMs >= LIMITS.maxJobSec * 1000) return "out_of_time";
  let hop: number | undefined = held.hop + 1;
  try {
    // Only one delivery can move `hop` on, so a message delivered twice does not become two chains.
    if (!(await d.db.passOn(table, id, held.attempt, held.hop))) {
      const row = table === "jobs" ? await d.db.getJob(id) : await d.db.getExport(id);
      // Cancelled or gone: stop the work. Otherwise another delivery or a newer attempt has it.
      if (!row || row.status === "failed") await stopContainer(d, id);
      return "waiting";
    }
  } catch (e) {
    console.error("hand over", id, why(e));
    hop = undefined; // not known whether it was written
  }
  const message = { ...about(table, id), cont: true as const, attempt: held.attempt, ...(hop === undefined ? {} : { hop }), ...(answer ? { answer } : {}) };
  // A queue that refuses is not fatal: the row stops being touched and the sweeper takes over.
  try { await d.enqueue(message, ASK_AGAIN_SEC); } catch (e) { console.error("enqueue", id, why(e)); }
  return "waiting";
}

/**
 * The writes that follow a container's answer. The container is gone by then, so a database that fails here must not
 * cost the work: the answer goes with the next message, which only records it. With no answer to carry, or no time left,
 * the error goes on to `releasing`.
 */
export async function recording<T>(table: "jobs" | "exports", id: string, held: Held, d: Deps, answer: KeptAnswer | undefined, write: () => Promise<T>): Promise<T | "ack"> {
  try { return await write(); } catch (e) {
    if (!answer || (await handOver(table, id, held, d, answer)) !== "waiting") throw e;
    console.error("record", id, why(e));
    return "ack";
  }
}

/** For a read or an idempotent write that must not be lost to one blip after the work has been done. */
export async function tries<T>(work: () => Promise<T>): Promise<T> {
  for (let n = 1; ; n++) {
    try { return await work(); } catch (e) {
      if (n >= 3) throw e;
      await new Promise((r) => setTimeout(r, 200 * n));
    }
  }
}

/**
 * A write after the work. While the claim can still be given back (`releasing`), a blip is left to the queue's redelivery.
 * On the last attempt and on a follow-up message there is nothing to give back, so it is tried again here: otherwise
 * the sweeper would record a timeout instead of what happened.
 */
export const firmly = <T>(held: Held, maxAttempts: number, used: number, work: () => Promise<T>): Promise<T> =>
  held.claimed && used < maxAttempts ? work() : tries(work);

/** Gives back what was taken from the day's allowance. Never fatal: the job's outcome is already written. */
export async function refund(d: Deps, spendId: string | null | undefined): Promise<void> {
  if (spendId) await d.db.unspend(spendId).catch((e) => console.error("refund", spendId, why(e)));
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
  try { await d.stopTask(id); } catch (e) { console.error("stop", id, why(e)); }
}

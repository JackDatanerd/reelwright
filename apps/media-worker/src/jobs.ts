/**
 * One job at a time, addressed by id. Asking for a job that is already running (or has just finished) joins it instead
 * of starting it again, and a caller may give up waiting without stopping the work: the Worker side cannot hold a
 * request open for as long as a long video takes.
 */
export type JobAnswer = { state: "done"; result: unknown } | { state: "pending" } | { state: "busy" };

export function createJobRunner() {
  let current: { id: string; result: Promise<unknown>; finished: boolean; collected: boolean } | null = null;
  let closing = false;
  return {
    /** Takes no new work from now on; a job that is running can still be asked about. */
    close(): void { closing = true; },
    /** Nothing is running, and no finished answer is still waiting to be collected. */
    idle(): boolean { return !current || (current.finished && current.collected); },
    /** `waitMs` null = wait until it is done. */
    async run(id: string, work: () => Promise<unknown>, waitMs: number | null): Promise<JobAnswer> {
      if (current?.id !== id) {
        if (closing || (current && !current.finished)) return { state: "busy" };
        const job = { id, finished: false, collected: false, result: Promise.resolve() as Promise<unknown> };
        current = job; // taken before anything is awaited, so two requests cannot both start
        job.result = work().finally(() => { job.finished = true; });
      }
      const job = current!;
      const done = (result: unknown): JobAnswer => { job.collected = true; return { state: "done", result }; };
      if (waitMs === null) return done(await job.result);
      let timer: NodeJS.Timeout | undefined;
      const waited = new Promise<JobAnswer>((res) => { timer = setTimeout(() => res({ state: "pending" }), waitMs); });
      try {
        const answer = await Promise.race([job.result.then((result): JobAnswer => ({ state: "done", result })), waited]);
        // Only an answer that reaches the caller counts: a wait that gave up leaves it to be collected.
        return answer.state === "done" ? done(answer.result) : answer;
      } finally { clearTimeout(timer); }
    },
  };
}

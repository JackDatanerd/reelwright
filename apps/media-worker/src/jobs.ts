/**
 * One job at a time, addressed by id. Asking for a job that is already running (or has just finished) joins it instead
 * of starting it again, and a caller may give up waiting without stopping the work: the Worker side cannot hold a
 * request open for as long as a long video takes.
 */
export type JobAnswer = { state: "done"; result: unknown } | { state: "pending" } | { state: "busy" };

export function createJobRunner() {
  let current: { id: string; result: Promise<unknown>; finished: boolean } | null = null;
  return {
    /** `waitMs` null = wait until it is done. */
    async run(id: string, work: () => Promise<unknown>, waitMs: number | null): Promise<JobAnswer> {
      if (current?.id !== id) {
        if (current && !current.finished) return { state: "busy" };
        const job = { id, finished: false, result: Promise.resolve() as Promise<unknown> };
        current = job; // taken before anything is awaited, so two requests cannot both start
        job.result = work().finally(() => { job.finished = true; });
      }
      const job = current!;
      if (waitMs === null) return { state: "done", result: await job.result };
      let timer: NodeJS.Timeout | undefined;
      const waited = new Promise<JobAnswer>((res) => { timer = setTimeout(() => res({ state: "pending" }), waitMs); });
      try {
        return await Promise.race([job.result.then((result): JobAnswer => ({ state: "done", result })), waited]);
      } finally { clearTimeout(timer); }
    },
  };
}

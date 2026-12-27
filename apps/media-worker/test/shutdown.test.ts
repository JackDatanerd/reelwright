import { describe, expect, it } from "vitest";
import { createJobRunner } from "../src/jobs";

describe("stopping the container", () => {
  it("is idle only once a job's answer has been collected, and takes no new job while closing", async () => {
    const runner = createJobRunner();
    let finish!: (v: unknown) => void;
    const work = () => new Promise<unknown>((r) => { finish = r; });
    expect(runner.idle()).toBe(true);
    expect((await runner.run("a", work, 0)).state).toBe("pending");
    runner.close();
    expect((await runner.run("b", work, 0)).state).toBe("busy");
    finish(1);
    await new Promise((r) => setTimeout(r, 0));
    expect(runner.idle()).toBe(false);
    expect(await runner.run("a", work, 0)).toEqual({ state: "done", result: 1 });
    expect(runner.idle()).toBe(true);
    expect((await runner.run("c", work, 0)).state).toBe("busy");
  });
});

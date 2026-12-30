// Section 5, round 3.
import { describe, expect, it } from "vitest";
import { ScribeV3Transcriber, applyCommands, checkOperations, chunkWords, createPlanner, isSentenceEnd, resolveOptions } from "../src";
import { sampleProject } from "../../../apps/workers/scripts/plan-cases";

const audio = { data: new Uint8Array([1]), filename: "a.m4a", mimeType: "audio/mp4" };
/** A connection that breaks `after` ms into the wait. */
const breaking = (after: number) => {
  let t = 0;
  return { now: () => t, fetch: (async () => { t += after; throw new TypeError("reset"); }) as unknown as typeof fetch };
};

describe("a broken connection", () => {
  it("is possibly billed when it breaks late, and not when it breaks at once", async () => {
    const scribe = (ms: number) => new ScribeV3Transcriber({ apiKey: "k", ...breaking(ms) }).transcribe({ audio });
    await expect(scribe(60_000)).rejects.toMatchObject({ code: "timeout" });
    await expect(scribe(100)).rejects.toMatchObject({ code: "network" });
    const planner = (ms: number) => createPlanner("anthropic", { apiKey: "k", model: "m", ...breaking(ms) }).plan({ system: "", user: "" });
    await expect(planner(20_000)).rejects.toMatchObject({ code: "lost" });
    await expect(planner(100)).rejects.toMatchObject({ code: "network" });
  });

  it("an unreadable reply comes with what was received", async () => {
    const t = new ScribeV3Transcriber({ apiKey: "k", fetch: (async () => new Response("<html>")) as typeof fetch });
    await expect(t.transcribe({ audio })).rejects.toMatchObject({ code: "bad_response", body: "<html>" });
  });
});

describe("moving several lines", () => {
  const p = sampleProject();
  const ids = p.sequence.map((c) => c.id);
  const run = (...moves: [number, number][]) => {
    const c = checkOperations({ operations: moves.map(([line, to]) => ({ op: "move_line", line, to })) }, p, []);
    if (!c.ok) throw new Error(c.reason);
    const r = applyCommands(p, c.operations);
    return r.project.sequence.map((x) => ids.indexOf(x.id) + 1);
  };
  it("puts each where it was asked to be in the result", () => {
    expect(ids).toHaveLength(4);
    expect(run([1, 3], [2, 4])).toEqual([3, 4, 1, 2]);
    expect(run([2, 4], [1, 3])).toEqual([3, 4, 1, 2]);
    expect(run([3, 1], [4, 2])).toEqual([3, 4, 1, 2]);
    expect(run([1, 4], [2, 3], [3, 2], [4, 1])).toEqual([4, 3, 2, 1]);
    expect(run([1, 4], [2, 4])).toEqual([3, 4, 1, 2]);
    expect(run([1, 3])).toEqual([2, 3, 1, 4]);
  });
});

describe("sentence ends outside Latin punctuation", () => {
  it("are seen", () => {
    for (const t of ["है।", "ماذا؟", "です。", "好！", "نہیں۔", "「はい。」"]) expect(isSentenceEnd(t)).toBe(true);
    const words = ["one", "two।", "three"].map((text, i) => ({ text, start: i * 100, end: i * 100 + 90 }));
    expect(chunkWords(words, resolveOptions({ maxWords: 8, maxChars: 40 })).map((c) => c.index)).toEqual([0, 2]);
  });
});

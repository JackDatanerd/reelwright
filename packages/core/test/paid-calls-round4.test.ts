// Section 5 audit, round 4.
import { describe, expect, it } from "vitest";
import { ScribeV3Transcriber, applyCommands, checkOperations, createPlanner, type Project } from "../src";
import { sampleProject } from "../../../apps/workers/scripts/plan-cases";

const apply = (p: Project, ops: unknown[]) => {
  const checked = checkOperations({ operations: ops }, p, []);
  if (!checked.ok) throw new Error(checked.reason);
  return applyCommands(p, checked.operations);
};
/** Line 2 as a draft leaves it: its id already ends like a moved opening's. */
const hooked = (): Project => {
  const p = sampleProject();
  return { ...p, sequence: p.sequence.map((c, i) => (i === 1 ? { ...c, id: "c-hook-1" } : c)) };
};

describe("a later change to a line that was already moved once", () => {
  it("can still split the sentence that was just moved", () => {
    const r = apply(hooked(), [{ op: "start_with", line: 2, text: "costs 500" }, { op: "split_line", line: 2, text: "500 dollars" }]);
    expect(r.outcomes.map((o) => o.changed)).toEqual([true, true]);
  });
  it("puts a sound where it would on any other line", () => {
    const word = (p: Project) => {
      const r = apply(p, [{ op: "start_with", line: 2, text: "costs 500" }, { op: "add_sound", sound: "hit", at: "after_line", line: 2 }]);
      const anchor = r.project.sfx!.map((s) => s.anchor).find((a) => a.on === "cut")!;
      return anchor.on === "cut" ? r.project.tokens.find((t) => t.id === anchor.wordId)!.text : undefined;
    };
    expect(word(hooked())).toBe(word(sampleProject()));
  });
});

describe("an OpenAI account with no credit", () => {
  const planner = (body: unknown, calls: { n: number }) =>
    createPlanner("openai", { apiKey: "k", model: "gpt-6-luna", retryMs: 0, fetch: async () => { calls.n++; return new Response(JSON.stringify(body), { status: 429 }); } });
  it.each([
    { type: "insufficient_quota", code: "insufficient_quota" },
    { type: "insufficient_quota", code: "credit_balance_exhausted" },
    { code: "project_spend_limit_exceeded" },
  ])("is told apart from a busy one and not asked again (%o)", async (error) => {
    const calls = { n: 0 };
    await expect(planner({ error }, calls).plan({ system: "s", user: "u" })).rejects.toMatchObject({ status: 429, reason: "quota" });
    expect(calls.n).toBe(1);
  });
  it("still retries an ordinary rate limit once", async () => {
    const calls = { n: 0 };
    const failure = await planner({ error: { type: "requests", code: "rate_limit_exceeded" } }, calls).plan({ system: "s", user: "u" }).catch((e) => e);
    expect(failure.reason).toBeUndefined();
    expect(calls.n).toBe(2);
  });
});

describe("the provider's reply", () => {
  it("is handed on as the text that arrived", async () => {
    const body = '{"language_code": "eng",  "words": [], "extra": 1.50}';
    const r = await new ScribeV3Transcriber({ apiKey: "k", fetch: async () => new Response(body) }).transcribe({ audio: { data: new Uint8Array([1]), filename: "a.m4a", mimeType: "audio/mp4" } });
    expect(r.rawText).toBe(body);
  });
});

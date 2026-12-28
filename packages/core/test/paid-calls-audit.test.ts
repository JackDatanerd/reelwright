// Section 5 audit: each test is one finding.
import { describe, expect, it } from "vitest";
import { PlannerError, ScribeV3Transcriber, applyCommands, checkOperations, commandContext, createPlanner, parseScribeResponse, removeTokens, splitClip, type Command, type Project } from "../src";
import { sampleProject } from "../../../apps/workers/scripts/plan-cases";

const templates = [{ id: "bold-pop", name: "Bold pop" }];
const audio = { data: new Uint8Array([1]), filename: "a.m4a", mimeType: "audio/mp4" };
const idOf = (p: Project, text: string) => p.tokens.find((t) => t.text === text)!.id;
const textOf = (p: Project, id: string) => p.tokens.find((t) => t.id === id)!.text;
const apply = (p: Project, ops: unknown[]) => {
  const checked = checkOperations({ operations: ops }, p, templates);
  if (!checked.ok) throw new Error(checked.reason);
  return applyCommands(p, checked.operations);
};
const lines = (p: Project) => { const c = commandContext(p, templates); if (!c.ok) throw new Error(c.reason); return c.context.lines.map((l) => l.text); };
const hit = (line: number): Command => ({ op: "add_sound", sound: "hit", at: "after_line", line });
const anchoredAfter = (p: Project) => { const a = p.sfx!.at(-1)!.anchor; return a.on === "cut" ? textOf(p, a.wordId) : a.on; };

describe("a sound after line N goes at the end of the line or nowhere", () => {
  it("is refused on the last line, whose only cut is inside it", () => {
    let p = sampleProject();
    p = removeTokens(p, "clip-take4", [idOf(p, "and")]);
    const r = apply(p, [hit(4)]);
    expect(r.changed).toBe(false);
    expect(r.outcomes[0]!.why).toContain("no cut after that line");
  });
  it("is refused where the line runs straight on, not placed on an earlier cut", () => {
    let p = sampleProject();
    p = removeTokens(p, "clip-take1", [idOf(p, "here")]);
    p = splitClip(p, "clip-take1", idOf(p, "new"), "c2").project;
    expect(apply(p, [hit(1)]).changed).toBe(false);
  });
  it("still lands on the real end of a line, also after the line was split by the same plan", () => {
    const p = sampleProject();
    expect(anchoredAfter(apply(p, [hit(1)]).project)).toBe("make.");
    const split = apply(p, [{ op: "split_line", line: 2, text: "It costs" }, hit(2)]);
    expect(anchoredAfter(split.project)).toBe("dollars.");
  });
});

describe("new operations", () => {
  it("splits, repeats and cuts one occurrence", () => {
    const p = sampleProject();
    expect(lines(apply(p, [{ op: "split_line", line: 2, text: "It costs" }]).project).slice(1, 3)).toEqual(["They wait, uh, for perfect gear.", "It costs 500 dollars."]);
    expect(lines(apply(p, [{ op: "duplicate_line", line: 1, to: 5 }]).project)[4]).toBe(lines(p)[0]);
    const once = apply(p, [{ op: "cut_words", line: 3, text: "you", occurrence: 1 }]).project;
    expect(lines(once)[2]).toBe(lines(p)[2]!.replace("You ", ""));
    expect(checkOperations({ operations: [{ op: "cut_words", line: 3, text: "you", occurrence: 9 }] }, p, templates).ok).toBe(false);
  });
  it("sets caption choices and takes them away again", () => {
    const set = apply(sampleProject(), [{ op: "set_style", maxWords: 1, highlight: false, popStress: true, color: "#FFD60A" }]).project;
    expect(set.captionStyle).toMatchObject({ maxWords: 1, highlight: false, popStress: true, activeColor: "#ffd60a" });
    const back = apply(set, [{ op: "set_style", maxWords: 0, highlight: true, popStress: false, color: "default" }]).project;
    for (const key of ["maxWords", "highlight", "popStress", "activeColor"]) expect(back.captionStyle).not.toHaveProperty(key);
    expect(checkOperations({ operations: [{ op: "set_style", color: "red" }] }, set, templates).ok).toBe(false);
  });
  it("tells the model the current speeds, effects, sounds and caption choices", () => {
    const p = apply(sampleProject(), [{ op: "set_speed", from: 150, line: 2 }, { op: "set_effect", effect: "punch", on: true, line: 1 }, { op: "set_style", punctuation: "strip" }, hit(1)]).project;
    const c = commandContext(p, templates);
    if (!c.ok) throw new Error(c.reason);
    expect(c.context.lines[0]).toMatchObject({ effects: ["punch"] });
    expect(c.context.lines[1]).toMatchObject({ speed: "150" });
    expect(c.context.settings).toMatchObject({ punctuation: "strip", soundEffects: expect.arrayContaining([{ sound: "hit", at: "on a cut in line 1" }]) });
  });
});

describe("transcriber", () => {
  it("knows an empty account from a refused key or bad audio", async () => {
    for (const [status, body] of [[402, "{}"], [401, '{"detail":{"status":"quota_exceeded"}}']] as const) {
      const t = new ScribeV3Transcriber({ apiKey: "k", fetch: async () => new Response(body, { status }) });
      await expect(t.transcribe({ audio })).rejects.toMatchObject({ reason: "quota" });
    }
  });
  it("says so when the second language was dropped", async () => {
    let n = 0;
    const t = new ScribeV3Transcriber({ apiKey: "k", fetch: async () => (++n === 1 ? new Response("no", { status: 422 }) : Response.json({ words: [{ text: "a", start: 0, end: 1 }] })) });
    expect((await t.transcribe({ audio, mainLanguage: "en", secondaryLanguages: ["sw"] })).warnings.join()).toContain("without it");
  });
  it("keeps words that have one time each, and puts untimed first words where the speech starts", () => {
    expect(parseScribeResponse({ words: [{ text: "a", start: 1 }, { text: "b", start: 2 }] }).words.map((w) => w.startMs)).toEqual([1000, 2000]);
    expect(parseScribeResponse({ words: [{ text: "a" }, { text: "b", start: 30, end: 31 }] }).words[0]).toMatchObject({ startMs: 30_000, endMs: 30_000 });
    expect(() => parseScribeResponse({ words: [{ text: "a" }] })).toThrow(/start or end/);
  });
});

describe("planner adapters", () => {
  const ok = { content: [{ type: "text", text: "{}" }], usage: { input_tokens: 1, output_tokens: 1 } };
  const make = (f: typeof fetch) => createPlanner("anthropic", { apiKey: "k", model: "claude-haiku-5-5", fetch: f, retryMs: 0 });
  it("asks a busy provider once more, and only once", async () => {
    let n = 0;
    await make(async () => (++n === 1 ? new Response("", { status: 529 }) : Response.json(ok))).plan({ system: "s", user: "u" });
    expect(n).toBe(2);
    n = 0;
    await expect(make(async () => (n++, new Response("", { status: 429 }))).plan({ system: "s", user: "u" })).rejects.toBeInstanceOf(PlannerError);
    expect(n).toBe(2);
  });
  it("reports why there is no complete answer", async () => {
    for (const [stop_reason, stopped] of [["max_tokens", "length"], ["refusal", "refused"]] as const) {
      expect((await make(async () => Response.json({ ...ok, stop_reason })).plan({ system: "s", user: "u" })).stopped).toBe(stopped);
    }
  });
  it("tells a timeout apart, and gives OpenAI the same low effort", async () => {
    await expect(make(async () => { throw new DOMException("late", "TimeoutError"); }).plan({ system: "s", user: "u" })).rejects.toMatchObject({ code: "timeout" });
    let body: Record<string, unknown> = {};
    await createPlanner("openai", { apiKey: "k", model: "gpt-6-luna", fetch: async (_u, i) => { body = JSON.parse(i!.body as string); return Response.json({ choices: [{ message: { content: "{}" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }); } }).plan({ system: "s", user: "u" });
    expect(body.reasoning_effort).toBe("low");
  });
});

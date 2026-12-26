import { describe, expect, it } from "vitest";
import { DOCUMENT_LIMITS, ScribeV3Transcriber, addTranscript, applyCommands, buildTokens, checkOperations, createPlanner, emptyProject, parseDocument, parseScribeResponse, serializeDocument, type Project } from "../src";
import { isSentenceEnd } from "../src/lexicon";

const project = (text: string): Project => addTranscript(emptyProject(), "a1", buildTokens({ assetId: "a1", words: text.split(" ").map((t, i) => ({ text: t, startMs: i * 400, endMs: i * 400 + 300 })) })).project;
const saves = (p: Project) => parseDocument(JSON.parse(JSON.stringify(serializeDocument(p)))).ok;
const said = (p: Project) => p.sequence.flatMap((c) => {
  const a = p.tokens.findIndex((t) => t.id === c.firstTokenId), b = p.tokens.findIndex((t) => t.id === c.lastTokenId);
  return p.tokens.slice(a, b + 1).filter((t) => t.kind === "word" && !c.removed.includes(t.id)).map((t) => t.text);
}).join(" ");

describe("a word longer than a project can hold", () => {
  const long = "x".repeat(300);
  it("is shortened, also for a transcript stored before this rule", () => {
    expect(saves(project(`see ${long}`))).toBe(true);
    const old = [{ id: "a1-w0", assetId: "a1", kind: "word" as const, start: 0, end: 300, text: long }];
    const p = addTranscript(emptyProject(), "a1", old).project;
    expect([...p.tokens[0]!.text!]).toHaveLength(DOCUMENT_LIMITS.maxWordChars);
    expect(saves(p)).toBe(true);
  });
});

describe("dotted initialisms", () => {
  it("end a sentence only before a capital", () => {
    expect(isSentenceEnd("U.S.", "economy")).toBe(false);
    expect(isSentenceEnd("p.m.", "Then")).toBe(true);
    expect(isSentenceEnd("p.m.")).toBe(true);
    expect(isSentenceEnd("done.", "and")).toBe(true);
  });
});

describe("commands", () => {
  const run = (p: Project, operations: unknown[]) => {
    const c = checkOperations({ operations }, p, []);
    if (!c.ok) throw new Error(c.reason);
    return applyCommands(p, c.operations);
  };
  it("matches a quote across a lone dash", () => {
    expect(said(run(project("we — go home"), [{ op: "cut_words", line: 1, text: "we go" }]).project)).toBe("home");
  });
  it("can still find a line an earlier change split", () => {
    const r = run(project("First thing here. Why do this now? Never stop doing it."), [{ op: "start_with", line: 1, text: "Why do" }, { op: "start_with", line: 1, text: "Never stop" }]);
    expect(r.outcomes.map((o) => o.changed)).toEqual([true, true]);
    expect(said(r.project)).toBe("Never stop doing it. Why do this now? First thing here.");
  });
});

describe("provider requests", () => {
  const ok = () => Response.json({ language_code: "en", words: [] });
  const audio = { data: new Uint8Array([1]), filename: "a.m4a", mimeType: "audio/mp4" };
  const sent = async (status: number) => {
    const forms: FormData[] = [];
    const t = new ScribeV3Transcriber({ apiKey: "k", fetch: async (_u, init) => { forms.push(init!.body as FormData); return forms.length === 1 && status ? new Response("no", { status }) : ok(); } });
    await t.transcribe({ audio, mainLanguage: "en", secondaryLanguages: ["sw", "en"] });
    return forms.map((f) => f.getAll("secondary_language_codes"));
  };
  it("sends the other languages, and goes on without them if they are refused", async () => {
    expect(await sent(0)).toEqual([["sw"]]);
    expect(await sent(422)).toEqual([["sw"], []]);
    await expect(sent(401)).rejects.toThrow(/401/);
  });
  it("calls a timeout while reading the reply a network error", async () => {
    const body = new ReadableStream({ start: (c) => c.error(new DOMException("late", "TimeoutError")) });
    const t = new ScribeV3Transcriber({ apiKey: "k", fetch: async () => new Response(body) });
    await expect(t.transcribe({ audio })).rejects.toMatchObject({ code: "network" });
  });
  it("warns about a language only when the main one was chosen", () => {
    expect(parseScribeResponse({ language_code: "en", words: [] }, { secondaryLanguages: ["sw"] }).warnings).toEqual(["transcript contains no words"]);
    expect(parseScribeResponse({ language_code: "fr", words: [] }, { mainLanguage: "en" }).warnings).toHaveLength(2);
  });
  it("asks Haiku 5.5 for low effort", async () => {
    let body: any;
    const p = createPlanner("anthropic", { apiKey: "k", model: "claude-haiku-5-5", fetch: async (_u, init) => { body = JSON.parse(init!.body as string); return Response.json({ content: [{ type: "text", text: "{}" }], usage: { input_tokens: 1, output_tokens: 1 } }); } });
    await p.plan({ system: "s", user: "u" });
    expect(body.output_config).toEqual({ effort: "low" });
  });
});

describe("words without timing", () => {
  it("are kept beside their neighbour, with a warning", () => {
    const r = parseScribeResponse({ words: [{ text: "one", start: 1, end: 2 }, { text: "two", start: null, end: null }, { text: "three", end: 4 }, { text: "(laughs)", type: "audio_event" }] });
    expect(r.words.map((w) => [w.text, w.startMs, w.endMs])).toEqual([["one", 1000, 2000], ["two", 2000, 2000], ["three", 4000, 4000]]);
    expect(r.audioEvents).toEqual([]);
    expect(r.warnings).toEqual(["2 words came without timing, so check where the captions fall"]);
  });
  it("are refused when no word has any", () => {
    expect(() => parseScribeResponse({ words: [{ text: "one" }] })).toThrow("no word has a start or end time");
  });
});

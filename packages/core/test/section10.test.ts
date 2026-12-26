import { describe, expect, it } from "vitest";
import * as C from "../src";

const talk = (text: string, step = 300) =>
  C.addTranscript(C.emptyProject(), "a", C.buildTokens({ assetId: "a", words: text.split(" ").map((t, i) => ({ text: t, startMs: i * step, endMs: i * step + step - 50 })) })).project;
const texts = (p: C.Project, o?: C.CaptionOptions) => C.deriveCaptions(p, o).map((c) => c.text);
const srt = (body: string, ms = 60_000) => C.addPastedCues(C.emptyProject(), "a", body, ms);
const THREE = "1\n00:00:00,000 --> 00:00:02,000\nhello there friends\n\n2\n00:00:09,000 --> 00:00:11,000\num today we cook\n\n3\n00:00:20,000 --> 00:00:22,000\nso lets begin now\n";
const id = (p: C.Project, text: string) => p.tokens.find((t) => t.text === text)!.id;

describe("pasted captions", () => {
  it("cutting the first word of a cue never glues it to the one before", () => {
    const { project } = srt(THREE);
    const after = C.removeTokens(project, "clip-a", [id(project, "um"), id(project, "so")]);
    expect(texts(after)).toEqual(["hello there friends", "today we cook", "lets begin now"]);
  });
  it("applies the template's limits inside a long cue, and stays exportable", () => {
    const words = Array.from({ length: 130 }, (_, i) => `word${i}`).join(" ");
    const { project } = srt(`1\n00:00:00,000 --> 00:00:50,000\n${words}\n`);
    const options = { maxWords: 3, maxChars: 30 };
    expect(Math.max(...C.deriveCaptions(project, options).map((c) => c.words.length))).toBeLessThanOrEqual(3);
    const plan = C.buildExportPlan(project, options);
    expect(plan.ok && C.parseExportPlan(JSON.parse(JSON.stringify(plan.plan))) !== null).toBe(true);
  });
  it("decodes subtitle entities and drops dialogue dashes and music notes", () => {
    const { project } = srt("WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nsalt &amp; pepper &#39;n&#x27;\n\n00:00:03.000 --> 00:00:05.000\n- ♪ yes\n");
    expect(project.tokens.filter((t) => t.kind === "word").map((t) => t.text)).toEqual(["salt", "&", "pepper", "'n'", "yes"]);
  });
  it("is refused when the result could not be saved", () => {
    const stamp = (n: number) => new Date(n).toISOString().slice(11, 23).replace(".", ",");
    const cues = Array.from({ length: 2000 }, (_, i) => `${stamp(i * 1000)} --> ${stamp(i * 1000 + 700)}\n${"abcdefghijklmno ".repeat(10)}\n`).join("\n");
    // One paste cannot fill a project by itself; several can.
    let p = C.emptyProject();
    let r = C.addPastedCues(p, "0f8fad5b-d9cb-469f-a165-70867728950e", cues, 2_000_000);
    for (let i = 1; r.changed && i < 10; i++) {
      p = r.project;
      r = C.addPastedCues(p, `0f8fad5b-d9cb-469f-a165-70867728950${i}`, cues, 2_000_000);
    }
    expect([r.changed, r.problem]).toEqual([false, "project_full"]);
    expect(r.project).toBe(p);
    expect(C.saveProblem(p)).toBeNull();
  });
  it("does not pre-cut at guessed times", () => {
    const { project } = srt(THREE);
    expect(C.suggestCleanup(project).every((s) => s.estimated)).toBe(true);
  });
});

describe("captions", () => {
  it("join joins, even past the limit, and split puts it back", () => {
    const p = talk("alpha bravo charlie delta echo foxtrot golf hotel");
    const o = { maxWords: 3, maxChars: 40 };
    const before = texts(p, o);
    const second = C.deriveCaptions(p, o)[1]!;
    const joined = C.mergeCaption(p, "clip-a", second.firstTokenId, o).project;
    expect(texts(joined, o)).toEqual([`${before[0]} ${before[1]}`, ...before.slice(2)]);
    const back = C.splitCaption(joined, "clip-a", second.firstTokenId, o).project;
    expect(back.tokens).toEqual(p.tokens);
  });
  it("a break you set survives cutting its first word", () => {
    let p = talk("aa bb cc dd ee");
    p = C.splitCaption(p, "clip-a", "a-w2").project;
    p = C.mergeCaption(C.splitCaption(p, "clip-a", "a-w3").project, "clip-a", "a-w3").project;
    expect(texts(C.removeTokens(p, "clip-a", ["a-w2"]))).toEqual(["aa bb", "dd ee"]);
  });
  it("a hidden word is speech, not a pause, and the silence around it still counts", () => {
    const hidden = C.setCaptionHidden(talk("one two three", 600), ["a-w1"], true);
    expect(texts(hidden.project)).toEqual(["one three"]);
    expect(C.setCaptionHidden(hidden.project, ["a-w1"], false).project.tokens).toEqual(talk("one two three", 600).tokens);
  });
  it("never highlights a cut word in the padding around the cut", () => {
    const p = C.removeTokens(talk("aa bb cc dd"), "clip-a", ["a-w1"]);
    const ix = C.buildSourceIndex(C.scriptItems(p), "clipId");
    expect(C.wordAtSource(ix, "clip-a", C.createTimeMap(p).segments[0]!.srcEnd - 1)!.text).toBe("aa");
  });
});

describe("words", () => {
  it("cannot be made too long to save", () => {
    const p = talk("one two");
    expect(C.tryEditWord(p, "a-w1", "x".repeat(101))).toMatchObject({ changed: false, error: "too_long" });
    expect(C.tryEditWord(p, "a-w1", "x".repeat(100)).changed).toBe(true);
    expect(C.buildTokens({ assetId: "a", words: [{ text: "y".repeat(300), startMs: 0, endMs: 100 }] })[0]!.text).toHaveLength(100);
  });
  it("can be added into silence shared by two clips without breaking them", () => {
    let p = C.addTranscript(C.emptyProject(), "a", C.buildTokens({ assetId: "a", words: [{ text: "one", startMs: 0, endMs: 300 }, { text: "two", startMs: 450, endMs: 800 }] })).project;
    p = C.createClip(C.deleteClip(p, "clip-a"), { id: "c1", firstTokenId: "a-w0", lastTokenId: "a-w0" });
    p = C.createClip(p, { id: "c2", firstTokenId: "a-w1", lastTokenId: "a-w1" });
    p = { ...p, sequence: p.sequence.map((c) => (c.id === "c1" ? { ...c, spanEnd: 340 } : { ...c, spanStart: 340 })) };
    const r = C.insertWord(p, "c1", { id: C.newWordId(p, "a"), afterTokenId: "a-w0", text: "hm" });
    expect(C.validateProject(r.project)).toEqual([]);
    expect(texts(r.project)).toEqual(["one hm", "two"]);
  });
});

describe("spelling from a paste", () => {
  it("corrects the take that was kept", () => {
    const p = C.removeTokens(talk("my name is Kimany okay my name is Kimany"), "clip-a", ["a-w0", "a-w1", "a-w2", "a-w3", "a-w4"]);
    expect(C.reviewSpelling(p, "my name is Kimani").changes.map((c) => c.tokenId)).toContain("a-w8");
    expect(C.reviewSpelling(p, "my name is Kimani").changes.every((c) => c.tokenId !== "a-w3")).toBe(true);
  });
  it("offers misheard words as replacements", () => {
    const r = C.reviewSpelling(talk("we went to there house with Jerry today"), "we went too their house with Njeri today");
    expect(r.changes.map((c) => [c.from, c.to, c.kind])).toEqual([["to", "too", "replacement"], ["there", "their", "replacement"], ["Jerry", "Njeri", "replacement"]]);
    expect([r.extra, r.missing]).toEqual([[], []]);
  });
});

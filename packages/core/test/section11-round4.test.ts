import { describe, expect, it } from "vitest";
import * as C from "../src";

const build = (text: string) => {
  const tokens = C.buildTokens({ assetId: "a1", words: text.split(" ").map((w, i) => ({ text: w, startMs: i * 300, endMs: i * 300 + 280 })) });
  return C.createClip({ ...C.emptyProject(), tokens }, { id: "c1", firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id });
};
const sentences = (p: C.Project) => C.sentencesOf(p).map((s) => s.words.map((w) => w.text).join(" "));
const words = (p: C.Project, from: number, to: number) => p.tokens.filter((t) => t.kind === "word").slice(from, to).map((t) => t.id);
const draft = (p: C.Project) => C.applyDraft(p, "a1", { kind: "no_face" }).project;

describe("a sentence end that is cut away", () => {
  it("still ends the sentence, for hooks and captions", () => {
    const p = draft(build("my channel um. Why do tyres wear out? Check them weekly."));
    expect(sentences(p)).toEqual(["my channel", "Why do tyres wear out?", "Check them weekly."]);
    expect(C.suggestHooks(p).map((h) => h.text)).toContain("Why do tyres wear out?");
    expect(C.deriveCaptions(p).map((c) => c.text)[0]).toBe("my channel");
    expect(C.sentencesOf(p).every((s) => s.whole)).toBe(true);
  });
  it("also when a filler follows the word that ended it", () => {
    const p = build("my channel um. uh Why do tyres wear out?");
    expect(sentences(C.removeTokens(p, "c1", words(p, 2, 4)))[0]).toBe("my channel");
  });
  it("also when the line is split there", () => {
    let p = build("I love my old channel um. Why do tyres wear out?");
    p = C.removeTokens(p, "c1", words(p, 5, 6));
    const split = C.splitClip(p, "c1", words(p, 6, 7)[0]!, "c2");
    expect(split.changed).toBe(true);
    expect(C.sentencesOf(split.project).map((s) => [s.whole, s.runsOn ?? false])).toEqual([[true, false], [true, false]]);
  });
  it("leaves two half sentences spliced by a cut as one", () => {
    const p = build("I think we should wait. but honestly you should go.");
    expect(sentences(C.removeTokens(p, "c1", words(p, 2, 7)))).toEqual(["I think you should go."]);
  });
});

describe("words that only sound like fillers", () => {
  it("are kept in other languages and offered in English and Swahili", () => {
    const p = build("Er kommt um acht Uhr. uh");
    const german = { ...p, tokens: C.protectRealWords(p.tokens, "deu") };
    expect(C.suggestCleanup(german).map((s) => s.text)).toEqual(["uh"]);
    for (const lang of ["eng", "sw", null]) expect(C.protectRealWords(p.tokens, lang).some((t) => t.keep)).toBe(false);
  });
  it("survive saving and loading", () => {
    const p = build("um");
    const kept = { ...p, tokens: C.protectRealWords(p.tokens, "por") };
    const parsed = C.parseDocument(C.serializeDocument(kept));
    expect(parsed.ok && parsed.project.tokens[0]!.keep).toBe("language");
    expect(C.unknownFields(C.serializeDocument(kept))).toEqual([]);
  });
});

describe("declined suggestions", () => {
  const p = () => {
    const tokens = C.buildTokens({ assetId: "a1", words: [["One", 0], ["um", 600], ["two.", 1200], ["Three.", 4000]].map(([text, at]) => ({ text: text as string, startMs: at as number, endMs: (at as number) + 280 })) });
    return C.createClip({ ...C.emptyProject(), tokens }, { id: "c1", firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id });
  };
  it("are remembered, and the draft leaves them alone", () => {
    const start = p();
    const all = C.suggestCleanup(start, new Set(C.suggestCleanup(start).map((s) => s.id)));
    let picked = new Map<string, boolean>();
    for (const s of all) picked = C.pickSuggestion(picked, s, false);
    const kept = C.keepDeclined(start, C.declinedSuggestions(picked, all));
    expect(C.suggestCleanup(kept)).toEqual([]);
    expect(draft(kept).sequence).toEqual(kept.sequence);
    expect(C.keptFillers(kept)).toBe(1);
    expect(C.suggestCleanup(C.offerKeptFillers(kept)).map((s) => s.text)).toContain("um");
  });
});

describe("quoted speech", () => {
  it("does not make its first word a name, while a quoted name stays one", () => {
    const names = (t: string) => C.suggestEmphasis(build(t)).filter((s) => s.reason === "name").map((s) => s.text);
    expect(names('He shouted "Stop right there."')).toEqual([]);
    expect(names('He shouted "Stop!" at me')).toEqual([]);
    expect(names('We drove to "Nakuru" today')).toEqual(['"Nakuru"']);
  });
});

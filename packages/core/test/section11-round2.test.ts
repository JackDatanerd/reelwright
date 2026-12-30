import { describe, expect, it } from "vitest";
import * as C from "../src";
import { S, speech } from "./speech";

const id = (p: C.Project, w: string) => p.tokens.find((t) => t.text === w)!.id;
const whole = (p: C.Project) => C.sentencesOf(p).filter((s) => s.whole).map((s) => s.words.map((w) => w.text).join(" "));

/** "Why do people never | save money early?" as its own two lines, between two whole ones. */
function halved(): C.Project {
  let p = speech([...S("Hello there friends."), 500, ...S("Why do people never save money early?"), 500, ...S("Okay bye now.")]);
  p = C.splitClip(p, "c1", id(p, "save"), "c2").project;
  return C.splitClip(p, "c2", id(p, "Okay"), "c3").project;
}

describe("half a sentence is not a hook", () => {
  const rest = ["Hello there friends.", "Okay bye now."];
  it("when the halves are apart", () => {
    const p = C.reorderClip(halved(), "c2", 2).project;
    expect(whole(p)).toEqual(rest);
    expect(C.suggestHooks(p)).toEqual([]);
  });
  it("when the second half is deleted", () => {
    const p = C.rippleDeleteClip(halved(), "c2").project;
    expect(whole(p)).toEqual(rest);
    expect(C.suggestHooks(p)).toEqual([]);
  });
  it("when the first half is deleted", () => {
    const p = C.rippleDeleteClip(halved(), "c1").project;
    expect(whole(p)).toEqual(["Okay bye now."]);
  });
  it("but a sentence with words cut from it is still whole", () => {
    const p = speech([...S("Hello there friends."), 500, ...S("Why do people never save money early?")]);
    const q = C.removeTokens(p, "c1", [id(p, "Why"), id(p, "early?")]);
    expect(whole(q)).toEqual(["Hello there friends.", "do people never save money"]);
  });
  it("and so is one whose cut words are in the other half's line", () => {
    const p = halved();
    const q = C.rippleDeleteClip(C.removeTokens(p, "c2", ["save", "money", "early?"].map((w) => id(p, w))), "c2").project;
    // The line that held the cuts is gone, and the cuts with it: those words are now simply missing.
    expect(whole(q)).toEqual(["Hello there friends.", "Okay bye now."]);
    const kept = C.removeTokens(p, "c2", ["save", "money", "early?"].map((w) => id(p, w)));
    expect(whole(kept)).toContain("Why do people never");
  });
});

describe("a line with every word cut", () => {
  const project = () => {
    const p = speech(["Um.", 900, ...S("We are here.")]);
    return C.splitClip(p, "c1", id(p, "We"), "c2").project;
  };
  const silence = (p: C.Project) => C.createTimeMap(p).segments.filter((s) => s.clipId === "c1").reduce((n, s) => n + s.srcEnd - s.srcStart, 0);
  it("is offered for shortening, and the draft shortens it", () => {
    const pause = C.suggestCleanup(project()).find((s) => s.kind === "pause" && s.clipId === "c1")!;
    expect(pause.toMs).toBeLessThanOrEqual(C.TIGHT_PAUSE_MS);
    expect(silence(C.applyDraft(project(), "a", { kind: "tall" }).project)).toBeLessThanOrEqual(C.TIGHT_PAUSE_MS);
  });
  it("can be given its full length back", () => {
    const p = project();
    const cut = C.applyCleanup(p, C.suggestCleanup(p));
    const gap = cut.sequence[0]!.tightened![0]!;
    expect(silence(C.restorePause(cut, "c1", gap))).toBeGreaterThan(800);
  });
  it("leaves footage that never had a word alone", () => {
    const [stretch] = C.quietStretches(speech([900]).tokens, new Set());
    expect(C.tightHole(stretch!)).toBeNull();
  });
});

describe("the clean-up list remembers what was declined", () => {
  it("when keeping a filler splits the pause around it", () => {
    const p = speech([...S("one"), 800, "um", 800, ...S("two.")]);
    const merged = C.suggestCleanup(p).find((s) => s.kind === "pause")!;
    const filler = C.suggestCleanup(p).find((s) => s.kind === "filler")!;
    const picked = C.pickSuggestion(C.pickSuggestion(new Map(), merged, false), filler, false);
    const parts = C.suggestCleanup(p, new Set([filler.id])).filter((s) => s.kind === "pause");
    expect(parts).toHaveLength(2);
    expect(parts.map((s) => C.suggestionTicked(picked, s))).toEqual([false, false]);
  });
  it("keeps a guessed time unticked until all of it is asked for", () => {
    const s: C.CleanupSuggestion = { id: "p", kind: "pause", clipId: "c1", tokenIds: ["a", "b"], text: "", srcMs: 0, fromMs: 900, toMs: 250, estimated: true };
    expect(C.suggestionTicked(new Map(), s)).toBe(false);
    expect(C.suggestionTicked(new Map([["c1:a", true]]), s)).toBe(false);
    expect(C.suggestionTicked(C.pickSuggestion(new Map(), s, true), s)).toBe(true);
  });
});

describe("keyword suggestions", () => {
  it("leave out words hidden from the captions", () => {
    let p = speech(S("we met Sarah at 5 today"));
    p = { ...p, tokens: p.tokens.map((t) => (t.text === "Sarah" || t.text === "5" ? { ...t, captionHidden: true } : t)) };
    expect(C.suggestEmphasis(p)).toEqual([]);
  });
  it("leave out drawn-out fillers", () => {
    expect(C.suggestEmphasis(speech(S("uhmm so uhmm we uhmm go")))).toEqual([]);
  });
});

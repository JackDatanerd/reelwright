import { describe, expect, it } from "vitest";
import { createClip, createTimeMap, deriveCaptions, deriveClipCaptions, duplicateClip, removeTokens, type Project } from "../src";
import { S, speech, texts } from "./speech";

const flag = (p: Project, id: string, f: "force" | "forbid"): Project => ({ ...p, tokens: p.tokens.map((t) => (t.id === id ? { ...t, break: f } : t)) });

describe("derived captions", () => {
  it("start at the first word start and end at the last word end (source and timeline)", () => {
    const p = speech(S("hello brave new world"));
    const [c] = deriveCaptions(p, { exact: true });
    const w = p.tokens.filter((t) => t.kind === "word");
    expect(c!.text).toBe("hello brave new world");
    expect(c!.srcStart).toBe(w[0]!.start);
    expect(c!.srcEnd).toBe(w[3]!.end);
    expect(c!.start).toBe(w[0]!.start);
    expect(c!.end).toBe(w[3]!.end);
    expect(c!.hold).toBe(0);
  });

  it("holds up to 250 ms, never into the next caption and never past the clip", () => {
    const p = speech([...S("one two three"), 100, ...S("four five six seven eight nine")], "a");
    const c = deriveCaptions(p, { maxWords: 3 });
    for (let i = 0; i < c.length; i++) {
      expect(c[i]!.hold).toBeLessThanOrEqual(250);
      if (i + 1 < c.length) expect(c[i]!.end).toBeLessThanOrEqual(c[i + 1]!.start);
    }
    // 100 ms of silence before "four": the first caption can only hold for 100 ms
    expect(c[0]!.hold).toBe(100);
    // The last caption ends where the clip ends: no hold beyond it
    const tm = createTimeMap(p);
    expect(c[c.length - 1]!.end).toBeLessThanOrEqual(tm.clipEnd("c1"));
  });

  it("Exact switch removes all hold", () => {
    const p = speech([...S("one two"), 600, ...S("three four")]);
    expect(deriveCaptions(p).some((c) => c.hold > 0)).toBe(true);
    expect(deriveCaptions(p, { exact: true }).every((c) => c.hold === 0 && c.end === c.wordEnd)).toBe(true);
  });

  it("is derived: calling it does not change the project, and template limits never touch stored flags", () => {
    const base = flag(speech(S("one two three four five six")), "a-w3", "force");
    const before = JSON.stringify(base);
    deriveCaptions(base, { maxWords: 1 });
    deriveCaptions(base, { maxWords: 8, maxChars: 80 });
    expect(JSON.stringify(base)).toBe(before);
    // The user's break holds under both templates (acceptance test 4)
    for (const o of [{ maxWords: 1 }, { maxWords: 8, maxChars: 80 }]) {
      expect(deriveCaptions(base, o).some((c) => c.firstTokenId === "a-w3")).toBe(true);
    }
  });
});

describe("cuts", () => {
  it("cut words disappear from captions and neighbours join up on the timeline", () => {
    const base = speech(S("we really truly love it"));
    const p = removeTokens(base, "c1", ["a-w1", "a-w2"]);
    const [c] = deriveCaptions(p, { exact: true });
    expect(c!.text).toBe("we love it");
    const tm = createTimeMap(p);
    expect(c!.end).toBe(tm.duration);
  });

  it("measures a pause on the timeline: cutting the silence too removes the pause break", () => {
    // w0, gap 300, w1 (cut), gap 300, w2: if both gaps stay, 600 ms of silence separates survivors
    const base = speech([...S("alpha"), 300, ...S("beta"), 300, ...S("gamma")]);
    const gaps = base.tokens.filter((t) => t.kind === "gap" && t.start > 0).map((t) => t.id);
    expect(gaps).toHaveLength(2);
    const keepGaps = removeTokens(base, "c1", ["a-w1"]);
    expect(deriveCaptions(keepGaps).map((c) => c.startReason)).toEqual(["clip_start", "pause"]);
    const cutGaps = removeTokens(base, "c1", ["a-w1", ...gaps]);
    expect(texts(deriveCaptions(cutGaps))).toEqual(["alpha gamma"]);
  });

  it("a cut word's break flag applies to the next surviving word at display time; storage is not moved", () => {
    const base = flag(speech(S("one two three four five")), "a-w2", "force");
    const p = removeTokens(base, "c1", ["a-w2"]);
    expect(texts(deriveCaptions(p))).toEqual(["one two", "four five"]);
    expect(p.tokens.find((t) => t.id === "a-w3")!.break).toBeUndefined();
    expect(p.tokens.find((t) => t.id === "a-w2")!.break).toBe("force");
    // restoring the word brings the break back to where it was stored
    expect(texts(deriveCaptions({ ...p, sequence: p.sequence.map((c) => ({ ...c, removed: [] })) }))).toEqual(["one two", "three four five"]);
  });

  it("a break stays when the word that started the caption is cut, unless the next word was explicitly joined", () => {
    let p = flag(speech(S("one two three four five")), "a-w2", "force");
    p = flag(p, "a-w3", "forbid");
    p = removeTokens(p, "c1", ["a-w2"]);
    expect(texts(deriveCaptions(p))).toEqual(["one two", "four five"]);
    p = { ...p, tokens: p.tokens.map((t) => (t.id === "a-w3" ? { ...t, joined: true as const } : t)) };
    expect(texts(deriveCaptions(p))).toEqual(["one two four five"]);
  });

  it("hidden words are skipped but their flags carry like cut words", () => {
    let p = speech(S("one two three four"));
    p = { ...p, tokens: p.tokens.map((t) => (t.id === "a-w1" ? { ...t, captionHidden: true, break: "force" as const } : t)) };
    expect(texts(deriveCaptions(p))).toEqual(["one", "three four"]);
  });
});

describe("clips", () => {
  it("a reused line gives each clip its own captions and cuts", () => {
    let p = speech(S("one two three four five six"));
    p = duplicateClip(p, "c1", "c2");
    p = removeTokens(p, "c2", ["a-w1"]);
    expect(texts(deriveClipCaptions(p, "c1"))).toEqual(["one two three four five six"]);
    expect(texts(deriveClipCaptions(p, "c2"))).toEqual(["one three four five six"]);
  });

  it("captions never cross a clip boundary, and follow sequence order on the timeline", () => {
    let p = speech(S("one two three four five six"));
    p = createClip(p, { id: "c2", firstTokenId: "a-w0", lastTokenId: "a-w1" });
    const all = deriveCaptions(p);
    expect(all.map((c) => c.clipId)).toEqual(["c1", "c2"]);
    expect(all[1]!.start).toBeGreaterThanOrEqual(all[0]!.end);
    expect(all[1]!.startReason).toBe("clip_start");
  });
});

import { describe, expect, it } from "vitest";
import { addTranscript, buildSourceIndex, createClip, emptyProject, neighbourWord, removeTokens, scriptItems, tryEditWord, wordAtSource, type Project } from "../src";
import { S, speech } from "./speech";

const p0 = (): Project => speech([...S("so today"), 600, ...S("we talk"), 100, ...S("about money")]);

describe("scriptItems", () => {
  it("lists every token of every clip in order, with times and no invented text on gaps", () => {
    const p = p0();
    const items = scriptItems(p);
    expect(items.map((i) => (i.kind === "word" ? i.text : "·"))).toEqual(["so", "today", "·", "we", "talk", "about", "money"]);
    expect(items[0]).toMatchObject({ tokenId: "a-w0", clipId: "c1", assetId: "a", start: 0 });
    expect(items.every((i) => i.kind === "word" || i.text === "")).toBe(true);
    expect(new Set(items.map((i) => i.key)).size).toBe(items.length);
  });
  it("marks removed, estimated, realign-failed and low-confidence words", () => {
    let p = p0();
    p = removeTokens(p, "c1", ["a-w1"]);
    p = { ...p, tokens: p.tokens.map((t) => (t.id === "a-w0" ? { ...t, conf: 0.2, estimated: true } : t.id === "a-w3" ? { ...t, timingFlag: "realign_failed" as const } : t)) };
    const items = scriptItems(p);
    const by = (id: string) => items.find((i) => i.tokenId === id)!;
    expect(by("a-w1").removed).toBe(true);
    expect(by("a-w0")).toMatchObject({ lowConfidence: true, estimated: true, removed: false });
    expect(by("a-w3").timingFlag).toBe(true);
    expect(by("a-w2").lowConfidence).toBe(false);
  });
  it("shows only clip ranges, and a reused line once per clip with distinct keys", () => {
    let p = p0();
    p = createClip(p, { id: "c2", firstTokenId: "a-w0", lastTokenId: "a-w1" });
    const items = scriptItems(p);
    expect(items.filter((i) => i.tokenId === "a-w0").map((i) => i.clipId)).toEqual(["c1", "c2"]);
    expect(new Set(items.map((i) => i.key)).size).toBe(items.length);
    expect(scriptItems(emptyProject())).toEqual([]);
  });
});

describe("wordAtSource", () => {
  const p = p0();
  const items = scriptItems(p);
  const ix = buildSourceIndex(items);
  const w = (id: string) => items.find((i) => i.tokenId === id)!;
  it("finds the word that is playing", () => {
    for (const word of items.filter((i) => i.kind === "word")) {
      expect(wordAtSource(ix, "a", word.start)?.tokenId).toBe(word.tokenId);
      expect(wordAtSource(ix, "a", word.end - 1)?.tokenId).toBe(word.tokenId);
    }
  });
  it("lights nothing before the first word's start only if it is before it, and nothing inside a gap token", () => {
    const gap = items.find((i) => i.kind === "gap")!;
    expect(wordAtSource(ix, "a", gap.start + 1)).toBeNull();
    expect(wordAtSource(ix, "a", gap.end - 1)).toBeNull();
    expect(wordAtSource(ix, "a", gap.end)?.text).toBe("we");
  });
  it("keeps the previous word lit through silence too short to be a gap token", () => {
    const talk = w("a-w3");
    const about = w("a-w4");
    expect(about.start - talk.end).toBeLessThan(200);
    expect(wordAtSource(ix, "a", talk.end + 50)?.text).toBe("talk");
  });
  it("is empty for unknown assets and negative times", () => {
    expect(wordAtSource(ix, "zzz", 100)).toBeNull();
    expect(wordAtSource(ix, "a", -5)).toBeNull();
  });
  it("agrees with a linear scan on every millisecond", () => {
    const words = items.filter((i) => i.kind === "word");
    const gaps = items.filter((i) => i.kind === "gap");
    const last = items[items.length - 1]!.end;
    for (let ms = 0; ms <= last + 50; ms += 7) {
      const prev = [...words].reverse().find((x) => x.start <= ms);
      const inGap = gaps.some((g) => g.start <= ms && ms < g.end && prev !== undefined && g.start >= prev.end);
      const expected = prev === undefined || inGap ? null : prev.tokenId;
      expect(wordAtSource(ix, "a", ms)?.tokenId ?? null, `ms=${ms}`).toBe(expected);
    }
  });
  it("keeps assets apart", () => {
    const a = speech(S("one two"), "a");
    const b = speech(S("three four"), "b");
    const both = addTranscript(a, "b", b.tokens).project;
    const x = buildSourceIndex(scriptItems(both));
    expect(wordAtSource(x, "a", 10)?.text).toBe("one");
    expect(wordAtSource(x, "b", 10)?.text).toBe("three");
  });
});

describe("neighbourWord", () => {
  const items = scriptItems(p0());
  it("skips gaps and stops at the ends", () => {
    const today = items.find((i) => i.text === "today")!;
    expect(neighbourWord(items, today.key, 1)?.text).toBe("we");
    expect(neighbourWord(items, today.key, -1)?.text).toBe("so");
    expect(neighbourWord(items, items[0]!.key, -1)).toBeNull();
    expect(neighbourWord(items, items[items.length - 1]!.key, 1)).toBeNull();
    expect(neighbourWord(items, "nope", 1)).toBeNull();
  });
});

describe("tryEditWord", () => {
  it("changes only the text and says nothing was wrong", () => {
    const p = p0();
    const r = tryEditWord(p, "a-w1", "Today,");
    expect(r.changed).toBe(true);
    expect(r.error).toBeUndefined();
    expect(r.project.tokens.find((t) => t.id === "a-w1")).toMatchObject({ text: "Today,", start: p.tokens.find((t) => t.id === "a-w1")!.start });
  });
  it("explains refusals instead of throwing", () => {
    const p = p0();
    expect(tryEditWord(p, "a-w1", "  ")).toMatchObject({ changed: false, error: "empty" });
    expect(tryEditWord(p, "a-w1", "two words")).toMatchObject({ changed: false, error: "spaces" });
    expect(tryEditWord(p, "nope", "x")).toMatchObject({ changed: false, error: "unknown_word" });
    const gap = p.tokens.find((t) => t.kind === "gap")!;
    expect(tryEditWord(p, gap.id, "x")).toMatchObject({ changed: false, error: "not_a_word" });
    expect(tryEditWord(p, "a-w1", "today").project).toBe(p); // unchanged text: same object, history ignores it
  });
});

import { buildTokens, createClip, restoreTokens, scriptItems, type Project } from "@reelwright/core";
import { describe, expect, it } from "vitest";
import { cutRange, cutRunAround, cutWordCount, rangeOf, restoreAllCuts, restoreCutAt } from "../lib/cuts";
import { emptyProject } from "../lib/editor";

// Words 0-300, 400-700 (a 100 ms pause before it is too short to be a gap token), then a 500 ms pause, then two more words.
const tokens = buildTokens({ assetId: "A", words: [
  { text: "one", startMs: 0, endMs: 300 }, { text: "two", startMs: 400, endMs: 700 },
  { text: "three", startMs: 1200, endMs: 1500 }, { text: "four", startMs: 1600, endMs: 1900 },
], durationMs: 2000 });
const base = (): Project => createClip({ ...emptyProject(), tokens }, { id: "c", firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id });
const itemsOf = (p: Project) => scriptItems(p);
const key = (p: Project, text: string) => itemsOf(p).find((i) => i.text === text)!.key;

describe("cuts in the script", () => {
  it("cuts a range including the pause between its words, and one click brings the whole cut back", () => {
    const p = base();
    const run = rangeOf(itemsOf(p), key(p, "two"), key(p, "three"))!; // either order works
    expect(run.map((x) => x.kind)).toEqual(["word", "gap", "word"]);
    const cut = cutRange(p, run)!;
    expect(cut.sequence[0]!.removed.length).toBe(3);
    expect(cutWordCount(itemsOf(cut))).toBe(2);
    // Clicking any cut word restores the unbroken cut, pause included.
    const back = restoreCutAt(cut, itemsOf(cut), key(cut, "three"))!;
    expect(back.words).toBe(2);
    expect(back.project.sequence[0]!.removed).toEqual([]);
  });

  it("a cut that is two separate pieces restores one piece at a time", () => {
    let p = base();
    p = cutRange(p, rangeOf(itemsOf(p), key(p, "one"), key(p, "one"))!)!;
    p = cutRange(p, rangeOf(itemsOf(p), key(p, "four"), key(p, "four"))!)!;
    expect(cutRunAround(itemsOf(p), key(p, "one")).map((x) => x.text)).toEqual(["one"]);
    const r = restoreCutAt(p, itemsOf(p), key(p, "four"))!;
    expect(r.project.sequence[0]!.removed.length).toBe(1);
    expect(cutWordCount(itemsOf(r.project))).toBe(1);
  });

  it("changes nothing when there is nothing to change", () => {
    const p = base();
    const one = rangeOf(itemsOf(p), key(p, "one"), key(p, "one"))!;
    const cut = cutRange(p, one)!;
    expect(cutRange(cut, rangeOf(itemsOf(cut), key(cut, "one"), key(cut, "one"))!)).toBeNull(); // already cut
    expect(restoreCutAt(p, itemsOf(p), key(p, "one"))).toBeNull(); // not a cut word
    expect(restoreAllCuts(p)).toBeNull();
    expect(rangeOf(itemsOf(p), "nope", key(p, "one"))).toBeNull();
  });

  it("does not pick across two clips", () => {
    let p = base();
    p = createClip(p, { id: "d", firstTokenId: tokens[0]!.id, lastTokenId: tokens[0]!.id });
    const items = itemsOf(p);
    expect(rangeOf(items, items[0]!.key, items[items.length - 1]!.key)).toBeNull();
  });

  it("brings back every cut in every clip, and an undone cut round-trips", () => {
    let p = base();
    p = cutRange(p, rangeOf(itemsOf(p), key(p, "one"), key(p, "two"))!)!;
    const all = restoreAllCuts(p)!;
    expect(all.sequence.every((c) => c.removed.length === 0)).toBe(true);
    expect(restoreTokens(p, "c", p.sequence[0]!.removed).sequence[0]!.removed).toEqual([]);
  });
});

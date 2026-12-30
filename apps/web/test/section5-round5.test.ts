import { describe, expect, it } from "vitest";
import { addTranscript, createTimeMap, emptyProject, scriptItems, transcriptTokens } from "@reelwright/core";
import { cutRange, restoreCutAt } from "../lib/cuts";

describe("cutting every word of a line in the script", () => {
  const p = addTranscript(emptyProject(), "a1", transcriptTokens({ assetId: "a1", words: [{ text: "One", startMs: 0, endMs: 300 }, { text: "two", startMs: 900, endMs: 1200 }], durationMs: 2000 })).project;
  const items = scriptItems(p);
  const words = items.filter((x) => x.kind === "word");

  it("leaves no pause playing, and one click brings it all back", () => {
    const cut = cutRange(p, items.slice(items.indexOf(words[0]!), items.indexOf(words[1]!) + 1))!;
    expect(createTimeMap(cut).duration).toBe(0);
    const back = restoreCutAt(cut, scriptItems(cut), words[0]!.key)!.project;
    expect(createTimeMap(back).duration).toBe(createTimeMap(p).duration);
  });
});

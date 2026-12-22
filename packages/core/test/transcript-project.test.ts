import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CoreError, addTranscript, clipIdForAsset, createTimeMap, editWordText, emptyProject, parseScribeResponse, transcriptTokens, validateProject } from "../src";

const fixture = JSON.parse(readFileSync(new URL("../fixtures/scribe-v3-invented.json", import.meta.url), "utf8"));
const result = parseScribeResponse(fixture, { mainLanguage: "en", secondaryLanguages: ["sw"] });
const tokensFor = (assetId: string) => transcriptTokens({ assetId, words: result.words, durationMs: 20_000 });

describe("addTranscript", () => {
  it("adds the tokens and one clip over all of them to an empty project", () => {
    const tokens = tokensFor("asset1");
    const r = addTranscript(emptyProject(), "asset1", tokens);
    expect(r.changed).toBe(true);
    expect(r.project.tokens).toEqual(tokens);
    expect(r.project.sequence).toEqual([{ id: clipIdForAsset("asset1"), assetId: "asset1", firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id, removed: [] }]);
    expect(r.project.version).toBe(1);
    expect(validateProject(r.project)).toEqual([]);
  });
  it("produces a project the time map accepts; the clip runs from the first token to the last", () => {
    const tokens = tokensFor("asset1");
    const r = addTranscript(emptyProject(), "asset1", tokens);
    // Silence shorter than the gap threshold at either end is not a token, so it is outside the clip.
    expect(createTimeMap(r.project).duration).toBe(tokens[tokens.length - 1]!.end - tokens[0]!.start);
  });
  it("does nothing the second time, so a reload or a second tab cannot overwrite edited text", () => {
    const tokens = tokensFor("asset1");
    const once = addTranscript(emptyProject(), "asset1", tokens).project;
    const word = once.tokens.find((t) => t.kind === "word")!;
    const edited = editWordText(once, word.id, "Fixed").project;
    const again = addTranscript(edited, "asset1", tokens);
    expect(again.changed).toBe(false);
    expect(again.project).toBe(edited);
    expect(again.project.tokens.find((t) => t.id === word.id)!.text).toBe("Fixed");
  });
  it("a second asset is appended after the first, with its own clip", () => {
    const one = addTranscript(emptyProject(), "asset1", tokensFor("asset1")).project;
    const two = addTranscript(one, "asset2", tokensFor("asset2")).project;
    expect(two.sequence.map((c) => c.assetId)).toEqual(["asset1", "asset2"]);
    expect(validateProject(two)).toEqual([]);
    expect(createTimeMap(two).duration).toBe(2 * createTimeMap(one).duration);
  });
  it("refuses empty transcripts and tokens that belong to another asset", () => {
    expect(() => addTranscript(emptyProject(), "asset1", [])).toThrow(CoreError);
    expect(() => addTranscript(emptyProject(), "asset1", tokensFor("other"))).toThrow(CoreError);
  });
  it("does not change the input project", () => {
    const p = emptyProject();
    addTranscript(p, "asset1", tokensFor("asset1"));
    expect(p).toEqual(emptyProject());
  });
});

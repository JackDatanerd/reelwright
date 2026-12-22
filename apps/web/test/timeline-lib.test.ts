import { buildTokens, createClip, emptyProject, removeTokens, splitClip, type Project } from "@reelwright/core";
import { describe, expect, it } from "vitest";
import { clipLabel, newClipId, stepTrim, timelineMessage } from "../lib/timeline";

const project = (): Project => {
  const words = ["one", "two", "three", "four", "five", "six"].map((text, i) => ({ text, startMs: i * 400, endMs: i * 400 + 350 }));
  const tokens = buildTokens({ assetId: "A", words, durationMs: 2400 });
  return createClip({ ...emptyProject(), tokens }, { id: "c0", firstTokenId: tokens[0]!.id, lastTokenId: tokens[5]!.id });
};

describe("timeline helpers", () => {
  it("newClipId never collides, even after clips are removed", () => {
    let p = project();
    expect(newClipId(p)).toBe("clip-2");
    p = { ...p, sequence: [...p.sequence, { ...p.sequence[0]!, id: "clip-2" }] };
    expect(newClipId(p)).toBe("clip-3");
    p = { ...p, sequence: [{ ...p.sequence[0]!, id: "clip-2" }, { ...p.sequence[0]!, id: "c0" }] };
    expect(newClipId(p)).toBe("clip-3");
  });

  it("clipLabel shows the first words that survive", () => {
    let p = project();
    expect(clipLabel(p, "c0")).toBe("one two three four…");
    p = removeTokens(p, "c0", [p.tokens[0]!.id, p.tokens[1]!.id]);
    expect(clipLabel(p, "c0")).toBe("three four five six");
    p = removeTokens(p, "c0", p.tokens.map((t) => t.id));
    expect(clipLabel(p, "c0")).toBe("(no words)");
    expect(clipLabel(p, "nope")).toBe("");
  });

  it("stepTrim moves an edge one token, both ways, and says so at the end of the video", () => {
    const p = project();
    const w = p.tokens;
    const shorter = stepTrim(p, "c0", "end", "shorter");
    expect(shorter.project.sequence[0]!.lastTokenId).toBe(w[4]!.id);
    expect(stepTrim(shorter.project, "c0", "end", "longer").project.sequence[0]!.lastTokenId).toBe(w[5]!.id);
    expect(stepTrim(p, "c0", "end", "longer")).toMatchObject({ changed: false, note: "no_change" });
    expect(stepTrim(p, "c0", "start", "longer")).toMatchObject({ changed: false, note: "no_change" });
    expect(stepTrim(p, "c0", "start", "shorter").project.sequence[0]!.firstTokenId).toBe(w[1]!.id);
    expect(stepTrim(p, "nope", "start", "shorter").note).toBe("unknown_clip");
  });

  it("stepTrim does not cross into another video's tokens", () => {
    const p = project();
    const other = { ...p, tokens: [{ id: "x", assetId: "B", kind: "word" as const, start: 0, end: 10, text: "x" }, ...p.tokens] };
    expect(stepTrim(other, "c0", "start", "longer").changed).toBe(false);
  });

  it("timelineMessage gives the reason, or nothing", () => {
    const p = project();
    const r = splitClip(p, "c0", p.tokens[0]!.id, "c1");
    expect(timelineMessage(r)).toMatch(/already starts/);
    expect(timelineMessage({ project: p, changed: true })).toBe("");
  });
});

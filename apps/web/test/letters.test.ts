import { describe, expect, it } from "vitest";
import { addTranscript, emptyProject, setBrand } from "@reelwright/core";
import { postProjectChecks } from "../lib/publish";

const project = (word: string) => addTranscript(emptyProject(), "A", [{ id: "A-w0", assetId: "A", kind: "word" as const, text: word, start: 0, end: 500 }]).project;

describe("the post screen's letters check", () => {
  it("fails for captions or end card lines the fonts cannot draw, and is absent otherwise", () => {
    const has = (p: Parameters<typeof postProjectChecks>[0]) => postProjectChecks(p, "tiktok").some((c) => c.id === "letters");
    expect(has(project("habari"))).toBe(false);
    expect(has(project("привет"))).toBe(true);
    expect(has(setBrand(project("habari"), { endCard: { lines: ["你好"], ms: 1000 } }))).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import { DOCUMENT_LIMITS, CoreError, commit, createHistory, deriveCaptions, parseDocument, redo, serializeDocument, setCaptionStyle, undo, splitCaption } from "../src";
import { S, speech } from "./speech";

const base = () => speech([...S("one two three four five six"), 500, ...S("seven eight")]);

describe("Caption.words", () => {
  it("lists the visible words with their timeline times, in the same order as the text", () => {
    const p = base();
    for (const c of deriveCaptions(p)) {
      expect(c.words.map((w) => w.text).join(" ")).toBe(c.text);
      expect(c.words.map((w) => w.tokenId)).toEqual(c.tokenIds);
      expect(c.words[0]!.start).toBe(c.start);
      expect(c.words.at(-1)!.end).toBe(c.wordEnd);
      for (const w of c.words) expect(w.end).toBeGreaterThanOrEqual(w.start);
    }
  });
  it("leaves out cut words and moves later words earlier on the timeline", () => {
    const p = base();
    const cut = p.tokens.filter((t) => t.kind === "word")[1]!;
    const cutProject = { ...p, sequence: p.sequence.map((c) => ({ ...c, removed: [cut.id] })) };
    const before = deriveCaptions(p)[0]!;
    const after = deriveCaptions(cutProject)[0]!;
    expect(after.words.some((w) => w.tokenId === cut.id)).toBe(false);
    const third = (c: typeof before) => c.words.find((w) => w.text === "three")!;
    expect(third(after).start).toBeLessThan(third(before).start);
  });
});

describe("setCaptionStyle", () => {
  it("changes only captionStyle and version; every other part is the same object", () => {
    const p = base();
    const q = setCaptionStyle(p, { templateId: "first-pop" });
    expect(q.captionStyle).toEqual({ templateId: "first-pop" });
    expect(q.version).toBe(p.version + 1);
    expect(q.tokens).toBe(p.tokens);
    expect(q.sequence).toBe(p.sequence);
  });
  it("returns the very same project when nothing would change, whatever the key order", () => {
    const p = setCaptionStyle(base(), { templateId: "boxed-word", case: "upper" });
    expect(setCaptionStyle(p, { templateId: "boxed-word", case: "upper" })).toBe(p);
    expect(setCaptionStyle(p, { case: "upper", templateId: "boxed-word" })).toBe(p);
    expect(setCaptionStyle(p, { case: "lower", templateId: "boxed-word" })).not.toBe(p);
  });
  it("does not keep a reference to the object it was given", () => {
    const style: Record<string, unknown> = { templateId: "subtitle" };
    const q = setCaptionStyle(base(), style);
    style.templateId = "hacked";
    expect(q.captionStyle.templateId).toBe("subtitle");
  });
  it("refuses a style that is too big or not an object", () => {
    expect(() => setCaptionStyle(base(), { x: "a".repeat(DOCUMENT_LIMITS.maxCaptionStyleBytes) })).toThrow(CoreError);
    expect(() => setCaptionStyle(base(), [] as unknown as Record<string, unknown>)).toThrow(CoreError);
    expect(() => setCaptionStyle(base(), null as unknown as Record<string, unknown>)).toThrow(CoreError);
  });
  it("undo and redo move through style changes like any edit, and the version only goes up", () => {
    const p = base();
    let h = createHistory(p);
    h = commit(h, setCaptionStyle(h.present, { templateId: "first-pop" }));
    h = commit(h, setCaptionStyle(h.present, { templateId: "boxed-word" }));
    h = undo(h);
    expect(h.present.captionStyle).toEqual({ templateId: "first-pop" });
    h = undo(h);
    expect(h.present.captionStyle).toEqual({});
    h = redo(h);
    expect(h.present.captionStyle).toEqual({ templateId: "first-pop" });
    expect(h.present.version).toBeGreaterThan(p.version + 2);
  });
  it("survives saving and loading", () => {
    const q = setCaptionStyle(base(), { templateId: "boxed-word", punctuation: "strip" });
    const r = parseDocument(JSON.parse(JSON.stringify(serializeDocument(q))));
    expect(r.ok && r.project.captionStyle).toEqual({ templateId: "boxed-word", punctuation: "strip" });
  });
});

describe("caption options and break flags", () => {
  it("a break the user set stays after the limits change, and shows again when they change back", () => {
    const p = base();
    const third = p.tokens.filter((t) => t.kind === "word")[2]!;
    const r = splitCaption(p, "c1", third.id, { maxWords: 7, maxChars: 32, maxDurationMs: 3000 });
    const flagged = r.project;
    const starts = (o: object) => deriveCaptions(flagged, o).map((c) => c.firstTokenId);
    const wide = { maxWords: 7, maxChars: 32, maxDurationMs: 3000 };
    const tight = { maxWords: 2, maxChars: 12, maxDurationMs: 1500 };
    const before = starts(wide);
    expect(before).toContain(third.id);
    expect(starts(tight)).toContain(third.id);
    expect(starts(wide)).toEqual(before);
  });
});

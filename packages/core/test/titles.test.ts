import { describe, expect, it } from "vitest";
import {
  TITLE_LIMITS, addTitle, addTranscript, buildExportPlan, buildTokens, createClip, deriveCaptions, emptyProject, openMoment, parseDocument, parseExportPlan, removeTitle, renderKey, salvageDocument, saveCurrent,
  openSaved, closeSaved, serializeDocument, setWordLook, titleSpans, titleWords, unknownFields, updateTitle, type Project,
} from "../src";

const words = Array.from({ length: 10 }, (_, i) => ({ text: `w${i}.`, startMs: i * 500, endMs: i * 500 + 400 }));
const base = (): Project => {
  const p = addTranscript(emptyProject(), "A", buildTokens({ assetId: "A", words, durationMs: 5000 })).project;
  const t = p.tokens.filter((x) => x.kind === "word");
  return createClip({ ...p, sequence: [] }, { id: "c", firstTokenId: t[0]!.id, lastTokenId: t.at(-1)!.id });
};
const title = { id: "t1", text: "Big news\nfor you", start: 0, duration: 2000, style: { templateId: "subtitle" } };
const round = (p: Project) => { const r = parseDocument(JSON.parse(JSON.stringify(serializeDocument(p)))); if (!r.ok) throw new Error(r.reason); return r.project; };

describe("titles", () => {
  it("are added, changed, saved, read back and removed", () => {
    let p = addTitle(base(), title).project;
    expect(round(p).titles).toEqual([title]);
    p = updateTitle(p, "t1", { text: "New", duration: 10, start: -5 }).project;
    expect(p.titles![0]).toMatchObject({ text: "New", duration: TITLE_LIMITS.minMs, start: 0 });
    expect(updateTitle(p, "t1", { text: "New" }).changed).toBe(false);
    expect(removeTitle(p, "t1").project.titles).toBeUndefined();
    expect(unknownFields(serializeDocument({ ...p, titles: [{ ...title, wobble: 1 } as never] }))).toEqual(["titles.wobble"]);
  });
  it("keeps typed line breaks and stops at the end of the video", () => {
    expect(titleWords("Big  news\n\nfor you")).toEqual([{ text: "Big" }, { text: "news" }, { text: "for", newLine: true }, { text: "you" }]);
    expect(titleSpans([{ ...title, duration: 99_000 }, { ...title, id: "late", start: 8000 }, { ...title, id: "blank", text: "  " }], 5000)).toMatchObject([{ start: 0, end: 5000 }]);
  });
  it("go into the export plan with the brand, and change the video's fingerprint", () => {
    const p = { ...addTitle(base(), title).project, brand: { colors: { text: "#ff0000" } } };
    const built = buildExportPlan(p);
    if (!built.ok) throw new Error(built.error);
    expect(built.plan.titles).toMatchObject([{ start: 0, end: 2000, style: { templateId: "subtitle", brand: { colors: { text: "#ff0000" } } } }]);
    const parsed = parseExportPlan(JSON.parse(JSON.stringify(built.plan)));
    expect(parsed.ok && parsed.plan.titles).toEqual(built.plan.titles);
    expect(parseExportPlan({ ...built.plan, titles: [{ start: 0, end: 10 ** 9, words: [{ text: "x" }], style: {} }] }).ok).toBe(false);
    expect(renderKey(p)).not.toBe(renderKey(base()));
  });
  it("belong to their own timeline: saved clips keep theirs, a moment starts without", () => {
    let p = addTitle(base(), title).project;
    p = saveCurrent(p, "one", "One").project;
    p = openSaved(p, "one").project;
    expect(p.titles).toHaveLength(1);
    p = updateTitle(p, "t1", { text: "Only the clip" }).project;
    const back = closeSaved(round(p)).project;
    expect(back.titles![0]!.text).toBe(title.text);
    expect(openSaved(back, "one").project.titles![0]!.text).toBe("Only the clip");
    const t = p.tokens.filter((x) => x.kind === "word");
    expect(openMoment(base(), "A", t[0]!.id, t[2]!.id).project.titles).toBeUndefined();
  });
  it("a damaged one costs only itself", () => {
    const doc = serializeDocument({ ...base(), titles: [title, { ...title, id: "t2", duration: -1 }] });
    const s = salvageDocument(doc);
    expect(s?.project.titles).toEqual([title]);
    expect(JSON.stringify(s?.lost)).toContain("1 title");
  });
});

describe("a word's own look", () => {
  const ids = (p: Project) => p.tokens.filter((x) => x.kind === "word").map((x) => x.id);
  it("is set, merged, cleared and saved", () => {
    const a = base();
    let p = setWordLook(a, ids(a).slice(0, 2), { color: "#FF0000", scale: 1.4 });
    p = setWordLook(p, ids(a).slice(0, 1), { bold: true, color: null });
    expect(round(p).tokens.find((t) => t.id === ids(a)[0])!.look).toEqual({ scale: 1.4, bold: true });
    expect(setWordLook(p, ids(a), { scale: 9 }).tokens.find((t) => t.id === ids(a)[0])!.look).toEqual({ bold: true });
    expect(setWordLook(p, ids(a), null).tokens.some((t) => t.look)).toBe(false);
    expect(setWordLook(a, ids(a), null)).toBe(a);
  });
  it("reaches the captions, the export and the fingerprint", () => {
    const a = base();
    const p = setWordLook(a, ids(a).slice(0, 1), { italic: true });
    expect(deriveCaptions(p)[0]!.words[0]!.look).toEqual({ italic: true });
    const built = buildExportPlan(p);
    const parsed = built.ok ? parseExportPlan(JSON.parse(JSON.stringify(built.plan))) : null;
    expect(parsed?.ok && parsed.plan.captions[0]!.words[0]!.look).toEqual({ italic: true });
    expect(renderKey(p)).not.toBe(renderKey(a));
  });
});

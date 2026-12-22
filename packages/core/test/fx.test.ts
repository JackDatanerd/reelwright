import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  FX, NO_FX, buildExportPlan, createTimeMap, deriveCaptions, detectHits, duplicateClip, fxAt, fxSpans, parseDocument, parseExportPlan, serializeDocument,
  setClipFx, setEmphasis, setMusicTrack, setMusicTriggers, splitClip, suggestEmphasis, type FxSpan, type Project,
} from "../src";
import { S, speech } from "./speech";
import { drumTrack, hit } from "./synth";

const two = (): Project => {
  const p = speech([...S("one two three four"), 600, ...S("five six seven eight")]);
  const id = p.tokens.filter((t) => t.kind === "word")[4]!.id;
  return splitClip(p, "c1", id, "c2").project;
};

describe("fxAt", () => {
  const spans: FxSpan[] = [{ start: 0, end: 1000, punch: true }, { start: 1000, end: 2000, whip: true, shake: [1500], flash: [1700] }];
  it("does nothing outside an effect", () => {
    expect(fxAt(spans, 1400)).toEqual(NO_FX);
    expect(fxAt(spans, 2500)).toEqual(NO_FX);
    expect(fxAt([], 0)).toEqual(NO_FX);
  });
  it("punches in the whole clip", () => expect(fxAt(spans, 500).zoom).toBe(FX.punchZoom));
  it("whips out of the clip before and into this one, settling", () => {
    expect(fxAt(spans, 990).dx).toBeLessThan(-0.08);
    expect(fxAt(spans, 1000).dx).toBeCloseTo(FX.whipShift);
    expect(fxAt(spans, 1000).blur).toBe(FX.whipBlur[0]);
    expect(fxAt(spans, 1120).dx).toBeLessThan(0.01);
  });
  it("shakes and flashes from their trigger, then stops", () => {
    expect(fxAt(spans, 1500).dx).toBeCloseTo(FX.shakeShift);
    expect(fxAt(spans, 1700).flash).toBeCloseTo(FX.flashAlpha);
    expect(fxAt(spans, 1700 + FX.flashMs).flash).toBe(0);
    expect(fxAt(spans, 1499).dx).toBe(0);
  });
  it("property: a shift never shows an edge of the picture", () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 2100 }), fc.boolean(), (t, punch) => {
      const f = fxAt([{ start: 0, end: 1000 }, { start: 1000, end: 2100, whip: true, shake: [1000, 1300, 1600], ...(punch ? { punch: true as const } : {}) }], t);
      expect(Math.abs(f.dx)).toBeLessThanOrEqual((f.zoom - 1) / 2 + 1e-9);
      expect(Math.abs(f.dy)).toBeLessThanOrEqual((f.zoom - 1) / 2 + 1e-9);
    }), { numRuns: 2000 });
  });
});

describe("fxSpans", () => {
  it("is empty without effects, and follows the clips when they have them", () => {
    let p = two();
    expect(fxSpans(p)).toEqual([]);
    p = setClipFx(p, "c2", { punch: true, whip: true });
    const tm = createTimeMap(p);
    expect(fxSpans(p)).toEqual([{ start: 0, end: tm.clipEnd("c1") }, { start: tm.clipStart("c2"), end: tm.duration, punch: true, whip: true }]);
  });

  it("uses the saved beats or hits, inside each clip, and never more than three flashes a second", () => {
    let p = setMusicTrack(two(), "m");
    p = setClipFx(setClipFx(p, "c1", { flash: "hit" }), "c2", { flash: "hit", shake: "beat" });
    expect(fxSpans(p).every((s) => !s.flash && !s.shake)).toBe(true);
    const hits = Array.from({ length: 100 }, (_, i) => i * 100);
    p = setMusicTriggers(p, { beats: [50, createTimeMap(p).duration - 10], hits });
    const spans = fxSpans(p);
    const flashes = spans.flatMap((s) => s.flash ?? []);
    expect(flashes.length).toBeGreaterThan(3);
    for (let i = 1; i < flashes.length; i++) expect(flashes[i]! - flashes[i - 1]!).toBeGreaterThanOrEqual(FX.flashGapMs);
    expect(spans[1]!.shake).toEqual([createTimeMap(p).duration - 10]);
    for (const s of spans) for (const t of s.flash ?? []) expect(t >= s.start && t < s.end).toBe(true);
  });

  it("drops the saved times when the track changes, keeps them when a level does", () => {
    const p = setMusicTriggers(setMusicTrack(two(), "m"), { beats: [1], hits: [2] });
    expect(setMusicTrack(p, "other").music!.triggers).toBeUndefined();
  });

  it("travels: saved document, export plan, split (the whip stays with the first half) and reuse", () => {
    let p = setMusicTriggers(setMusicTrack(two(), "m"), { beats: [100, 700], hits: [300] });
    p = setClipFx(p, "c2", { punch: true, whip: true, shake: "beat", flash: "hit" });
    p = setEmphasis(p, [p.tokens[0]!.id], true);
    const saved = parseDocument(JSON.parse(JSON.stringify(serializeDocument(p))));
    expect(saved.ok && saved.project).toEqual(p);
    const built = buildExportPlan(p);
    if (!built.ok) throw new Error(built.error);
    expect(built.plan.fx).toEqual(fxSpans(p));
    expect(built.plan.captions[0]!.words[0]!.emphasis).toBe(true);
    const parsed = parseExportPlan(JSON.parse(JSON.stringify(built.plan)));
    expect(parsed.ok && parsed.plan).toEqual(built.plan);

    const ids = p.tokens.filter((t) => t.kind === "word").map((t) => t.id);
    const split = splitClip(p, "c2", ids[6]!, "c3").project;
    expect(split.sequence[1]!.fx).toEqual({ punch: true, whip: true, shake: "beat", flash: "hit" });
    expect(split.sequence[2]!.fx).toEqual({ punch: true, shake: "beat", flash: "hit" });
    expect(duplicateClip(p, "c2", "c4").sequence[2]!.fx).toEqual(p.sequence[1]!.fx);
  });

  it("refuses damaged effects in a document or a plan", () => {
    const p = two();
    const doc = serializeDocument({ ...p, sequence: [{ ...p.sequence[0]!, fx: { shake: "loud" as "beat" } }, p.sequence[1]!] });
    expect(parseDocument(JSON.parse(JSON.stringify(doc))).ok).toBe(false);
    const built = buildExportPlan(setClipFx(p, "c1", { punch: true }));
    if (!built.ok) throw new Error(built.error);
    for (const fx of [[{ start: 0, end: 1e9 }], [{ start: 0, end: 100, flash: [500] }], "x"]) expect(parseExportPlan({ ...built.plan, fx }).ok).toBe(false);
  });
});

describe("emphasis", () => {
  it("marks and unmarks without touching words, times or captions breaks", () => {
    const p = speech(S("a b c d"));
    const q = setEmphasis(p, [p.tokens[1]!.id], true);
    expect(deriveCaptions(q).map((c) => c.text)).toEqual(deriveCaptions(p).map((c) => c.text));
    expect(deriveCaptions(q)[0]!.words.map((w) => w.emphasis ?? false)).toEqual([false, true, false, false]);
    expect(setEmphasis(q, [p.tokens[1]!.id], false).tokens).toEqual(p.tokens);
    expect(setEmphasis(p, [], true)).toBe(p);
  });
  it("suggests numbers, names and repeated words, with the reason", () => {
    const p = speech(S("Today I paid 500 to Amina. Rent rent rent is what I hate."));
    expect(suggestEmphasis(p).map((s) => [s.text, s.reason])).toEqual([["500", "number"], ["Amina.", "name"], ["Rent", "repeated"], ["rent", "repeated"], ["rent", "repeated"]]);
  });
});

describe("hits", () => {
  it("finds single strong sounds, with or without a steady beat", () => {
    const sr = 22050;
    const x = new Float32Array(sr * 8);
    const at = [0.8, 2.1, 2.9, 5.3, 6.05];
    for (const t of at) hit(x, sr, t, 900, 0.7, 0.02);
    const got = detectHits(x, sr);
    expect(got).toHaveLength(at.length);
    got.forEach((ms, i) => expect(Math.abs(ms - at[i]! * 1000)).toBeLessThanOrEqual(30));
    expect(detectHits(new Float32Array(sr * 4), sr)).toEqual([]);
    expect(detectHits(drumTrack(100, 20).samples, sr).length).toBeGreaterThan(20);
  });
});

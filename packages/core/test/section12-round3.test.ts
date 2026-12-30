import { describe, expect, it } from "vitest";
import {
  addOverlay, addSfx, barIndex, buildExportPlan, buildTokens, commit, createHistory, createTimeMap, cutsOf, emptyProject, fxAt, fxSpans, joinClips,
  loopRange, overlaySpans, parseDocument, serializeDocument, parseExportPlan, placeSfx, projectBeatSync, removeTokens, reuseClip, setClipFx, setMusicTriggers, splitClip, suggestBeatCuts, type FxSpan, type Project,
} from "../src/index";

// Invented words and times.
type W = [string, number, number];
const make = (words: W[], durationMs: number, lines: [string, string][]): Project => ({
  ...emptyProject(),
  tokens: buildTokens({ assetId: "a1", words: words.map(([text, startMs, endMs]) => ({ text, startMs, endMs })), durationMs }),
  sequence: lines.map(([firstTokenId, lastTokenId], i) => ({ id: `c${i}`, assetId: "a1", firstTokenId, lastTokenId, removed: [] })),
});
const w = (n: number) => `a1-w${n}`, g = (n: number) => `a1-g${n}`;
const over = (p: Project, clipId: string, first: string, last: string) => addOverlay(p, { id: "o1", clipId, firstTokenId: first, lastTokenId: last, assetId: "v1", srcStartMs: 0 }).project;
const shown = (p: Project) => overlaySpans(p, createTimeMap(p)).map((s) => [s.clipId, s.start, s.end]);
const music = (p: Project, beats: number[], hits: number[] = []): Project =>
  setMusicTriggers({ ...p, music: { assetId: "m1", gainDb: -12, duck: { on: true, amountDb: 9 } } }, { beats, hits });

describe("B-roll and joining or splitting lines", () => {
  it("does not spread over a line that has no words left", () => {
    let p = make([["one", 0, 400], ["two", 400, 800], ["um", 1300, 1600]], 2100, [[w(0), w(1)], [g(0), g(1)]]);
    p = over(removeTokens(p, "c1", [w(2)]), "c0", w(0), w(1));
    const joined = joinClips(p, "c0");
    expect(joined.changed).toBe(true);
    expect(shown(joined.project)).toEqual(shown(p));
  });
  it("keeps the first line's closing pause", () => {
    const p = over(make([["one", 0, 400], ["two", 500, 900], ["three", 1800, 2200]], 2200, [[w(0), g(0)], [w(2), w(2)]]), "c0", w(0), w(1));
    const joined = joinClips(p, "c0");
    expect(joined.changed).toBe(true);
    expect(shown(joined.project)).toEqual([["c0", 0, 1800]]);
  });
  it("splitting at a closing pause keeps the short quiet before the cut word", () => {
    let p = make([["one", 0, 400], ["two", 500, 900], ["um", 1050, 1300]], 2100, [[w(0), g(0)]]);
    p = over(removeTokens(p, "c0", [w(2)]), "c0", g(0), g(0));
    const split = splitClip(p, "c0", g(0), "n").project;
    const total = (q: Project) => overlaySpans(q, createTimeMap(q)).reduce((sum, s) => sum + s.end - s.start, 0);
    expect(total(split)).toBe(total(p));
    expect(parseDocument(serializeDocument(split))).toMatchObject({ ok: true });
  });
});

describe("sounds", () => {
  it("reusing a silent line copies the sound at its end", () => {
    let p = make([["one", 0, 400], ["two", 1400, 1700]], 2400, [[w(0), w(0)], [g(0), g(0)], [w(0), w(0)]]);
    const cut = cutsOf(createTimeMap(p), p).find((c) => c.clipId === "c1")!;
    p = addSfx(p, { builtin: "hit" }, [{ on: "cut", clipId: "c1", wordId: cut.anchor! }]).project;
    const after = commit(createHistory(p), reuseClip(p, "c1", "copy").project).present;
    expect(placeSfx(after).placed).toHaveLength(2);
    expect(placeSfx(after).lost).toHaveLength(0);
  });
});

describe("auto-cut, bars and whip", () => {
  it("still suggests the move that helps when moving every cut would gain nothing", () => {
    const words: W[] = [0, 1, 2, 3, 4].map((i) => [`w${i}`, i * 2000, i * 2000 + 900]);
    const p = make(words, 9900, [[w(0), w(0)], [w(2), w(2)], [w(1), w(1)], [w(4), w(4)], [w(3), w(3)]]);
    const beats = [1000, 1900, 2900, 3860];
    const plan = suggestBeatCuts(p, beats);
    expect(plan.after.onBeat).toBeGreaterThan(projectBeatSync(p, beats).onBeat);
    expect(projectBeatSync(plan.project, beats).onBeat).toBe(plan.after.onBeat);
  });
  it("Loop 4 stops at the first marked bar, and counts again when the track repeats", () => {
    const beats = Array.from({ length: 18 }, (_, i) => i * 500);
    expect(loopRange(beats, 200, "four", 9000, 2)).toEqual({ start: 0, end: 1000 });
    const repeat = { startMs: 0, loopMs: 3000 };
    expect(loopRange(beats, 3100, "four", 9000, 0, repeat)).toEqual({ start: 3000, end: 5000 });
    expect(loopRange(beats, 5200, "four", 9000, 0, repeat)).toEqual({ start: 5000, end: 6000 });
    expect(barIndex(beats, 6, repeat)).toBe(0);
  });
  it("a line too short for both whips gives each half its time", () => {
    const spans: FxSpan[] = [{ start: 0, end: 1000 }, { start: 1000, end: 1060, whip: true }, { start: 1060, end: 2000, whip: true }];
    expect(Math.abs(fxAt(spans, 1001).dx)).toBeGreaterThan(0.1);
    expect(fxAt(spans, 1059).dx).toBeLessThan(-0.1);
  });
});

describe("punch-in on beats or hits", () => {
  const base = () => music(make([["one", 0, 900], ["two", 1000, 2000]], 2000, [[w(0), w(1)]]), [200, 300, 1000], [700]);
  it("zooms in on each trigger and eases out, leaving room between them", () => {
    const p = setClipFx(base(), "c0", { punchOn: "beat" });
    const spans = fxSpans(p, createTimeMap(p));
    expect(spans[0]!.punches).toEqual([200, 1000]);
    expect(fxAt(spans, 199).zoom).toBe(1);
    expect(fxAt(spans, 200).zoom).toBeCloseTo(1.15);
    expect(fxAt(spans, 360).zoom).toBeGreaterThan(1);
    expect(fxAt(spans, 360).zoom).toBeLessThan(1.15);
    expect(fxAt(spans, 600).zoom).toBe(1);
  });
  it("is saved, planned for export, and swaps with the whole-line punch", () => {
    const p = setClipFx(base(), "c0", { punchOn: "hit" });
    const read = parseDocument(serializeDocument(p));
    expect(read.ok ? read.project.sequence[0]!.fx : read.reason).toEqual({ punchOn: "hit" });
    expect(setClipFx(p, "c0", { punch: true }).sequence[0]!.fx).toEqual({ punch: true });
    const built = buildExportPlan(p);
    if (!built.ok) throw new Error(built.error);
    const parsed = parseExportPlan(JSON.parse(JSON.stringify(built.plan)));
    expect(parsed.ok && parsed.plan.fx).toEqual(built.plan.fx);
    expect(built.plan.fx![0]!.punches).toEqual([700]);
  });
});

describe("B-roll cases that used to fail", () => {
  it("joins when there is nothing at the line edge for a piece to cover", () => {
    let p = make([["one", 0, 242], ["two", 1442, 1693], ["three", 1843, 2102]], 2102, [[w(0), w(1)], [w(2), w(2)]]);
    p = over(removeTokens(p, "c0", [w(0), w(1)]), "c1", w(2), w(2));
    expect(joinClips(p, "c0").changed).toBe(true);
  });
  it("splits a line with B-roll up to its closing pause, with the words before the split cut", () => {
    const cases: [W[], number, string[], [string, string, string][], string][] = [
      [[["a", 0, 409], ["b", 409, 749], ["c", 749, 1136], ["d", 1286, 1849]], 3849, [w(3)], [["o0", w(3), g(0)], ["o1", w(1), w(2)]], w(3)],
    ];
    for (const [words, duration, removed, pieces, at] of cases) {
      let p = make(words, duration, [[w(0), g(0)]]);
      p = removeTokens(p, "c0", removed);
      p = { ...p, overlays: pieces.map(([id, firstTokenId, lastTokenId]) => ({ id, clipId: "c0", firstTokenId, lastTokenId, assetId: "v1", srcStartMs: 0, toEnd: true as const })) };
      const split = splitClip(p, "c0", at, "n");
      expect(split.changed).toBe(true);
      expect(() => createTimeMap(split.project)).not.toThrow();
    }
  });
});

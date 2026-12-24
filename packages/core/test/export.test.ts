import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  EXPORT_LIMITS, buildExportPlan, frameSchedule, createTimeMap, deriveCaptions, duplicateClip, frameCount, frameTimeMs, parseExportPlan, planAssetIds,
  removeTokens, toSrt, toVtt, type ExportPlan, type PlanCaption,
} from "../src";
import { speech } from "./speech";

const same = (w: readonly string[]) => [...w];
const planOf = (p = speech(["Hello", "there", "my", "friend", 800, "this", "is", "a", "test"])): ExportPlan => {
  const r = buildExportPlan(p);
  if (!r.ok) throw new Error(r.error);
  return r.plan;
};

describe("buildExportPlan", () => {
  it("uses the time map and the derived captions, nothing else", () => {
    const p = speech(["Hello", "there", "my", "friend", 800, "this", "is", "a", "test"]);
    const plan = planOf(p);
    const tm = createTimeMap(p);
    expect(plan.durationMs).toBe(tm.duration);
    expect(plan.captions.map((c) => [c.start, c.end])).toEqual(deriveCaptions(p).map((c) => [c.start, c.end]));
    expect(plan.captions.map((c) => c.words.map((w) => w.text).join(" "))).toEqual(deriveCaptions(p).map((c) => c.text));
    expect(plan.segments).toEqual([{ assetId: "a", srcStart: 0, srcEnd: tm.duration, lead: 0, tail: 0 }]);
  });

  it("passes the template's limits through, so export breaks captions where the preview does", () => {
    const p = speech(["one", "two", "three", "four", "five", "six"]);
    const a = buildExportPlan(p, { maxWords: 2 });
    const b = buildExportPlan(p);
    if (!a.ok || !b.ok) throw new Error("plan");
    expect(a.plan.captions.length).toBeGreaterThan(b.plan.captions.length);
  });

  it("a cut becomes a second segment and the captions close the gap", () => {
    const p0 = speech(["keep", "this", "drop", "that", "keep", "end"]);
    const drop = p0.tokens.filter((t) => t.kind === "word" && (t.text === "drop" || t.text === "that")).map((t) => t.id);
    const p = removeTokens(p0, "c1", drop);
    const plan = planOf(p);
    expect(plan.segments.length).toBe(2);
    const total = plan.segments.reduce((s, x) => s + (x.srcEnd - x.srcStart), 0);
    expect(total).toBe(plan.durationMs);
    expect(plan.captions.flatMap((c) => c.words.map((w) => w.text))).toEqual(["keep", "this", "keep", "end"]);
    // The caption after the cut starts at its place on the SHORTER timeline.
    const last = plan.captions.at(-1)!;
    expect(last.words[0]!.start).toBeLessThan(plan.segments[0]!.srcEnd);
  });

  it("a reused line is two segments that read the same source twice", () => {
    const p = duplicateClip(speech(["say", "this", "twice"]), "c1", "c2");
    const plan = planOf(p);
    expect(plan.segments.length).toBe(2);
    const [first, second] = plan.segments;
    expect([first!.srcStart, first!.srcEnd]).toEqual([second!.srcStart, second!.srcEnd]);
    // The join between the two uses is crossfaded; the second use starts at the start of the file, so nothing is before it.
    expect([first!.lead, first!.tail, second!.lead, second!.tail]).toEqual([0, 7, 0, 0]);
    expect(plan.durationMs).toBe(2 * (plan.segments[0]!.srcEnd - plan.segments[0]!.srcStart));
    expect(plan.captions.length).toBe(2);
    expect(planAssetIds(plan)).toEqual(["a"]);
  });

  it("refuses an empty timeline and a timeline over the limit", () => {
    expect(buildExportPlan({ ...speech(["x"]), sequence: [] })).toEqual({ ok: false, error: "empty" });
    const long = speech(["x", 16 * 60 * 1000, "y"]);
    expect(buildExportPlan(long)).toEqual({ ok: false, error: "too_long" });
  });

  it("refuses too many segments", () => {
    const p0 = speech(Array.from({ length: 3200 }, (_, i) => `w${i}`).flatMap((w) => [w, 50]));
    const words = p0.tokens.filter((t) => t.kind === "word");
    const cut = words.filter((_, i) => i % 2 === 1).map((t) => t.id);
    const r = buildExportPlan(removeTokens(p0, "c1", cut));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toBe("too_many_segments");
    expect(EXPORT_LIMITS.maxSegments).toBe(1500);
  });
});

describe("parseExportPlan", () => {
  it("accepts what buildExportPlan makes, unchanged", () => {
    const plan = planOf();
    const r = parseExportPlan(JSON.parse(JSON.stringify(plan)));
    expect(r).toEqual({ ok: true, plan });
  });
  const bad = (edit: (p: Record<string, unknown>) => void): string => {
    const p = JSON.parse(JSON.stringify(planOf())) as Record<string, unknown>;
    edit(p);
    const r = parseExportPlan(p);
    expect(r.ok).toBe(false);
    return r.ok ? "" : r.reason;
  };
  it("rejects damaged plans (it is read back from storage by the sandboxed container)", () => {
    expect(bad((p) => { p.width = 1920; })).toMatch(/frame size/);
    expect(bad((p) => { p.planVersion = 2; })).toMatch(/version/);
    expect(bad((p) => { p.segments = []; })).toMatch(/segments/);
    expect(bad((p) => { (p.segments as Array<Record<string, number>>)[0]!.srcEnd = -1; })).toMatch(/span/);
    expect(bad((p) => { (p.segments as Array<Record<string, number>>)[0]!.srcStart = 1.5; })).toMatch(/span/);
    expect(bad((p) => { p.durationMs = 5; })).toMatch(/durationMs/);
    expect(bad((p) => { (p.captions as PlanCaption[])[1]!.start = 0; })).toMatch(/overlaps/);
    expect(bad((p) => { (p.captions as PlanCaption[])[0]!.end = 9_000_000; })).toMatch(/after the video/);
    expect(bad((p) => { (p.captions as PlanCaption[])[0]!.words = []; })).toMatch(/word count/);
    expect(bad((p) => { (p.captions as PlanCaption[])[0]!.words[0]!.text = "x".repeat(101); })).toMatch(/words\[0\]/);
    expect(bad((p) => { p.captionStyle = [] as unknown as Record<string, unknown>; })).toMatch(/captionStyle/);
    expect(parseExportPlan(null).ok).toBe(false);
    expect(parseExportPlan("plan").ok).toBe(false);
  });
});

describe("frame schedule", () => {
  it("has a frame for every moment of the video and none after it", () => {
    expect(frameCount(1000)).toBe(30);
    expect(frameCount(1001)).toBe(31);
    expect(frameCount(1)).toBe(1);
    expect(frameTimeMs(0)).toBe(0);
    expect(frameTimeMs(30)).toBe(1000);
    expect(frameTimeMs(1)).toBeCloseTo(33.333, 3);
    fc.assert(fc.property(fc.integer({ min: 1, max: 900_000 }), (d) => frameTimeMs(frameCount(d) - 1) < d && frameTimeMs(frameCount(d)) >= d));
  });
});

describe("frameSchedule", () => {
  const plan = (spans: Array<[number, number]>) => ({ fps: 30 as const, segments: spans.map(([srcStart, srcEnd]) => ({ assetId: "a", srcStart, srcEnd })) });
  it("one segment: frame k shows k/30 s, like the preview's clock", () => {
    const s = frameSchedule(plan([[500, 2500]]));
    expect(s.frames).toBe(60);
    expect(s.planTimeMs(0)).toBe(0);
    expect(s.planTimeMs(30)).toBe(1000);
    expect(s.planTimeMs(59)).toBeCloseTo(1966.667, 2);
  });
  it("each segment is the nearest whole number of frames, at least one", () => {
    const s = frameSchedule(plan([[0, 1010], [5000, 5012], [9000, 9100]]));
    expect(s.segmentFrames).toEqual([30, 1, 3]);
    expect(s.segmentFirstFrame).toEqual([0, 30, 31]);
    expect(s.frames).toBe(34);
  });
  it("after a cut, a frame shows the plan time of the segment it is in, so rounding never accumulates", () => {
    const s = frameSchedule(plan([[0, 1010], [5000, 6010]]));
    expect(s.planTimeMs(29)).toBeCloseTo(966.667, 2);
    expect(s.planTimeMs(30)).toBe(1010); // the first frame of segment two is exactly the start of segment two
    expect(s.planTimeMs(31)).toBeCloseTo(1043.333, 2);
  });
  it("property: over many cuts every frame is within one frame of an exact plan time, and none leaves its segment by more than one frame", () => {
    fc.assert(fc.property(fc.array(fc.integer({ min: 34, max: 3000 }), { minLength: 1, maxLength: 60 }), (lens) => {
      let at = 0;
      const spans = lens.map((l) => { const a = at; at += l + 100; return [a, a + l] as [number, number]; });
      const s = frameSchedule(plan(spans));
      let planStart = 0;
      lens.forEach((l, j) => {
        for (let i = 0; i < s.segmentFrames[j]!; i++) {
          const t = s.planTimeMs(s.segmentFirstFrame[j]! + i);
          expect(t).toBeCloseTo(planStart + (i * 1000) / 30, 6);
        }
        // A segment of at least one frame comes out less than one frame off its length (its two ends are each rounded).
        expect(Math.abs(s.segmentFrames[j]! * (1000 / 30) - l)).toBeLessThanOrEqual(1000 / 30);
        planStart += l;
      });
    }), { numRuns: 200 });
  });
  it("rounding never adds up: after 100 pieces of 1010 ms every cut is still within half a frame of the plan", () => {
    const spans = Array.from({ length: 100 }, (_, i) => [i * 2000, i * 2000 + 1010] as [number, number]);
    const s = frameSchedule(plan(spans));
    s.segmentFirstFrame.forEach((f, i) => expect(Math.abs((f * 1000) / 30 - i * 1010)).toBeLessThanOrEqual(1000 / 60 + 1e-6));
    expect(Math.abs((s.frames * 1000) / 30 - 101_000)).toBeLessThanOrEqual(1000 / 60 + 1e-6);
  });
});

const caps = (...c: Array<[number, number, string[]]>): PlanCaption[] => c.map(([start, end, ws]) => ({ start, end, words: ws.map((text, i) => ({ text, start: start + i, end: start + i + 1 })) }));

describe("SRT and VTT", () => {
  const c = caps([0, 1500, ["Hello,", "world."]], [3_723_456, 3_725_000, ["Late", "one"]]);
  it("SRT has numbered cues, comma milliseconds and a blank line between cues", () => {
    expect(toSrt(c, same)).toBe("1\n00:00:00,000 --> 00:00:01,500\nHello, world.\n\n2\n01:02:03,456 --> 01:02:05,000\nLate one\n");
  });
  it("VTT starts with WEBVTT, uses dots, and escapes markup", () => {
    expect(toVtt(c, same)).toBe("WEBVTT\n\n00:00:00.000 --> 00:00:01.500\nHello, world.\n\n01:02:03.456 --> 01:02:05.000\nLate one\n");
    expect(toVtt(caps([0, 10, ["a<b", "&", "c>d"]]), same)).toContain("a&lt;b &amp; c&gt;d");
  });
  it("shows the words the way the template shows them, and drops captions that show nothing", () => {
    const upper = (w: readonly string[]) => w.map((x) => x.toUpperCase().replace(/[.,]/g, ""));
    expect(toSrt(c, upper)).toContain("HELLO WORLD");
    const none = () => ["", ""];
    expect(toSrt(c, none)).toBe("");
    expect(toVtt(c, none)).toBe("WEBVTT\n\n");
  });
  it("a text with arrows or line breaks cannot break the file", () => {
    const s = toSrt(caps([0, 1000, ["a-->b", "line\nbreak", "  "]]), same);
    expect(s).toBe("1\n00:00:00,000 --> 00:00:01,000\na->b line break\n");
  });
  it("gives a zero-length caption one millisecond and never lets cues overlap", () => {
    const s = toSrt(caps([500, 500, ["x"]], [500, 900, ["y"]]), same);
    const times = [...s.matchAll(/(\d\d:\d\d:\d\d,\d{3}) --> (\d\d:\d\d:\d\d,\d{3})/g)].map((m) => [m[1], m[2]]);
    expect(times).toEqual([["00:00:00,500", "00:00:00,500"], ["00:00:00,500", "00:00:00,900"]].filter((t) => t[0] !== t[1]));
  });

  it("property: cues parse back to the plan's times, in order, without overlap", () => {
    const parse = (s: string) => [...s.matchAll(/(\d+):(\d\d):(\d\d)[,.](\d{3}) --> (\d+):(\d\d):(\d\d)[,.](\d{3})/g)].map((m) => {
      const n = (a: number) => Number(m[a]);
      return [n(1) * 3_600_000 + n(2) * 60_000 + n(3) * 1000 + n(4), n(5) * 3_600_000 + n(6) * 60_000 + n(7) * 1000 + n(8)] as const;
    });
    fc.assert(fc.property(
      fc.array(fc.tuple(fc.integer({ min: 1, max: 5000 }), fc.integer({ min: 1, max: 4000 }), fc.integer({ min: 0, max: 9 })), { minLength: 1, maxLength: 30 }),
      (spec) => {
        let t = 0;
        const list: PlanCaption[] = spec.map(([gap, len, n]) => { const start = t + gap; t = start + len; return { start, end: t, words: [{ text: `w${n}`, start, end: t }] }; });
        for (const out of [toSrt(list, same), toVtt(list, same)]) {
          const times = parse(out);
          expect(times).toEqual(list.map((c) => [c.start, c.end]));
          for (let i = 0; i + 1 < times.length; i++) expect(times[i]![1]).toBeLessThanOrEqual(times[i + 1]![0]);
        }
      },
    ), { numRuns: 200 });
  });
});

describe("plan crossfade fields (Session 9)", () => {
  const base = () => JSON.parse(JSON.stringify(planOf(removeTokens(speech(["one", "two", "three", "four"]), "c1", ["a-w1"])))) as Record<string, unknown>;
  const withSeg = (f: (s: Record<string, unknown>) => void) => {
    const plan = base();
    f((plan.segments as Array<Record<string, unknown>>)[0]!);
    return parseExportPlan(plan);
  };
  it("a plan written before Session 9 (no lead or tail) still reads, as 0", () => {
    const r = withSeg((s) => { delete s.lead; delete s.tail; });
    expect(r.ok).toBe(true);
    if (r.ok) expect([r.plan.segments[0]!.lead, r.plan.segments[0]!.tail]).toEqual([0, 0]);
  });
  it("refuses fades that are negative, fractional, huge, or reach before the start of the file", () => {
    for (const bad of [-1, 1.5, 51, "7"]) expect(withSeg((s) => { s.tail = bad; }).ok).toBe(false);
    expect(withSeg((s) => { s.lead = 5; s.srcStart = 2; }).ok).toBe(false);
  });
});

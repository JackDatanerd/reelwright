import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DOCUMENT_SCHEMA_VERSION } from "../src";
import {
  buildExportPlan, createClip, createTimeMap, cutsOf, nudgeCut, outputMs, parseDocument, parseExportPlan, setClipSpeed, speedAt, unwarp, warp,
  playedMs, splitClip, frameSchedule, stepPlayback, validateProject, type Project, type SpeedKey,
} from "../src";
import { projectFrom } from "./helpers";

const keysArb = fc.uniqueArray(fc.integer({ min: 0, max: 60_000 }), { minLength: 1, maxLength: 4 })
  .chain((ts) => fc.tuple(...ts.sort((a, b) => a - b).map((t) => fc.integer({ min: 50, max: 200 }).map((pct) => ({ t, pct })))));

describe("speed curve (Session 22)", () => {
  it("warp rises, unwarp undoes it, and a span cut in two lasts exactly as long", () => {
    fc.assert(fc.property(keysArb, fc.integer({ min: 0, max: 60_000 }), fc.integer({ min: 0, max: 60_000 }), fc.integer({ min: 0, max: 60_000 }), (keys, x, y, z) => {
      const [a, m, b] = [x, y, z].sort((i, j) => i - j) as [number, number, number];
      expect(warp(keys, b)).toBeGreaterThanOrEqual(warp(keys, a));
      expect(unwarp(keys, warp(keys, m))).toBeCloseTo(m, 3);
      expect(outputMs(keys, a, m) + outputMs(keys, m, b)).toBe(outputMs(keys, a, b));
      // never faster than 2x or slower than 0.5x
      expect(warp(keys, b) - warp(keys, a)).toBeGreaterThanOrEqual((b - a) / 2 - 1e-6);
      expect(warp(keys, b) - warp(keys, a)).toBeLessThanOrEqual((b - a) * 2 + 1e-6);
    }), { numRuns: 500 });
  });

  it("matches the sum of small steps along a ramp", () => {
    const keys: SpeedKey[] = [{ t: 1000, pct: 50 }, { t: 5000, pct: 200 }];
    let sum = 0;
    for (let s = 0; s < 6000; s += 0.5) sum += 0.5 / speedAt(keys, s + 0.25);
    expect(warp(keys, 6000)).toBeCloseTo(sum, 2);
  });
});

// three words, a removable middle, then three more: one clip over one invented video
const base = (): Project => {
  const p = projectFrom([["w", 0, 400], ["w", 400, 800], ["g", 800, 1500], ["w", 1500, 1900], ["w", 1900, 2300], ["w", 2300, 3100]]);
  return createClip(p, { id: "c", firstTokenId: "t0", lastTokenId: "t5" });
};

describe("speed in the project, the time map and the plan", () => {
  it("2x halves a clip, 100 takes the speed off, and bad values are refused", () => {
    const p = base();
    const id = p.sequence[0]!.id;
    const normal = createTimeMap(p).duration;
    const fast = setClipSpeed(p, id, 200).project;
    expect(Math.abs(createTimeMap(fast).duration - normal / 2)).toBeLessThanOrEqual(1);
    expect(setClipSpeed(fast, id, 100).project.sequence[0]!.speed).toBeUndefined();
    for (const bad of [49, 201, 120.5, NaN]) expect(setClipSpeed(p, id, bad).note).toBe("bad_speed");
    expect(setClipSpeed(p, id, 100).changed).toBe(false);
  });

  it("saves and reads back, and the validator refuses nonsense", () => {
    const p = setClipSpeed(base(), base().sequence[0]!.id, 50, 150).project;
    const back = parseDocument(JSON.parse(JSON.stringify({ schemaVersion: DOCUMENT_SCHEMA_VERSION, project: p })));
    expect(back.ok && back.project.sequence[0]!.speed).toEqual(p.sequence[0]!.speed);
    const broken = { ...p, sequence: [{ ...p.sequence[0]!, speed: [{ t: 5, pct: 900 }] }] };
    expect(validateProject(broken)).not.toEqual([]);
  });

  it("the export plan carries the curve, its length is the time map's, and a tampered one is refused", () => {
    const p = setClipSpeed(base(), base().sequence[0]!.id, 50, 200).project;
    const r = buildExportPlan(p);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.durationMs).toBe(createTimeMap(p).duration);
    expect(r.plan.segments[0]!.speed).toEqual(p.sequence[0]!.speed);
    const sched = frameSchedule(r.plan);
    expect(Math.abs((sched.frames * 1000) / 30 - r.plan.durationMs)).toBeLessThanOrEqual(34);
    expect(parseExportPlan(JSON.parse(JSON.stringify(r.plan))).ok).toBe(true);
    expect(parseExportPlan({ ...r.plan, segments: r.plan.segments.map((s) => ({ ...s, speed: [{ t: 0, pct: 1000 }] })) }).ok).toBe(false);
    // a container that did not know about speed would see a different total
    expect(parseExportPlan({ ...r.plan, segments: r.plan.segments.map(({ speed: _s, ...s }) => s) }).ok).toBe(false);
  });

  it("a split of a ramp plays straight through: one piece in the plan, and the preview never seeks", () => {
    const p = setClipSpeed(base(), base().sequence[0]!.id, 50, 200).project;
    const id = p.sequence[0]!.id;
    const split = splitClip(p, id, p.tokens.filter((t) => t.kind === "word")[3]!.id, "tail");
    expect(split.changed).toBe(true);
    const a = buildExportPlan(p), b = buildExportPlan(split.project);
    expect(a.ok && b.ok && b.plan.segments).toEqual(a.ok && a.plan.segments);
    const segs = createTimeMap(split.project).segments;
    expect(stepPlayback(segs, 0, segs[0]!.srcEnd + 5).kind).toBe("play");
  });

  it("clean-up measures what is heard: a span at 2x plays half as long", () => {
    const p = base();
    const id = p.sequence[0]!.id;
    const w = p.tokens.find((t) => t.kind === "word")!;
    expect(playedMs(createTimeMap(setClipSpeed(p, id, 200).project), id, w.start, w.end)).toBe(Math.round(w.end / 2) - Math.round(w.start / 2));
  });
});

describe("Nudge to beat on a sped clip", () => {
  it("puts the cut exactly on the beat", () => {
    // clip c1 ends on a word with 900 ms of silence after it in its video; c2 is another stretch of the same video
    let p = projectFrom([["w", 0, 1000], ["g", 1000, 1900], ["w", 1900, 2400], ["w", 2400, 3000], ["w", 3000, 3600]]);
    p = createClip(p, { id: "c1", firstTokenId: "t0", lastTokenId: "t0" });
    p = createClip(p, { id: "c2", firstTokenId: "t3", lastTokenId: "t4" });
    for (const pct of [50, 133, 200]) {
      const fast = setClipSpeed(p, "c1", pct).project;
      const cut = cutsOf(createTimeMap(fast), fast)[0]!;
      const beat = cut.at + 90;
      const r = nudgeCut(fast, "c1", cut.wordId, [beat, beat + 5000]);
      expect(r.changed, `${pct}%`).toBe(true);
      expect(cutsOf(createTimeMap(r.project), r.project)[0]!.at).toBe(beat);
    }
  });
});

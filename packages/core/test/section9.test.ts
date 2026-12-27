import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  applyCommands, createClip, createTimeMap, dragTrimToken, joinClips, removeTokens, reorderClip, reuseClip, rippleDeleteClip, setClipSpeed, snapPoints,
  speedAt, splitClip, tightenPauses, trimClip, validateProject, buildExportPlan, parseExportPlan, deriveCaptions, type Project,
} from "../src";
import { projectFrom } from "./helpers";

// Section 9 audit: timeline and cuts.

const whole = (p: Project, id = "c"): Project => createClip(p, { id, firstTokenId: p.tokens[0]!.id, lastTokenId: p.tokens.at(-1)!.id });
/** Four words, 100 ms of silence between each. */
const four = (): Project => whole(projectFrom([["w", 0, 300], ["w", 400, 700], ["w", 800, 1100], ["w", 1200, 1500]]));
/** What is heard: the source played, with its fades, pieces that join exactly taken together. */
const heard = (p: Project) => {
  const out: Array<[string, number, number, number, number]> = [];
  for (const s of createTimeMap(p).segments) {
    const last = out.at(-1);
    if (last && last[0] === s.assetId && last[2] === s.srcStart && s.lead === 0 && last[4] === 0) { last[2] = s.srcEnd; last[4] = s.tail; }
    else out.push([s.assetId, s.srcStart, s.srcEnd, s.lead, s.tail]);
  }
  return out;
};

describe("cuts and split halves", () => {
  it("does not let a cut word be heard when there is silence on both sides of it", () => {
    const m = createTimeMap(removeTokens(four(), "c", ["t1"]));
    for (const s of m.segments) expect(Math.min(s.srcEnd, 700) - Math.max(s.srcStart, 400)).toBeLessThanOrEqual(0);
  });

  it("adds no fade between two halves given the same speed", () => {
    let p = splitClip(four(), "c", "t2", "d").project;
    p = setClipSpeed(setClipSpeed(p, "c", 150).project, "d", 150).project;
    expect(createTimeMap(p).segments.map((s) => [s.lead, s.tail])).toEqual([[0, 0], [0, 0]]);
  });

  it("splits anywhere next to cuts and shortened pauses without changing what is heard, and joins back", () => {
    const item = fc.record({ word: fc.boolean(), len: fc.integer({ min: 20, max: 900 }), quiet: fc.integer({ min: 0, max: 120 }), cut: fc.boolean() });
    let tried = 0;
    fc.assert(fc.property(fc.array(item, { minLength: 3, maxLength: 12 }), (items) => {
      let at = 0;
      const spec = items.map((i) => {
        const t: ["w" | "g", number, number] = [i.word ? "w" : "g", at + i.quiet, at + i.quiet + i.len];
        at = t[2];
        return t;
      });
      let p = whole(projectFrom(spec));
      const gaps = p.tokens.filter((t, i) => t.kind === "gap" && items[i]!.cut && t.end - t.start > 250).map((t) => t.id);
      if (gaps.length) p = tightenPauses(p, "c", gaps);
      p = removeTokens(p, "c", p.tokens.filter((t, i) => t.kind === "word" && items[i]!.cut).map((t) => t.id));
      for (const t of p.tokens.slice(1)) {
        const r = splitClip(p, "c", t.id, "d");
        if (r.note === "between_cuts") continue;
        const at = p.tokens.indexOf(t);
        const heardWord = (x: (typeof p.tokens)[number]) => x.kind === "word" && !p.sequence[0]!.removed.includes(x.id);
        // A "half" with no word in it has nothing to be exact about.
        if (!p.tokens.slice(0, at).some(heardWord) || !p.tokens.slice(at).some(heardWord)) continue;
        tried++;
        expect(r.note).toBeUndefined();
        expect(validateProject(r.project)).toEqual([]);
        expect(createTimeMap(r.project).duration).toBe(createTimeMap(p).duration);
        expect(heard(r.project)).toEqual(heard(p));
        const joined = joinClips(r.project, "c");
        expect(joined.note).toBeUndefined();
        expect(createTimeMap(joined.project).segments).toEqual(createTimeMap(p).segments);
      }
    }), { numRuns: 1500 });
    expect(tried).toBeGreaterThan(2000);
  });

  it("splits between kept words when a shortened pause and very short cut words lie between them", () => {
    let p = whole(projectFrom([["w", 0, 20], ["w", 47, 106], ["g", 106, 357], ["w", 357, 377], ["w", 443, 463], ["g", 463, 483], ["g", 483, 503]]));
    p = tightenPauses(p, "c", [p.tokens[2]!.id]);
    p = removeTokens(p, "c", [p.tokens[1]!.id, p.tokens[3]!.id]);
    const r = splitClip(p, "c", p.tokens[4]!.id, "d");
    expect(r.note).toBeUndefined();
    expect(heard(r.project)).toEqual(heard(p));
    expect(createTimeMap(joinClips(r.project, "c").project).segments).toEqual(createTimeMap(p).segments);
  });

  it("never plays the same sound twice after a cut at a split is brought back", () => {
    let p = whole(projectFrom([["w", 0, 400], ["w", 400, 700], ["w", 700, 1100]]));
    p = removeTokens(p, "c", ["t1"]);
    p = splitClip(p, "c", "t2", "d").project;
    p = { ...p, sequence: p.sequence.map((c) => ({ ...c, removed: [] })) };
    const s = createTimeMap(p).segments;
    for (let i = 1; i < s.length; i++) expect(s[i]!.srcStart).toBeGreaterThanOrEqual(s[i - 1]!.srcEnd);
  });
});

describe("speed, trimming and removing", () => {
  it("starts a ramp at the first moment that is heard", () => {
    const p = setClipSpeed(removeTokens(four(), "c", ["t0", "t1"]), "c", 50, 200).project;
    const [s] = createTimeMap(p).segments;
    expect(speedAt(p.sequence[0]!.speed, s!.srcStart)).toBeCloseTo(0.5, 2);
    expect(speedAt(p.sequence[0]!.speed, s!.srcEnd)).toBeCloseTo(2, 2);
  });

  it("refuses a trim that would leave nothing to play", () => {
    const p = removeTokens(four(), "c", ["t0", "t1"]);
    const r = trimClip(p, "c", "end", "t1");
    expect(r).toMatchObject({ changed: false, note: "nothing_left" });
    expect(r.project).toBe(p);
  });

  it("does not remove the only clip", () => {
    const p = four();
    expect(rippleDeleteClip(p, "c")).toMatchObject({ changed: false, note: "last_clip", project: p });
  });

  it("a command cannot delete the last line", () => {
    const p = four();
    const r = applyCommands(p, [{ op: "delete_line", line: 1 }]);
    expect(r.project.sequence).toHaveLength(1);
    expect(r.outcomes[0]).toMatchObject({ changed: false });
  });

  it("a small drag past cut words at the edge of a clip leaves them", () => {
    const p = removeTokens(four(), "c", ["t0"]);
    for (const d of [1, 10, 60]) expect(dragTrimToken(p, "c", "start", d)).toBeNull();
    expect(dragTrimToken(p, "c", "start", 400)).toBe("t2");
    expect(dragTrimToken(p, "c", "end", -400)).toBe("t2");
    expect(dragTrimToken(p, "c", "end", 0)).toBeNull();
  });

  it("an inward drag lands where it is dropped on a ramped clip", () => {
    const words = Array.from({ length: 30 }, (_, i) => ["w", i * 200, i * 200 + 200] as ["w", number, number]);
    const p = setClipSpeed(whole(projectFrom(words)), "c", 50, 200).project;
    const tm = createTimeMap(p);
    for (const back of [500, 1500, 3000]) {
      const token = dragTrimToken(p, "c", "end", -back, tm)!;
      const t = p.tokens.find((x) => x.id === token)!;
      expect(Math.abs(tm.toTimeline("c", t.end, "end")! - (tm.duration - back))).toBeLessThanOrEqual(200);
    }
  });
});

describe("using a line again and joining", () => {
  it("copies a line right after itself", () => {
    const r = reuseClip(removeTokens(four(), "c", ["t1"]), "c", "d");
    expect(r.project.sequence.map((c) => c.id)).toEqual(["c", "d"]);
    expect(r.project.sequence[1]!.removed).toEqual(["t1"]);
    expect(validateProject(r.project)).toEqual([]);
  });

  it("joins only a line and the one that carries on from it, shown the same way", () => {
    const p = splitClip(four(), "c", "t2", "d").project;
    expect(joinClips(p, "d").note).toBe("no_next");
    expect(joinClips(reorderClip(p, "d", 0).project, "d").note).toBe("not_continuous");
    expect(joinClips(setClipSpeed(p, "d", 150).project, "c").note).toBe("different_speed");
    expect(joinClips(p, "c").project.sequence).toEqual(four().sequence);
  });

  it("keeps exports and captions whole through reuse and join", () => {
    let p = reuseClip(removeTokens(four(), "c", ["t1"]), "c", "d").project;
    p = joinClips(splitClip(p, "d", "t2", "e").project, "d").project;
    const tm = createTimeMap(p);
    const captions = deriveCaptions(p);
    const built = buildExportPlan(p);
    if (!built.ok) throw new Error(built.error);
    expect(parseExportPlan(JSON.parse(JSON.stringify(built.plan))).ok).toBe(true);
    expect(captions.at(-1)!.end).toBeLessThanOrEqual(tm.duration);
  });
});

describe("snapping", () => {
  it("uses the time map and captions it is given", () => {
    const p = four();
    const derived = { timeMap: createTimeMap(p), captions: deriveCaptions(p, { maxChars: 4, maxLines: 1 } as never) };
    const starts = snapPoints(p, { derived }).filter((x) => x.kind === "caption_start").map((x) => x.ms);
    expect(starts).toEqual(derived.captions.map((c) => c.start));
  });
});

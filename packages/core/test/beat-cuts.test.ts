import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  addTranscript, buildTokens, emptyProject, lateCuts, BEAT_TOLERANCE_MS, applyCleanup, beatSync, buildExportPlan, duplicateClip, reorderClip, suggestCleanup, captionSyncProblems, createTimeMap, cutsOf, loopRange, nudgeCut, parseDocument, projectBeatSync, removeTokens,
  restoreTokens, serializeDocument, snapPoints, splitClip, suggestBeatCuts, trimClip, validateProject, type Project,
} from "../src";
import { speech, S } from "./speech";

const PHRASE = "one two three four five six seven eight nine ten";

/** A sentence with a pause after every word, and the words at `cut` removed. */
function cutProject(pauses: number[], cut: number[]): Project {
  const words = S(PHRASE);
  const spec: Array<string | number> = words.flatMap((w, i) => [w, pauses[i % pauses.length]!]);
  let p = speech(spec);
  const ids = p.tokens.filter((t) => t.kind === "word").map((t) => t.id);
  if (cut.length) p = removeTokens(p, "c1", cut.map((i) => ids[i]!));
  return p;
}

const heard = (p: Project, from: number, to: number): number => createTimeMap(p).segments.reduce((n, s) => n + Math.max(0, Math.min(to, s.srcEnd) - Math.max(from, s.srcStart)), 0);
const times = (p: Project) => cutsOf(createTimeMap(p), p).map((c) => c.at);

const arbitrary = fc.record({
  pauses: fc.array(fc.integer({ min: 0, max: 900 }), { minLength: 1, maxLength: 10 }),
  cut: fc.uniqueArray(fc.integer({ min: 0, max: 9 }), { minLength: 1, maxLength: 7 }),
  first: fc.integer({ min: 0, max: 700 }),
  period: fc.integer({ min: 300, max: 1000 }),
});
const beatsOf = (first: number, period: number) => Array.from({ length: 80 }, (_, i) => first + i * period);

describe("beat sync %", () => {
  it("property: is exactly the share of cuts within the tolerance of a beat", () => {
    const ms = fc.integer({ min: 0, max: 20_000 });
    fc.assert(fc.property(fc.array(ms, { maxLength: 40 }), fc.uniqueArray(ms, { maxLength: 60 }), fc.integer({ min: 0, max: 200 }), (cuts, raw, tol) => {
      const beats = [...raw].sort((a, b) => a - b);
      const want = cuts.filter((c) => beats.some((b) => Math.abs(b - c) <= tol)).length;
      const got = beatSync(cuts, beats, tol);
      expect(got).toEqual({ cuts: cuts.length, onBeat: want, percent: cuts.length ? (100 * want) / cuts.length : null });
    }), { numRuns: 1000 });
  });

  it("property: the same on real projects, counting each jump in the picture once", () => {
    fc.assert(fc.property(arbitrary, ({ pauses, cut, first, period }) => {
      const p = cutProject(pauses, cut);
      const segs = createTimeMap(p).segments;
      const jumps = segs.slice(1).filter((s, i) => segs[i]!.srcEnd !== s.srcStart).map((s) => s.tlStart);
      const beats = beatsOf(first, period);
      const want = jumps.filter((c) => beats.some((b) => Math.abs(b - c) <= BEAT_TOLERANCE_MS)).length;
      expect(projectBeatSync(p, beats)).toEqual({ cuts: jumps.length, onBeat: want, percent: jumps.length ? (100 * want) / jumps.length : null });
    }), { numRuns: 200 });
  });

  it("has no percentage without a cut", () => {
    expect(projectBeatSync(speech(["a", "b"]), [0, 500])).toEqual({ cuts: 0, onBeat: 0, percent: null });
  });
});

/** The rule of SPEC 13.6: nothing kept is trimmed, and nothing of any word is newly heard. */
function assertNeverIntoAWord(before: Project, after: Project): void {
  const cut = new Set(before.sequence[0]!.removed);
  for (const t of before.tokens) {
    if (t.kind !== "word") continue;
    if (cut.has(t.id)) expect(heard(after, t.start, t.end)).toBeLessThanOrEqual(heard(before, t.start, t.end));
    else expect(heard(after, t.start, t.end)).toBe(heard(before, t.start, t.end));
  }
}

describe("nudge to beat", () => {
  it("property: never moves a cut into a word, lands on the beat, moves later cuts by the same amount", () => {
    let moved = 0, refused = 0;
    fc.assert(fc.property(arbitrary, fc.nat(), ({ pauses, cut, first, period }, pick) => {
      const p = cutProject(pauses, cut);
      const cuts = cutsOf(createTimeMap(p), p);
      if (cuts.length === 0) return;
      const i = pick % cuts.length;
      const beats = beatsOf(first, period);
      const r = nudgeCut(p, cuts[i]!.clipId, cuts[i]!.wordId, beats);
      if (!r.changed) { refused++; expect(r.project).toBe(p); expect(r.reason).toBeTruthy(); return; }
      moved++;
      assertNeverIntoAWord(p, r.project);
      expect(validateProject(r.project)).toEqual([]);
      expect(captionSyncProblems(r.project)).toEqual([]);
      const after = times(r.project);
      expect(beats).toContain(after[i]);
      expect(after).toEqual(times(p).map((t, k) => (k < i ? t : t + r.movedMs!)));
    }), { numRuns: 600 });
    expect(moved).toBeGreaterThan(50);
    expect(refused).toBeGreaterThan(50);
  });

  it("property: auto-cut never moves a cut into a word, never lowers the count on beat, and lists what it did", () => {
    let some = 0;
    fc.assert(fc.property(arbitrary, ({ pauses, cut, first, period }) => {
      const p = cutProject(pauses, cut);
      const beats = beatsOf(first, period);
      const plan = suggestBeatCuts(p, beats);
      assertNeverIntoAWord(p, plan.project);
      expect(plan.after).toEqual(projectBeatSync(plan.project, beats));
      if (plan.suggestions.length === 0) expect(plan.project).toBe(p);
      else { some++; expect(plan.after.onBeat).toBeGreaterThan(plan.before.onBeat); expect(plan.project.version).toBe(p.version + 1); }
      // Unticking can bring up new suggestions further on; with every one of them unticked, nothing changes.
      const skip = new Set<string>();
      let rest = plan;
      while (rest.suggestions.some((s) => s.chosen)) {
        for (const s of rest.suggestions) skip.add(s.id);
        rest = suggestBeatCuts(p, beats, skip);
      }
      expect(rest.project).toBe(p);
    }), { numRuns: 300 });
    expect(some).toBeGreaterThan(30);
  });

  it("says why not: already there, no room, estimated times", () => {
    const p = cutProject([600], [4]);
    const [c] = cutsOf(createTimeMap(p), p);
    expect(nudgeCut(p, c!.clipId, c!.wordId, [c!.at + 30]).note).toBe("on_beat");
    expect(nudgeCut(p, c!.clipId, c!.wordId, [c!.at + 5000])).toMatchObject({ changed: false, note: "no_room" });
    expect(nudgeCut(p, c!.clipId, c!.wordId, [c!.at + 5000]).reason).toContain("without going into a word");
    const est: Project = { ...p, tokens: p.tokens.map((t) => (t.id === c!.wordId ? { ...t, estimated: true } : t)) };
    expect(nudgeCut(est, c!.clipId, c!.wordId, [c!.at + 200]).note).toBe("estimated");
    expect(nudgeCut(p, c!.clipId, c!.wordId, []).note).toBe("no_beats");
  });

  it("does not shorten into a held pause", () => {
    const p = cutProject([900], [4]);
    const [c] = cutsOf(createTimeMap(p), p);
    const at = p.tokens.findIndex((t) => t.id === c!.wordId) + 1;
    const held: Project = { ...p, tokens: p.tokens.map((t, i) => (i === at ? { ...t, hold: true } : t)) };
    const cur = cutsOf(createTimeMap(held), held)[0]!;
    expect(nudgeCut(held, cur.clipId, cur.wordId, [cur.at - 300]).changed).toBe(false);
  });

  it("survives saving, splitting and trimming, and is ignored once it no longer fits", () => {
    const p = cutProject([600], [4]);
    const [c] = cutsOf(createTimeMap(p), p);
    // A cut left by a removed word sits at that word's start, so only the pause before it is there to give.
    const r = nudgeCut(p, c!.clipId, c!.wordId, [c!.at - 250]);
    expect(r.changed).toBe(true);
    const saved = parseDocument(JSON.parse(JSON.stringify(serializeDocument(r.project))));
    expect(saved.ok && saved.project).toEqual(r.project);

    const ids = p.tokens.filter((t) => t.kind === "word").map((t) => t.id);
    const split = splitClip(r.project, "c1", ids[7]!, "c2");
    expect(split.changed).toBe(true);
    expect(split.project.sequence[0]!.cutAt).toEqual(r.project.sequence[0]!.cutAt);
    expect(split.project.sequence[1]!.cutAt).toBeUndefined();
    expect(createTimeMap(split.project).duration).toBe(createTimeMap(r.project).duration);

    expect(trimClip(r.project, "c1", "start", ids[6]!).project.sequence[0]!.cutAt).toBeUndefined();

    // Bringing the cut word back: the words play on, nothing is trimmed by the old entry.
    const restored = restoreTokens(r.project, "c1", [ids[4]!]);
    expect(createTimeMap(restored).duration).toBe(createTimeMap(restoreTokens(p, "c1", [ids[4]!])).duration);
  });

  it("refuses a damaged cutAt", () => {
    const p = cutProject([600], [4]);
    const doc = serializeDocument({ ...p, sequence: [{ ...p.sequence[0]!, cutAt: { x: -1 } }] });
    expect(parseDocument(JSON.parse(JSON.stringify(doc))).ok).toBe(false);
  });
});

describe("nudge on edited timelines", () => {
  it("property: reused, reordered lines with shortened pauses: no word is trimmed or newly heard, and the export follows", () => {
    let moved = 0;
    fc.assert(fc.property(arbitrary, fc.integer({ min: 1, max: 8 }), fc.boolean(), ({ pauses, cut, first, period }, splitAt, tighten) => {
      let p = cutProject(pauses, cut);
      const words = p.tokens.filter((t) => t.kind === "word").map((t) => t.id);
      p = splitClip(p, "c1", words[splitAt]!, "c2").project;
      if (tighten) p = applyCleanup(p, suggestCleanup(p));
      p = duplicateClip(p, p.sequence[0]!.id, "c3", p.sequence.length);
      p = reorderClip(p, p.sequence[p.sequence.length - 1]!.id, 0).project;
      const beats = beatsOf(first, period);
      const plan = suggestBeatCuts(p, beats);
      if (plan.suggestions.length === 0) return;
      moved++;
      const q = plan.project;
      expect(validateProject(q)).toEqual([]);
      expect(captionSyncProblems(q)).toEqual([]);
      for (const clip of p.sequence) {
        const span = (x: Project, t: { start: number; end: number }) => createTimeMap(x).segments.filter((s) => s.clipId === clip.id).reduce((n, s) => n + Math.max(0, Math.min(t.end, s.srcEnd) - Math.max(t.start, s.srcStart)), 0);
        for (const t of p.tokens) if (t.kind === "word") expect(span(q, t)).toBeLessThanOrEqual(span(p, t));
        const a = p.tokens.findIndex((t) => t.id === clip.firstTokenId), b = p.tokens.findIndex((t) => t.id === clip.lastTokenId);
        for (const t of p.tokens.slice(a, b + 1)) if (t.kind === "word" && !clip.removed.includes(t.id)) expect(span(q, t)).toBe(span(p, t));
      }
      const built = buildExportPlan(q);
      // The plan joins pieces that play straight through, so compare the joined spans, and the total length.
      const joined = (xs: ReadonlyArray<{ srcStart: number; srcEnd: number }>) => xs.reduce<number[][]>((out, x) => { const last = out[out.length - 1]; if (last && last[1] === x.srcStart) last[1] = x.srcEnd; else out.push([x.srcStart, x.srcEnd]); return out; }, []);
      expect(built.ok && joined(built.plan.segments)).toEqual(joined(createTimeMap(q).segments));
      expect(built.ok && built.plan.durationMs).toBe(createTimeMap(q).duration);
    }), { numRuns: 300 });
    expect(moved).toBeGreaterThan(20);
  });
});

describe("snap and loop", () => {
  it("adds beats inside the video as snap points", () => {
    const p = speech(["a", 400, "b"]);
    const d = createTimeMap(p).duration;
    expect(snapPoints(p, { beats: [100, d, d + 1] }).filter((x) => x.kind === "beat").map((x) => x.ms)).toEqual([100, d]);
  });

  it("loops the beat or the four beats around the playhead", () => {
    const beats = [200, 700, 1200, 1700, 2200, 2700, 3200];
    expect(loopRange(beats, 800, "beat", 10_000)).toEqual({ start: 700, end: 1200 });
    expect(loopRange(beats, 800, "four", 10_000)).toEqual({ start: 200, end: 2200 });
    expect(loopRange(beats, 2300, "four", 3000)).toEqual({ start: 2200, end: 3000 });
    expect(loopRange(beats, 0, "beat", 10_000)).toEqual({ start: 200, end: 700 });
    expect(loopRange([], 0, "beat", 1000)).toBeNull();
  });
});

describe("lateCuts", () => {
  // "one" 0-400, silence, "two" 1500-1900, silence, "three" 3000-3400.
  const spoken = () => {
    const tokens = buildTokens({ assetId: "A", words: ["one", "two", "three"].map((text, i) => ({ text, startMs: i * 1500, endMs: i * 1500 + 400 })), durationMs: 5000 });
    return addTranscript(emptyProject(), "A", tokens).project;
  };
  const id = (p: Project, text: string) => p.tokens.find((t) => t.text === text)!.id;

  it("flags a video that runs on in silence after its last word", () => {
    const p = spoken();
    const clip = p.sequence[0]!;
    const long = { ...p, sequence: [{ ...clip, spanEnd: 5000 }] };
    const late = lateCuts(long, createTimeMap(long));
    expect(late).toHaveLength(1);
    expect(late[0]).toMatchObject({ end: true });
    expect(late[0]!.deadMs).toBeGreaterThan(1500);
  });

  it("passes cuts made just after a word", () => {
    const p = spoken();
    const two = p.tokens.findIndex((t) => t.text === "two");
    const before = p.tokens[two - 1]!; // the pause in front of "two"
    const quiet = removeTokens(p, p.sequence[0]!.id, [before.id, id(p, "two")]);
    expect(lateCuts(quiet, createTimeMap(quiet)).filter((l) => !l.end)).toEqual([]);
    // Cutting the word and keeping the pause in front of it leaves that pause hanging before the cut.
    const hanging = removeTokens(p, p.sequence[0]!.id, [id(p, "two")]);
    expect(lateCuts(hanging, createTimeMap(hanging))[0]).toMatchObject({ end: false, deadMs: 1100 });
  });

  // What is left around a removed filler holds no word, and is still dead air after the last one.
  const said = (words: Array<[string, number, number]>, durationMs: number) => {
    const p = addTranscript(emptyProject(), "A", buildTokens({ assetId: "A", words: words.map(([text, startMs, endMs]) => ({ text, startMs, endMs })), durationMs })).project;
    return removeTokens(p, p.sequence[0]!.id, p.tokens.filter((t) => t.text === "um").map((t) => t.id));
  };

  it("counts the quiet left after a removed filler at the end", () => {
    const p = said([["hello", 0, 1000], ["um", 1300, 1600]], 4000);
    const clip = p.sequence[0]!;
    const to = { ...p, sequence: [{ ...clip, spanEnd: 4000 }] };
    const late = lateCuts(to, createTimeMap(to));
    expect(late).toHaveLength(1);
    expect(late[0]).toMatchObject({ end: true });
    expect(late[0]!.deadMs).toBeGreaterThan(2000);
  });

  it("adds up the quiet between two words across several removed fillers", () => {
    const p = said([["hello", 0, 400], ["um", 800, 1000], ["um", 1400, 1600], ["um", 2000, 2200], ["bye", 2600, 3000]], 3000);
    const late = lateCuts(p, createTimeMap(p)).filter((l) => !l.end);
    expect(late).toHaveLength(1);
    expect(late[0]!.deadMs).toBe(1200);
  });
});

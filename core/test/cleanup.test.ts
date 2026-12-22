import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  applyCleanup, buildExportPlan, buildTokens, createClip, createTimeMap, duplicateClip, emptyProject, holdSoundPauses, isFiller,
  parseDocument, parseExportPlan, restorePause, restoreTokens, serializeDocument, setAudioSettings, setHold, suggestCleanup, type Project,
} from "../src";

type W = [string, number, number];
function project(words: W[], durationMs?: number): Project {
  const tokens = buildTokens({ assetId: "a", words: words.map(([text, startMs, endMs]) => ({ text, startMs, endMs })), ...(durationMs ? { durationMs } : {}) });
  return createClip({ ...emptyProject(), tokens }, { id: "c", firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id });
}
const content = (p: Project) => ({ ...p, version: 0 });
const two = () => project([["one", 0, 300], ["two", 2100, 2400]]);

describe("fillers", () => {
  it("proposes um, uh, er and drawn-out spellings only", () => {
    for (const w of ["um", "Um,", "uh", "uhm", "ummm", "er", "erm", "Uhh..."]) expect(isFiller(w), w).toBe(true);
    for (const w of ["like", "umbrella", "ER", "err", "her", "uh-huh", "a", "eh"]) expect(isFiller(w), w).toBe(false);
  });
});

describe("pauses", () => {
  it("shortens a long pause to 250 ms, 125 on each side", () => {
    const p = two();
    const [s] = suggestCleanup(p);
    expect(s).toMatchObject({ kind: "pause", fromMs: 1800, toMs: 250 });
    const q = applyCleanup(p, [s!]);
    expect(createTimeMap(q).segments.map((x) => [x.srcStart, x.srcEnd])).toEqual([[0, 425], [1975, 2400]]);
    expect(suggestCleanup(q)).toEqual([]);
  });
  it("keeps 125 ms at the start and end of a clip", () => {
    const p = project([["one", 1000, 1300]], 3000);
    const q = applyCleanup(p, suggestCleanup(p));
    expect(createTimeMap(q).segments.map((x) => [x.srcStart, x.srcEnd])).toEqual([[875, 1425]]);
  });
  it("treats the silence around a cut filler as one pause", () => {
    const p = project([["one", 0, 300], ["um", 900, 1200], ["two", 1800, 2100]]);
    const s = suggestCleanup(p);
    expect(s.map((x) => x.kind)).toEqual(["pause", "filler"]);
    const q = applyCleanup(p, s);
    expect(createTimeMap(q).duration).toBe(300 + 250 + 300);
    // Keeping the um: its two pauses are suggested separately, and the word stays.
    expect(suggestCleanup(p, new Set([s[1]!.id])).filter((x) => x.kind === "pause")).toHaveLength(2);
    // Bringing only the um back leaves both pauses short.
    expect(createTimeMap(restoreTokens(q, "c", s[1]!.tokenIds)).duration).toBe(300 + 250 + 300 + 250 + 300);
    // One restore of the pause gives the whole silence back.
    expect(createTimeMap(restorePause(q, "c", s[0]!.tokenIds[1]!)).segments.length).toBeGreaterThan(0);
    expect(restorePause(q, "c", s[0]!.tokenIds[1]!).sequence[0]!.tightened).toBeUndefined();
  });
  it("skips a held pause, and letting go brings the suggestion back", () => {
    const p = two();
    const gap = p.tokens.find((t) => t.kind === "gap")!.id;
    const held = setHold(p, gap, true);
    expect(suggestCleanup(held)).toEqual([]);
    expect(createTimeMap(applyCleanup(held, suggestCleanup(p))).duration).toBe(2400); // a stale suggestion does nothing to it
    expect(content(setHold(held, gap, false))).toEqual(content(p));
  });
  it("holds pauses that contain a sound", () => {
    const tokens = holdSoundPauses(two().tokens, [{ text: "(laughs)", startMs: 500, endMs: 900 }]);
    expect(tokens.find((t) => t.kind === "gap")!.hold).toBe(true);
  });
  it("each copy of a reused line is shortened on its own", () => {
    const p = duplicateClip(two(), "c", "d");
    const q = applyCleanup(p, suggestCleanup(p).filter((s) => s.clipId === "c"));
    expect(createTimeMap(q).duration).toBe(850 + 2400);
  });
});

describe("reused lines", () => {
  it("a copy starts with the same shortened pauses, and restoring one copy leaves the other", () => {
    const p = two();
    const tight = applyCleanup(p, suggestCleanup(p));
    const copy = duplicateClip(tight, "c", "d");
    expect(copy.sequence[1]!.tightened).toEqual(tight.sequence[0]!.tightened);
    expect(copy.sequence[1]!.tightened).not.toBe(tight.sequence[0]!.tightened);
    const back = restorePause(copy, "c", copy.sequence[0]!.tightened![0]!);
    expect(back.sequence[0]!.tightened).toBeUndefined();
    expect(back.sequence[1]!.tightened).toHaveLength(1);
  });
});

describe("safety", () => {
  const speech = fc.array(fc.record({ quiet: fc.integer({ min: 0, max: 2000 }), len: fc.integer({ min: 60, max: 700 }), um: fc.boolean() }), { minLength: 1, maxLength: 12 });
  it("never trims a surviving word, and every removal restores exactly", () => {
    fc.assert(fc.property(speech, (list) => {
      let t = 0;
      const words: W[] = list.map((w, i) => { const s = t + w.quiet; t = s + w.len; return [w.um ? "um" : `w${i}`, s, t]; });
      const p = project(words, t + 500);
      const all = suggestCleanup(p);
      const q = applyCleanup(p, all);
      const tm = createTimeMap(q);
      for (const tok of q.tokens) {
        if (tok.kind !== "word" || q.sequence[0]!.removed.includes(tok.id)) continue;
        expect(tm.segments.some((s) => s.srcStart <= tok.start && s.srcEnd >= tok.end)).toBe(true);
      }
      expect(tm.duration).toBeLessThanOrEqual(createTimeMap(p).duration);
      let back = q;
      for (const s of all) back = s.kind === "filler" ? restoreTokens(back, "c", s.tokenIds) : restorePause(back, "c", s.tokenIds[0]!);
      expect(content(back)).toEqual(content(p));
    }), { numRuns: 500 });
  });
});

describe("saved format and plan", () => {
  it("keeps shortened pauses and audio settings through save and export", () => {
    const p = two();
    const q = setAudioSettings(applyCleanup(p, suggestCleanup(p)), { loudness: false, denoise: true });
    const r = parseDocument(JSON.parse(JSON.stringify(serializeDocument(q))));
    expect(r.ok && r.project).toEqual(q);
    const plan = buildExportPlan(q);
    expect(plan.ok && parseExportPlan(plan.plan)).toMatchObject({ ok: true, plan: { durationMs: 850, audio: { loudness: false, denoise: true } } });
  });
  it("loudness is on and denoise off by default", () => {
    const plan = buildExportPlan(two());
    expect(plan.ok && plan.plan.audio).toEqual({ loudness: true, denoise: false });
  });
  it("rejects a shortened word and bad audio settings", () => {
    const p = two();
    const word = p.tokens[0]!.id;
    expect(parseDocument({ schemaVersion: 1, project: { ...p, sequence: [{ ...p.sequence[0]!, tightened: [word] }] } }).ok).toBe(false);
    expect(parseDocument({ schemaVersion: 1, project: { ...p, audio: { loudness: 1, denoise: false } } }).ok).toBe(false);
  });
});

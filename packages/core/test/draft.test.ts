import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { applyDraft, buildTokens, createClip, createTimeMap, emptyProject, setHold, setReframeKeys, type Project, type ReframeKey } from "../src";

type W = [string, number, number];
const project = (words: W[], assetId = "a", id = "c", base: Project = emptyProject()): Project => {
  const tokens = buildTokens({ assetId, words: words.map(([text, startMs, endMs]) => ({ text, startMs, endMs })) });
  const withTokens = { ...base, tokens: [...base.tokens, ...tokens] };
  return createClip(withTokens, { id, firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id });
};
const PATH: ReframeKey[] = [{ t: 0, x: 3000 }, { t: 100_000, x: 6000 }];
const RAW = () => project([["so", 0, 300], ["um", 900, 1200], ["this", 1800, 2100], ["is", 2100, 2400], ["it", 4400, 4700]]);

describe("applyDraft", () => {
  it("cuts fillers, shortens pauses, frames the clip, and reports what it did", () => {
    const p = RAW();
    const r = applyDraft(p, "a", { kind: "path", path: PATH });
    expect(r.changed).toBe(true);
    expect(r.report).toMatchObject({ assetId: "a", clips: 1, fillersCut: 1, pausesShortened: 2, framing: "followed" });
    expect(r.report.savedMs).toBe(createTimeMap(p).duration - createTimeMap(r.project).duration);
    expect(r.report.savedMs).toBeGreaterThan(2000);
    expect(r.project.sequence[0]!.removed).toHaveLength(1);
    expect(r.project.sequence[0]!.reframe!.keys.length).toBeGreaterThan(0);
    expect(r.project.tokens).toBe(p.tokens); // the transcript itself is never touched
  });
  it("leaves the picture alone when there is no path, and says why", () => {
    for (const k of ["tall", "no_face", "unavailable"] as const) {
      const r = applyDraft(RAW(), "a", { kind: k });
      expect(r.report.framing).toBe(k);
      expect(r.project.sequence[0]!.reframe).toBeUndefined();
      expect(r.report.fillersCut).toBe(1);
    }
  });
  it("keeps framing the person already set, and does nothing twice", () => {
    const p0 = RAW();
    const set = setReframeKeys(p0, "c", [{ t: 0, x: 1234 }]).project;
    const r = applyDraft(set, "a", { kind: "path", path: PATH });
    expect(r.project.sequence[0]!.reframe).toEqual({ keys: [{ t: 0, x: 1234 }] });
    expect(r.report.framing).toBe("kept");
    const again = applyDraft(r.project, "a", { kind: "path", path: PATH });
    expect(again.changed).toBe(false);
    expect(again.project).toBe(r.project);
    expect(again.report).toMatchObject({ fillersCut: 0, pausesShortened: 0, savedMs: 0 });
  });
  it("only touches clips of its own video", () => {
    const both = project([["x", 0, 300], ["um", 900, 1200], ["y", 1800, 2100]], "b", "d", RAW());
    const r = applyDraft(both, "a", { kind: "path", path: PATH });
    const other = r.project.sequence.find((c) => c.id === "d")!;
    expect(other.removed).toEqual([]);
    expect(other.tightened).toBeUndefined();
    expect(other.reframe).toBeUndefined();
    expect(r.report.clips).toBe(1);
  });
  it("property: no surviving word is trimmed, held pauses survive, and the project stays valid", () => {
    const arb = fc.array(fc.tuple(fc.constantFrom("hello", "um", "uh", "world", "ok"), fc.integer({ min: 0, max: 2500 }), fc.boolean()), { minLength: 2, maxLength: 14 });
    fc.assert(fc.property(arb, (spec) => {
      let t = 0;
      const words: W[] = spec.map(([text, pause]) => { t += pause; const w: W = [text, t, t + 260]; t += 260; return w; });
      let p = project(words);
      const gaps = p.tokens.filter((x) => x.kind === "gap");
      const held = new Set<string>();
      gaps.forEach((g, i) => { if (spec[i % spec.length]![2]) { p = setHold(p, g.id, true); held.add(g.id); } });
      const r = applyDraft(p, "a", { kind: "path", path: PATH });
      const tm = createTimeMap(r.project);
      const cut = new Set(r.project.sequence[0]!.removed);
      for (const w of r.project.tokens.filter((x) => x.kind === "word" && !cut.has(x.id))) {
        expect(tm.segments.some((s) => s.srcStart <= w.start && s.srcEnd >= w.end), `${w.text}@${w.start}`).toBe(true);
      }
      for (const id of held) expect(r.project.sequence[0]!.tightened ?? []).not.toContain(id);
      expect(createTimeMap(r.project).duration).toBeLessThanOrEqual(createTimeMap(p).duration);
    }), { numRuns: 80 });
  });
});

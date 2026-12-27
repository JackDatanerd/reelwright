import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CROSSFADE_MS, CUT_PADDING_MS, createClip, createTimeMap, removeTokens, type Project } from "../src";
import { projectFrom } from "./helpers";

// Session 9 (SPEC 6): padding around cuts and the 15 ms crossfade. Words: t0 0-300, t1 400-700, t2 800-1100.
const three = (): Project => createClip(projectFrom([["w", 0, 300], ["w", 400, 700], ["w", 800, 1100]]), { id: "c", firstTokenId: "t0", lastTokenId: "t2" });

describe("padding and crossfade: examples", () => {
  it("constants are the SPEC numbers", () => {
    expect(CUT_PADDING_MS).toBe(40);
    expect(CROSSFADE_MS).toBe(15);
  });

  it("takes nothing from a cut word when there is 40 ms of silence beside it", () => {
    const m = createTimeMap(removeTokens(three(), "c", ["t1"]));
    expect(m.segments.map((s) => [s.srcStart, s.srcEnd])).toEqual([[0, 400], [700, 1100]]);
  });

  it("takes only what a shorter silence lacks from the cut word", () => {
    const p = createClip(projectFrom([["w", 0, 300], ["w", 310, 700], ["w", 725, 1100]]), { id: "c", firstTokenId: "t0", lastTokenId: "t2" });
    const m = createTimeMap(removeTokens(p, "c", ["t1"]));
    expect(m.segments.map((s) => [s.srcStart, s.srcEnd])).toEqual([[0, 340], [685, 1100]]);
  });

  it("with no silence, keeps 40 ms of the cut on each side and crossfades the join", () => {
    const tight = createClip(projectFrom([["w", 0, 400], ["w", 400, 700], ["w", 700, 1100]]), { id: "c", firstTokenId: "t0", lastTokenId: "t2" });
    const m = createTimeMap(removeTokens(tight, "c", ["t1"]));
    expect(m.segments.map((s) => [s.srcStart, s.srcEnd, s.lead, s.tail])).toEqual([[0, 440, 0, 7], [660, 1100, 8, 0]]);
    expect(m.duration).toBe(440 + 440);
    // The words themselves stay inside what is kept, and the timeline shifts only by what the cut removed.
    expect(m.toTimeline("c", 400, "end")).toBe(400);
    expect(m.toTimeline("c", 700)).toBe(480);
    expect(m.toTimeline("c", 1100, "end")).toBe(880);
  });

  it("a short cut keeps at most a quarter on each side, so half of it is always cut", () => {
    const p = createClip(projectFrom([["w", 0, 300], ["w", 300, 360], ["w", 360, 700]]), { id: "c", firstTokenId: "t0", lastTokenId: "t2" });
    const m = createTimeMap(removeTokens(p, "c", ["t1"]));
    expect(m.segments.map((s) => [s.srcStart, s.srcEnd])).toEqual([[0, 315], [345, 700]]);
    expect(m.segments[0]!.tail + m.segments[1]!.lead).toBeLessThanOrEqual(CROSSFADE_MS);
    expect(m.segments[0]!.srcEnd + m.segments[0]!.tail).toBeLessThanOrEqual(m.segments[1]!.srcStart - m.segments[1]!.lead);
  });

  it("no padding at the outer edge of a clip: nothing there survives to protect", () => {
    const m = createTimeMap(removeTokens(three(), "c", ["t0"]));
    expect(m.segments.map((s) => [s.srcStart, s.srcEnd, s.lead, s.tail])).toEqual([[300, 1100, 0, 0]]);
    const end = createTimeMap(removeTokens(three(), "c", ["t2"]));
    expect(end.segments.map((s) => [s.srcStart, s.srcEnd])).toEqual([[0, 800]]);
  });

  it("two cuts in a row are one hole", () => {
    const p = createClip(projectFrom([["w", 0, 300], ["w", 300, 500], ["w", 500, 700], ["w", 700, 1000]]), { id: "c", firstTokenId: "t0", lastTokenId: "t3" });
    const m = createTimeMap(removeTokens(p, "c", ["t1", "t2"]));
    expect(m.segments.map((s) => [s.srcStart, s.srcEnd])).toEqual([[0, 340], [660, 1000]]);
  });

  it("a clip that carries on from where the last one stopped plays straight through, with no crossfade", () => {
    let p = projectFrom([["w", 0, 300], ["w", 300, 600], ["w", 600, 900]]);
    p = createClip(p, { id: "a", firstTokenId: "t0", lastTokenId: "t1" });
    p = createClip(p, { id: "b", firstTokenId: "t2", lastTokenId: "t2" });
    const m = createTimeMap(p);
    expect(m.segments.map((s) => [s.lead, s.tail])).toEqual([[0, 0], [0, 0]]);
  });

  it("two separate clips are crossfaded, and the later one cannot reach before the start of the file", () => {
    let p = projectFrom([["w", 0, 300], ["w", 300, 600], ["w", 600, 900]]);
    p = createClip(p, { id: "a", firstTokenId: "t1", lastTokenId: "t1" });
    p = createClip(p, { id: "b", firstTokenId: "t0", lastTokenId: "t0" });
    const m = createTimeMap(p);
    expect(m.segments.map((s) => [s.lead, s.tail])).toEqual([[0, 7], [0, 0]]); // b starts at 0 ms: nothing before it
  });

  it("padding 0 and crossfade 0 give back the plain cut", () => {
    const m = createTimeMap(removeTokens(three(), "c", ["t1"]), { paddingMs: 0, crossfadeMs: 0 });
    expect(m.segments.map((s) => [s.srcStart, s.srcEnd, s.lead, s.tail])).toEqual([[0, 400, 0, 0], [700, 1100, 0, 0]]);
  });
});

const spec = fc
  .record({
    parts: fc.array(fc.record({ gap: fc.integer({ min: 0, max: 250 }), word: fc.integer({ min: 1, max: 500 }) }), { minLength: 3, maxLength: 16 }),
    clips: fc.integer({ min: 1, max: 3 }),
    seed: fc.integer({ min: 0, max: 1_000_000 }),
  })
  .map(({ parts, clips, seed }) => {
    let s = seed + 1;
    const rnd = (n: number) => ((s = (s * 1103515245 + 12345) % 2147483648), s % n);
    const rows: Array<["w" | "g", number, number]> = [];
    let t = 0;
    for (const d of parts) {
      if (d.gap >= 200) rows.push(["g", t, t + d.gap]);
      t += d.gap;
      rows.push(["w", t, t + d.word]);
      t += d.word;
    }
    let p = projectFrom(rows);
    const n = p.tokens.length;
    for (let k = 0; k < clips; k++) {
      const a = rnd(n);
      const b = a + rnd(n - a);
      p = createClip(p, { id: `c${k}`, firstTokenId: `t${a}`, lastTokenId: `t${b}` });
      p = removeTokens(p, `c${k}`, p.tokens.slice(a, b + 1).filter(() => rnd(3) === 0).map((x) => x.id));
    }
    return p;
  });

describe("padding and crossfade: properties", () => {
  it("no surviving word is trimmed; pieces never overlap; the timeline is the sum of the pieces", () => {
    fc.assert(
      fc.property(spec, (p) => {
        const m = createTimeMap(p);
        expect(m.duration).toBe(m.segments.reduce((n, s) => n + (s.srcEnd - s.srcStart), 0));
        let t = 0;
        for (const s of m.segments) {
          expect(s.tlStart).toBe(t);
          t = s.tlEnd;
          expect(s.srcEnd).toBeGreaterThan(s.srcStart);
        }
        for (const clip of p.sequence) {
          const a = p.tokens.findIndex((x) => x.id === clip.firstTokenId);
          const b = p.tokens.findIndex((x) => x.id === clip.lastTokenId);
          const cut = new Set(clip.removed);
          for (const tok of p.tokens.slice(a, b + 1)) {
            if (cut.has(tok.id) || tok.end <= tok.start) continue;
            const inside = m.segments.filter((s) => s.clipId === clip.id).some((s) => s.srcStart <= tok.start && tok.end <= s.srcEnd);
            expect(inside).toBe(true);
          }
        }
      }),
      { numRuns: 400 },
    );
  });

  it("a cut always removes at least half of itself, and the crossfade audio never uses the same sound twice", () => {
    fc.assert(
      fc.property(spec, (p) => {
        const m = createTimeMap(p);
        const bare = createTimeMap(p, { paddingMs: 0, crossfadeMs: 0 });
        const removedBare = bare.segments.length ? bare.duration : 0;
        const removedPadded = m.duration;
        // Padding only adds back what a cut removed, and at most half of it.
        const cutTime = p.sequence.reduce((n, c) => {
          const a = p.tokens.findIndex((x) => x.id === c.firstTokenId);
          const b = p.tokens.findIndex((x) => x.id === c.lastTokenId);
          const span = p.tokens[b]!.end - p.tokens[a]!.start;
          return n + span;
        }, 0);
        expect(removedPadded).toBeGreaterThanOrEqual(removedBare);
        const cutAway = cutTime - removedBare;
        expect(removedPadded - removedBare).toBeLessThanOrEqual(Math.ceil(cutAway / 2));
        for (let i = 0; i + 1 < m.segments.length; i++) {
          const a = m.segments[i]!;
          const b = m.segments[i + 1]!;
          expect(a.tail + b.lead).toBeLessThanOrEqual(CROSSFADE_MS);
          if (a.clipId === b.clipId) expect(a.srcEnd + a.tail).toBeLessThanOrEqual(b.srcStart - b.lead);
          expect(b.lead).toBeLessThanOrEqual(b.srcStart);
        }
        expect(m.segments[0]?.lead ?? 0).toBe(0);
        expect(m.segments.at(-1)?.tail ?? 0).toBe(0);
      }),
      { numRuns: 400 },
    );
  });

  it("every surviving word maps to the timeline and back", () => {
    fc.assert(
      fc.property(spec, (p) => {
        const m = createTimeMap(p);
        for (const clip of p.sequence) {
          const a = p.tokens.findIndex((x) => x.id === clip.firstTokenId);
          const b = p.tokens.findIndex((x) => x.id === clip.lastTokenId);
          const cut = new Set(clip.removed);
          for (const tok of p.tokens.slice(a, b + 1)) {
            if (cut.has(tok.id) || tok.end <= tok.start) continue;
            const tl = m.toTimeline(clip.id, tok.start);
            expect(tl).not.toBeNull();
            expect(m.toSource(tl!)).toMatchObject({ clipId: clip.id, srcMs: tok.start });
          }
        }
      }),
      { numRuns: 300 },
    );
  });
});

describe("a stretch of cut words is one cut", () => {
  it("the short silence between two cut neighbours goes with them, so no sliver is left behind", () => {
    // 50 ms of untokenised silence between each pair of words.
    const p = createClip(projectFrom([["w", 0, 300], ["w", 350, 650], ["w", 700, 1000], ["w", 1050, 1350]]), { id: "c", firstTokenId: "t0", lastTokenId: "t3" });
    const m = createTimeMap(removeTokens(p, "c", ["t1", "t2"]), { paddingMs: 0, crossfadeMs: 0 });
    expect(m.segments.map((s) => [s.srcStart, s.srcEnd])).toEqual([[0, 350], [1000, 1350]]);
  });
  it("but a word that stays between two cuts keeps its silence", () => {
    const p = createClip(projectFrom([["w", 0, 300], ["w", 350, 650], ["w", 700, 1000], ["w", 1050, 1350], ["w", 1400, 1700]]), { id: "c", firstTokenId: "t0", lastTokenId: "t4" });
    const m = createTimeMap(removeTokens(p, "c", ["t1", "t3"]), { paddingMs: 0, crossfadeMs: 0 });
    expect(m.segments.map((s) => [s.srcStart, s.srcEnd])).toEqual([[0, 350], [650, 1050], [1350, 1700]]);
  });
});

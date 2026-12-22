import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  CoreError,
  createClip,
  createTimeMap,
  duplicateClip,
  moveClip,
  removeTokens,
  toSource,
  toTimeline,
  type Project,
} from "../src";

// The cut mechanism itself, without Session 9 padding and crossfades (those have their own tests below).
const NOPAD = { paddingMs: 0, crossfadeMs: 0 };
import { BASIC, projectFrom } from "./helpers";

const one = (): Project => createClip(BASIC(), { id: "c1", firstTokenId: "t0", lastTokenId: "t5" });

describe("time mapping: no cuts", () => {
  it("is the identity offset of the clip start", () => {
    const m = createTimeMap(one(), NOPAD);
    expect(m.duration).toBe(1100);
    expect(m.toTimeline("c1", 450)).toBe(450);
    expect(m.toSource(450)).toEqual({ clipId: "c1", assetId: "a1", srcMs: 450 });
  });

  it("starts a clip that does not begin at 0 at timeline 0", () => {
    const p = createClip(BASIC(), { id: "c1", firstTokenId: "t2", lastTokenId: "t3" });
    const m = createTimeMap(p, NOPAD);
    expect(m.duration).toBe(300);
    expect(m.toTimeline("c1", 400)).toBe(0);
    expect(m.toTimeline("c1", 100)).toBeNull(); // outside the clip
  });
});

describe("time mapping: cuts", () => {
  it("closes up a cut word and has no mapping inside it", () => {
    const p = removeTokens(one(), "c1", ["t2"]); // word 400-500
    const m = createTimeMap(p, NOPAD);
    expect(m.duration).toBe(1000);
    expect(m.toTimeline("c1", 450)).toBeNull();
    expect(m.toTimeline("c1", 400)).toBeNull();
    expect(m.toTimeline("c1", 500)).toBe(400); // next word starts where the cut word began
    expect(m.toTimeline("c1", 1000)).toBe(900); // everything after the cut shifts left by 100
    expect(m.toSource(400)).toEqual({ clipId: "c1", assetId: "a1", srcMs: 500 });
  });

  it("handles a cut at the very start and the very end of a clip", () => {
    const p = removeTokens(one(), "c1", ["t0", "t5"]);
    const m = createTimeMap(p, NOPAD);
    expect(m.duration).toBe(1100 - 100 - 100);
    expect(m.toTimeline("c1", 100)).toBe(0);
    expect(m.toTimeline("c1", 1000)).toBeNull();
    expect(m.toTimeline("c1", 1000, "end")).toBe(900); // end of the last surviving token
  });

  it("closes up adjacent cuts as one hole", () => {
    const p = removeTokens(one(), "c1", ["t1", "t2", "t3"]); // 100-700
    const m = createTimeMap(p, NOPAD);
    expect(m.duration).toBe(500);
    expect(m.toTimeline("c1", 700)).toBe(100);
    expect(m.segments.length).toBe(2);
  });

  it("uses end edge for word ends so a caption end lands on the last frame of the word", () => {
    const p = removeTokens(one(), "c1", ["t2"]);
    const m = createTimeMap(p, NOPAD);
    expect(m.toTimeline("c1", 100, "end")).toBe(100); // end of word t0
    expect(m.toTimeline("c1", 400, "end")).toBe(400); // end of the gap before the cut word
    expect(m.toTimeline("c1", 700, "end")).toBe(600); // end of word t3 (500-700) after closing the cut
  });

  it("keeps the short silence that is not a gap token", () => {
    const p = createClip(projectFrom([["w", 0, 100], ["w", 150, 250], ["w", 300, 400]]), { id: "c", firstTokenId: "t0", lastTokenId: "t2" });
    const cut = removeTokens(p, "c", ["t1"]);
    const m = createTimeMap(cut, NOPAD);
    expect(m.duration).toBe(400 - 100); // only the cut word's own 100 ms disappears
    expect(m.toTimeline("c", 120)).toBe(120); // the 100-150 sliver survives
  });
});

describe("time mapping: reorder", () => {
  const three = () => {
    let p = createClip(BASIC(), { id: "A", firstTokenId: "t0", lastTokenId: "t0" }); // 100 ms
    p = createClip(p, { id: "B", firstTokenId: "t2", lastTokenId: "t3" }); // 300 ms
    p = createClip(p, { id: "C", firstTokenId: "t5", lastTokenId: "t5" }); // 100 ms
    return p;
  };

  it("lays clips end to end in sequence order", () => {
    const m = createTimeMap(three(), NOPAD);
    expect([m.clipStart("A"), m.clipStart("B"), m.clipStart("C")]).toEqual([0, 100, 400]);
    expect(m.duration).toBe(500);
  });

  it("moves timeline positions when clips are reordered, but never source times", () => {
    const p = moveClip(three(), "C", 0);
    const m = createTimeMap(p, NOPAD);
    expect([m.clipStart("C"), m.clipStart("A"), m.clipStart("B")]).toEqual([0, 100, 200]);
    expect(m.toTimeline("B", 450)).toBe(250);
    expect(m.toSource(250)).toEqual({ clipId: "B", assetId: "a1", srcMs: 450 });
    expect(m.toSource(50)).toEqual({ clipId: "C", assetId: "a1", srcMs: 1050 });
  });
});

describe("time mapping: reuse", () => {
  it("maps the same source time to two timeline times, one per clip", () => {
    let p = createClip(BASIC(), { id: "c1", firstTokenId: "t2", lastTokenId: "t3" }); // 400-700
    p = duplicateClip(p, "c1", "c2");
    p = removeTokens(p, "c2", ["t2"]); // second use drops the first word
    const m = createTimeMap(p, NOPAD);
    expect(m.clipStart("c1")).toBe(0);
    expect(m.clipStart("c2")).toBe(300);
    expect(m.toTimeline("c1", 550)).toBe(150);
    expect(m.toTimeline("c2", 550)).toBe(300 + (550 - 500));
    expect(m.toTimeline("c2", 450)).toBeNull(); // cut only in the second use
    expect(m.toTimeline("c1", 450)).toBe(50);
    expect(m.toSource(350)).toEqual({ clipId: "c2", assetId: "a1", srcMs: 550 });
    expect(m.duration).toBe(300 + 200);
  });
});

describe("time mapping: edge cases", () => {
  it("returns null past the end, and the top-level wrappers agree with the map", () => {
    const p = one();
    expect(toSource(p, 1100)).toBeNull();
    expect(toSource(p, 1100, "end")).toEqual({ clipId: "c1", assetId: "a1", srcMs: 1100 });
    expect(toSource(p, -1)).toBeNull();
    expect(toTimeline(p, "c1", 450)).toBe(450);
  });

  it("throws for an unknown clip and for an invalid project", () => {
    expect(() => createTimeMap(one(), NOPAD).toTimeline("nope", 0)).toThrow(CoreError);
    const broken = { ...one(), sequence: [{ id: "c", assetId: "a1", firstTokenId: "t0", lastTokenId: "zzz", removed: [] }] };
    expect(() => createTimeMap(broken, NOPAD)).toThrow(CoreError);
  });

  it("handles an empty sequence", () => {
    const m = createTimeMap(BASIC(), NOPAD);
    expect(m.duration).toBe(0);
    expect(m.toSource(0)).toBeNull();
  });
});

// ---- Property tests: round-trip time mapping over random projects ----

const projectArb = fc
  .record({
    durations: fc.array(fc.record({ gap: fc.integer({ min: 0, max: 400 }), word: fc.integer({ min: 1, max: 600 }) }), { minLength: 3, maxLength: 14 }),
    clipCount: fc.integer({ min: 1, max: 4 }),
    seed: fc.integer({ min: 0, max: 1_000_000 }),
  })
  .map(({ durations, clipCount, seed }) => {
    // Deterministic pseudo-random choices from the seed.
    let s = seed + 1;
    const rnd = (n: number) => {
      s = (s * 1103515245 + 12345) % 2147483648;
      return s % n;
    };
    const spec: Array<["w" | "g", number, number]> = [];
    let t = 0;
    for (const d of durations) {
      if (d.gap >= 200) spec.push(["g", t, t + d.gap]);
      t += d.gap;
      spec.push(["w", t, t + d.word]);
      t += d.word;
    }
    let p = projectFrom(spec);
    const n = p.tokens.length;
    for (let k = 0; k < clipCount; k++) {
      const a = rnd(n);
      const b = a + rnd(n - a);
      p = createClip(p, { id: `c${k}`, firstTokenId: `t${a}`, lastTokenId: `t${b}` });
      const cuts = p.tokens.slice(a, b + 1).filter(() => rnd(3) === 0).map((x) => x.id);
      p = removeTokens(p, `c${k}`, cuts);
    }
    if (clipCount > 1) p = moveClip(p, `c${clipCount - 1}`, rnd(clipCount));
    return p;
  });

describe("time mapping: round trips (property)", () => {
  it("toSource(toTimeline(x)) === x for every surviving source time, both edges", () => {
    fc.assert(
      fc.property(projectArb, (p) => {
        const m = createTimeMap(p, NOPAD);
        for (const seg of m.segments) {
          const points = [seg.srcStart, seg.srcStart + 1, Math.floor((seg.srcStart + seg.srcEnd) / 2), seg.srcEnd - 1, seg.srcEnd];
          for (const x of points) {
            for (const edge of ["start", "end"] as const) {
              const ok = edge === "start" ? x >= seg.srcStart && x < seg.srcEnd : x > seg.srcStart && x <= seg.srcEnd;
              if (!ok) continue;
              const tl = m.toTimeline(seg.clipId, x, edge);
              expect(tl).not.toBeNull();
              expect(m.toSource(tl!, edge)).toEqual({ clipId: seg.clipId, assetId: seg.assetId, srcMs: x });
            }
          }
        }
      }),
      { numRuns: 300 },
    );
  });

  it("toTimeline(toSource(t)) === t for every output time, both edges", () => {
    fc.assert(
      fc.property(projectArb, fc.integer({ min: 0, max: 5000 }), (p, raw) => {
        const m = createTimeMap(p, NOPAD);
        if (m.duration === 0) return;
        for (const edge of ["start", "end"] as const) {
          const t = edge === "start" ? raw % m.duration : (raw % m.duration) + 1;
          const src = m.toSource(t, edge)!;
          expect(src).not.toBeNull();
          expect(m.toTimeline(src.clipId, src.srcMs, edge)).toBe(t);
        }
      }),
      { numRuns: 300 },
    );
  });

  it("duration equals the sum of surviving source spans, and cut words never map", () => {
    fc.assert(
      fc.property(projectArb, (p) => {
        const m = createTimeMap(p, NOPAD);
        expect(m.duration).toBe(m.segments.reduce((n, s) => n + (s.srcEnd - s.srcStart), 0));
        for (const clip of p.sequence) {
          for (const id of clip.removed) {
            const tok = p.tokens.find((x) => x.id === id)!;
            if (tok.end - tok.start < 2) continue;
            const mid = tok.start + Math.floor((tok.end - tok.start) / 2);
            expect(m.toTimeline(clip.id, mid)).toBeNull();
          }
        }
      }),
      { numRuns: 300 },
    );
  });

  it("output is gapless: segments tile [0, duration] in order", () => {
    fc.assert(
      fc.property(projectArb, (p) => {
        const m = createTimeMap(p, NOPAD);
        let t = 0;
        for (const s of m.segments) {
          expect(s.tlStart).toBe(t);
          t = s.tlEnd;
        }
        expect(t).toBe(m.duration);
      }),
      { numRuns: 200 },
    );
  });
});

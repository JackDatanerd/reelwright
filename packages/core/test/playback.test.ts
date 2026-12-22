import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  buildSourceIndex, captionAt, createClip, createTimeMap, deriveCaptions, duplicateClip, rawSegments, removeTokens, scriptItems,
  segmentIndexAt, splitAtWord, stepPlayback, timelineOfSource, wordAtSource, type Project, type Segment,
} from "../src";
import { S, speech } from "./speech";

const seg = (clipId: string, assetId: string, srcStart: number, srcEnd: number, tlStart: number): Segment => ({ clipId, assetId, srcStart, srcEnd, tlStart, tlEnd: tlStart + (srcEnd - srcStart), lead: 0, tail: 0 });

describe("segmentIndexAt", () => {
  const segs = [seg("c", "a", 0, 100, 0), seg("c", "a", 300, 400, 100), seg("d", "b", 0, 50, 200)];
  it("finds the segment, clamps at both ends, and handles none", () => {
    expect(segmentIndexAt(segs, 0)).toBe(0);
    expect(segmentIndexAt(segs, 99)).toBe(0);
    expect(segmentIndexAt(segs, 100)).toBe(1);
    expect(segmentIndexAt(segs, 249)).toBe(2);
    expect(segmentIndexAt(segs, 9999)).toBe(2);
    expect(segmentIndexAt(segs, -5)).toBe(0);
    expect(segmentIndexAt([], 10)).toBe(-1);
  });
});

describe("stepPlayback", () => {
  const segs = [seg("c", "a", 0, 100, 0), seg("c", "a", 300, 400, 100), seg("d", "b", 0, 50, 200), seg("e", "b", 50, 90, 250)];
  it("plays inside a segment and maps source to timeline", () => {
    expect(stepPlayback(segs, 1, 350)).toEqual({ kind: "play", segIndex: 1, timelineMs: 150, srcMs: 350 });
  });
  it("jumps over a cut inside one asset, and to another asset", () => {
    expect(stepPlayback(segs, 0, 100)).toEqual({ kind: "jump", segIndex: 1, assetId: "a", srcMs: 300, timelineMs: 100 });
    expect(stepPlayback(segs, 1, 400)).toEqual({ kind: "jump", segIndex: 2, assetId: "b", srcMs: 0, timelineMs: 200 });
  });
  it("plays straight through where the next clip starts exactly where this one ends", () => {
    expect(stepPlayback(segs, 2, 50)).toEqual({ kind: "play", segIndex: 3, timelineMs: 250, srcMs: 50 });
  });
  it("ends after the last segment", () => {
    expect(stepPlayback(segs, 3, 90)).toEqual({ kind: "end" });
    expect(stepPlayback([], 0, 0)).toEqual({ kind: "end" });
  });
  it("a media clock a little before the start (frame rounding) still plays; far before it jumps back", () => {
    expect(stepPlayback(segs, 1, 280).kind).toBe("play");
    expect(stepPlayback(segs, 1, 100)).toMatchObject({ kind: "jump", segIndex: 1, srcMs: 300 });
  });
  it("never reports a timeline time outside its segment", () => {
    const r = stepPlayback(segs, 1, 281);
    expect(r).toMatchObject({ kind: "play", timelineMs: 100 });
  });
});

describe("captionAt", () => {
  const caps = [{ start: 0, end: 500 }, { start: 600, end: 900 }];
  it("is [start, end) and null between captions", () => {
    expect(captionAt(caps, 0)).toBe(caps[0]);
    expect(captionAt(caps, 499)).toBe(caps[0]);
    expect(captionAt(caps, 500)).toBeNull();
    expect(captionAt(caps, 600)).toBe(caps[1]);
    expect(captionAt(caps, 900)).toBeNull();
    expect(captionAt([], 5)).toBeNull();
    expect(captionAt(caps, -1)).toBeNull();
  });
});

describe("timelineOfSource and rawSegments", () => {
  it("a cut word jumps to the next surviving part; a surviving word to its own place", () => {
    const base = speech(S("one two three four"));
    const p = removeTokens(base, "c1", ["a-w1"]);
    const tm = createTimeMap(p, { paddingMs: 0, crossfadeMs: 0 });
    const w = (id: string) => p.tokens.find((t) => t.id === id)!;
    expect(timelineOfSource(tm, "c1", w("a-w2").start)).toBe(tm.toTimeline("c1", w("a-w2").start));
    expect(timelineOfSource(tm, "c1", w("a-w1").start)).toBe(tm.toTimeline("c1", w("a-w2").start, "start") ?? -1);
  });
  it("raw preview is one segment, or none for a clip of unknown length", () => {
    expect(rawSegments("x", 5000)).toEqual([{ clipId: "", assetId: "x", srcStart: 0, srcEnd: 5000, tlStart: 0, tlEnd: 5000, lead: 0, tail: 0 }]);
    expect(rawSegments("x", 0)).toEqual([]);
  });
});

describe("the word under the playhead, by clip", () => {
  it("a reused line lights the copy the playhead is in", () => {
    const p = duplicateClip(speech(S("say it again")), "c1", "c2");
    const items = scriptItems(p);
    const ix = buildSourceIndex(items, "clipId");
    const ms = p.tokens.find((t) => t.id === "a-w1")!.start + 5;
    expect(wordAtSource(ix, "c2", ms)?.key).toBe("c2:a-w1");
    expect(wordAtSource(ix, "c1", ms)?.key).toBe("c1:a-w1");
  });
});

// ---- the "Done when" of Session 6, in model terms --------------------------------------------

/** Two assets, a reused line, some cuts: the media clock is simulated by walking the segments. */
function scenario(words: number, pauses: number[], cutEvery: number): Project {
  const spec: Array<string | number> = [];
  for (let i = 0; i < words; i++) { spec.push(`word${i}`); if (pauses[i % pauses.length]! > 0) spec.push(pauses[i % pauses.length]!); }
  let p = speech(spec, "a");
  const ids = p.tokens.filter((t) => t.kind === "word").map((t) => t.id);
  if (cutEvery > 0) p = removeTokens(p, "c1", ids.filter((_, i) => i % cutEvery === cutEvery - 1 && i > 0 && i < ids.length - 1));
  p = duplicateClip(p, "c1", "c2");
  return p;
}

describe("split caption starts on the chosen word (property)", () => {
  it("after a split, the caption on screen at that word's start begins exactly there, through the player's own mapping", () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 20 }), fc.array(fc.constantFrom(0, 0, 120, 400, 900), { minLength: 1, maxLength: 5 }), fc.integer({ min: 0, max: 5 }), fc.nat(1000), fc.constantFrom("c1", "c2"), (n, pauses, cutEvery, pick, clipId) => {
        const p0 = scenario(n, pauses, cutEvery);
        const shown = deriveCaptions(p0).filter((c) => c.clipId === clipId);
        const words = shown.flatMap((c) => c.tokenIds);
        const target = words[pick % words.length]!;
        const r = splitAtWord(p0, clipId, target);
        const p = r.changed ? r.project : p0;

        const tm = createTimeMap(p);
        const caps = deriveCaptions(p);
        const tok = p.tokens.find((t) => t.id === target)!;
        // The player: media at the word's source time, in the segment of that clip.
        const idx = tm.segments.findIndex((s) => s.clipId === clipId && tok.start >= s.srcStart && tok.start < s.srcEnd);
        expect(idx).toBeGreaterThanOrEqual(0);
        const step = stepPlayback(tm.segments, idx, tok.start);
        expect(step.kind).toBe("play");
        if (step.kind !== "play") return;
        const c = captionAt(caps, step.timelineMs);
        // Unless the word is a zero-length hold edge case, the caption shown starts on the word.
        expect(c?.clipId).toBe(clipId);
        expect(c?.firstTokenId).toBe(target);
      }),
      { numRuns: 300 },
    );
  });

  it("one caption is up at most; captions are found at every timeline ms the player can produce", () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 20 }), fc.array(fc.constantFrom(0, 120, 900), { minLength: 1, maxLength: 4 }), fc.integer({ min: 0, max: 4 }), (n, pauses, cutEvery) => {
        const p = scenario(n, pauses, cutEvery);
        const tm = createTimeMap(p);
        const caps = deriveCaptions(p);
        for (let t = 0; t < tm.duration; t += 37) {
          const hits = caps.filter((c) => t >= c.start && t < c.end);
          expect(hits.length).toBeLessThanOrEqual(1);
          expect(captionAt(caps, t)).toBe(hits[0] ?? null);
        }
      }),
      { numRuns: 100 },
    );
  });
});

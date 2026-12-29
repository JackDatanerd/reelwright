import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  X_SCALE, applyReframePath, buildExportPlan, buildTokens, createClip, createTimeMap, cropOrigin, cropWidthShare, duplicateClip, emptyProject,
  keysInRange, keysProblem, objectPositionPercent, parseDocument, parseExportPlan, pathAt, removeReframeKey, reorderClip, rippleDeleteClip,
  serializeDocument, setReframeKey, setReframeKeys, splitClip, splitKeys, trimClip, validateProject, joinKeys, type Project, type ReframeKey,
} from "../src";

const K = (...a: Array<[number, number]>): ReframeKey[] => a.map(([t, x]) => ({ t, x }));

// Two seconds of words, no long pauses, so any token edge is a legal split.
function speech(n = 10): Project {
  const words = Array.from({ length: n }, (_, i) => ({ text: `w${i}`, startMs: 100 + i * 300, endMs: 100 + i * 300 + 250 }));
  const tokens = buildTokens({ assetId: "a", words, durationMs: 100 + n * 300 + 100 });
  return createClip({ ...emptyProject(), tokens }, { id: "c0", firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id });
}
const withKeys = (p: Project, clipId: string, keys: ReframeKey[]) => { const r = setReframeKeys(p, clipId, keys); expect(r.changed).toBe(true); return r.project; };

describe("the path", () => {
  it("holds before the first key and after the last, and moves in a straight line between", () => {
    const k = K([1000, 2000], [2000, 8000]);
    expect(pathAt(k, 0)).toBe(2000);
    expect(pathAt(k, 1000)).toBe(2000);
    expect(pathAt(k, 1500)).toBe(5000);
    expect(pathAt(k, 2000)).toBe(8000);
    expect(pathAt(k, 99999)).toBe(8000);
  });
  it("two keys at one time are a jump: the later one wins from that time on", () => {
    const k = K([0, 1000], [500, 1000], [500, 9000], [900, 9000]);
    expect(pathAt(k, 499)).toBe(1000);
    expect(pathAt(k, 500)).toBe(9000);
  });
  it("rejects keys that are out of order, repeated, fractional or out of range", () => {
    expect(keysProblem(K([0, 0], [1, 10000]))).toBeNull();
    expect(keysProblem(K([5, 0], [5, 1]))).not.toBeNull();
    expect(keysProblem(K([5, 0], [4, 1]))).not.toBeNull();
    expect(keysProblem(K([5, 0], [5, 1]), true)).toBeNull();
    expect(keysProblem(K([0, 10001]))).not.toBeNull();
    expect(keysProblem(K([0, -1]))).not.toBeNull();
    expect(keysProblem([{ t: 0.5, x: 1 }])).not.toBeNull();
    expect(keysProblem([])).not.toBeNull();
    expect(keysProblem(Array.from({ length: 4001 }, (_, i) => ({ t: i, x: 0 })))).not.toBeNull();
  });
  it("a split gives both halves the path the whole had (within the rounding of one unit)", () => {
    fc.assert(fc.property(
      fc.array(fc.tuple(fc.integer({ min: 0, max: 5000 }), fc.integer({ min: 0, max: X_SCALE })), { minLength: 1, maxLength: 12 }),
      fc.integer({ min: 0, max: 5000 }),
      (raw, m) => {
        const keys = [...new Map(raw).entries()].sort((a, b) => a[0] - b[0]).map(([t, x]) => ({ t, x }));
        const [a, b] = splitKeys(keys, m);
        expect(keysProblem(a)).toBeNull();
        expect(keysProblem(b)).toBeNull();
        for (let t = 0; t <= 5200; t += 37) {
          const whole = pathAt(keys, t);
          expect(Math.abs(pathAt(t <= m ? a : b, t) - whole)).toBeLessThanOrEqual(1);
        }
      },
    ), { numRuns: 300 });
  });
  it("keysInRange and joinKeys put a path back together", () => {
    const k = K([0, 0], [1000, 10000], [3000, 0]);
    const a = keysInRange(k, 0, 1500);
    const b = keysInRange(k, 1500, 3000);
    const joined = joinKeys(a, b);
    for (let t = 0; t <= 3000; t += 50) expect(Math.abs(pathAt(joined, t) - pathAt(k, t))).toBeLessThanOrEqual(1);
  });
});

describe("the layout the preview and the export share", () => {
  it("a 16:9 picture shows 31.6% of its width in 9:16 and pans only that far", () => {
    expect(cropWidthShare(1920, 1080, 1080, 1920)).toBeCloseTo(0.31640625, 6);
    expect(cropOrigin(1920, 1080, 0, 1080, 1920).left).toBe(0); // clamped at the left edge
    const mid = cropOrigin(1920, 1080, X_SCALE / 2, 1080, 1920);
    expect(mid.sw).toBeCloseTo(3413.333, 2);
    expect(mid.left).toBeCloseTo((3413.333 - 1080) / 2, 2);
    expect(cropOrigin(1920, 1080, X_SCALE, 1080, 1920).left).toBeCloseTo(3413.333 - 1080, 2);
  });
  it("a 9:16 picture has nothing to pan", () => {
    expect(cropWidthShare(1080, 1920, 1080, 1920)).toBe(1);
    expect(cropOrigin(1080, 1920, 1234, 1080, 1920).left).toBe(0);
    expect(objectPositionPercent(1080, 1920, 1234, 1080, 1920).x).toBe(50);
  });
  it("object-position percent is the same crop as the origin", () => {
    const o = cropOrigin(1920, 1080, 3000, 1080, 1920);
    const pct = objectPositionPercent(1920, 1080, 3000, 1080, 1920).x;
    expect((pct / 100) * (o.sw - 1080)).toBeCloseTo(o.left, 6);
  });
});

describe("editing keys", () => {
  it("the first key turns Fill on; a key at the same time moves it; removing the last goes back to Fit", () => {
    let p = speech();
    expect(p.sequence[0]!.reframe).toBeUndefined();
    const v0 = p.version;
    let r = setReframeKey(p, "c0", 500, 3000);
    expect(r.changed).toBe(true);
    expect(r.project.version).toBe(v0 + 1);
    p = r.project;
    r = setReframeKey(p, "c0", 500, 4000);
    expect(r.project.sequence[0]!.reframe!.keys).toEqual(K([500, 4000]));
    r = setReframeKey(r.project, "c0", 200, 100);
    expect(r.project.sequence[0]!.reframe!.keys).toEqual(K([200, 100], [500, 4000]));
    expect(removeReframeKey(r.project, "c0", 999).note).toBe("unknown_key");
    r = removeReframeKey(r.project, "c0", 200);
    r = removeReframeKey(r.project, "c0", 500);
    expect(r.project.sequence[0]!.reframe).toBeUndefined();
    expect(removeReframeKey(r.project, "c0", 500).note).toBe("no_keys");
  });
  it("does nothing, and says so, when nothing would change or the clip is unknown", () => {
    const p = withKeys(speech(), "c0", K([0, 5000]));
    const same = setReframeKey(p, "c0", 0, 5000);
    expect(same.changed).toBe(false);
    expect(same.project).toBe(p);
    expect(setReframeKey(p, "nope", 0, 1).note).toBe("unknown_clip");
  });
  it("clamps positions to the picture", () => {
    const r = setReframeKey(speech(), "c0", 0, 99999);
    expect(r.project.sequence[0]!.reframe!.keys[0]!.x).toBe(X_SCALE);
    expect(setReframeKey(speech(), "c0", 0, -5).project.sequence[0]!.reframe!.keys[0]!.x).toBe(0);
  });
  it("applyReframePath keeps only the part a clip plays and ends exactly on its edges", () => {
    const p = speech();
    const path = K([0, 2000], [1000, 8000], [60000, 8000]);
    const r = applyReframePath(p, "c0", path);
    const keys = r.project.sequence[0]!.reframe!.keys;
    expect(keys[0]!.t).toBe(100); // first word starts at 100
    expect(Math.abs(keys[0]!.x - 2000 - (6000 * 100) / 1000)).toBeLessThanOrEqual(1);
    expect(keys.every((k) => k.t >= 100 && k.t <= 100 + 9 * 300 + 250)).toBe(true);
  });
});

describe("a project and its clips", () => {
  it("a project with no reframe has no reframe anywhere in its saved form or its plan (nothing changes for old projects)", () => {
    const p = speech();
    expect(JSON.stringify(serializeDocument(p))).not.toContain("reframe");
    const plan = buildExportPlan(p);
    expect(plan.ok).toBe(true);
    if (plan.ok) expect(JSON.stringify(plan.plan)).not.toContain("crop");
  });
  it("keys survive save and load; bad keys are refused", () => {
    const p = withKeys(speech(), "c0", K([100, 3000], [900, 7000]));
    const back = parseDocument(JSON.parse(JSON.stringify(serializeDocument(p))));
    expect(back.ok && back.project.sequence[0]!.reframe).toEqual({ keys: K([100, 3000], [900, 7000]) });
    for (const bad of [{ keys: [] }, { keys: K([5, 1], [5, 2]) }, { keys: [{ t: 1, x: 1.5 }] }, "x", { keys: "no" }]) {
      const doc = JSON.parse(JSON.stringify(serializeDocument(p))) as { project: { sequence: Array<Record<string, unknown>> } };
      doc.project.sequence[0]!.reframe = bad;
      expect(parseDocument(doc).ok).toBe(false);
    }
  });
  it("unknown fields inside reframe are dropped", () => {
    const doc = JSON.parse(JSON.stringify(serializeDocument(withKeys(speech(), "c0", K([0, 1]))))) as { project: { sequence: Array<{ reframe: { keys: Array<Record<string, unknown>>; extra?: number } }> } };
    doc.project.sequence[0]!.reframe.extra = 1;
    doc.project.sequence[0]!.reframe.keys[0]!.evil = true;
    const back = parseDocument(doc);
    expect(back.ok && JSON.stringify(back.project.sequence[0]!.reframe)).toBe('{"keys":[{"t":0,"x":1}]}');
  });
  it("validateProject reports damaged keys", () => {
    const p = speech();
    const bad: Project = { ...p, sequence: [{ ...p.sequence[0]!, reframe: { keys: K([5, 1], [5, 2]) } }] };
    expect(validateProject(bad).join()).toContain("reframe");
  });
  it("reuse copies the keys, and they are independent", () => {
    const p = withKeys(speech(), "c0", K([100, 1000]));
    const d = duplicateClip(p, "c0", "c1");
    const moved = setReframeKey(d, "c1", 100, 9000).project;
    expect(moved.sequence[0]!.reframe!.keys[0]!.x).toBe(1000);
    expect(moved.sequence[1]!.reframe!.keys[0]!.x).toBe(9000);
  });
  it("splitting a clip leaves both halves on the same path at every time they play", () => {
    const p = withKeys(speech(), "c0", K([100, 1000], [1500, 9000], [2500, 4000]));
    let done = 0;
    for (let k = 1; k < p.tokens.length; k++) {
      const r = splitClip(p, "c0", p.tokens[k]!.id, "c1");
      if (!r.changed) continue;
      done++;
      expect(validateProject(r.project)).toEqual([]);
      const [a, b] = r.project.sequence;
      // Each half keeps only the keys it plays (plus one on the line at the split): nothing from the other half is carried along.
      expect(Math.max(...a!.reframe!.keys.map((q) => q.t))).toBeLessThanOrEqual(p.tokens[k]!.start);
      expect(Math.min(...b!.reframe!.keys.map((q) => q.t))).toBeGreaterThanOrEqual(p.tokens[k - 1]!.end);
      const m = createTimeMap(r.project);
      for (let t = 100; t < m.duration + 100; t += 41) {
        const clip = t < p.tokens[k]!.start ? a! : b!;
        expect(Math.abs(pathAt(clip.reframe!.keys, t) - pathAt(p.sequence[0]!.reframe!.keys, t))).toBeLessThanOrEqual(1);
      }
    }
    expect(done).toBeGreaterThan(5);
  });
  it("random splits, trims, reorders, reuse, removals and key edits always leave a valid project with every path inside the picture", () => {
    const op = fc.oneof(
      fc.record({ k: fc.constant("split" as const), clip: fc.nat(5), tok: fc.nat(60) }),
      fc.record({ k: fc.constant("trim" as const), clip: fc.nat(5), tok: fc.nat(60), edge: fc.constantFrom("start" as const, "end" as const) }),
      fc.record({ k: fc.constant("move" as const), clip: fc.nat(5), to: fc.nat(5) }),
      fc.record({ k: fc.constant("dup" as const), clip: fc.nat(5) }),
      fc.record({ k: fc.constant("del" as const), clip: fc.nat(5) }),
      fc.record({ k: fc.constant("key" as const), clip: fc.nat(5), t: fc.integer({ min: 0, max: 3200 }), x: fc.integer({ min: -500, max: X_SCALE + 500 }) }),
      fc.record({ k: fc.constant("unkey" as const), clip: fc.nat(5), n: fc.nat(5) }),
    );
    fc.assert(fc.property(fc.array(op, { minLength: 1, maxLength: 25 }), (ops) => {
      let p = withKeys(speech(), "c0", K([100, 2000], [1600, 8000]));
      let id = 0;
      for (const o of ops) {
        const c = p.sequence[o.clip % p.sequence.length]!;
        try {
          if (o.k === "split") p = splitClip(p, c.id, p.tokens[o.tok % p.tokens.length]!.id, `n${++id}`).project;
          else if (o.k === "trim") p = trimClip(p, c.id, o.edge, p.tokens[o.tok % p.tokens.length]!.id).project;
          else if (o.k === "move") p = reorderClip(p, c.id, o.to % p.sequence.length).project;
          else if (o.k === "dup" && p.sequence.length < 12) p = duplicateClip(p, c.id, `n${++id}`);
          else if (o.k === "del" && p.sequence.length > 1) p = rippleDeleteClip(p, c.id).project;
          else if (o.k === "key") p = setReframeKey(p, c.id, o.t, o.x).project;
          else if (o.k === "unkey" && c.reframe) p = removeReframeKey(p, c.id, c.reframe.keys[o.n % c.reframe.keys.length]!.t).project;
        } catch { /* an operation refused with an error is fine; the project must still be valid */ }
        expect(validateProject(p)).toEqual([]);
        for (const cl of p.sequence) for (const k of cl.reframe?.keys ?? []) { expect(k.x).toBeGreaterThanOrEqual(0); expect(k.x).toBeLessThanOrEqual(X_SCALE); }
        const back = parseDocument(JSON.parse(JSON.stringify(serializeDocument(p))));
        expect(back.ok).toBe(true);
      }
    }), { numRuns: 200 });
  });
});

describe("the export plan carries each piece's crop path", () => {
  it("one piece per clip, the path runs exactly from its start to its end, and it parses back", () => {
    const p = withKeys(speech(), "c0", K([100, 1000], [1600, 9000]));
    const r = buildExportPlan(p);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const s = r.plan.segments[0]!;
    expect(s.crop![0]!.t).toBe(s.srcStart);
    expect(s.crop![s.crop!.length - 1]!.t).toBe(s.srcEnd);
    for (let t = s.srcStart; t <= s.srcEnd; t += 29) expect(Math.abs(pathAt(s.crop!, t) - pathAt(p.sequence[0]!.reframe!.keys, t))).toBeLessThanOrEqual(1);
    const again = parseExportPlan(JSON.parse(JSON.stringify(r.plan)));
    expect(again.ok && again.plan.segments[0]!.crop).toEqual(s.crop);
  });
  it("a split inside the video still plays as ONE piece with one path, the same as before the split", () => {
    const p = withKeys(speech(), "c0", K([100, 1000], [1600, 9000]));
    const before = buildExportPlan(p);
    const split = splitClip(p, "c0", p.tokens[5]!.id, "c1").project;
    const after = buildExportPlan(split);
    expect(before.ok && after.ok).toBe(true);
    if (!before.ok || !after.ok) return;
    expect(after.plan.segments).toHaveLength(1);
    expect(after.plan.segments[0]!.srcStart).toBe(before.plan.segments[0]!.srcStart);
    expect(after.plan.segments[0]!.srcEnd).toBe(before.plan.segments[0]!.srcEnd);
    for (let t = before.plan.segments[0]!.srcStart; t <= before.plan.segments[0]!.srcEnd; t += 23) {
      expect(Math.abs(pathAt(after.plan.segments[0]!.crop!, t) - pathAt(before.plan.segments[0]!.crop!, t))).toBeLessThanOrEqual(1);
    }
  });
  it("touching pieces are not joined when one is Fit and the other is Fill", () => {
    const p = speech();
    const split = splitClip(p, "c0", p.tokens[5]!.id, "c1").project;
    const mixed = withKeys(split, "c1", K([1600, 5000]));
    const r = buildExportPlan(mixed);
    expect(r.ok && r.plan.segments.length).toBe(2);
    if (r.ok) { expect(r.plan.segments[0]!.crop).toBeUndefined(); expect(r.plan.segments[1]!.crop).toBeDefined(); }
  });
  it("a plan whose crop reaches outside its piece, or is out of order, is refused", () => {
    const p = withKeys(speech(), "c0", K([100, 1000]));
    const r = buildExportPlan(p);
    if (!r.ok) throw new Error("plan");
    const raw = JSON.parse(JSON.stringify(r.plan)) as { segments: Array<{ crop: ReframeKey[]; srcEnd: number }> };
    raw.segments[0]!.crop.push({ t: raw.segments[0]!.srcEnd + 1, x: 0 });
    expect(parseExportPlan(raw).ok).toBe(false);
    const raw2 = JSON.parse(JSON.stringify(r.plan)) as { segments: Array<{ crop: unknown }> };
    raw2.segments[0]!.crop = [{ t: 200, x: 1 }, { t: 100, x: 1 }];
    expect(parseExportPlan(raw2).ok).toBe(false);
    const raw3 = JSON.parse(JSON.stringify(r.plan)) as { segments: Array<{ crop: unknown }> };
    raw3.segments[0]!.crop = [{ t: 100, x: 20000 }];
    expect(parseExportPlan(raw3).ok).toBe(false);
  });
});

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  OTHER_RATIOS, RATIOS, RATIO_SIZE, X_SCALE, applyReframePath, buildExportPlan, buildTokens, createClip, createTimeMap, cropHeightShare, cropOrigin,
  duplicateClip, emptyProject, followNineSixteen, framingKeys, framingSource, parseDocument, parseExportPlan, pathAt, pathYAt, planReframe,
  removeReframeKey, serializeDocument, setReframeKey, setReframeKeys, splitClip, type FaceTrack, type Project, type ReframeKey,
} from "../src";

function speech(n = 10): Project {
  const words = Array.from({ length: n }, (_, i) => ({ text: `w${i}`, startMs: 100 + i * 300, endMs: 100 + i * 300 + 250 }));
  const tokens = buildTokens({ assetId: "a", words, durationMs: 100 + n * 300 + 100 });
  return createClip({ ...emptyProject(), tokens }, { id: "c0", firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id });
}
const clip = (p: Project, id = "c0") => p.sequence.find((c) => c.id === id)!;
const K: ReframeKey[] = [{ t: 0, x: 2000 }, { t: 3000, x: 8000 }];
const filled = () => setReframeKeys(speech(), "c0", K).project;

describe("sizes", () => {
  it("are 1080 wide with the named shape", () => {
    for (const r of RATIOS) {
      const [w, h] = r.split(":").map(Number) as [number, number];
      expect(RATIO_SIZE[r]).toEqual({ width: 1080, height: (1080 * h) / w });
    }
  });
});

describe("which framing a ratio uses", () => {
  it("follows 9:16 until given its own, and can be the whole picture while 9:16 is filled", () => {
    const p = filled();
    for (const r of OTHER_RATIOS) {
      expect(framingSource(clip(p), r)).toBe("follows");
      expect(framingKeys(clip(p), r)).toEqual(K);
    }
    const fit = setReframeKeys(p, "c0", null, "1:1").project;
    expect(framingKeys(clip(fit), "1:1")).toBeUndefined();
    expect(framingKeys(clip(fit), "4:5")).toEqual(K);
    expect(framingKeys(clip(fit), "9:16")).toEqual(K);
    const back = followNineSixteen(fit, "c0", "1:1").project;
    expect(framingKeys(clip(back), "1:1")).toEqual(K);
    expect(clip(back).reframeAt).toBeUndefined();
  });
  it("a key added to a following ratio starts from 9:16's keys and leaves 9:16 alone", () => {
    const p = filled();
    const r = setReframeKey(p, "c0", 1500, 1000, "4:5", 3000).project;
    expect(clip(r).reframe).toEqual(clip(p).reframe);
    expect(framingKeys(clip(r), "4:5")).toEqual([K[0], { t: 1500, x: 1000, y: 3000 }, K[1]]);
    expect(framingKeys(clip(r), "1:1")).toEqual(K);
    const removed = removeReframeKey(r, "c0", 1500, "4:5").project;
    expect(framingKeys(clip(removed), "4:5")).toEqual(K);
  });
  it("removing the last own key is the whole picture, not a silent return to 9:16", () => {
    let p = setReframeKeys(filled(), "c0", [{ t: 100, x: 5000 }], "4:5").project;
    p = removeReframeKey(p, "c0", 100, "4:5").project;
    expect(framingSource(clip(p), "4:5")).toBe("fit");
  });
});

describe("heights", () => {
  it("a key without a height is the middle, and the path glides between heights", () => {
    const keys = [{ t: 0, x: 5000, y: 2000 }, { t: 1000, x: 5000 }];
    expect(pathYAt(keys, 500)).toBe(3500);
    expect(pathYAt([{ t: 0, x: 1 }], 0)).toBe(X_SCALE / 2);
  });
  it("cuts a tall video at the chosen height, held inside the picture; the middle is what it was before", () => {
    // 1080x1920 into 1080x1080: 840 px spare.
    expect(cropOrigin(1080, 1920, 5000, 1080, 1080).top).toBe(420);
    expect(cropOrigin(1080, 1920, 5000, 1080, 1080, 0).top).toBe(0);
    expect(cropOrigin(1080, 1920, 5000, 1080, 1080, X_SCALE).top).toBe(840);
    expect(cropOrigin(1080, 1920, 5000, 1080, 1080, 3000).top).toBe(36);
    expect(cropHeightShare(1080, 1920, 1080, 1080)).toBeCloseTo(0.5625);
    expect(cropHeightShare(1920, 1080, 1080, 1080)).toBe(1);
  });
});

describe("edits carry each ratio's framing", () => {
  it("split: both halves follow the same path at every ratio (property)", () => {
    fc.assert(fc.property(
      fc.integer({ min: 0, max: X_SCALE }), fc.integer({ min: 0, max: X_SCALE }), fc.integer({ min: 0, max: X_SCALE }), fc.nat(),
      (x0, x1, y0, pick) => {
        let p = filled();
        p = setReframeKeys(p, "c0", [{ t: 0, x: x0, y: y0 }, { t: 3000, x: x1, y: X_SCALE - y0 }], "4:5").project;
        p = setReframeKeys(p, "c0", null, "1:1").project;
        const words = p.tokens.filter((t) => t.kind === "word");
        const at = words[1 + (pick % (words.length - 1))]!;
        const r = splitClip(p, "c0", at.id, "c1");
        expect(r.changed).toBe(true);
        for (const id of ["c0", "c1"]) {
          expect(framingSource(clip(r.project, id), "1:1")).toBe("fit");
          const keys = framingKeys(clip(r.project, id), "4:5")!;
          const [from, to] = [keys[0]!.t, keys[keys.length - 1]!.t];
          for (let t = from; t <= to; t += 50) {
            expect(Math.abs(pathAt(keys, t) - pathAt(framingKeys(clip(p), "4:5")!, t))).toBeLessThanOrEqual(1);
            expect(Math.abs(pathYAt(keys, t) - pathYAt(framingKeys(clip(p), "4:5")!, t))).toBeLessThanOrEqual(1);
          }
        }
      },
    ), { numRuns: 100 });
  });
  it("duplicate copies them, and saving and loading keeps them (and drops junk)", () => {
    let p = setReframeKeys(filled(), "c0", [{ t: 0, x: 1, y: 2 }], "4:5").project;
    p = setReframeKeys(p, "c0", null, "1:1").project;
    const d = duplicateClip(p, "c0", "c9");
    expect(clip(d, "c9").reframeAt).toEqual(clip(p).reframeAt);
    const loaded = parseDocument(JSON.parse(JSON.stringify(serializeDocument(p))));
    expect(loaded.ok && loaded.project.sequence[0]!.reframeAt).toEqual(clip(p).reframeAt);
    const raw = JSON.parse(JSON.stringify(serializeDocument(p)));
    raw.project.sequence[0].reframeAt["16:9"] = "fit";
    const junk = parseDocument(raw);
    expect(junk.ok && Object.keys(junk.project.sequence[0]!.reframeAt!)).toEqual(["4:5", "1:1"]);
    raw.project.sequence[0].reframeAt["4:5"] = { keys: [{ t: 0, x: 1, y: 20000 }] };
    expect(parseDocument(raw).ok).toBe(false);
  });
});

describe("the export plan per ratio", () => {
  const plan = (p: Project, r: (typeof RATIOS)[number]) => { const b = buildExportPlan(p, undefined, r); if (!b.ok) throw new Error(b.error); return b.plan; };
  it("has the ratio's size, the same words and times, and that ratio's crop", () => {
    let p = setReframeKeys(filled(), "c0", [{ t: 0, x: 100, y: 200 }], "4:5").project;
    p = setReframeKeys(p, "c0", null, "1:1").project;
    const [a, b, c] = RATIOS.map((r) => plan(p, r));
    expect([a!.height, b!.height, c!.height]).toEqual([1920, 1350, 1080]);
    expect(b!.captions).toEqual(a!.captions);
    expect(c!.captions).toEqual(a!.captions);
    expect(b!.segments[0]!.crop![0]).toMatchObject({ x: 100, y: 200 });
    expect(c!.segments[0]!.crop).toBeUndefined();
    expect(a!.segments[0]!.crop![0]).toEqual({ t: a!.segments[0]!.srcStart, x: expect.any(Number) });
    expect(createTimeMap(p).duration).toBe(a!.durationMs);
    for (const x of [a!, b!, c!]) {
      const back = parseExportPlan(JSON.parse(JSON.stringify(x)));
      expect(back.ok && back.plan).toEqual(x);
    }
  });
  it("9:16 is the default and any other frame size is refused", () => {
    expect(plan(filled(), "9:16")).toEqual((buildExportPlan(filled()) as { plan: unknown }).plan);
    for (const [width, height] of [[1080, 1000], [1920, 1080], [720, 1280]]) {
      expect(parseExportPlan({ ...plan(filled(), "9:16"), width, height }).ok).toBe(false);
    }
  });
});

describe("auto-reframe for a shape wider than a tall video", () => {
  // A face high in a 9:16 picture: its centre is 20% down.
  const track: FaceTrack = {
    v: 1, width: 360, height: 640, durationMs: 4000, sampleMs: 200, detector: "test",
    frames: Array.from({ length: 20 }, (_, i) => ({ t: i * 200, faces: [{ x: 400, y: 150, w: 200, h: 100, s: 0.9 }] })),
  };
  it("moves the window up to the face at 1:1, and writes no heights at 9:16", () => {
    const square = planReframe(track, 1080, 1080)!;
    const down = cropHeightShare(360, 640, 1080, 1080);
    // The window is held inside the picture: the nearest it can centre on the face is half its own height.
    expect(pathYAt(square, 1000)).toBeCloseTo((down / 2) * X_SCALE, -1);
    expect(cropOrigin(360, 640, 5000, 1080, 1080, pathYAt(square, 1000)).top).toBeLessThan(2);
    expect(planReframe(track)!.every((k) => k.y === undefined)).toBe(true);
    const applied = applyReframePath(speech(), "c0", square, "1:1").project;
    expect(framingKeys(clip(applied), "1:1")!.some((k) => k.y !== undefined)).toBe(true);
    expect(clip(applied).reframe).toBeUndefined();
  });
});

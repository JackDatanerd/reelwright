import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  BUILTIN_SFX, MAX_SFX, SFX_RATE, addSfx, buildExportPlan, buildTokens, builtinHitMs, builtinSound, createClip, createTimeMap, cutsOf, detectHitMs, documentAssetIds, emptyProject,
  msToSample, parseDocument, parseExportPlan, placeSfx, planAssetIds, removeSfx, removeTokens, serializeDocument, sfxTrack, splitClip, updateSfx, validateProject, type Project, type SfxVoice,
} from "../src";

function project(): Project {
  const words = Array.from({ length: 10 }, (_, i) => ({ text: `w${i}`, startMs: i * 1000, endMs: i * 1000 + 600 }));
  const t = buildTokens({ assetId: "a", words, durationMs: 10_000 });
  return createClip({ ...emptyProject(), tokens: t }, { id: "c", firstTokenId: t[0]!.id, lastTokenId: t[t.length - 1]!.id });
}
const idOf = (p: Project, text: string) => p.tokens.find((t) => t.text === text)!.id;
/** Cut w3 and w6: two cuts, after w2 and after w5. */
const cutTwice = () => { const p = project(); return removeTokens(p, "c", [idOf(p, "w3"), idOf(p, "w6")]); };
const anchors = (p: Project) => cutsOf(createTimeMap(p), p).map((c) => ({ on: "cut" as const, clipId: c.clipId, wordId: c.wordId! }));

describe("sound effects: placing", () => {
  it("puts a sound on each cut, and on a beat", () => {
    const p = cutTwice();
    const r = addSfx(p, { builtin: "hit" }, [...anchors(p), { on: "beat", atMs: 500 }]);
    expect(r.changed).toBe(true);
    expect(validateProject(r.project)).toEqual([]);
    const at = cutsOf(createTimeMap(r.project), r.project).map((c) => c.at);
    expect(placeSfx(r.project).placed.map((x) => x.atMs)).toEqual([500, ...at]);
    expect(addSfx(r.project, { builtin: "hit" }, anchors(p)).note).toBe("taken");
  });
  it("a sound on a cut follows the cut when an earlier word is removed; a beat sound does not move", () => {
    const p = cutTwice();
    const q = addSfx(p, { builtin: "hit" }, [anchors(p)[1]!, { on: "beat", atMs: 4000 }]).project;
    const before = placeSfx(q).placed;
    const after = placeSfx(removeTokens(q, "c", [idOf(q, "w1")])).placed;
    const cut = (l: typeof before) => l.find((x) => x.cut)!.atMs;
    expect(cut(after)).toBeLessThan(cut(before));
    expect(after.find((x) => !x.cut)!.atMs).toBe(4000);
  });
  it("is listed as lost, not moved, when its cut or its time is gone", () => {
    const p = cutTwice();
    const q = addSfx(p, { builtin: "hit" }, [anchors(p)[0]!]).project;
    const r = removeTokens(q, "c", [idOf(q, "w2")]); // the word the cut hangs on
    expect(placeSfx(r).placed).toEqual([]);
    expect(placeSfx(r).lost).toHaveLength(1);
    expect(addSfx(p, { builtin: "hit" }, [{ on: "beat", atMs: 60_000 }]).note).toBe("bad_mark");
  });
  it("splitting a line keeps the sounds on their cuts", () => {
    const p = cutTwice();
    const q = addSfx(p, { builtin: "whoosh" }, anchors(p)).project;
    const s = splitClip(q, "c", idOf(q, "w4"), "c2");
    expect(s.changed).toBe(true);
    expect(placeSfx(s.project).lost).toEqual([]);
    expect(placeSfx(s.project).placed.map((x) => x.atMs)).toEqual(placeSfx(q).placed.map((x) => x.atMs));
  });
  it("needs a licence for an uploaded sound, and keeps one licence per file", () => {
    const p = cutTwice();
    const [a, b] = anchors(p);
    expect(addSfx(p, { assetId: "s", licence: "  ", hitMs: 0 }, [a!]).note).toBe("licence_needed");
    const one = addSfx(p, { assetId: "s", licence: "CC0, from me", hitMs: 10 }, [a!]).project;
    const two = addSfx(one, { assetId: "s", licence: "CC BY 4.0", hitMs: 10 }, [b!]).project;
    expect(two.sfx!.map((s) => s.licence)).toEqual(["CC BY 4.0", "CC BY 4.0"]);
    expect(updateSfx(two, two.sfx![0]!.id, { licence: "" }).note).toBe("licence_needed");
    expect(documentAssetIds(two)).toContain("s");
    expect(removeSfx(two, two.sfx![0]!.id).project.sfx).toHaveLength(1);
  });
  it("holds at most MAX_SFX", () => {
    const p = project();
    const marks = Array.from({ length: MAX_SFX + 1 }, (_, i) => ({ on: "beat" as const, atMs: i * 10 }));
    expect(addSfx(p, { builtin: "hit" }, marks).note).toBe("too_many");
  });
});

describe("sound effects: saved form and plan", () => {
  const full = () => {
    const p = cutTwice();
    return addSfx(addSfx(p, { builtin: "riser" }, anchors(p)).project, { assetId: "s", licence: "own recording", hitMs: 40 }, [{ on: "beat", atMs: 1500 }]).project;
  };
  it("survives saving and loading, and drops unknown fields", () => {
    const p = full();
    const doc = JSON.parse(JSON.stringify(serializeDocument(p)));
    doc.project.sfx[0].surprise = 1;
    const r = parseDocument(doc);
    expect(r.ok && r.project.sfx).toEqual(p.sfx);
    for (const bad of [{ gainDb: 40 }, { hitMs: -1 }, { builtin: "boom" }, { anchor: { on: "word" } }]) {
      const d = JSON.parse(JSON.stringify(serializeDocument(p)));
      Object.assign(d.project.sfx[0], bad);
      expect(parseDocument(d).ok, JSON.stringify(bad)).toBe(false);
    }
  });
  it("is carried by the plan, which the container checks again", () => {
    const p = full();
    const r = buildExportPlan(p);
    if (!r.ok) throw new Error(r.error);
    expect(r.plan.sfx).toHaveLength(3);
    expect(planAssetIds(r.plan)).toEqual(["a", "s"]);
    const back = parseExportPlan(JSON.parse(JSON.stringify(r.plan)));
    expect(back.ok && back.plan.sfx).toEqual(r.plan.sfx);
    for (const bad of [{ atMs: 1e9 }, { gainDb: 7 }, { builtin: "boom" }, { assetId: "a", builtin: undefined }, { hitMs: 20_000 }]) {
      const plan = JSON.parse(JSON.stringify(r.plan));
      Object.assign(plan.sfx[0], bad);
      if ("builtin" in bad && bad.builtin === undefined) delete plan.sfx[0].builtin;
      expect(parseExportPlan(plan).ok, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("sound effects: samples", () => {
  it("the built-in sounds are repeatable, peak at -6 dBFS and hit where they say", () => {
    for (const name of BUILTIN_SFX) {
      const x = builtinSound(name);
      expect(Math.max(...x.map(Math.abs))).toBeCloseTo(0.5, 5);
      const found = detectHitMs(x, SFX_RATE);
      // The whoosh is symmetric and noisy, so only roughly in the middle.
      expect(Math.abs(found - builtinHitMs(name)), `${name} ${found}`).toBeLessThanOrEqual(name === "whoosh" ? 150 : 60);
    }
  });
  it("property: the hit point lands on the mark, whatever the block boundaries", () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 5000 }), fc.integer({ min: 0, max: 100 }), fc.integer({ min: 1, max: 7000 }), (markMs, hitMs, block) => {
      fc.pre(markMs > 0 || hitMs === 0); // a sound that began before the video fades in from silence at 0 ms
      const samples = new Float32Array(msToSample(200));
      samples[msToSample(hitMs)] = 1;
      const v: SfxVoice = { samples, channels: 1, mark: msToSample(markMs), hitMs, gainDb: 0 };
      const total = msToSample(5200);
      const found: number[] = [];
      for (let at = 0; at < total; at += block * 37) {
        const x = sfxTrack([v], at, Math.min(block * 37, total - at), total);
        for (let i = 0; i < x.length; i += 2) if (x[i] !== 0) found.push(at + i / 2);
      }
      // The very first sample of a sound cut off by the start of the video is silent: it is where the fade-in begins.
      expect(found).toEqual(markMs === 0 && hitMs > 0 ? [] : [msToSample(markMs)]);
    }), { numRuns: 60 });
  });
});

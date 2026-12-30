// Section 13, round 4.
import { describe, expect, it } from "vitest";
import * as C from "../src";

const project = (n = 12) => {
  // Words 300 ms long with a 700 ms pause after each, so that there are pauses to tighten.
  const tokens: C.Token[] = Array.from({ length: n }, (_, i) => [
    { id: `w${i}`, assetId: "a1", kind: "word" as const, start: i * 1000, end: i * 1000 + 300, text: `word${i}` },
    { id: `g${i}`, assetId: "a1", kind: "gap" as const, start: i * 1000 + 300, end: i * 1000 + 1000 },
  ]).flat();
  return C.addTranscript(C.emptyProject(), "a1", tokens).project;
};
const planOf = (p: C.Project, ratio: C.Ratio = "9:16") => {
  const r = C.buildExportPlan(p, undefined, ratio);
  return r.ok ? JSON.stringify(r.plan) : r.error;
};
const gaps = (p: C.Project) => p.tokens.filter((t) => t.kind === "gap").map((t) => t.id);
const words = (p: C.Project) => p.tokens.filter((t) => t.kind === "word").map((t) => t.id);

describe("the export fingerprint follows the export", () => {
  it("keeping a pause on a tightened line changes the key when it changes the timing", () => {
    const p = project();
    const tight = C.tightenPauses(p, p.sequence[0]!.id, gaps(p));
    const held = C.setHold(tight, "g3", true);
    const timing = (x: C.Project) => C.createTimeMap(x).duration;
    expect(C.renderKey(held) === C.renderKey(tight)).toBe(timing(held) === timing(tight));
    // Held, then the line is made again from the same words: the mark now decides what is skipped.
    const again = { ...held, sequence: tight.sequence };
    expect(timing(again)).not.toBe(timing(tight));
    expect(C.renderKey(again)).not.toBe(C.renderKey(tight));
  });

  it("a cut word's spelling, a sound whose cut is gone and the bar line leave it alone", () => {
    let p = project();
    p = C.removeTokens(p, p.sequence[0]!.id, ["w4"]);
    const edited = { ...p, tokens: p.tokens.map((t) => (t.id === "w4" ? { ...t, text: "other" } : t)) };
    expect(planOf(edited)).toBe(planOf(p));
    expect(C.renderKey(edited)).toBe(C.renderKey(p));

    const lost: C.Project = { ...p, sfx: [{ id: "s1", builtin: "whoosh", hitMs: 100, gainDb: 0, anchor: { on: "cut", clipId: "gone", wordId: "w1" } }] };
    expect(C.placeSfx(lost, C.createTimeMap(lost)).lost).toHaveLength(1);
    expect(C.renderKey(lost)).toBe(C.renderKey(p));

    const music: C.Project = { ...p, music: { assetId: "m1", gainDb: -12, duck: { on: true, amountDb: 9 } } };
    expect(C.renderKey({ ...music, music: { ...music.music!, bar: 2 } })).toBe(C.renderKey(music));
    expect(C.renderKey({ ...music, music: { ...music.music!, gainDb: -6 } })).not.toBe(C.renderKey(music));
    expect(C.renderKey({ ...music, music: { ...music.music!, startMs: 500 } })).not.toBe(C.renderKey(music));
  });

  it("after any run of edits, a different export never has the same key", () => {
    let seed = 7;
    const rnd = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
    const pick = <T>(a: readonly T[]) => a[rnd(a.length)]!;
    for (let run = 0; run < 60; run++) {
      let p = project();
      const seen = new Map<string, string>();
      for (let step = 0; step < 25; step++) {
        const clip = pick(p.sequence);
        const id = `n${run}-${step}`;
        const ops: Array<() => C.Project> = [
          () => C.tightenPauses(p, clip.id, gaps(p)),
          () => C.setHold(p, pick(gaps(p)), rnd(2) === 0),
          () => C.removeTokens(p, clip.id, [pick(words(p))]),
          () => C.restoreTokens(p, clip.id, [pick(words(p))]),
          () => C.splitClip(p, clip.id, pick(words(p)), id).project,
          () => C.joinClips(p, clip.id).project,
          () => C.trimClip(p, clip.id, rnd(2) ? "start" : "end", pick(words(p))).project,
          () => C.duplicateClip(p, clip.id, id),
          () => C.reorderClip(p, clip.id, rnd(p.sequence.length)).project,
          () => C.setCaptionHidden(p, [pick(words(p))], rnd(2) === 0).project,
          () => C.setEmphasis(p, [pick(words(p))], rnd(2) === 0),
          () => C.setReframeKey(p, clip.id, rnd(12000), rnd(10000)).project,
          () => C.tryEditWord(p, pick(words(p)), `x${rnd(9)}`).project,
          () => ({ ...p, sequence: p.sequence.map((c) => (c.id === clip.id ? { ...c, fx: { punch: true } } : c)) }),
        ];
        try { p = pick(ops)(); } catch { continue; }
        for (const ratio of ["9:16", "1:1"] as const) {
          const plan = planOf(p, ratio), key = `${ratio} ${C.renderKey(p, ratio)}`;
          if (seen.has(key)) expect(plan, `run ${run} step ${step}`).toBe(seen.get(key));
          else seen.set(key, plan);
        }
      }
    }
  });
});

describe("one odd picture does not move the camera", () => {
  const box = (cx: number, w: number, h = w) => ({ x: cx - w / 2, y: 300 - h / 2, w, h, s: 0.9 });
  const track = (n: number, at: (i: number) => C.FaceBox[]): C.FaceTrack =>
    ({ v: 1, width: 1920, height: 1080, durationMs: n * 200, sampleMs: 200, detector: "t", frames: Array.from({ length: n }, (_, i) => ({ t: i * 200, faces: at(i) })) });
  const centres = (t: C.FaceTrack) => [...new Set(C.pickMainFaces(t).map((f) => (f ? f.x + f.w / 2 : null)))];

  it("a second face that looms once is not followed", () => {
    expect(centres(track(40, (i) => [box(300, 120, 200), box(800, i === 10 ? 200 : 100, i === 10 ? 200 : 100)]))).toEqual([300]);
  });
  it("a face that is not there is not followed", () => {
    expect(centres(track(40, (i) => (i === 10 ? [box(300, 120, 200), box(750, 250, 400)] : [box(300, 120, 200)])))).toEqual([300]);
  });
  it("someone who stays larger is followed from the first picture of it", () => {
    const f = C.pickMainFaces(track(40, (i) => [box(300, 120, 200), box(800, i >= 10 ? 220 : 100, i >= 10 ? 220 : 100)]));
    expect([f[9]!.x + f[9]!.w / 2, f[10]!.x + f[10]!.w / 2]).toEqual([300, 800]);
  });
});

describe("hashtags and limits", () => {
  it("what is left of an emoji is not a hashtag", () => {
    expect(C.parseHashtags("❤️ #️⃣ ☀️ food❤️ 1️⃣")).toEqual(["food", "1"]);
  });
  it("too many crop positions is said as that", () => {
    let p = project(40);
    for (let i = 1; i < 7; i++) p = C.splitClip(p, p.sequence.at(-1)!.id, `w${i * 5}`, `c${i}`).project;
    p = { ...p, sequence: p.sequence.map((c) => {
      const from = p.tokens.find((t) => t.id === c.firstTokenId)!.start;
      return { ...c, reframe: { keys: Array.from({ length: 3500 }, (_, k) => ({ t: from + k, x: k % 2 ? 100 : 200 })) } };
    }) };
    expect(C.buildExportPlan(p)).toEqual({ ok: false, error: "too_many_crop_keys" });
  });
  it("a video just over a limit is not said to be 0.0 s over", () => {
    const [length] = C.preflight({ fillersLeft: 0, pausesLeft: 0, durationMs: 90_020, platforms: [{ id: "reels", label: "Reels", maxSeconds: 90, captionsTouch: false }], captionsCut: false, missingLetters: [] }).filter((c) => c.id === "length-reels");
    expect(length!.detail).toBe("90.1 s is 0.1 s over the 90 s limit.");
  });
});

describe("a line that grows past what Auto-reframe followed", () => {
  const path = Array.from({ length: 13 }, (_, i) => ({ t: i * 1000, x: 2000 + i * 400 }));
  const followed = () => {
    let p = project();
    const id = p.sequence[0]!.id;
    p = C.trimClip(p, id, "end", "w5").project;
    return { p: C.applyReframePath(p, id, path).project, id };
  };
  const clipOf = (p: C.Project) => p.sequence[0]!;

  it("is known, and following again reaches the new end", () => {
    const { p, id } = followed();
    expect(C.stoppedShort(p, clipOf(p), "9:16")).toBe(false);
    const longer = C.trimClip(p, id, "end", "w9").project;
    expect(C.stoppedShort(longer, clipOf(longer), "9:16")).toBe(true);
    expect(C.stoppedShort(longer, clipOf(longer), "4:5")).toBe(true); // 4:5 is following 9:16
    const again = C.applyReframePath(longer, id, path).project;
    expect(C.stoppedShort(again, clipOf(again), "9:16")).toBe(false);
  });
  it("positions changed by hand are left alone", () => {
    const { p, id } = followed();
    const hand = C.setReframeKey(p, id, 2000, 9000).project;
    const longer = C.trimClip(hand, id, "end", "w9").project;
    expect(C.stoppedShort(longer, clipOf(longer), "9:16")).toBe(false);
  });
  it("the mark survives saving, a split and a join, and is not part of the video", () => {
    const { p, id } = followed();
    const read = C.parseDocument(JSON.parse(JSON.stringify(C.serializeDocument(p))));
    expect(read.ok && read.project.sequence[0]!.followed).toEqual(["9:16"]);
    expect(C.unknownFields(C.serializeDocument(p))).toEqual([]);
    const split = C.splitClip(p, id, "w3", "c9").project;
    expect(split.sequence.map((c) => [c.followed, C.stoppedShort(split, c, "9:16")])).toEqual([[["9:16"], false], [["9:16"], false]]);
    expect(C.joinClips(split, id).project.sequence[0]!.followed).toEqual(["9:16"]);
    const { followed: _f, ...bare } = clipOf(p);
    const without = { ...p, sequence: [bare] };
    expect(C.renderKey(without)).toBe(C.renderKey(p));
    expect(C.legacyRenderKey(without)).toBe(C.legacyRenderKey(p));
  });
});

describe("review follow-ups", () => {
  it("a much larger face close by is followed in whichever order the detector lists them", () => {
    const small = { x: 500, y: 200, w: 100, h: 130, s: 0.9 }, big = { x: 300, y: 180, w: 200, h: 260, s: 0.9 };
    for (const both of [[small, big], [big, small]]) {
      const t: C.FaceTrack = { v: 1, width: 1920, height: 1080, durationMs: 4000, sampleMs: 200, detector: "t", frames: Array.from({ length: 20 }, (_, i) => ({ t: i * 200, faces: i ? both : [small] })) };
      expect(C.pickMainFaces(t)[1]).toEqual(big);
    }
  });
  it("splitting a lengthened line leaves both halves known to need following, with the same picture", () => {
    const path = Array.from({ length: 13 }, (_, i) => ({ t: i * 1000, x: 2000 + i * 400 }));
    let p = project();
    const id = p.sequence[0]!.id;
    p = C.trimClip(p, id, "end", "w3").project;
    p = C.applyReframePath(p, id, path).project;
    p = C.trimClip(p, id, "end", "w11").project;
    const split = C.splitClip(p, id, "w8", "c9").project;
    expect(split.sequence.map((c) => C.stoppedShort(split, c, "9:16"))).toEqual([true, true]);
    const crops = (x: C.Project) => { const r = C.buildExportPlan(x); if (!r.ok) throw new Error(r.error); return r.plan.segments.flatMap((s) => s.crop ?? []).map((k) => k.x); };
    expect(Math.max(...crops(split))).toBe(Math.max(...crops(p)));
    expect(C.shapeToFollow(split, split.sequence[0]!, "4:5")).toBe("9:16");
    expect(C.shapeToFollow(p, C.applyReframePath(p, id, path).project.sequence[0]!, "4:5")).toBe("4:5");
  });
});

import { describe, expect, it } from "vitest";
import * as c from "../src";

// Section 13, round 3.
const project = (n = 40): c.Project => c.addTranscript(c.emptyProject(), "A", c.buildTokens({ assetId: "A", words: Array.from({ length: n }, (_, i) => ({ text: `w${i}`, startMs: i * 500, endMs: (i + 1) * 500 })), durationMs: n * 500 })).project;
const ID = c.clipIdForAsset("A");
const clip = (p: c.Project, id = ID) => p.sequence.find((x) => x.id === id)!;
const wide = { srcW: 1920, srcH: 1080, outW: 1080, outH: 1080 };
const pace = (p: c.Project, size?: c.FramingSize, ratio: c.Ratio = "9:16") =>
  c.pacingReport(c.createTimeMap(p).segments.flatMap((s) => c.framingSteps(s, c.framingKeys(clip(p, s.clipId), ratio) ?? [], {}, size)));
const framed = (p: c.Project, keys: c.ReframeKey[], id = ID) => c.setReframeKeys(p, id, keys).project;

describe("auto-reframe jumps at a cut in either direction", () => {
  it("a vertical cut in a tall video is a jump, not a glide", () => {
    const frames = Array.from({ length: 50 }, (_, i) => ({ t: i * 200, faces: [{ x: 400, y: i < 25 ? 50 : 750, w: 200, h: 100, s: 0.9 }] }));
    const track = { v: 1 as const, width: 640, height: 1600, durationMs: 10_000, sampleMs: 200, detector: "t", frames };
    for (const [w, h] of [[1080, 1920], [1080, 1080]] as const) {
      const keys = c.planReframe(track, w, h)!;
      const before = c.pathYAt(keys, 4890), after = c.pathYAt(keys, 4900);
      expect(after - before).toBeGreaterThan(2000);
      expect(c.pathYAt(keys, 6000)).toBe(after);
    }
  });
});

describe("pacing judges what is on screen", () => {
  it("movement past the picture's edge is not movement", () => {
    const p = framed(project(), [{ t: 0, x: 1600 }, { t: 9999, x: 1600 }, { t: 10_000, x: 2700 }]);
    expect(pace(p, wide)).toMatchObject({ shots: 1 });
    expect(pace(p, wide).longShots).toHaveLength(1);
  });
  it("whole picture to a centred fill is a new shot", () => {
    const split = c.splitClip(project(), ID, project().tokens[20]!.id, "b").project;
    const p = framed(split, [{ t: 10_000, x: 5000 }], "b");
    expect(pace(p, wide).shots).toBe(2);
    expect(pace(p).shots).toBe(2);
    // where there is nothing to crop, both are the same picture
    expect(pace(p, { srcW: 1080, srcH: 1920, outW: 1080, outH: 1920 }).shots).toBe(1);
  });
  it("a sped-up clip's pan is still a pan, and a jump still a jump", () => {
    const pan = framed(project(), [{ t: 8000, x: 2000 }, { t: 9200, x: 8000 }]);
    const fast = c.setClipSpeed(pan, ID, 200).project;
    expect(pace(fast).shots).toBe(1);
    const jump = framed(project(), [{ t: 9999, x: 2000 }, { t: 10_000, x: 8000 }]);
    expect(pace(c.setClipSpeed(jump, ID, 200).project).shots).toBe(2);
    expect(pace(c.setClipSpeed(jump, ID, 50).project).shots).toBe(2);
  });
});

describe("no edit leaves a project unsaveable", () => {
  // Fill the project to within a few hundred bytes of the limit.
  const nearlyFull = (spare: number): c.Project => {
    const base = project(50_000);
    let left = c.DOCUMENT_LIMITS.maxBytes - spare - c.documentBytes(base);
    const tokens = base.tokens.map((t) => {
      const more = Math.min(left, c.MAX_WORD_CHARS - t.text!.length);
      left -= more;
      return more > 0 ? { ...t, text: t.text! + "w".repeat(more) } : t;
    });
    return { ...base, tokens };
  };
  const full = nearlyFull(300);
  it("400 crop positions or fewer are checked too", () => {
    expect(c.fitsDocument(full)).toBe(true);
    const r = c.setReframeKeys(full, ID, Array.from({ length: 100 }, (_, i) => ({ t: i * 100, x: 4000 + (i % 2) * 100 })));
    expect(r).toMatchObject({ changed: false, note: "project_full" });
  }, 60_000);
  it("history refuses any edit that would not save, and counts it", () => {
    const h = c.createHistory(full);
    const post = c.setPublish(full, { caption: "y".repeat(2000) });
    const once = c.commit(h, post);
    expect(once.present).toBe(full);
    expect(once.past).toHaveLength(0);
    expect(once.refused).toBe(1);
    expect(c.commit(once, post).refused).toBe(2);
    expect(c.commit(once, c.setPublish(full, { title: "ok" })).present.publish?.title).toBe("ok");
  }, 60_000);
});

describe("Whole picture at 9:16 is remembered", () => {
  const chosen = c.setReframeKeys(project(), ID, null).project;
  it("is stored, read back and left alone by reframe-every-clip and the draft", () => {
    expect(clip(chosen).wholePicture).toBe(true);
    const back = c.parseDocument(c.serializeDocument(chosen));
    expect(back.ok && clip(back.project).wholePicture).toBe(true);
    for (const r of c.RATIOS) expect(c.needsFraming(clip(chosen), r)).toBe(false);
    expect(c.needsFraming(clip(project()), "9:16")).toBe(true);
    const draft = c.applyDraft(chosen, "A", { kind: "path", path: [{ t: 0, x: 2000 }] });
    expect(clip(draft.project).reframe).toBeUndefined();
    expect(draft.report.framing).toBe("kept");
  });
  it("goes when crop positions are set, and returns when the last is removed", () => {
    const filled = c.setReframeKey(chosen, ID, 0, 3000).project;
    expect(clip(filled).wholePicture).toBeUndefined();
    expect(clip(c.removeReframeKey(filled, ID, 0).project).wholePicture).toBe(true);
  });
  it("follows the line through a split, a copy and a join", () => {
    const split = c.splitClip(chosen, ID, chosen.tokens[20]!.id, "b").project;
    expect(split.sequence.map((x) => x.wholePicture)).toEqual([true, true]);
    expect(clip(c.duplicateClip(chosen, ID, "d"), "d").wholePicture).toBe(true);
    const oneSide = { ...split, sequence: split.sequence.map((x, i) => (i === 0 ? (({ wholePicture: _w, ...rest }) => rest)(x) : x)) };
    expect(clip(c.joinClips(oneSide, ID).project).wholePicture).toBe(true);
  });
  it("does not change the video's fingerprint, and never sits beside crop positions", () => {
    expect(c.renderKey(chosen)).toBe(c.renderKey(project()));
    const doc = c.serializeDocument(framed(project(), [{ t: 0, x: 3000 }])) as unknown as { project: c.Project };
    doc.project.sequence[0]!.wholePicture = true;
    const back = c.parseDocument(doc);
    expect(back.ok && clip(back.project).wholePicture).toBeUndefined();
  });
});

describe("the estimate is fitted on every counted post", () => {
  it("countedPosts keeps the posts typed in since the test, and drops those with few views", () => {
    const post = (i: number, views = 500): c.ResultPost => ({ id: `p${i}`, platform: "tiktok", postedOn: "2026-01-01", views, avgWatchMs: 1000, features: {} as c.VideoFeatures });
    expect(c.countedPosts([post(1), post(2, 3)], "tiktok").map((p) => p.id)).toEqual(["p1"]);
  });
});

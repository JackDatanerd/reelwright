import { describe, expect, it } from "vitest";
import { projectFrom } from "./helpers";
import * as c from "../src";

const mk = (n: number) => {
  const p = projectFrom(Array.from({ length: n }, (_, i) => ["w", i * 500, i * 500 + 500] as ["w", number, number]));
  return c.createClip(p, { id: "c0", firstTokenId: "t0", lastTokenId: `t${n - 1}` });
};
const box = (cx: number, w = 100, cy = 300) => ({ x: cx - w / 2, y: cy - w / 2, w, h: w, s: 0.9 });
const track = (n: number, at: (i: number) => c.FaceBox[], width = 1920, height = 1080): c.FaceTrack =>
  ({ v: 1, width, height, durationMs: n * 200, sampleMs: 200, detector: "t", frames: Array.from({ length: n }, (_, i) => ({ t: i * 200, faces: at(i) })) });
const xs = (f: Array<c.FaceBox | null>, at: number[]) => at.map((i) => (f[i] ? f[i]!.x + f[i]!.w / 2 : null));

describe("following a face", () => {
  const two = (i: number) => [box(250, 100), box(750, 90)].filter((_, k) => !(k === 0 && i >= 10 && i < 13));
  it("a few missed detections do not hand the camera to the other person", () => {
    expect(xs(c.pickMainFaces(track(60, two)), [9, 10, 12, 13, 59])).toEqual([250, null, null, 250, 250]);
  });
  it("a face that really left is replaced at once", () => {
    const f = c.pickMainFaces(track(40, (i) => (i < 10 ? [box(250)] : [box(750, 90)])));
    expect(xs(f, [9, 10])).toEqual([250, 750]);
  });
  it("a tall video is followed up and down at 9:16", () => {
    const k = c.planReframe(track(20, () => [box(500, 200, 150)], 1080, 2340))!;
    expect(k[0]!.y).toBeLessThan(5000);
    expect(c.planReframe(track(20, () => [box(500, 200, 150)], 1080, 1920))![0]!.y).toBeUndefined();
  });
});

describe("the 400 position limit", () => {
  const zig = Array.from({ length: 400 }, (_, i) => ({ t: i * 500, x: 3000 + (i % 2) * 3000 }));
  it("a path that would give 401 is fitted, ends kept", () => {
    const r = c.applyReframePath(mk(400), "c0", zig);
    const keys = r.project.sequence[0]!.reframe!.keys;
    expect([r.changed, keys.length, keys[0]!.t, keys.at(-1)!.t]).toEqual([true, 400, 0, 200000]);
  });
  it("a full clip can still be split", () => {
    const q = c.setReframeKeys(mk(400), "c0", zig.map((k) => ({ ...k, t: k.t / 5 }))).project;
    expect(c.splitClip(q, "c0", "t300", "c1").changed).toBe(true);
  });
  it("says why one more cannot be added", () => {
    const q = c.setReframeKeys(mk(400), "c0", zig).project;
    expect(c.setReframeKey(q, "c0", 250, 5000).note).toBe("too_many");
  });
});

describe("pacing sees movement", () => {
  const seg = { clipId: "c", assetId: "a", tlStart: 0, tlEnd: 20000, srcStart: 0, srcEnd: 20000 } as unknown as c.Segment;
  it("a steady pan is one shot and never the same framing for long", () => {
    const r = c.pacingReport(c.framingSteps(seg, [{ t: 0, x: 1000 }, { t: 20000, x: 9000 }]));
    expect([r.shots, r.longShots.length]).toEqual([1, 0]);
  });
  it("a still crop is flagged; a jump starts a new shot", () => {
    expect(c.pacingReport(c.framingSteps(seg, [{ t: 0, x: 5000 }])).longShots.length).toBe(1);
    expect(c.pacingReport(c.framingSteps(seg, [{ t: 9999, x: 2000 }, { t: 10000, x: 8000 }])).shots).toBe(2);
  });
});

describe("voice, fingerprint, cover, title", () => {
  it("a word hidden from the captions is still speech", () => {
    const p = mk(4);
    const hidden = { ...p, tokens: p.tokens.map((t, i) => (i === 0 ? { ...t, captionHidden: true } : t)) };
    expect(c.firstVoiceMs(hidden)).toBe(0);
  });
  it("another shape's framing leaves the 9:16 fingerprint alone", () => {
    const p = mk(20);
    const q = c.setReframeKey(p, "c0", 0, 4000, "1:1").project;
    expect(c.renderKey(q)).toBe(c.renderKey(p));
    expect(c.renderKey(q, "1:1")).not.toBe(c.renderKey(p, "1:1"));
    expect(c.legacyRenderKey(q)).not.toBe(c.renderKey(q));
    expect(c.legacyRenderKey(p)).toBe(c.renderKey(p));
  });
  it("the end card can be the cover and survives a save", () => {
    const p = mk(4);
    const tm = c.createTimeMap(p);
    const cover = c.coverAt(tm, tm.duration + 900, 2000)!;
    expect(cover.card).toBe(true);
    expect(c.coverTime(tm, cover, 2000)).toBe(tm.duration + 500);
    expect(c.coverTime(tm, cover, 0)).toBeLessThan(tm.duration);
    const saved = c.parseDocument(c.serializeDocument(c.setPublish(p, { cover })));
    expect(saved.ok && saved.project.publish?.cover?.card).toBe(true);
  });
  it("a missing title is flagged only when asked about", () => {
    const base = { fillersLeft: 0, pausesLeft: 0, durationMs: 1000, platforms: [] };
    expect(c.preflight({ ...base, title: " " }).find((x) => x.id === "title")?.status).toBe("fail");
    expect(c.preflight(base).some((x) => x.id === "title")).toBe(false);
  });
});

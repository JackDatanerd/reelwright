import { describe, expect, it } from "vitest";
import { REFRAME_LIMITS, X_SCALE, keysProblem, parseFaceTrack, pickMainFaces, planReframe, reframeMetrics, cropWidthShare, type FaceBox, type FaceFrame, type FaceTrack, type ReframeKey } from "../src";

// Invented face tracks: a 1920x1080 picture, boxes in 1/1000 of the frame. No detector, no footage.
const rng = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const face = (cx: number, size = 100, s = 0.9): FaceBox => ({ x: Math.round(cx - size / 2), y: 200, w: size, h: Math.round(size * 1.6), s });
const track = (frames: FaceFrame[], sampleMs = 200): FaceTrack => ({ v: 1, width: 1920, height: 1080, durationMs: (frames[frames.length - 1]?.t ?? 0) + sampleMs, sampleMs, frames, detector: "test" });
const run = (seconds: number, at: (t: number, r: () => number) => FaceBox[], seed = 1, sampleMs = 200): FaceTrack => {
  const r = rng(seed);
  const frames: FaceFrame[] = [];
  for (let t = 0; t <= seconds * 1000; t += sampleMs) frames.push({ t, faces: at(t, r) });
  return track(frames, sampleMs);
};
const SHARE = cropWidthShare(1920, 1080, 1080, 1920);

/** The control: a camera that follows every detected centre exactly. */
const naive = (tr: FaceTrack): ReframeKey[] => pickMainFaces(tr).map((b, i) => ({ t: tr.frames[i]!.t, x: Math.round(Math.min(X_SCALE * (1 - SHARE / 2), Math.max(X_SCALE * (SHARE / 2), ((b ? b.x + b.w / 2 : 500) * X_SCALE) / 1000))) }));

describe("planReframe", () => {
  it("a person sitting still, with a detector that wobbles a little, gives a camera that does not move at all", () => {
    const tr = run(30, (_, r) => [face(500 + (r() - 0.5) * 30)]);
    const keys = planReframe(tr)!;
    expect(keysProblem(keys)).toBeNull();
    const m = reframeMetrics(tr, keys);
    expect(m.reversals).toBe(0);
    expect(m.maxSpeedPerS).toBeLessThan(0.001);
    expect(m.inCrop).toBe(1);
    expect(keys.length).toBeLessThanOrEqual(3);
    // The control: following every wobble reverses direction constantly.
    expect(reframeMetrics(tr, naive(tr)).reversals).toBeGreaterThan(20);
  });
  it("a person who walks across the picture stays framed, by a few deliberate pans that never turn back and never exceed the speed limit", () => {
    const tr = run(40, (t, r) => [face(250 + (t / 40000) * 500 + (r() - 0.5) * 20)]);
    const keys = planReframe(tr)!;
    const m = reframeMetrics(tr, keys);
    expect(m.inCrop).toBeGreaterThanOrEqual(0.98);
    expect(m.reversals).toBe(0);
    expect(m.maxSpeedPerS).toBeLessThanOrEqual(0.5 + 0.01);
  });
  it("a person who leans and sways, with a noisy detector, is followed without shaking", () => {
    const tr = run(60, (t, r) => [face(500 + 90 * Math.sin(t / 3500) + (r() - 0.5) * 40)], 7);
    const keys = planReframe(tr)!;
    const m = reframeMetrics(tr, keys);
    expect(m.inCrop).toBeGreaterThanOrEqual(0.97);
    expect(m.reversals).toBeLessThanOrEqual(6);
    expect(reframeMetrics(tr, naive(tr)).reversals).toBeGreaterThan(m.reversals * 5);
  });
  it("missed detections and a one-off false face do not move the camera", () => {
    const tr = run(30, (t, r) => {
      if (r() < 0.2) return []; // detector missed
      const f = [face(500 + (r() - 0.5) * 20)];
      if (Math.floor(t / 200) % 37 === 5) f.push(face(900, 60, 0.55)); // a small false positive, once in a while
      return f;
    }, 3);
    const keys = planReframe(tr)!;
    const m = reframeMetrics(tr, keys);
    expect(m.inCrop).toBeGreaterThanOrEqual(0.97);
    expect(m.reversals).toBe(0);
  });
  it("follows the larger of two faces and does not hop between them when they are about the same size", () => {
    const left = (t: number, r: () => number) => face(300 + (r() - 0.5) * 10, 130);
    const right = (t: number, r: () => number) => face(700 + (r() - 0.5) * 10, 110 + ((t / 200) % 2) * 20); // 110..130: flickers around the left's size
    const tr = run(30, (t, r) => [left(t, r), right(t, r)], 5);
    const keys = planReframe(tr)!;
    const first = keys[0]!.x;
    const m = reframeMetrics(tr, keys);
    expect(Math.abs(first - 3000)).toBeLessThan(200);
    expect(m.keyCount).toBeLessThanOrEqual(3); // never moved
  });
  it("switches to another face only when it is clearly larger", () => {
    const tr = run(40, (t, r) => [face(300, 100), face(700, t < 20000 ? 90 : 240)]);
    const faces = pickMainFaces(tr);
    expect(faces[10]!.x + faces[10]!.w / 2).toBeCloseTo(300, 0);
    expect(faces[faces.length - 1]!.x + faces[faces.length - 1]!.w / 2).toBeCloseTo(700, 0);
    const keys = planReframe(tr)!;
    expect(keys[keys.length - 1]!.x).toBeGreaterThan(6000);
  });
  it("finds nothing: no faces, or only faint ones, means no keys", () => {
    expect(planReframe(run(10, () => []))).toBeNull();
    expect(planReframe(run(10, () => [face(500, 100, 0.3)]))).toBeNull();
  });
  it("a face at the edge of the picture is followed only as far as the crop can go", () => {
    const keys = planReframe(run(20, () => [face(940, 90)]))!;
    const hi = X_SCALE * (1 - SHARE / 2);
    for (const k of keys) expect(k.x).toBeLessThanOrEqual(Math.ceil(hi));
    const m = reframeMetrics(run(20, () => [face(940, 90)]), keys);
    expect(m.inCrop).toBe(1);
  });
  it("a ten-minute wandering track still gives a list the project accepts", () => {
    const tr = run(600, (t, r) => [face(500 + 300 * Math.sin(t / 9000) + 150 * Math.sin(t / 1300) + (r() - 0.5) * 30)], 11, 200);
    const keys = planReframe(tr)!;
    expect(keys.length).toBeLessThanOrEqual(REFRAME_LIMITS.maxKeys);
    expect(keysProblem(keys)).toBeNull();
  });
  it("gives the same answer every time", () => {
    const tr = run(30, (t, r) => [face(500 + 100 * Math.sin(t / 2000) + (r() - 0.5) * 30)], 9);
    expect(planReframe(tr)).toEqual(planReframe(tr));
  });
  it("a picture that is already 9:16 has nothing to pan, so the camera never moves", () => {
    const tr: FaceTrack = { ...run(20, (t) => [face(300 + t / 100)]), width: 1080, height: 1920 };
    const keys = planReframe(tr)!;
    expect(new Set(keys.map((k) => k.x)).size).toBe(1);
  });
});

describe("parseFaceTrack", () => {
  const good = run(2, () => [face(500)]);
  it("accepts what the detector writes", () => { const r = parseFaceTrack(JSON.parse(JSON.stringify(good))); expect(r.ok && r.track.frames).toHaveLength(good.frames.length); });
  it("refuses damaged tracks and drops unknown fields", () => {
    const j = (f: (o: Record<string, unknown>) => void) => { const o = JSON.parse(JSON.stringify(good)) as Record<string, unknown>; f(o); return parseFaceTrack(o).ok; };
    expect(j((o) => { o.v = 2; })).toBe(false);
    expect(j((o) => { o.frames = "x"; })).toBe(false);
    expect(j((o) => { (o.frames as Array<{ t: number }>)[1]!.t = 0; })).toBe(false);
    expect(j((o) => { (o.frames as Array<{ faces: Array<{ s: number }> }>)[0]!.faces[0]!.s = 2; })).toBe(false);
    expect(j((o) => { (o.frames as Array<{ faces: Array<{ w: number }> }>)[0]!.faces[0]!.w = 0; })).toBe(false);
    const o = JSON.parse(JSON.stringify(good)) as { evil?: number; frames: Array<{ faces: Array<Record<string, unknown>> }> };
    o.evil = 1; o.frames[0]!.faces[0]!.extra = 1;
    const r = parseFaceTrack(o);
    expect(r.ok && JSON.stringify(r.track)).not.toContain("evil");
    expect(r.ok && JSON.stringify(r.track)).not.toContain("extra");
  });
});

describe("faceSampleMs", () => {
  it("is 5 frames a second, and gets coarser only for very long videos, so the frame count stays bounded", async () => {
    const { faceSampleMs, FACE_TRACK_LIMITS } = await import("../src");
    expect(faceSampleMs(10_000)).toBe(200);
    expect(faceSampleMs(30 * 60 * 1000)).toBe(300);
    for (const ms of [1, 60_000, 600_000, 3_600_000, 6 * 3_600_000]) expect(Math.floor(ms / faceSampleMs(ms)) + 1).toBeLessThanOrEqual(FACE_TRACK_LIMITS.maxFrames);
  });
});

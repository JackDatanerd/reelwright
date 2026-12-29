import { describe, expect, it } from "vitest";
import * as c from "../src";

/** One video, one clip, `n` words of 500 ms. */
const mk = (n = 20): c.Project => {
  let p = c.emptyProject();
  const tokens = c.buildTokens({ assetId: "A", words: Array.from({ length: n }, (_, i) => ({ text: `w${i}`, startMs: i * 500, endMs: (i + 1) * 500 })), durationMs: n * 500 });
  p = c.addTranscript(p, "A", tokens).project;
  return p;
};
const seg = (tlStart: number, tlEnd: number, srcStart = tlStart) => ({ clipId: "a", assetId: "A", tlStart, tlEnd, srcStart, srcEnd: srcStart + tlEnd - tlStart, lead: 0, tail: 0 }) as unknown as c.Segment;
const face = (x: number) => ({ x, y: 300, w: 100, h: 180, s: 0.9 });
const track = (ms: number, xAt: (t: number) => number): c.FaceTrack => ({
  v: 1, width: 640, height: 360, durationMs: ms, sampleMs: 200, detector: "t",
  frames: Array.from({ length: ms / 200 }, (_, i) => ({ t: i * 200, faces: [face(xAt(i * 200))] })),
});

describe("a long, restless video", () => {
  it("keeps the detail of each minute that a short one has", () => {
    const at = (t: number) => [80, 800, 450, 700, 200][Math.floor(t / 2000) % 5]!;
    const long = c.planReframe(track(600_000, at))!;
    const short = c.planReframe(track(60_000, at))!;
    expect(long.length).toBeGreaterThan(c.REFRAME_LIMITS.maxKeys / 10);
    for (let t = 0; t < 55_000; t += 100) expect(Math.abs(c.pathAt(long, t) - c.pathAt(short, t))).toBeLessThanOrEqual(50);
  }, 30_000);
  it("is fitted to the per-clip limit quickly when far over it", () => {
    const keys = Array.from({ length: 15_000 }, (_, i) => ({ t: i * 40, x: 5000 + Math.round(3000 * Math.sin(i / 7)) }));
    const out = c.fitKeys(keys);
    expect(out.length).toBeLessThanOrEqual(c.REFRAME_LIMITS.maxKeys);
    expect(out.length).toBeGreaterThan(c.REFRAME_LIMITS.maxKeys * 0.8);
    expect([out[0]!.t, out.at(-1)!.t]).toEqual([0, 14_999 * 40]);
  }, 30_000);
});

describe("the camera", () => {
  const share = c.cropWidthShare(640, 360, 1080, 1920) * 10_000;
  const inside = (keys: c.ReframeKey[], t: number, x: number) => c.pathAt(keys, t) - share / 2 <= x * 10 && c.pathAt(keys, t) + share / 2 >= (x + 100) * 10;
  it("jumps at a cut in the footage", () => {
    const keys = c.planReframe(track(10_000, (t) => (t < 5000 ? 80 : 800)))!;
    expect(c.keysProblem(keys)).toBeNull();
    expect(inside(keys, 4800, 80)).toBe(true);
    expect(inside(keys, 5000, 800)).toBe(true);
  });
  it("sets off before a face that moves away", () => {
    const keys = c.planReframe(track(8000, (t) => (t < 4000 ? 300 : Math.min(600, 300 + (t - 4000) / 5))))!;
    expect(c.pathAt(keys, 4200)).toBeGreaterThan(c.pathAt(keys, 0));
  });
  it("knows a video with nothing to crop", () => {
    expect(c.nothingToCrop(640, 1138, 1080, 1920)).toBe(true);
    expect(c.nothingToCrop(640, 360, 1080, 1920)).toBe(false);
    expect(c.nothingToCrop(640, 1138, 1080, 1080)).toBe(false);
  });
});

describe("what counts as framed, the same video, and the same shot", () => {
  it("never frames over a Whole picture set for 4:5", () => {
    const fit = c.setReframeKeys(mk(), c.clipIdForAsset("A"), null, "4:5").project.sequence[0]!;
    expect([c.needsFraming(fit, "4:5"), c.needsFraming(fit, "1:1"), c.needsFraming(fit, "9:16")]).toEqual([false, true, true]);
  });
  it("keeps the fingerprint when nothing in that video changes", () => {
    const p = mk();
    const key = c.renderKey(p);
    expect(c.renderKey({ ...p, captionStyle: { boxes: { "4:5": { cx: 0.5, cy: 0.5, w: 0.6 } } } })).toBe(key);
    expect(c.renderKey({ ...p, audio: { ...c.audioSettings(p) } })).toBe(key);
    expect(c.renderKey({ ...p, brand: { font: "inter" } })).not.toBe(key);
    const logoless = c.renderKey({ ...p, brand: { font: "inter" } });
    const logo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    expect(c.renderKey({ ...p, brand: { font: "inter", logo } })).toBe(logoless);
    expect(c.renderKey({ ...p, captionStyle: { box: { cx: 0.5, cy: 0.4, w: 0.6 } } })).not.toBe(key);
  });
  it("tells apart end cards whose words sit in different places", () => {
    const key = (lines: string[]) => c.renderKey({ ...mk(), brand: { endCard: { ms: 2000, lines } } });
    expect(key(["", "Follow"])).not.toBe(key(["Follow", ""]));
    expect(key(["Follow", ""])).toBe(key(["Follow "]));
  });
  it("saves the frame on screen, wherever in it the player paused", () => {
    const tm = c.createTimeMap(mk());
    for (const ms of [1234, 1250, 1266]) expect(c.coverTime(tm, c.coverAt(tm, ms)!)).toBe(1233);
    expect(c.coverAt(tm, tm.duration + 5, 2000)!.card).toBe(true);
    expect(c.coverAt(tm, tm.duration - 5, 2000)!.card).toBeUndefined();
  });
  it("does not count a split that changes nothing", () => {
    const whole = c.framingSteps(seg(0, 12_000), []);
    const split = [...c.framingSteps(seg(0, 6000), []), ...c.framingSteps({ ...seg(6000, 12_000), clipId: "b" }, [])];
    expect(c.pacingReport(split)).toEqual(c.pacingReport(whole));
    const punched = [...c.framingSteps(seg(0, 6000), []), ...c.framingSteps({ ...seg(6000, 12_000), clipId: "b" }, [], { punch: true })];
    expect(c.pacingReport(punched).shots).toBe(2);
    const moved = [...c.framingSteps(seg(0, 6000), []), ...c.framingSteps({ ...seg(6000, 12_000, 20_000), clipId: "b" }, [])];
    expect(c.pacingReport(moved).shots).toBe(2);
  });
  it("agrees about a real split", () => {
    const p = mk(24);
    const id = c.clipIdForAsset("A");
    const q = c.splitClip(p, id, p.tokens[12]!.id, "c2").project;
    const steps = c.createTimeMap(q).segments.flatMap((s) => c.framingSteps(s, []));
    expect(c.pacingReport(steps).shots).toBe(1);
  });
  it("says when an end card is blank", () => {
    const base = { fillersLeft: 0, pausesLeft: 0, durationMs: 1000, platforms: [] };
    expect(c.blankEndCardMs({ endCard: { lines: ["", " "], ms: 2000 } })).toBe(2000);
    expect(c.blankEndCardMs({ endCard: { lines: ["Follow"], ms: 2000 } })).toBe(0);
    expect(c.preflight({ ...base, blankEndCardMs: 2000 }).find((x) => x.id === "end-card")?.status).toBe("fail");
    expect(c.preflight(base).some((x) => x.id === "end-card")).toBe(false);
  });
});

describe("the estimate test", () => {
  const f = { lengthSec: 30, cutsPer10s: 1, wordsPerSec: 2, voiceStartSec: 0.2, brollShare: 0, effectsShare: 0, music: 0, soundsPer10s: 0 };
  const day = (n: number) => new Date(Date.UTC(2025, 0, 1) + n * 86_400_000).toISOString().slice(0, 10);
  const post = (i: number, date: number, counted: number): c.ResultPost => ({ id: `p${String(i).padStart(3, "0")}`, platform: "tiktok", postedOn: day(date), views: 500, avgWatchMs: 10_000 + (i % 7) * 500, features: f, countedAt: day(counted) });
  const posts = Array.from({ length: 50 }, (_, i) => post(i, 100 + i, 400 + i));
  it("is not run again by a post added with an old date", () => {
    const before = c.evaluateResults(posts, "tiktok");
    const after = c.evaluateResults([...posts, post(99, 1, 600)], "tiktok");
    expect(after).toEqual(before);
    expect(after).toMatchObject({ have: 50, nextAt: 70 });
  });
  it("waits when the next twenty are all old posts, and moves on for new ones", () => {
    const old = Array.from({ length: 20 }, (_, i) => post(100 + i, i, 500 + i));
    expect(c.evaluateResults([...posts, ...old], "tiktok")).toMatchObject({ have: 50, nextAt: 90 });
    const fresh = Array.from({ length: 20 }, (_, i) => post(200 + i, 200 + i, 500 + i));
    expect(c.evaluateResults([...posts, ...fresh], "tiktok")).toMatchObject({ have: 70, nextAt: 90 });
  });
});

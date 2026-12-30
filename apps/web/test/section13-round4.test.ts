import { describe, expect, it } from "vitest";
import { measureHook, type MeasureDeps } from "../lib/measure";
import { drawCoverTitle } from "../lib/publish";

const piece = { assetId: "v", srcStart: 0, srcEnd: 5000 };
const wave = (at: number, peak: number) => ({ peaksPerSec: 100, peaks: Array.from({ length: 1000 }, (_, i) => (i >= at ? peak : 0)) });
const deps = (clip: ReturnType<typeof wave>, music: ReturnType<typeof wave> | null): MeasureDeps => ({
  playback: async (id) => ({ videoUrl: id, waveformUrl: id }),
  waveform: async (url) => (url === "v" ? clip : music),
  faces: async () => null,
  grab: async () => ({ ok: false, reason: "cors" }),
});
const heard = async (d: MeasureDeps, m: { startMs: number; gainDb: number } | null) =>
  measureHook(piece, piece, d, undefined, null, m && { assetId: "m", ...m });

describe("music can be the first sound", () => {
  const silentClip = wave(2000, 0);
  it("counts from where the track starts, at the volume it plays", async () => {
    expect((await heard(deps(silentClip, wave(0, 1)), { startMs: 0, gainDb: -18 })).soundHitMs).toBe(0);
    expect((await heard(deps(silentClip, wave(250, 1)), { startMs: 2000, gainDb: -6 })).soundHitMs).toBe(500);
    expect((await heard(deps(silentClip, wave(0, 1)), { startMs: 0, gainDb: -30 })).soundHitMs).toBeNull();
    expect((await heard(deps(silentClip, wave(0, 1)), null)).soundHitMs).toBeNull();
  });
  it("an earlier hit in the clip still wins, and unreadable music is not called silence", async () => {
    expect((await heard(deps(wave(10, 1), wave(50, 1)), { startMs: 0, gainDb: -6 })).soundHitMs).toBe(100);
    const unread = await heard(deps(silentClip, null), { startMs: 0, gainDb: -6 });
    expect(unread.soundHitMs).toBeUndefined();
    expect(unread.why!.sound).toMatch(/music/);
    expect((await heard(deps(wave(10, 1), null), { startMs: 0, gainDb: -6 })).soundHitMs).toBe(100);
  });
});

describe("the cover title takes the brand's colours", () => {
  const draw = (colors?: { text?: string; outline?: string }) => {
    const ctx = { font: "", fillStyle: "", strokeStyle: "", textAlign: "", textBaseline: "", lineJoin: "", lineWidth: 0, measureText: (s: string) => ({ width: s.length * 10 }), strokeText() {}, fillText() {} };
    drawCoverTitle(ctx as unknown as CanvasRenderingContext2D, "Hello", "Inter", 700, colors);
    return [ctx.fillStyle, ctx.strokeStyle];
  };
  it("white on black without one; the chosen colours with one", () => {
    expect(draw()).toEqual(["#ffffff", "#000000"]);
    expect(draw({ outline: "#ffffff" })).toEqual(["#000000", "#ffffff"]);
    expect(draw({ text: "#ffee00", outline: "#ffffff" })).toEqual(["#ffee00", "#000000"]);
    expect(draw({ text: "#111111" })).toEqual(["#111111", "#ffffff"]);
    expect(draw({ text: "#ffee00", outline: "#330066" })).toEqual(["#ffee00", "#330066"]);
  });
});

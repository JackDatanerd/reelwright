import { describe, expect, it } from "vitest";
import { resolveTemplate } from "@reelwright/templates";
import { layoutCaption } from "@reelwright/renderer";
import { MEASURE_TEXT, measureHook, openingPieces, viewOf, type MeasureDeps, type Piece } from "../lib/measure";
import { viewRect } from "../lib/view";
import { holdBox, moveBox, nudgeBox, resizeBox, widestBox } from "../lib/caption-box";
import { findFaces, type FacesDeps } from "../lib/faces";
import { ApiError } from "../lib/api";
import { loadFailure, type Grab } from "../lib/frame-source";
import { readThumbs, thumbWants, type Want } from "../lib/use-thumbs";
import { savedBrand, saveBrand } from "../lib/brand";

const frame = () => ({ width: 1, height: 1, data: new Uint8ClampedArray(4) });
const track = (...times: number[]) => ({ v: 1, width: 1920, height: 1080, durationMs: 10_000, sampleMs: 100, detector: "t", frames: times.map((t) => ({ t, faces: [{ x: 1, y: 1, w: 100, h: 100, s: 0.9 }] })) });
function deps(peaks: number[], faces: unknown, asked: number[][] = []): MeasureDeps {
  return {
    playback: async () => ({ videoUrl: "v", waveformUrl: "w" }),
    waveform: async () => ({ peaksPerSec: 100, peaks }),
    faces: async () => faces,
    grab: async (_u, t) => { asked.push([...t]); return { ok: true, frames: t.map(frame) }; },
  };
}
const quietWith = (...at: number[]) => { const p = Array<number>(1000).fill(0); for (const i of at) p[i] = 0.9; return p; };
const piece = (srcStart: number, srcEnd: number, extra: Partial<Piece> = {}): Piece => ({ assetId: "a", srcStart, srcEnd, ...extra });

describe("hook measurements use only what is in the video", () => {
  it("ignores a face and a sound in cut footage", async () => {
    const asked: number[][] = [];
    const r = await measureHook([piece(0, 100), piece(5000, 9000)], piece(5000, 9000), deps(quietWith(150), track(1500), asked));
    expect(r.faceFirstMs).toBeNull();
    expect(r.soundHitMs).toBeNull();
    expect(asked[0]).toEqual([0, 5.1]); // the frame 200 ms in is after the cut
  });
  it("times a face and a sound in the second piece from the start of the video", async () => {
    const r = await measureHook([piece(0, 500), piece(5000, 9000)], piece(5000, 9000), deps(quietWith(520), track(5300)));
    expect(r.faceFirstMs).toBe(800);
    expect(r.soundHitMs).toBe(700);
  });
  it("follows a speed ramp", async () => {
    const speed = [{ t: 0, pct: 50 }, { t: 3000, pct: 200 }];
    const p = piece(0, 9000, { speed });
    const r = await measureHook(p, p, deps(quietWith(300), track(3000)));
    expect(r.faceFirstMs).toBeGreaterThan(2500);
    expect(r.faceFirstMs).toBeLessThanOrEqual(3000);
    expect(openingPieces([p])).toHaveLength(1);
  });
  it("says so when the faces could not be read", async () => {
    const d = { ...deps([], null), faces: async () => { throw new Error("offline"); } };
    const r = await measureHook(piece(0, 4000), piece(0, 4000), d);
    expect(r.why!.face).toBe(MEASURE_TEXT.facesFailed);
  });
});

describe("pictures are read as framed", () => {
  const out = { width: 1080, height: 1920 };
  it("shows the whole picture with bars when there are no keys", () => {
    const r = viewRect(1920, 1080, viewOf({}, 0, out), 108, 192);
    expect(r.x).toBeCloseTo(0); expect(r.w).toBeCloseTo(108); expect(r.h).toBeCloseTo(60.75);
  });
  it("crops to the key and punches in about the middle", () => {
    const left = viewRect(1920, 1080, viewOf({ keys: [{ t: 0, x: 0 }] }, 0, out), 108, 192);
    expect(left.x).toBeCloseTo(0); expect(left.h).toBeCloseTo(192);
    const punched = viewRect(1920, 1080, viewOf({ keys: [{ t: 0, x: 0 }], punch: true }, 0, out), 108, 192);
    expect(punched.h).toBeCloseTo(192 * 1.15);
    expect(punched.x).toBeCloseTo(54 - 54 * 1.15);
  });
});

describe("the caption box stays where captions can go", () => {
  const t = resolveTemplate({});
  const block = { width: 0.4, height: 0.1 };
  it("moves the text on the first press back after a drag past the edge", () => {
    const held = holdBox(moveBox({ cx: 0.5, cy: 0.62, w: 0.6 }, -1, 0), t.safeZone, block);
    expect(held.cx).toBeCloseTo(t.safeZone.left + 0.2);
    const next = holdBox(nudgeBox(held, "right"), t.safeZone, block);
    expect(next.cx).toBeCloseTo(held.cx + 0.01);
    const left = (cx: number) => layoutCaption((s, px) => s.length * px * 0.55, ["hello"], { width: 1080, height: 1920 }, resolveTemplate({ box: { cx, cy: 0.62, w: 0.6 } })).block.left;
    expect(left(next.cx)).toBeGreaterThan(left(held.cx));
  });
  it("is never wider than the renderer draws", () => {
    expect(holdBox({ cx: 0.5, cy: 0.6, w: 1 }, t.safeZone, block).w).toBe(widestBox(t.safeZone));
  });
  it("keeps the other edge still when resizing a box that overhangs", () => {
    expect(resizeBox({ cx: 0.1, cy: 0.5, w: 0.8 }, "right", 0)).toEqual({ cx: 0.1, cy: 0.5, w: 0.8 });
  });
});

describe("faces", () => {
  const base = (over: Partial<FacesDeps>): FacesDeps => ({ fetchTrack: async () => null, start: async () => {}, jobState: async () => ({ status: "done", error: null }), sleep: async () => {}, now: () => 0, ...over });
  it("looks again when the stored file cannot be read", async () => {
    let started = 0;
    const r = await findFaces("a", base({ fetchTrack: async () => { if (!started) throw new ApiError(502, "bad_track"); return track(0); }, start: async () => { started++; } }));
    expect(started).toBe(1);
    expect(r.ok).toBe(true);
  });
  it("cancels a job that was stopped while it was being created", async () => {
    const stop = { cancelled: false, abandon: false };
    let cancelled = 0;
    await findFaces("a", base({ start: async () => { stop.cancelled = true; stop.abandon = true; }, cancel: async () => { cancelled++; } }), stop);
    expect(cancelled).toBe(1);
  });
});

describe("why a video did not load", () => {
  it("is CORS only when the request itself is blocked while online", async () => {
    const blocked = (async () => { throw new TypeError("blocked"); }) as unknown as typeof fetch;
    const expired = (async () => new Response("", { status: 403 })) as unknown as typeof fetch;
    expect(await loadFailure("u", blocked, true)).toBe("cors");
    expect(await loadFailure("u", blocked, false)).toBe("load");
    expect(await loadFailure("u", expired, true)).toBe("load");
  });
});

describe("thumbnails", () => {
  const word = (id: string, assetId: string, start: number) => ({ id, assetId, start, end: start + 200, kind: "word", text: id });
  it("has none for a line whose words are all cut", () => {
    const project = { tokens: [word("a", "x", 0), word("b", "y", 900)], sequence: [{ id: "c1", assetId: "x", firstTokenId: "a", lastTokenId: "a", removed: ["a"] }, { id: "c2", assetId: "y", firstTokenId: "b", lastTokenId: "b", removed: [] }] };
    expect(thumbWants(project as never).map((w) => w.clipId)).toEqual(["c2"]);
  });
  it("skips a time that cannot be sought to and reads the rest", async () => {
    const wants: Want[] = [1, 2, 3].map((n) => ({ clipId: `c${n}`, assetId: "a", ms: n * 1000, key: `${n}` }));
    const grab: Grab = async (_u, times) => (times.includes(2) ? { ok: false, reason: "seek", frames: times.slice(0, times.indexOf(2)).map(frame) } : { ok: true, frames: times.map(frame) });
    const kept: string[] = [];
    await readThumbs("u", wants, grab, (w) => kept.push(w.key));
    expect(kept).toEqual(["1", "3"]);
  });
});

describe("my brand", () => {
  it("is kept per account", () => {
    const store = new Map<string, string>();
    globalThis.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) } as Storage;
    saveBrand({ font: "inter" }, "one");
    expect(savedBrand("one")).toEqual({ font: "inter" });
    expect(savedBrand("two")).toBeNull();
  });
});

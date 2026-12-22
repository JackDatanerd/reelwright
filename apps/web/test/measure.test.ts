import { describe, expect, it } from "vitest";
import { hookChecks } from "@reelwright/core";
import { MEASURE_TEXT, measureHook, type MeasureDeps, type Piece } from "../lib/measure";
import type { Frame } from "../lib/frame-stats";
import type { Grab } from "../lib/frame-source";

const frame = (v: number): Frame => ({ width: 2, height: 2, data: new Uint8ClampedArray([v, v, v, 255, v, v, v, 255, v, v, v, 255, v, v, v, 255]) });
const first: Piece = { assetId: "A", srcStart: 1000, srcEnd: 6000 };
const last: Piece = { assetId: "A", srcStart: 7000, srcEnd: 9000 };
const PER = 50;
const peaks = (quietS: number) => [...Array<number>(Math.round(quietS * PER)).fill(0.01), ...Array<number>(500).fill(0.8)];
const track = (faceAt: number | null) => ({ v: 1, width: 640, height: 360, durationMs: 9000, sampleMs: 200, detector: "t", frames: Array.from({ length: 40 }, (_, i) => ({ t: i * 200, faces: faceAt !== null && i * 200 >= faceAt ? [{ x: 400, y: 300, w: 200, h: 300, s: 0.9 }] : [] })) });

/** Fakes: the video at times (sec) -> a picture whose brightness says which picture it is. */
const deps = (o: Partial<{ still: boolean; sameEnds: boolean; quiet: number; face: number | null | "none-found"; cors: boolean; noWave: boolean }> = {}): MeasureDeps & { grabs: Array<readonly number[]> } => {
  const grabs: Array<readonly number[]> = [];
  const grab: Grab = async (_u, times) => {
    grabs.push(times);
    if (o.cors) return { ok: false, reason: "cors" };
    // moving video: brightness = time in 0.1 s steps; still video: always 100
    const v = (t: number) => (o.still ? 100 : Math.min(255, Math.round(t * 10)));
    if (times.length === 2) return { ok: true, frames: times.map((t) => frame(v(t))) };
    return { ok: true, frames: [frame(o.sameEnds ? v(first.srcStart / 1000) : v(times[0]!))] };
  };
  return {
    grabs,
    grab,
    async playback() { return { videoUrl: "https://v/A", waveformUrl: o.noWave ? null : "https://w/A" }; },
    async waveform() { return { peaksPerSec: PER, peaks: peaks(o.quiet ?? 0) }; },
    async faces() { return o.face === "none-found" ? null : track(o.face === undefined ? 0 : o.face); },
  };
};
const statusOf = async (o: Parameters<typeof deps>[0], id: string) => {
  const m = await measureHook(first, last, deps(o));
  return hookChecks({ captionStartMs: 0, voiceStartMs: 0, ...m }).find((c) => c.id === id)!;
};

describe("measureHook: each check fails on a video made to fail it, and passes its control", () => {
  it("MOTION: a moving picture passes, a frozen one fails", async () => {
    expect((await statusOf({}, "motion")).status).toBe("pass");
    expect((await statusOf({ still: true }, "motion")).status).toBe("fail");
  });
  it("SOUND: sound from the first second passes; 1.6 s of silence at the start of the piece fails (the piece starts 1 s into the file)", async () => {
    expect((await statusOf({ quiet: 0.3 }, "sound")).status).toBe("pass");
    const late = await statusOf({ quiet: 2.6 }, "sound");
    expect(late.status).toBe("fail");
    expect(late.detail).toMatch(/At 1\.60 s/);
    const never = await statusOf({ quiet: 9 }, "sound"); // nothing at all in the first 3 s
    expect(never.status).toBe("fail");
    expect(never.detail).toMatch(/No sound starts/);
  });
  it("SOUND is read from where the first piece starts in the source, not from the start of the file", async () => {
    // loud for the first 1 s of the FILE, quiet for the 3 s after; the piece starts at 1 s so the hook is quiet
    const d = deps();
    d.waveform = async () => ({ peaksPerSec: PER, peaks: [...Array<number>(50).fill(0.9), ...Array<number>(300).fill(0.01)] });
    const m = await measureHook(first, last, d);
    expect(m.soundHitMs).toBeNull();
  });
  it("FACE: a face by 0.8 s passes, one at 2 s fails, none found yet is 'unknown' with what to do", async () => {
    expect((await statusOf({ face: 1200 }, "face")).status).toBe("pass"); // source 1.2 s = 0.2 s into the piece
    expect((await statusOf({ face: 3000 }, "face")).status).toBe("fail");
    const un = await statusOf({ face: "none-found" }, "face");
    expect(un.status).toBe("unknown");
    expect(un.detail).toBe(MEASURE_TEXT.noFaces);
  });
  it("LOOP: the last frame equal to the first passes, a different one fails", async () => {
    expect((await statusOf({ sameEnds: true }, "loop")).status).toBe("pass");
    expect((await statusOf({}, "loop")).status).toBe("fail");
  });
  it("a video with no sound track says so instead of failing the sound check", async () => {
    const c = await statusOf({ noWave: true }, "sound");
    expect(c.status).toBe("unknown");
    expect(c.detail).toBe(MEASURE_TEXT.noSound);
  });
  it("when the browser may not read the pictures (CORS) motion and loop are unknown with that reason, sound and face still run", async () => {
    const m = await measureHook(first, last, deps({ cors: true }));
    const r = hookChecks({ captionStartMs: 0, voiceStartMs: 0, ...m });
    expect(r.find((c) => c.id === "motion")).toMatchObject({ status: "unknown", detail: MEASURE_TEXT.cors });
    expect(r.find((c) => c.id === "loop")).toMatchObject({ status: "unknown", detail: MEASURE_TEXT.cors });
    expect(r.find((c) => c.id === "sound")!.status).toBe("pass");
    expect(r.find((c) => c.id === "face")!.status).toBe("pass");
  });
  it("reads the first frame at the piece's own start and one 200 ms later, and the last frame just before the end", async () => {
    const d = deps();
    await measureHook(first, last, d);
    expect(d.grabs[0]).toEqual([1, 1.2]);
    expect(d.grabs[1]).toEqual([8.92]);
  });
  it("never starts a face job (it only reads what exists) and survives every dependency failing", async () => {
    const d = deps();
    d.playback = async () => { throw new Error("down"); };
    const m = await measureHook(first, last, d);
    const r = hookChecks({ captionStartMs: 0, voiceStartMs: 0, ...m });
    expect(r.filter((c) => c.status === "unknown").map((c) => c.id).sort()).toEqual(["loop", "motion", "sound"]);
  });
});

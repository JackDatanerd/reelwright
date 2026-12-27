import { describe, expect, it } from "vitest";
import { X_SCALE, type FaceTrack } from "@reelwright/core";
import { ApiError } from "../lib/api";
import { FACES_GIVE_UP_MS, FACES_POLL_MS, findFaces, type FacesDeps } from "../lib/faces";
import { FACES_ERROR_TEXT, REFRAME_TEXT, facesError, keyText, percentOf, shareOf, stageFraming, xOfPercent } from "../lib/reframe";

describe("stageFraming", () => {
  it("no keys is Fit, exactly as before", () => {
    expect(stageFraming(null, 500, 1280, 720)).toEqual({ fit: "contain", position: "50% 50%" });
    expect(stageFraming(undefined, 0, 1280, 720)).toEqual({ fit: "contain", position: "50% 50%" });
    expect(stageFraming([], 0, 1280, 720)).toEqual({ fit: "contain", position: "50% 50%" });
  });
  it("until the picture's size is known it stays Fit (nothing jumps while the video loads)", () => {
    expect(stageFraming([{ t: 0, x: 3000 }], 0, 0, 0).fit).toBe("contain");
  });
  it("Fill covers the stage and puts the window where the path says: 0 is the left edge, 10000 the right, and ends are held", () => {
    const k = [{ t: 0, x: 0 }, { t: 1000, x: X_SCALE }];
    expect(stageFraming(k, 0, 1280, 720)).toEqual({ fit: "cover", position: "0.000% 50%" });
    expect(stageFraming(k, 1000, 1280, 720).position).toBe("100.000% 50%");
    expect(stageFraming(k, 9999, 1280, 720).position).toBe("100.000% 50%");
    const mid = parseFloat(stageFraming(k, 500, 1280, 720).position);
    expect(mid).toBeGreaterThan(40); expect(mid).toBeLessThan(60);
  });
  it("a picture that is already 9:16 has nothing to move", () => {
    expect(stageFraming([{ t: 0, x: 1234 }], 0, 1080, 1920)).toEqual({ fit: "cover", position: "50.000% 50%" });
  });
});

describe("small helpers", () => {
  it("percent and position convert both ways and clamp", () => {
    expect(percentOf(5000)).toBe(50);
    expect(xOfPercent(50)).toBe(5000);
    expect(xOfPercent(-10)).toBe(0);
    expect(xOfPercent(140)).toBe(X_SCALE);
  });
  it("a landscape picture shows about a third of its width; a 9:16 one all of it", () => {
    expect(shareOf(1280, 720)).toBeCloseTo(0.316, 2);
    expect(shareOf(1080, 1920)).toBe(1);
  });
  it("keyText reads as a time and a place", () => { expect(keyText({ t: 83_400, x: 2500 })).toBe("1:23.4 in the video, 25% across"); });
  it("every known failure has a sentence, and an unknown one still gets one", () => {
    for (const code of ["not_ready", "proxy_missing", "detector_failed", "timeout", "ffmpeg_failed", "bad_track", "network"]) expect(FACES_ERROR_TEXT[code]).toBeTruthy();
    expect(facesError("???")).toContain("Something went wrong");
  });
});

const TRACK: FaceTrack = { v: 1, width: 640, height: 360, durationMs: 400, sampleMs: 200, detector: "t", frames: [{ t: 0, faces: [{ x: 1, y: 1, w: 10, h: 10, s: 0.9 }] }, { t: 200, faces: [] }] };
function fakeDeps(over: Partial<FacesDeps> & { states?: Array<{ status: string; error: string | null } | null | "throw"> } = {}) {
  let clock = 0;
  const log = { starts: 0, fetches: 0, polls: 0 };
  const states = [...(over.states ?? [{ status: "done", error: null }])];
  let track: unknown = null;
  const deps: FacesDeps = {
    fetchTrack: async () => { log.fetches++; return track; },
    start: async () => { log.starts++; },
    jobState: async () => { log.polls++; const s = states.length > 1 ? states.shift()! : states[0]!; if (s === "throw") throw new Error("blip"); if (s && s.status === "done") track = TRACK; return s; },
    sleep: async (ms) => { clock += ms; },
    now: () => clock,
    ...over,
  };
  return { deps, log, setTrack: (t: unknown) => { track = t; } };
}

describe("findFaces", () => {
  it("uses a track that already exists and starts nothing", async () => {
    const f = fakeDeps(); f.setTrack(TRACK);
    expect(await findFaces("A", f.deps)).toEqual({ ok: true, track: TRACK });
    expect(f.log.starts).toBe(0);
  });
  it("starts a job, waits through queued and running, and returns the track when it is done", async () => {
    const f = fakeDeps({ states: [null, { status: "queued", error: null }, { status: "running", error: null }, { status: "done", error: null }] });
    expect(await findFaces("A", f.deps)).toEqual({ ok: true, track: TRACK });
    expect(f.log.starts).toBe(1);
    expect(f.log.polls).toBe(4);
  });
  it("a failed job gives its reason in words", async () => {
    const f = fakeDeps({ states: [{ status: "failed", error: "detector_failed" }] });
    expect(await findFaces("A", f.deps)).toEqual({ ok: false, text: FACES_ERROR_TEXT.detector_failed });
  });
  it("a network blip while waiting is asked again, not a failure", async () => {
    const f = fakeDeps({ states: ["throw", "throw", { status: "done", error: null }] });
    expect((await findFaces("A", f.deps)).ok).toBe(true);
  });
  it("gives up after the limit and says so, instead of waiting for ever", async () => {
    const f = fakeDeps({ states: [{ status: "running", error: null }] });
    const r = await findFaces("A", f.deps);
    expect(r).toEqual({ ok: false, text: REFRAME_TEXT.slow });
    expect(f.log.polls).toBeLessThanOrEqual(Math.ceil(FACES_GIVE_UP_MS / FACES_POLL_MS) + 1);
  });
  it("a refused start is explained (clip not ready) and nothing is polled", async () => {
    const f = fakeDeps({ start: async () => { throw new ApiError(409, "not_ready"); } });
    expect(await findFaces("A", f.deps)).toEqual({ ok: false, text: FACES_ERROR_TEXT.not_ready });
    expect(f.log.polls).toBe(0);
  });
  it("stops quietly when cancelled", async () => {
    const f = fakeDeps({ states: [{ status: "running", error: null }] });
    const stop = { cancelled: false };
    const deps = { ...f.deps, sleep: async () => { stop.cancelled = true; } };
    expect(await findFaces("A", deps, stop)).toEqual({ ok: false, text: "" });
  });
  it("a damaged track is looked for again, and is never passed to the planner if it stays damaged", async () => {
    const f = fakeDeps({ fetchTrack: async () => ({ v: 1, frames: "x" }) });
    expect(await findFaces("A", f.deps)).toEqual({ ok: false, text: FACES_ERROR_TEXT.bad_track });
    expect(f.log.starts).toBe(1);
  });
  it("an unreachable network on the first look is a message, not a crash", async () => {
    const f = fakeDeps({ fetchTrack: async () => { throw new TypeError("offline"); } });
    expect(await findFaces("A", f.deps)).toEqual({ ok: false, text: FACES_ERROR_TEXT.network });
  });
});

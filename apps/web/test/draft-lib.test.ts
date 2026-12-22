// Session 15: the waiting logic of the one-click draft, with a fake outside world (no server, no clock).
import { describe, expect, it } from "vitest";
import type { FaceTrack } from "@reelwright/core";
import { ApiError } from "../lib/api";
import { DRAFT_POLL_MS, DRAFT_TEXT, TRANSCRIBE_GIVE_UP_MS, prepareDraft, type DraftDeps, type DraftStage } from "../lib/draft";

const TRACK: FaceTrack = {
  v: 1, width: 640, height: 360, durationMs: 2400, sampleMs: 200, detector: "test",
  frames: Array.from({ length: 12 }, (_, i) => ({ t: i * 200, faces: [{ x: i < 6 ? 200 : 700, y: 200, w: 100, h: 160, s: 0.9 }] })),
};
const ASSET = { id: "A", hasAudio: true, width: 1280, height: 720 };
const PARAMS = { mainLanguage: "en", secondaryLanguages: ["sw"] };

function world(over: { transcribed?: boolean; jobs?: Array<{ status: string; error: string | null } | null>; startError?: string; track?: unknown; faceJob?: { status: string; error: string | null } | null } = {}) {
  const calls = { start: 0, faces: 0, hasTranscript: 0, polls: 0 };
  let clock = 0;
  let transcribed = over.transcribed ?? false;
  const jobs = [...(over.jobs ?? [{ status: "done", error: null }])];
  const deps: DraftDeps = {
    async hasTranscript() { calls.hasTranscript++; return transcribed; },
    async startTranscribe() { calls.start++; if (over.startError) throw new ApiError(409, over.startError); },
    async transcriptJob() { calls.polls++; const j = jobs.length > 1 ? jobs.shift()! : jobs[0] ?? null; if (j?.status === "done") transcribed = true; return j; },
    faces: {
      fetchTrack: async () => ("track" in over ? over.track ?? null : calls.faces > 0 ? TRACK : null),
      start: async () => { calls.faces++; },
      jobState: async () => ("faceJob" in over ? over.faceJob! : { status: "done", error: null }),
      sleep: async (ms) => { clock += ms; },
      now: () => clock,
    },
    sleep: async (ms) => { clock += ms; },
    now: () => clock,
  };
  return { deps, calls, setClock: (ms: number) => { clock = ms; } };
}

describe("prepareDraft", () => {
  it("transcribes, waits for the job, then finds faces and plans the framing", async () => {
    const w = world({ jobs: [{ status: "queued", error: null }, { status: "running", error: null }, { status: "done", error: null }] });
    const stages: DraftStage[] = [];
    const r = await prepareDraft(ASSET, PARAMS, w.deps, undefined, (s) => stages.push(s));
    expect(r).toMatchObject({ ok: true, faces: { kind: "path" }, note: "" });
    expect(stages).toEqual(["transcribing", "faces"]);
    expect(w.calls).toMatchObject({ start: 1, faces: 1 });
  });

  it("never pays for a second transcription: an existing transcript skips the job", async () => {
    const w = world({ transcribed: true });
    const r = await prepareDraft(ASSET, PARAMS, w.deps);
    expect(r.ok).toBe(true);
    expect(w.calls.start).toBe(0);
    expect(w.calls.polls).toBe(0);
  });

  it("treats 'already transcribed' as fine and still waits for the transcript", async () => {
    const w = world({ startError: "already_transcribed" });
    expect((await prepareDraft(ASSET, PARAMS, w.deps)).ok).toBe(true);
  });

  it("stops with a sentence when transcribing fails, and never looks for faces", async () => {
    const w = world({ jobs: [{ status: "queued", error: null }, { status: "failed", error: "transcribe_unavailable" }] });
    const r = await prepareDraft(ASSET, PARAMS, w.deps);
    expect(r).toEqual({ ok: false, text: "The transcription service is unavailable. Try again later." });
    expect(w.calls.faces).toBe(0);
  });

  it("a job that is retrying (queued with an error) is not a failure", async () => {
    const w = world({ jobs: [{ status: "queued", error: "transcribe_unavailable" }, { status: "done", error: null }] });
    expect((await prepareDraft(ASSET, PARAMS, w.deps)).ok).toBe(true);
  });

  it("explains a refused start (no sound on the server's side, not ready) and a network failure", async () => {
    expect(await prepareDraft(ASSET, PARAMS, world({ startError: "no_audio" }).deps)).toEqual({ ok: false, text: "This clip has no sound to transcribe." });
    const bad = world();
    bad.deps.hasTranscript = async () => { throw new ApiError(0, "network"); };
    expect((await prepareDraft(ASSET, PARAMS, bad.deps)).ok).toBe(false);
  });

  it("refuses a clip with no sound before calling anything", async () => {
    const w = world();
    const r = await prepareDraft({ ...ASSET, hasAudio: false }, PARAMS, w.deps);
    expect(r).toEqual({ ok: false, text: DRAFT_TEXT.noSound });
    expect(w.calls).toMatchObject({ start: 0, hasTranscript: 0, faces: 0 });
  });

  it("gives up after 20 minutes of waiting, and keeps polling through blips before that", async () => {
    const w = world({ jobs: [{ status: "running", error: null }] });
    const r = await prepareDraft(ASSET, PARAMS, w.deps);
    expect(r).toEqual({ ok: false, text: DRAFT_TEXT.slow });
    expect(w.calls.polls).toBeGreaterThan(TRANSCRIBE_GIVE_UP_MS / DRAFT_POLL_MS - 2);
    const blip = world({ jobs: [{ status: "done", error: null }] });
    let n = 0;
    const real = blip.deps.transcriptJob;
    blip.deps.transcriptJob = async (id) => { if (n++ < 2) throw new Error("blip"); return real(id); };
    expect((await prepareDraft(ASSET, PARAMS, blip.deps)).ok).toBe(true);
  });

  it("says so when the job is done but the transcript is not there", async () => {
    const w = world({ jobs: [{ status: "done", error: null }] });
    w.deps.hasTranscript = async () => false;
    expect(await prepareDraft(ASSET, PARAMS, w.deps)).toEqual({ ok: false, text: DRAFT_TEXT.lost });
  });

  it("stops quietly when cancelled", async () => {
    const w = world({ jobs: [{ status: "running", error: null }] });
    const stop = { cancelled: false };
    const real = w.deps.sleep;
    w.deps.sleep = async (ms) => { await real(ms); stop.cancelled = true; };
    expect(await prepareDraft(ASSET, PARAMS, w.deps, stop)).toEqual({ ok: false, text: "" });
  });

  it("a video that is already tall skips the face job", async () => {
    const w = world({ transcribed: true });
    const stages: DraftStage[] = [];
    const r = await prepareDraft({ ...ASSET, width: 1080, height: 1920 }, PARAMS, w.deps, undefined, (s) => stages.push(s));
    expect(r).toEqual({ ok: true, faces: { kind: "tall" }, note: "" });
    expect(w.calls.faces).toBe(0);
    expect(stages).toEqual([]);
  });

  it("an unknown picture size still looks for faces", async () => {
    const w = world({ transcribed: true });
    expect(await prepareDraft({ ...ASSET, width: null, height: null }, PARAMS, w.deps)).toMatchObject({ ok: true, faces: { kind: "path" } });
  });

  it("a failed face job does not fail the draft: framing is skipped, with the reason", async () => {
    const w = world({ transcribed: true, track: null, faceJob: { status: "failed", error: "detector_failed" } });
    const r = await prepareDraft(ASSET, PARAMS, w.deps);
    expect(r).toMatchObject({ ok: true, faces: { kind: "unavailable" } });
    expect(r.ok && r.note).toContain(DRAFT_TEXT.facesFailed);
  });

  it("no face in the track means no framing, said plainly", async () => {
    const empty = { ...TRACK, frames: TRACK.frames.map((f) => ({ ...f, faces: [] })) };
    const w = world({ transcribed: true, track: empty });
    expect(await prepareDraft(ASSET, PARAMS, w.deps)).toEqual({ ok: true, faces: { kind: "no_face" }, note: "" });
  });
});

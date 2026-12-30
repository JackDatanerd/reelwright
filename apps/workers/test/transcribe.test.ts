import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TranscriberError, parseScribeResponse, type TranscriptResult } from "@reelwright/core";
import { LIMITS, assetPrefix, keys, type TranscribeParams } from "@reelwright/media";
import { handleJob } from "../src/consumer";
import { TRANSCRIBE_MAX_ATTEMPTS, classify } from "../src/transcribe";
import { P1, U1, makeWorld } from "./fakes";

const fixture = JSON.parse(readFileSync(new URL("../../../packages/core/fixtures/scribe-v3-invented.json", import.meta.url), "utf8"));
const good = (): TranscriptResult => parseScribeResponse(fixture, { mainLanguage: "en", secondaryLanguages: ["sw"] });
const AUDIO = new Uint8Array([9, 8, 7, 6]);

let w: ReturnType<typeof makeWorld>;
let assetId: string;
let prefix: string;
let jobId: string;

async function setup(opts: { status?: "ready" | "processing"; hasAudio?: boolean; audio?: boolean | number; params?: TranscribeParams } = {}) {
  w = makeWorld();
  const a = w.addAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" });
  await w.deps.db.updateAsset(a.id, { status: opts.status ?? "ready", has_audio: opts.hasAudio ?? true, duration_ms: 20_000 });
  assetId = a.id;
  prefix = assetPrefix(U1, P1, a.id);
  if (opts.audio !== false) {
    w.blobs.set(keys.audio(prefix), AUDIO);
    w.objects.set(keys.audio(prefix), typeof opts.audio === "number" ? opts.audio : AUDIO.byteLength);
  }
  jobId = (await w.deps.db.createJobIfNone(a.id, U1, "transcribe", opts.params ?? { mainLanguage: "en", secondaryLanguages: ["sw"] }))!.id;
}
const CHOICE = "en_sw";
const job = () => w.jobs.find((j) => j.id === jobId)!;

beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());

describe("transcription job: success", () => {
  beforeEach(async () => { await setup(); w.setTranscriber(async () => good()); });

  it("sends the processed audio and the chosen languages to the provider, and nothing else", async () => {
    expect(await handleJob({ jobId }, w.deps)).toBe("ack");
    expect(w.transcribeCalls).toHaveLength(1);
    expect(w.transcribeCalls[0]).toEqual({ audio: { data: AUDIO, filename: "audio.m4a", mimeType: "audio/mp4" }, mainLanguage: "en", secondaryLanguages: ["sw"] });
    expect(w.reads).toEqual([keys.transcriptResult(prefix, CHOICE), keys.transcriptResult(prefix), keys.audio(prefix)]); // only the audio derived from ids was read
  });
  it("omits the main language when the user chose auto-detect", async () => {
    await setup({ params: { mainLanguage: null, secondaryLanguages: [] } });
    w.setTranscriber(async () => good());
    await handleJob({ jobId }, w.deps);
    expect("mainLanguage" in w.transcribeCalls[0]!).toBe(false);
  });
  it("stores the raw provider answer under the asset prefix, with the same data", async () => {
    await handleJob({ jobId }, w.deps);
    expect(w.writes).toEqual([keys.transcriptRaw(prefix, CHOICE, jobId), keys.transcriptResult(prefix, CHOICE)]);
    expect(JSON.parse(new TextDecoder().decode(w.blobs.get(keys.transcriptRaw(prefix, CHOICE, jobId))!))).toEqual(fixture);
  });
  it("stores a transcript row with tokens, language, cost basis and warnings", async () => {
    await handleJob({ jobId }, w.deps);
    expect(w.transcripts).toHaveLength(1);
    const t = w.transcripts[0]!;
    expect(t).toMatchObject({ asset_id: assetId, project_id: P1, owner_id: U1, provider: "elevenlabs", model: "scribe_v3", main_language: "en", secondary_languages: ["sw"], audio_ms: 20_000, word_count: good().words.length });
    expect(t.tokens.every((k) => k.assetId === assetId && k.id.startsWith(`${assetId}-`))).toBe(true);
    expect(t.tokens.filter((k) => k.kind === "word").map((k) => k.text)).toEqual(good().words.map((x) => x.text.trim()));
    expect(t.warnings).toEqual(good().warnings);
  });
  it("marks the job done and leaves the asset alone", async () => {
    await handleJob({ jobId }, w.deps);
    expect(job()).toMatchObject({ status: "done", attempts: 1, error: null });
    expect(w.assets[0]).toMatchObject({ status: "ready", error: null });
    expect(w.runs).toHaveLength(0); // the media container is not involved
  });
  it("a duplicate delivery of a finished job does nothing, and costs nothing", async () => {
    await handleJob({ jobId }, w.deps);
    expect(await handleJob({ jobId }, w.deps)).toBe("ack");
    expect(w.transcribeCalls).toHaveLength(1);
    expect(w.transcripts).toHaveLength(1);
  });
  it("if the transcript is already stored (crash before the job was marked done) it finishes without calling the provider", async () => {
    await handleJob({ jobId }, w.deps);
    job().status = "queued"; // as if the update to 'done' was lost
    expect(await handleJob({ jobId }, w.deps)).toBe("ack");
    expect(w.transcribeCalls).toHaveLength(1);
    expect(job().status).toBe("done");
  });
  it("two workers racing: the second insert is ignored, the job still succeeds", async () => {
    const real = w.deps.db.createTranscript;
    w.deps.db.createTranscript = async (t) => { await real(t); return "exists"; };
    expect(await handleJob({ jobId }, w.deps)).toBe("ack");
    expect(job().status).toBe("done");
    expect(w.transcripts).toHaveLength(1);
  });
});

describe("transcription job: provider failures", () => {
  const http = (status: number) => new TranscriberError("http", `ElevenLabs returned ${status}: SECRET SPEECH`, status);
  beforeEach(async () => { await setup(); });

  it.each([[429], [500], [502], [503], [408]])("HTTP %i is retried, then fails with a generic code after the last attempt", async (status) => {
    w.setTranscriber(async () => { throw http(status); });
    for (let i = 1; i < TRANSCRIBE_MAX_ATTEMPTS; i++) {
      expect(await handleJob({ jobId }, w.deps)).toBe("retry");
      expect(job()).toMatchObject({ status: "queued", error: "transcribe_unavailable", attempts: i });
    }
    expect(await handleJob({ jobId }, w.deps)).toBe("ack");
    expect(job()).toMatchObject({ status: "failed", error: "transcribe_unavailable", attempts: TRANSCRIBE_MAX_ATTEMPTS });
    expect(w.transcripts).toHaveLength(0);
  });
  it("a network error or timeout is retried", async () => {
    w.setTranscriber(async () => { throw new TranscriberError("network", "timed out"); });
    expect(await handleJob({ jobId }, w.deps)).toBe("retry");
  });
  it("an unexpected exception is retried too, not left running", async () => {
    w.setTranscriber(async () => { throw new TypeError("boom"); });
    expect(await handleJob({ jobId }, w.deps)).toBe("retry");
    expect(job().status).toBe("queued");
  });
  it.each([[401, "transcribe_auth"], [403, "transcribe_auth"], [400, "transcribe_rejected"], [413, "transcribe_rejected"], [422, "transcribe_rejected"]])("HTTP %i fails at once as %s, without a retry", async (status, code) => {
    w.setTranscriber(async () => { throw http(status); });
    expect(await handleJob({ jobId }, w.deps)).toBe("ack");
    expect(job()).toMatchObject({ status: "failed", error: code, attempts: 1 });
    expect(w.transcribeCalls).toHaveLength(1);
  });
  it("an unreadable provider response fails at once", async () => {
    w.setTranscriber(async () => { throw new TranscriberError("bad_response", "Unexpected ElevenLabs response: missing words array"); });
    expect(await handleJob({ jobId }, w.deps)).toBe("ack");
    expect(job()).toMatchObject({ status: "failed", error: "transcribe_bad_response" });
  });
  it("never writes the provider's error body (it may hold the user's words) to the job row or the logs", async () => {
    w.setTranscriber(async () => { throw http(500); });
    await handleJob({ jobId }, w.deps);
    expect(JSON.stringify(job())).not.toContain("SECRET");
    expect(JSON.stringify((console.error as ReturnType<typeof vi.fn>).mock.calls)).not.toContain("SECRET");
  });
  it("classify: every provider error maps to exactly one outcome", () => {
    const kinds = (e: unknown) => classify(e).constructor.name + ":" + classify(e).code;
    expect(kinds(new TranscriberError("http", "x", 500))).toBe("Retryable:transcribe_unavailable");
    expect(kinds(new TranscriberError("http", "x", 401))).toBe("Permanent:transcribe_auth");
    expect(kinds(new TranscriberError("http", "x"))).toBe("Permanent:transcribe_rejected"); // no status: treat as a refusal, do not loop
    expect(kinds(new Error("x"))).toBe("Retryable:transcribe_unavailable");
  });
});

describe("transcription job: nothing to transcribe", () => {
  it("a clip with no speech: keeps the raw answer (it was paid for), stores no transcript, fails with no_speech", async () => {
    await setup();
    w.setTranscriber(async () => ({ ...good(), words: [], warnings: ["transcript contains no words"], raw: { words: [] } }));
    expect(await handleJob({ jobId }, w.deps)).toBe("ack");
    expect(job()).toMatchObject({ status: "failed", error: "no_speech" });
    expect(w.transcripts).toHaveLength(0);
    expect(w.writes).toEqual([keys.transcriptRaw(prefix, CHOICE, jobId), keys.transcriptResult(prefix, CHOICE)]);
    // Asking again really asks again: a stored empty answer would make "no speech" permanent.
    jobId = (await w.deps.db.createJobIfNone(assetId, U1, "transcribe", { mainLanguage: "en", secondaryLanguages: ["sw"] }))!.id;
    await handleJob({ jobId }, w.deps);
    expect(w.transcribeCalls).toHaveLength(2);
    expect(job()).toMatchObject({ status: "failed", error: "no_speech" });
  });
  it("an asset that is not ready fails at once without calling the provider", async () => {
    await setup({ status: "processing" });
    expect(await handleJob({ jobId }, w.deps)).toBe("ack");
    expect(job()).toMatchObject({ status: "failed", error: "not_ready" });
    expect(w.transcribeCalls).toHaveLength(0);
  });
  it("a clip with no audio track fails at once", async () => {
    await setup({ hasAudio: false });
    await handleJob({ jobId }, w.deps);
    expect(job()).toMatchObject({ status: "failed", error: "no_audio" });
    expect(w.transcribeCalls).toHaveLength(0);
  });
  it("a missing audio file fails at once", async () => {
    await setup({ audio: false });
    await handleJob({ jobId }, w.deps);
    expect(job()).toMatchObject({ status: "failed", error: "audio_missing" });
    expect(w.transcribeCalls).toHaveLength(0);
  });
  it("an audio file over the limit is not even read", async () => {
    await setup({ audio: LIMITS.maxTranscribeAudioBytes + 1 });
    await handleJob({ jobId }, w.deps);
    expect(job()).toMatchObject({ status: "failed", error: "audio_too_big" });
    expect(w.reads).toEqual([keys.transcriptResult(prefix, CHOICE), keys.transcriptResult(prefix)]); // the cache is looked at, the audio is not
    expect(w.transcribeCalls).toHaveLength(0);
  });
  it("a deleted asset acknowledges the message", async () => {
    await setup();
    w.assets.length = 0;
    expect(await handleJob({ jobId }, w.deps)).toBe("ack");
  });
});

describe("transcription job: storage trouble", () => {
  it("if keeping the raw answer fails, the transcript is saved anyway, without a second paid call", async () => {
    await setup();
    w.setTranscriber(async () => good());
    w.failStoragePuts(true);
    expect(await handleJob({ jobId }, w.deps)).toBe("ack");
    expect(job().status).toBe("done");
    expect(w.transcripts).toHaveLength(1);
    expect(w.transcribeCalls).toHaveLength(1);
  });
});

describe("transcription job: dispatch", () => {
  it("a media job still goes to the container, and a transcription job never does", async () => {
    await setup();
    w.setTranscriber(async () => good());
    const media = (await w.deps.db.createJobIfNone(assetId, U1))!; // different kind: allowed beside the transcribe job
    const clipRow = w.assets.find((a) => a.id === assetId)!;
    w.setRunner(async (r) => ({ ok: true, info: { durationMs: 1, width: 1, height: 1, fps: 30, hasAudio: true, rotation: 0, videoCodec: "h264", audioCodec: "aac" }, outputs: { proxyKey: keys.proxy(r.prefix), audioKey: keys.audio(r.prefix), waveformKey: keys.waveform(r.prefix) } }));
    await handleJob({ jobId }, w.deps);
    expect(w.runs).toHaveLength(0);
    clipRow.status = "uploaded"; // a clip waiting to be processed: a ready one is never processed again
    await handleJob({ jobId: media.id }, w.deps);
    expect(w.runs).toHaveLength(1);
  });
});

describe("transcription job: sounds that are not words", () => {
  it("holds a pause that contains a sound event, so clean-up will not shorten it", async () => {
    await setup();
    const word = (text: string, startMs: number, endMs: number) => ({ text, startMs, endMs });
    w.setTranscriber(async () => ({ ...good(), words: [word("one", 0, 300), word("two", 2000, 2300), word("three", 4000, 4300)], audioEvents: [{ text: "(laughs)", startMs: 600, endMs: 1500 }] }));
    await handleJob({ jobId }, w.deps);
    const gaps = w.transcripts[0]!.tokens.filter((t) => t.kind === "gap");
    expect(gaps.map((g) => g.hold === true)).toEqual([true, false, false]);
  });
});

describe("audit: a failure after the provider answered is not paid for twice", () => {
  it("reuses the saved answer on the retry", async () => {
    await setup();
    w.setTranscriber(async () => good());
    const create = w.deps.db.createTranscript;
    w.deps.db.createTranscript = async () => { throw new Error("db_500"); };
    expect(await handleJob({ jobId }, w.deps)).toBe("retry");
    w.deps.db.createTranscript = create;
    expect(await handleJob({ jobId }, w.deps)).toBe("ack");
    expect(w.transcribeCalls).toHaveLength(1);
    expect(w.transcripts).toHaveLength(1);
  });
});

describe("audit: a storage blip after the provider answered", () => {
  it("is tried again at once, without a second paid call", async () => {
    await setup();
    w.setTranscriber(async () => good());
    const put = w.deps.storage.putBytes;
    let fails = 2;
    w.deps.storage.putBytes = async (...a) => { if (fails-- > 0) throw new Error("r2 blip"); return put(...a); };
    expect(await handleJob({ jobId }, w.deps)).toBe("ack");
    expect(job().status).toBe("done");
    expect(w.transcribeCalls).toHaveLength(1);
  });
});

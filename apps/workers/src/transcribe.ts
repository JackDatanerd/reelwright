import { TranscriberError, holdSoundPauses, transcriptTokens, type TranscriptResult } from "@reelwright/core";
import { LIMITS, assetPrefix, keys, type TranscribeError, type TranscribeParams } from "@reelwright/media";
import { claimJob, firmly, releasing, settle, type Held } from "./dispatch";
import type { AssetRow, Deps, JobRow } from "./env";

export const TRANSCRIBE_MAX_ATTEMPTS = 3;
export type TranscribeOutcome = "ack" | "retry";

/** Failures where the person got nothing and it was not their recording: the minutes go back to their day. */
const REFUNDED = new Set<TranscribeError>(["transcribe_auth", "transcribe_unavailable", "transcribe_rejected", "transcribe_bad_response", "transcribe_timeout", "transcribe_quota", "transcribe_interrupted", "storage_failed", "audio_missing", "audio_too_big", "not_ready", "no_audio"]);

/** A failure the job may recover from by trying again. Everything else fails at once. */
class Retryable extends Error {
  constructor(readonly code: TranscribeError) { super(code); }
}
class Permanent extends Error {
  constructor(readonly code: TranscribeError) { super(code); }
}

/** Map a provider error to retry-or-fail. Only the status is ever logged: a body could hold user speech. */
export function classify(e: unknown): Retryable | Permanent {
  if (e instanceof Retryable || e instanceof Permanent) return e;
  if (e instanceof TranscriberError) {
    if (e.code === "network") return new Retryable("transcribe_unavailable");
    if (e.code === "bad_response") return new Permanent("transcribe_bad_response");
    // Sending it again by itself could be billed again, and again: the person decides.
    if (e.code === "timeout") return new Permanent("transcribe_timeout");
    if (e.reason === "quota") return new Permanent("transcribe_quota");
    const s = e.status ?? 0;
    if (s === 401 || s === 403) return new Permanent("transcribe_auth");
    if (s === 408 || s === 425 || s === 429 || s >= 500) return new Retryable("transcribe_unavailable");
    return new Permanent("transcribe_rejected");
  }
  return new Retryable("transcribe_unavailable"); // anything unexpected: try again, then give up with a generic code
}

function paramsOf(job: JobRow): TranscribeParams {
  const p = job.params as Partial<TranscribeParams>;
  return { mainLanguage: p.mainLanguage ?? null, secondaryLanguages: Array.isArray(p.secondaryLanguages) ? p.secondaryLanguages : [], ...(p.replace ? { replace: true } : {}), ...(typeof p.soundTrack === "number" ? { soundTrack: p.soundTrack } : {}) };
}

/** What was asked of the provider. `replace` says what to do with the answer, not what to ask. */
const askedFor = (p: TranscribeParams): string => JSON.stringify({ mainLanguage: p.mainLanguage, secondaryLanguages: p.secondaryLanguages, soundTrack: p.soundTrack });

/** Whether a transcribe job got its transcript in. When transcribing again, an OLD transcript being there says nothing. */
export async function transcribed(job: JobRow, d: Deps): Promise<boolean> {
  const params = paramsOf(job);
  if (!params.replace) return d.db.hasTranscript(job.asset_id);
  // A replacement is only accepted with other languages, so these being stored means the new one was saved.
  const has = await d.db.transcriptLanguages({ assetId: job.asset_id });
  return has !== null && (has.sound_track ?? null) === (params.soundTrack ?? null) && has.main_language === params.mainLanguage && [...has.secondary_languages].sort().join() === [...params.secondaryLanguages].sort().join();
}

/** The same, as part of a storage key. Language codes come from a fixed list. */
export const choiceOf = (p: TranscribeParams): string => [p.mainLanguage ?? "auto", ...p.secondaryLanguages, ...(p.soundTrack === undefined ? [] : [`track${p.soundTrack}`])].join("_");

/** The paid answer already in storage for this file and these languages, or null. */
export async function storedAnswer(d: Deps, prefix: string, params: TranscribeParams): Promise<TranscriptResult | null> {
  const asked = askedFor(params);
  // The second name is where answers were kept before each language choice had its own.
  for (const key of [keys.transcriptResult(prefix, choiceOf(params)), keys.transcriptResult(prefix)]) {
    const bytes = await d.storage.getBytes(key).catch(() => { throw new Retryable("storage_failed"); });
    if (!bytes) continue;
    try {
      const saved = JSON.parse(new TextDecoder().decode(bytes)) as { asked?: string; result?: TranscriptResult };
      // An answer with no words is not used again: asking once more is the only way to a better one.
      if (saved.asked === asked && Array.isArray(saved.result?.words) && saved.result.words.length > 0) return saved.result;
    } catch { /* unreadable: as if it were not there */ }
  }
  return null;
}

/** Stores part of a paid answer, riding out a short storage blip. False when it could not be stored. */
async function keep(d: Deps, key: string, body: string): Promise<boolean> {
  for (let i = 1; ; i++) {
    try { await d.storage.putBytes(key, body, "application/json"); return true; }
    catch (e) {
      if (i >= 3) { console.error("answer not stored", e instanceof Error ? e.message : "unknown"); return false; }
      await new Promise((done) => setTimeout(done, 250 * i));
    }
  }
}

/**
 * Set on the job just before the provider is called, and cleared when the job is put back after an answer of any kind.
 * Finding it with no stored answer means the worker stopped during the call.
 */
const wasSending = (job: JobRow): boolean => job.params.sending === true;

/** The paid call, for the cost records. A record that cannot be written must not lose the answer that was paid for. */
async function recordCost(d: Deps, asset: AssetRow): Promise<void> {
  try { await d.db.logTranscribeCost({ owner_id: asset.owner_id, project_id: asset.project_id, duration_ms: asset.duration_ms ?? 0 }); }
  catch (e) { console.error("cost record", asset.id, e instanceof Error ? e.message : "unknown"); }
}

/** A paid (or possibly paid) call that gave the person nothing: counted against its own daily limit. */
async function recordLost(d: Deps, asset: AssetRow): Promise<void> {
  try { await d.db.spend(asset.owner_id, "transcribe_lost_ms", asset.duration_ms ?? 0, Number.MAX_SAFE_INTEGER); }
  catch (e) { console.error("lost record", asset.id, e instanceof Error ? e.message : "unknown"); }
}

/** Whether another paid call may be made, given what has been lost today. Asks for nothing, and keeps nothing. */
export async function mayLoseMore(ownerId: string, d: Deps): Promise<boolean> {
  const probe = await d.db.spend(ownerId, "transcribe_lost_ms", 0, LIMITS.maxLostTranscribeMsPerDay - 1);
  if (probe) await d.db.unspend(probe).catch(() => { /* a row worth nothing */ });
  return probe !== null;
}

/**
 * For the sweeper, closing a job whose last run died: true when it died during the paid call, with nothing kept from it.
 * The call is then recorded here, as no later run will do it.
 */
export async function lostMidCall(job: JobRow, d: Deps): Promise<boolean> {
  if (!wasSending(job)) return false;
  const asset = await d.db.getAsset(job.asset_id);
  if (!asset) return false;
  const kept = await storedAnswer(d, assetPrefix(asset.owner_id, asset.project_id, asset.id), paramsOf(job)).catch(() => null);
  if (kept) return false; // recorded by the run that stored it
  await recordCost(d, asset);
  await recordLost(d, asset);
  return true;
}

/** Does the real work. Throws Retryable / Permanent; returns when the transcript is stored. */
async function run(job: JobRow, asset: AssetRow, attempt: number, d: Deps): Promise<void> {
  if (asset.status !== "ready") throw new Permanent("not_ready");
  if (!asset.has_audio) throw new Permanent("no_audio");
  const params = paramsOf(job);
  // Duplicate delivery after a crash: nothing left to do. (A repeated replacement reads the stored answer: not paid twice.)
  if (!params.replace && (await d.db.hasTranscript(asset.id))) return;

  const prefix = assetPrefix(asset.owner_id, asset.project_id, asset.id);
  // A paid answer for the same file and languages is used again, so a failure after it is never paid for twice.
  let result = await storedAnswer(d, prefix, params);
  let answerStored = result !== null;

  if (!result) {
    if (wasSending(job)) {
      // Transcribing again: the new transcript may be in, with only the closing of the job lost.
      if (await transcribed(job, d)) return;
      // That call may be billed, so it is recorded, and sending again is the person's choice.
      await recordCost(d, asset);
      await recordLost(d, asset);
      throw new Permanent("transcribe_interrupted");
    }
    const audioKey = keys.audio(prefix);
    const head = await d.storage.head(audioKey).catch(() => { throw new Retryable("storage_failed"); });
    if (!head) throw new Permanent("audio_missing");
    if (head.size > LIMITS.maxTranscribeAudioBytes) throw new Permanent("audio_too_big");
    const data = await d.storage.getBytes(audioKey).catch(() => { throw new Retryable("storage_failed"); });
    if (!data) throw new Permanent("audio_missing");

    // False: this attempt no longer owns the job, so it must not spend anything.
    if (!(await settle("jobs", job.id, attempt, { params: { ...params, sending: true } }, d))) return;

    try {
      result = await d.transcriber.transcribe({
        audio: { data, filename: "audio.m4a", mimeType: "audio/mp4" },
        ...(params.mainLanguage ? { mainLanguage: params.mainLanguage } : {}),
        secondaryLanguages: params.secondaryLanguages,
      });
    } catch (e) {
      // An answer that cannot be read was still an answer, and one that came too late may be billed too.
      if (e instanceof TranscriberError && (e.code === "bad_response" || e.code === "timeout")) {
        await recordCost(d, asset);
        await recordLost(d, asset);
        if (e.body) await keep(d, keys.transcriptRejected(prefix, choiceOf(params), job.id), e.body.slice(0, 2_000_000));
      } else if (e instanceof TranscriberError) {
        // The call returned, and nothing was billed. Unmarked now: if putting the job back fails, the next run must
        // not take this for a call that was lost half way.
        await settle("jobs", job.id, attempt, { params: { ...params } }, d).catch(() => false);
      }
      throw e;
    }
    await recordCost(d, asset);

    // Keep the provider's answer before anything else can fail: it cost money, and SPEC 9 wants it kept as received.
    // Storage that will not take it is no reason to pay again: the transcript is still saved from the answer in hand.
    await keep(d, keys.transcriptRaw(prefix, choiceOf(params), job.id), result.rawText ?? JSON.stringify(result.raw));
    answerStored = await keep(d, keys.transcriptResult(prefix, choiceOf(params)), JSON.stringify({ asked: askedFor(params), result: { ...result, raw: null, rawText: undefined } }));
  }

  const words = result.words.map((w) => ({ ...w, text: w.text.replace(/\u0000|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "") }));
  const tokens = holdSoundPauses(transcriptTokens({ assetId: asset.id, words, ...(asset.duration_ms !== null ? { durationMs: asset.duration_ms } : {}) }), result.audioEvents);
  if (result.words.length === 0 || tokens.length === 0) throw new Permanent("no_speech");

  try {
    await d.db.createTranscript({
    asset_id: asset.id, project_id: asset.project_id, owner_id: asset.owner_id,
    provider: result.provider, model: result.model, language: result.language,
    main_language: params.mainLanguage, secondary_languages: params.secondaryLanguages, sound_track: params.soundTrack ?? null,
      audio_ms: asset.duration_ms ?? 0, word_count: result.words.length, warnings: result.warnings, tokens,
    }, params.replace === true);
  } catch (e) {
    // With the answer stored, another try costs nothing. Without it, another try is another paid call.
    if (answerStored) throw e;
    if (await transcribed(job, d).catch(() => false)) return; // it was saved, and only the reply was lost
    await recordLost(d, asset); // paid for, and neither stored nor saved
    throw new Permanent("storage_failed");
  }
}

/** Queue handler for kind = "transcribe". Same retry rules as the media job: 3 attempts, permanent errors fail at once. */
export async function handleTranscribe(job: JobRow, d: Deps): Promise<TranscribeOutcome> {
  const asset = await d.db.getAsset(job.asset_id);
  if (!asset) return "ack";
  const attempt = job.attempts + 1;
  if (!(await claimJob(job, d))) return "ack"; // another delivery has it; the sweeper picks up a dead one
  const held = { attempt, startedMs: d.now(), claimed: true, hop: job.hop ?? 0 };
  return releasing("jobs", job.id, held, attempt < TRANSCRIBE_MAX_ATTEMPTS, d, () => finish(job, asset, held, d));
}

async function finish(job: JobRow, asset: AssetRow, held: Held, d: Deps): Promise<TranscribeOutcome> {
  const { attempt } = held;
  // The write that closes the job: on the last attempt nothing else will make it.
  const close = (patch: Parameters<typeof settle>[3]) => firmly(held, TRANSCRIBE_MAX_ATTEMPTS, attempt, () => settle("jobs", job.id, attempt, patch, d));
  let failure: Retryable | Permanent | null = null;
  const interrupted = wasSending(job); // read before the run, which marks the row itself
  try {
    await run(job, asset, attempt, d);
  } catch (e) {
    failure = classify(e);
    const status = e instanceof TranscriberError ? e.status : undefined;
    console.error("transcribe failed", job.id, failure.code, status ?? "");
  }

  const finished = new Date(d.now()).toISOString();
  if (failure === null) {
    await close({ status: "done", error: null, finished_at: finished });
    return "ack";
  }
  if (failure instanceof Retryable && attempt < TRANSCRIBE_MAX_ATTEMPTS) {
    // The process lived to see this failure, so the mark of a call under way is taken off. A job that was already
    // marked keeps it: the failure was on the way to looking for its answer.
    const clear = interrupted ? {} : { params: paramsOf(job) };
    return (await settle("jobs", job.id, attempt, { status: "queued", error: failure.code, ...clear }, d)) ? "retry" : "ack";
  }
  // Only the attempt that closes the job gives anything back, and a delete cannot happen twice.
  if ((await close({ status: "failed", error: failure.code, finished_at: finished })) && job.spend_id && REFUNDED.has(failure.code)) {
    await d.db.unspend(job.spend_id).catch((e) => console.error("refund", job.id, e instanceof Error ? e.message : "unknown"));
  }
  return "ack";
}

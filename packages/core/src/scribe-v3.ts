import {
  LATE_FAILURE_MS, TranscriberError,
  type AudioEvent,
  type Transcriber,
  type TranscribeRequest,
  type TranscriptResult,
} from "./transcriber";
import { MAX_SPEAKER_CHARS, type InputWord } from "./tokens";

// ElevenLabs Speech to Text adapter (SPEC 9).
// Based on the public docs: POST /v1/speech-to-text (multipart), header xi-api-key,
// response { language_code, language_probability, text, words: [{ text, start, end,
// type: "word" | "spacing" | "audio_event", logprob?, speaker_id? }] } with times in
// seconds. NOT yet checked against the live scribe_v3 endpoint; the script in
// scripts/transcribe.ts is how the owner checks that.

export const SCRIBE_PROVIDER = "elevenlabs";
export const SCRIBE_MODEL_ID = "scribe_v3";
export const DEFAULT_BASE_URL = "https://api.elevenlabs.io";

export interface ScribeV3Options {
  apiKey: string;
  baseUrl?: string;
  modelId?: string;
  /** Tag laughter etc. as audio events instead of forcing them into words. Default true. */
  tagAudioEvents?: boolean;
  /** Give up on the request after this long (a "timeout" error: the provider may still bill it). Default 8 minutes. */
  timeoutMs?: number;
  /** Injected for tests and mocks. Defaults to global fetch. */
  fetch?: typeof fetch;
  /** The clock, for tests. */
  now?: () => number;
}

// Provider may report ISO 639-3 ("eng") or 639-1 ("en"). Compare on 639-1 where we know both.
const ISO3_TO_ISO1: Record<string, string> = { eng: "en", swa: "sw" };
function normLang(code: string): string {
  const c = code.toLowerCase().split(/[-_]/)[0]!;
  return ISO3_TO_ISO1[c] ?? c;
}

const round = (seconds: number) => Math.round(seconds * 1000);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Pure parser, exported so stored raw responses can be re-parsed. Does not mutate `raw`. */
export function parseScribeResponse(
  raw: unknown,
  req: Pick<TranscribeRequest, "mainLanguage" | "secondaryLanguages"> = {},
  modelId: string = SCRIBE_MODEL_ID,
): TranscriptResult {
  const bad = (msg: string) => new TranscriberError("bad_response", `Unexpected ElevenLabs response: ${msg}`);
  if (!isRecord(raw)) throw bad("not an object");
  if (!Array.isArray(raw.words)) throw bad("missing words array");

  const words: InputWord[] = [];
  const audioEvents: AudioEvent[] = [];

  // The provider may leave a word's times empty. The answer is paid for, so the word is kept and put beside its neighbour.
  const time = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
  let lastEnd = 0;
  let untimed = 0;
  /** Words at the front with no time at all: they are put where the first timed word starts. */
  let leading = 0;
  let timed = false;

  raw.words.forEach((w: unknown, i: number) => {
    if (!isRecord(w)) throw bad(`words[${i}] is not an object`);
    const type = w.type ?? "word";
    if (type === "spacing") return; // gaps are derived from word times, not from spacing tokens
    if (type !== "word" && type !== "audio_event") return; // unknown future types are ignored, kept in raw
    if (typeof w.text !== "string") throw bad(`words[${i}].text is not a string`);
    const start = time(w.start);
    const end = time(w.end);
    if (type === "audio_event") {
      if (start !== null && end !== null) audioEvents.push({ text: w.text, startMs: round(start), endMs: round(end) });
      return;
    }
    if (start === null || end === null) untimed++;
    if (start !== null || end !== null) timed = true;
    else if (!timed) leading++;
    const startMs = round(start ?? end ?? lastEnd);
    const endMs = round(end ?? start ?? lastEnd);
    lastEnd = endMs / 1000;
    const word: InputWord = { text: w.text, startMs, endMs };
    if (typeof w.logprob === "number") word.conf = Math.round(Math.min(1, Math.max(0, Math.exp(w.logprob))) * 1000) / 1000;
    if (typeof w.speaker_id === "string" && w.speaker_id !== "") word.speaker = w.speaker_id.slice(0, MAX_SPEAKER_CHARS);
    words.push(word);
  });

  // Nothing to place them by: that is not an answer we can use.
  if (words.length > 0 && !timed) throw bad("no word has a start or end time");
  for (let i = 0; i < leading; i++) words[i] = { ...words[i]!, startMs: words[leading]!.startMs, endMs: words[leading]!.startMs };

  const language = typeof raw.language_code === "string" ? raw.language_code : null;
  const warnings: string[] = [];
  // With the main language left to detection, any language may be the main one, so nothing is unexpected.
  const expected = req.mainLanguage ? [req.mainLanguage, ...(req.secondaryLanguages ?? [])].map(normLang) : [];
  if (language !== null && expected.length > 0 && !expected.includes(normLang(language))) {
    warnings.push(`detected language "${language}" is not one of the expected languages (${expected.join(", ")})`);
  }
  if (untimed > 0) warnings.push(`${untimed} word${untimed === 1 ? "" : "s"} came without timing, so check where the captions fall`);
  if (words.length === 0) warnings.push("transcript contains no words");

  return { provider: SCRIBE_PROVIDER, model: modelId, language, words, audioEvents, warnings, raw };
}

/** ElevenLabs says "out of credit" with 402, or with 401 or 400 and a code in the body. */
function outOfCredit(status: number, body: string): boolean {
  if (status === 402) return true;
  let detail: unknown;
  try { detail = (JSON.parse(body) as { detail?: unknown }).detail; } catch { return false; }
  const d = isRecord(detail) ? detail : {};
  return [d.status, d.code].some((v) => v === "quota_exceeded" || v === "insufficient_credits");
}

export class ScribeV3Transcriber implements Transcriber {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly modelId: string;
  private readonly tagAudioEvents: boolean;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly now: () => number;

  constructor(opts: ScribeV3Options) {
    this.apiKey = opts.apiKey;
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.modelId = opts.modelId ?? SCRIBE_MODEL_ID;
    this.tagAudioEvents = opts.tagAudioEvents ?? true;
    // Wrapped, not stored: calling the global fetch as a method of this object throws "Illegal invocation" in Cloudflare Workers.
    this.fetchImpl = opts.fetch ?? ((input, init) => fetch(input, init));
    this.timeoutMs = opts.timeoutMs ?? 8 * 60 * 1000;
    this.now = opts.now ?? Date.now;
  }

  async transcribe(req: TranscribeRequest): Promise<TranscriptResult> {
    const secondary = (req.secondaryLanguages ?? []).filter((l) => l !== req.mainLanguage);
    try {
      return await this.send(req, secondary);
    } catch (e) {
      // The second-language field has not been tried against the live service. If it is what gets refused, the clip is
      // still transcribed without it. A refused request is not billed.
      if (secondary.length && e instanceof TranscriberError && (e.status === 400 || e.status === 422) && e.reason === undefined) {
        const result = await this.send(req, []);
        return { ...result, warnings: [...result.warnings, `the second language (${secondary.join(", ")}) was refused, so the clip was transcribed without it`] };
      }
      throw e;
    }
  }

  private async send(req: TranscribeRequest, secondary: readonly string[]): Promise<TranscriptResult> {
    const form = new FormData();
    form.set("model_id", this.modelId);
    form.set("file", new Blob([req.audio.data as Uint8Array<ArrayBuffer>], { type: req.audio.mimeType }), req.audio.filename);
    form.set("timestamps_granularity", "word");
    form.set("tag_audio_events", String(this.tagAudioEvents));
    form.set("diarize", "true");
    // Fillers are kept: we do not send no_verbatim (SPEC 9: no-verbatim OFF).
    if (req.mainLanguage) form.set("language_code", req.mainLanguage);
    for (const code of secondary) form.append("secondary_language_codes", code);

    let res: Response;
    let body = "";
    const sentAt = this.now();
    const failed = (e: unknown, code: "network" | "bad_response", what: string) => {
      const late = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      return new TranscriberError(late ? "timeout" : code, `${what}: ${e instanceof Error ? e.message : String(e)}`);
    };
    try {
      res = await this.fetchImpl(`${this.baseUrl}/v1/speech-to-text`, {
        method: "POST",
        headers: { "xi-api-key": this.apiKey },
        body: form,
        signal: AbortSignal.timeout(req.timeoutMs ?? this.timeoutMs),
      });
    } catch (e) {
      if (this.now() - sentAt >= LATE_FAILURE_MS) throw new TranscriberError("timeout", `The connection to ElevenLabs broke while waiting: ${e instanceof Error ? e.message : String(e)}`);
      throw failed(e, "network", "Could not reach ElevenLabs");
    }
    try {
      body = await res.text();
    } catch (e) {
      // A good status means the work was done, and billed: this is an answer that could not be read, never a
      // network error that would send the audio (and pay) again. An error status still says what it says.
      if (res.ok) throw failed(e, "bad_response", "ElevenLabs reply was cut off");
    }

    if (!res.ok) {
      throw new TranscriberError("http", `ElevenLabs returned ${res.status}: ${body.slice(0, 300)}`, res.status, outOfCredit(res.status, body) ? "quota" : undefined);
    }
    try {
      let raw: unknown;
      try { raw = JSON.parse(body); } catch { throw new TranscriberError("bad_response", "ElevenLabs response was not JSON"); }
      return { ...parseScribeResponse(raw, req, this.modelId), rawText: body };
    } catch (e) {
      if (e instanceof TranscriberError && e.code === "bad_response") e.body = body;
      throw e;
    }
  }
}

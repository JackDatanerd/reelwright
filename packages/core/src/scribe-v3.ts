import {
  TranscriberError,
  type AudioEvent,
  type Transcriber,
  type TranscribeRequest,
  type TranscriptResult,
} from "./transcriber";
import type { InputWord } from "./tokens";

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
  /** Give up on the request after this long (counts as a network error, so callers may retry). Default 8 minutes. */
  timeoutMs?: number;
  /** Injected for tests and mocks. Defaults to global fetch. */
  fetch?: typeof fetch;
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

  raw.words.forEach((w: unknown, i: number) => {
    if (!isRecord(w)) throw bad(`words[${i}] is not an object`);
    const type = w.type ?? "word";
    if (type === "spacing") return; // gaps are derived from word times, not from spacing tokens
    if (type !== "word" && type !== "audio_event") return; // unknown future types are ignored, kept in raw
    if (typeof w.text !== "string") throw bad(`words[${i}].text is not a string`);
    if (typeof w.start !== "number" || typeof w.end !== "number") throw bad(`words[${i}] has no numeric start/end`);
    const startMs = round(w.start);
    const endMs = round(w.end);
    if (type === "audio_event") {
      audioEvents.push({ text: w.text, startMs, endMs });
      return;
    }
    const word: InputWord = { text: w.text, startMs, endMs };
    if (typeof w.logprob === "number") word.conf = Math.round(Math.min(1, Math.max(0, Math.exp(w.logprob))) * 1000) / 1000;
    words.push(word);
  });

  const language = typeof raw.language_code === "string" ? raw.language_code : null;
  const warnings: string[] = [];
  const expected = [req.mainLanguage, ...(req.secondaryLanguages ?? [])].filter((x): x is string => !!x).map(normLang);
  if (language !== null && expected.length > 0 && !expected.includes(normLang(language))) {
    warnings.push(`detected language "${language}" is not one of the expected languages (${expected.join(", ")})`);
  }
  if (words.length === 0) warnings.push("transcript contains no words");

  return { provider: SCRIBE_PROVIDER, model: modelId, language, words, audioEvents, warnings, raw };
}

export class ScribeV3Transcriber implements Transcriber {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly modelId: string;
  private readonly tagAudioEvents: boolean;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(opts: ScribeV3Options) {
    this.apiKey = opts.apiKey;
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.modelId = opts.modelId ?? SCRIBE_MODEL_ID;
    this.tagAudioEvents = opts.tagAudioEvents ?? true;
    // Wrapped, not stored: calling the global fetch as a method of this object throws "Illegal invocation" in Cloudflare Workers.
    this.fetchImpl = opts.fetch ?? ((input, init) => fetch(input, init));
    this.timeoutMs = opts.timeoutMs ?? 8 * 60 * 1000;
  }

  async transcribe(req: TranscribeRequest): Promise<TranscriptResult> {
    const form = new FormData();
    form.set("model_id", this.modelId);
    form.set("file", new Blob([req.audio.data as Uint8Array<ArrayBuffer>], { type: req.audio.mimeType }), req.audio.filename);
    form.set("timestamps_granularity", "word");
    form.set("tag_audio_events", String(this.tagAudioEvents));
    form.set("diarize", "false");
    // Fillers are kept: we do not send no_verbatim (SPEC 9: no-verbatim OFF).
    if (req.mainLanguage) form.set("language_code", req.mainLanguage);

    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/v1/speech-to-text`, {
        method: "POST",
        headers: { "xi-api-key": this.apiKey },
        body: form,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new TranscriberError("network", `Could not reach ElevenLabs: ${e instanceof Error ? e.message : String(e)}`);
    }

    const body = await res.text();
    if (!res.ok) {
      throw new TranscriberError("http", `ElevenLabs returned ${res.status}: ${body.slice(0, 300)}`, res.status);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(body);
    } catch {
      throw new TranscriberError("bad_response", "ElevenLabs response was not JSON");
    }
    return parseScribeResponse(raw, req, this.modelId);
  }
}

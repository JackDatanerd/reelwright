// The services the timing test compares. Only scribe_v3 is used by the product; the others are here to be measured
// against it. Each returns its reply unchanged, so a saved reply can be scored again without paying twice.

import { parseScribeResponse, SCRIBE_MODEL_ID, ScribeV3Transcriber } from "../../src";
import type { TimedWord } from "./score";

export interface Clip { data: Uint8Array; filename: string; mimeType: string }
/** main absent: let the service detect it. */
export interface Languages { main?: string; others: string[] }

export interface Provider {
  id: string;
  model: string;
  keyName: string;
  /** List price per hour of audio, as reported on the date in PRICES_AS_OF. Check your own plan. */
  usdPerHour: number;
  transcribe(clip: Clip, languages: Languages, key: string, fetchImpl: typeof fetch): Promise<unknown>;
  words(raw: unknown): TimedWord[];
}

export const PRICES_AS_OF = "2026-12-30";
const REQUEST_MS = 5 * 60 * 1000;

async function json(fetchImpl: typeof fetch, url: string, init: RequestInit, who: string): Promise<unknown> {
  const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(REQUEST_MS) });
  const body = await res.text();
  if (!res.ok) throw new Error(`${who} returned ${res.status}: ${body.slice(0, 300)}`);
  try { return JSON.parse(body) as unknown; } catch { throw new Error(`${who} did not answer with JSON`); }
}

function timed(list: unknown, who: string, textKeys: readonly string[], toMs: number): TimedWord[] {
  if (!Array.isArray(list)) throw new Error(`${who}: no word list in the reply`);
  return list.flatMap((w: Record<string, unknown>) => {
    const text = textKeys.map((k) => w?.[k]).find((v) => typeof v === "string") as string | undefined;
    return text !== undefined && typeof w.start === "number" ? [{ text, startMs: Math.round(w.start * toMs) }] : [];
  });
}

const bytes = (clip: Clip) => clip.data as Uint8Array<ArrayBuffer>;

const scribe: Provider = {
  id: "scribe", model: SCRIBE_MODEL_ID, keyName: "ELEVENLABS_API_KEY", usdPerHour: 0.2,
  async transcribe(clip, { main, others }, apiKey, fetchImpl) {
    const t = new ScribeV3Transcriber({ apiKey, fetch: fetchImpl });
    return (await t.transcribe({ audio: clip, ...(main ? { mainLanguage: main } : {}), secondaryLanguages: others })).raw;
  },
  words: (raw) => parseScribeResponse(raw).words.map((w) => ({ text: w.text, startMs: w.startMs })),
};

const deepgram: Provider = {
  id: "deepgram", model: "nova-3", keyName: "DEEPGRAM_API_KEY", usdPerHour: 0.258,
  transcribe(clip, { main, others }, key, fetchImpl) {
    const query = new URLSearchParams({ model: this.model, punctuate: "true", filler_words: "true" });
    // nova-3 lists Swahili on its own but not in its code-switching set ("multi").
    if (!main) query.set("detect_language", "true");
    else query.set("language", others.length && ![main, ...others].includes("sw") ? "multi" : main);
    return json(fetchImpl, `https://api.deepgram.com/v1/listen?${query.toString()}`, {
      method: "POST", headers: { authorization: `Token ${key}`, "content-type": clip.mimeType }, body: bytes(clip),
    }, "Deepgram");
  },
  words(raw) {
    const r = raw as { results?: { channels?: Array<{ alternatives?: Array<{ words?: unknown }> }> } };
    return timed(r.results?.channels?.[0]?.alternatives?.[0]?.words, "Deepgram", ["punctuated_word", "word"], 1000);
  },
};

const assemblyai: Provider = {
  id: "assemblyai", model: "universal-2", keyName: "ASSEMBLYAI_API_KEY", usdPerHour: 0.15,
  async transcribe(clip, { main }, key, fetchImpl) {
    const base = "https://api.assemblyai.com/v2";
    const headers = { authorization: key };
    const upload = (await json(fetchImpl, `${base}/upload`, { method: "POST", headers: { ...headers, "content-type": "application/octet-stream" }, body: bytes(clip) }, "AssemblyAI")) as { upload_url?: string };
    if (!upload.upload_url) throw new Error("AssemblyAI gave no upload address");
    const job = (await json(fetchImpl, `${base}/transcript`, {
      method: "POST", headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ audio_url: upload.upload_url, speech_models: [this.model], disfluencies: true, ...(main ? { language_code: main } : { language_detection: true }) }),
    }, "AssemblyAI")) as { id?: string };
    if (!job.id) throw new Error("AssemblyAI gave no transcript id");
    for (let tries = 0; tries < 200; tries++) {
      const t = (await json(fetchImpl, `${base}/transcript/${job.id}`, { headers }, "AssemblyAI")) as { status?: string; error?: string };
      if (t.status === "completed") return t;
      if (t.status === "error") throw new Error(`AssemblyAI could not transcribe it: ${t.error ?? "no reason given"}`);
      await new Promise((done) => setTimeout(done, 3000));
    }
    throw new Error(`AssemblyAI had not finished after 10 minutes (transcript ${job.id})`);
  },
  words: (raw) => timed((raw as { words?: unknown }).words, "AssemblyAI", ["text"], 1),
};

/** whisper-1 shuts down on 2027-02-26, so it is a yardstick here and not somewhere to move to. */
const openai: Provider = {
  id: "openai", model: "whisper-1", keyName: "OPENAI_API_KEY", usdPerHour: 0.36,
  transcribe(clip, { main }, key, fetchImpl) {
    if (clip.data.length > 25_000_000) return Promise.reject(new Error("OpenAI takes files up to 25 MB: export this clip's audio as mp3 or m4a"));
    const form = new FormData();
    form.set("model", this.model);
    form.set("file", new Blob([bytes(clip)], { type: clip.mimeType }), clip.filename);
    form.set("response_format", "verbose_json");
    form.append("timestamp_granularities[]", "word");
    if (main) form.set("language", main);
    return json(fetchImpl, "https://api.openai.com/v1/audio/transcriptions", { method: "POST", headers: { authorization: `Bearer ${key}` }, body: form }, "OpenAI");
  },
  words: (raw) => timed((raw as { words?: unknown }).words, "OpenAI", ["word"], 1000),
};

export const PROVIDERS: readonly Provider[] = [scribe, deepgram, assemblyai, openai];

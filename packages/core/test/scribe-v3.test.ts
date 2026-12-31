import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { buildTokens, parseScribeResponse, ScribeV3Transcriber, TranscriberError } from "../src";

const fixture = JSON.parse(readFileSync(new URL("../fixtures/scribe-v3-invented.json", import.meta.url), "utf8"));

const audio = { data: new Uint8Array([1, 2, 3]), filename: "clip.wav", mimeType: "audio/wav" };

function fakeFetch(status: number, body: unknown) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  }) as typeof fetch;
  return { f, calls };
}

describe("parseScribeResponse", () => {
  const r = parseScribeResponse(fixture, { mainLanguage: "en", secondaryLanguages: ["sw"] });

  it("converts seconds to integer ms and drops spacing tokens", () => {
    expect(r.words.slice(0, 3)).toEqual([
      { text: "Um,", startMs: 120, endMs: 380, conf: 0.951, speaker: "speaker_0" },
      { text: "so", startMs: 420, endMs: 610, conf: 0.98, speaker: "speaker_0" },
      { text: "today", startMs: 630, endMs: 1000, conf: 0.99, speaker: "speaker_0" },
    ]);
    expect(r.words.every((w) => Number.isInteger(w.startMs) && Number.isInteger(w.endMs))).toBe(true);
    expect(r.words.some((w) => w.text.trim() === "")).toBe(false);
  });

  it("keeps fillers as ordinary words", () => {
    expect(r.words.map((w) => w.text)).toContain("Um,");
    expect(r.words.map((w) => w.text)).toContain("uh,");
  });

  it("keeps audio events out of the word list", () => {
    expect(r.audioEvents).toEqual([{ text: "(laughs)", startMs: 3800, endMs: 4300 }]);
    expect(r.words.map((w) => w.text)).not.toContain("(laughs)");
  });

  it("returns the raw response unchanged", () => {
    expect(r.raw).toBe(fixture);
    expect(r.raw).toEqual(JSON.parse(readFileSync(new URL("../fixtures/scribe-v3-invented.json", import.meta.url), "utf8")));
    expect(r.language).toBe("en");
    expect(r.provider).toBe("elevenlabs");
    expect(r.model).toBe("scribe_v3");
  });

  it("feeds buildTokens: a 520 ms pause becomes a gap token, short ones do not", () => {
    const tokens = buildTokens({ assetId: "a1", words: r.words });
    const gaps = tokens.filter((t) => t.kind === "gap").map((t) => [t.start, t.end]);
    // 0-120 and the 40 ms pauses are under 200 ms: no gap. The 520 ms pause and the
    // 1100 ms stretch holding the (laughs) event are gaps.
    expect(gaps).toEqual([
      [2100, 2620],
      [3420, 4520],
    ]);
  });

  it("warns on an unexpected language and on an empty transcript", () => {
    expect(r.warnings).toEqual([]);
    expect(parseScribeResponse({ ...fixture, language_code: "fra" }, { mainLanguage: "en" }).warnings[0]).toMatch(/fra/);
    expect(parseScribeResponse({ words: [] }).warnings).toContain("transcript contains no words");
  });

  it("accepts ISO 639-3 codes for expected languages", () => {
    expect(parseScribeResponse({ ...fixture, language_code: "eng" }, { mainLanguage: "en" }).warnings).toEqual([]);
    expect(parseScribeResponse({ ...fixture, language_code: "swa" }, { mainLanguage: "en", secondaryLanguages: ["sw"] }).warnings).toEqual([]);
  });

  it("rejects malformed responses", () => {
    expect(() => parseScribeResponse(null)).toThrow(TranscriberError);
    expect(() => parseScribeResponse({})).toThrow(TranscriberError);
    expect(() => parseScribeResponse({ words: [{ text: "a", type: "word" }] })).toThrow(TranscriberError);
  });
});

describe("ScribeV3Transcriber", () => {
  it("sends the expected request and parses the reply", async () => {
    const { f, calls } = fakeFetch(200, fixture);
    const t = new ScribeV3Transcriber({ apiKey: "test-key", fetch: f });
    const r = await t.transcribe({ audio, mainLanguage: "en", secondaryLanguages: ["sw"] });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.elevenlabs.io/v1/speech-to-text");
    expect(calls[0]!.init.method).toBe("POST");
    expect((calls[0]!.init.headers as Record<string, string>)["xi-api-key"]).toBe("test-key");
    const form = calls[0]!.init.body as FormData;
    expect(form.get("model_id")).toBe("scribe_v3");
    expect(form.get("timestamps_granularity")).toBe("word");
    expect(form.get("tag_audio_events")).toBe("true");
    expect(form.get("language_code")).toBe("en");
    expect(form.has("no_verbatim")).toBe(false); // fillers kept
    expect((form.get("file") as File).name).toBe("clip.wav");
    expect(r.words.length).toBeGreaterThan(5);
  });

  it("omits language_code when no main language is set and honours baseUrl", async () => {
    const { f, calls } = fakeFetch(200, fixture);
    await new ScribeV3Transcriber({ apiKey: "k", baseUrl: "http://localhost:9/", fetch: f }).transcribe({ audio });
    expect(calls[0]!.url).toBe("http://localhost:9/v1/speech-to-text");
    expect((calls[0]!.init.body as FormData).has("language_code")).toBe(false);
  });

  it("turns HTTP errors into TranscriberError without leaking the key", async () => {
    const { f } = fakeFetch(401, { detail: { status: "invalid_api_key" } });
    const err = await new ScribeV3Transcriber({ apiKey: "secret-key-123", fetch: f }).transcribe({ audio }).catch((e) => e);
    expect(err).toBeInstanceOf(TranscriberError);
    expect(err.code).toBe("http");
    expect(err.status).toBe(401);
    expect(String(err.message)).not.toContain("secret-key-123");
  });

  it("reports network failures and non-JSON replies", async () => {
    const boom = (async () => {
      throw new Error("ECONNRESET");
    }) as unknown as typeof fetch;
    const e1 = await new ScribeV3Transcriber({ apiKey: "k", fetch: boom }).transcribe({ audio }).catch((e) => e);
    expect(e1.code).toBe("network");
    const { f } = fakeFetch(200, "<html>oops</html>");
    const e2 = await new ScribeV3Transcriber({ apiKey: "k", fetch: f }).transcribe({ audio }).catch((e) => e);
    expect(e2.code).toBe("bad_response");
  });
});

describe("ScribeV3Transcriber timeout", () => {
  it("passes an abort signal to fetch so a hung request ends", async () => {
    let signal: AbortSignal | null | undefined;
    const f = (async (_u: string | URL | Request, init?: RequestInit) => { signal = init?.signal; return new Response(JSON.stringify(fixture), { status: 200 }); }) as typeof fetch;
    await new ScribeV3Transcriber({ apiKey: "k", fetch: f, timeoutMs: 5000 }).transcribe({ audio });
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal!.aborted).toBe(false);
  });
  it("an aborted request is reported as a timeout, which may still be billed", async () => {
    const f = (async (_u: string | URL | Request, init?: RequestInit) => new Promise<Response>((_res, rej) => init!.signal!.addEventListener("abort", () => rej(init!.signal!.reason)))) as typeof fetch;
    const err = await new ScribeV3Transcriber({ apiKey: "k", fetch: f, timeoutMs: 20 }).transcribe({ audio }).catch((e) => e);
    expect(err).toBeInstanceOf(TranscriberError);
    expect(err.code).toBe("timeout");
  });
});

describe("the default fetch", () => {
  it("is not called with the transcriber as `this` (Cloudflare Workers refuses that)", async () => {
    let self: unknown = "never called";
    vi.stubGlobal("fetch", function (this: unknown) { self = this; return Promise.resolve(new Response("no", { status: 401 })); });
    try {
      const t = new ScribeV3Transcriber({ apiKey: "k" });
      await expect(t.transcribe({ audio: { data: new Uint8Array([1]), mimeType: "audio/wav", filename: "a.wav" } })).rejects.toMatchObject({ code: "http", status: 401 });
      expect(self === undefined || self === globalThis).toBe(true);
    } finally { vi.unstubAllGlobals(); }
  });
});

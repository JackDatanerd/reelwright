import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TranscriberError, createPlanner, parseScribeResponse, serializeDocument, DOCUMENT_LIMITS } from "@reelwright/core";
import { LIMITS, assetPrefix, keys, type TranscribeParams } from "@reelwright/media";
import { createApi } from "../src/api";
import { createDb } from "../src/supabase";
import { handleJob } from "../src/consumer";
import { sampleProject } from "../scripts/plan-cases";
import { P1, U1, auth, makeWorld } from "./fakes";

const answer = () => parseScribeResponse({ language_code: "en", words: [{ text: "hi", start: 0, end: 1, type: "word" }] });
const EN: TranscribeParams = { mainLanguage: "en", secondaryLanguages: [] };

async function setup(durationMs = 20_000) {
  const w = makeWorld();
  const a = w.addAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" });
  await w.deps.db.updateAsset(a.id, { status: "ready", has_audio: true, duration_ms: durationMs });
  const prefix = assetPrefix(U1, P1, a.id);
  w.blobs.set(keys.audio(prefix), new Uint8Array([1]));
  w.objects.set(keys.audio(prefix), 1);
  w.setTranscriber(async () => answer());
  const app = createApi(() => w.deps, () => []);
  const transcribe = () => app.request(`/api/assets/${a.id}/transcribe`, { method: "POST", headers: auth(U1), body: JSON.stringify(EN) });
  return { w, app, prefix, transcribe };
}

beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());

describe("asking for a transcript", () => {
  it("takes nothing from the day's allowance when the answer was already paid for", async () => {
    const { w, transcribe } = await setup(600_000);
    w.spends.push({ id: "x", owner: U1, kind: "transcribe_ms", amount: LIMITS.maxTranscribeMsPerDay - 600_000 });
    const create = w.deps.db.createTranscript;
    w.deps.db.createTranscript = async () => { throw new Error("db_500"); };
    expect((await transcribe()).status).toBe(202); // this uses up the day
    for (let i = 0; i < 3; i++) await handleJob({ jobId: w.jobs[0]!.id }, w.deps);
    expect(w.jobs[0]!.status).toBe("failed");
    w.deps.db.createTranscript = create;
    expect((await transcribe()).status).toBe(202);
    await handleJob({ jobId: w.jobs[1]!.id }, w.deps);
    expect(w.transcripts).toHaveLength(1);
    expect(w.transcribeCalls).toHaveLength(1);
  });
  it("refuses a clip whose transcript the project could not save", async () => {
    const { w, transcribe } = await setup(600_000);
    w.documents.push({ project_id: P1, owner_id: U1, version: 1, document: { pad: "x".repeat(DOCUMENT_LIMITS.maxBytes - 100_000) } });
    const r = await transcribe();
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: "project_full" });
    expect(w.jobs).toHaveLength(0);
    expect(w.spends).toHaveLength(0);
  });
});

describe("room in the project", () => {
  it("counts a transcript that is still on the way", async () => {
    const { w, transcribe } = await setup(600_000);
    w.documents.push({ project_id: P1, owner_id: U1, version: 1, document: { pad: "x".repeat(DOCUMENT_LIMITS.maxBytes - 500_000) } });
    const other = w.addAsset({ project_id: P1, owner_id: U1, filename: "b.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" });
    await w.deps.db.updateAsset(other.id, { status: "ready", has_audio: true, duration_ms: 600_000 });
    await w.deps.db.createJobIfNone(other.id, U1, "transcribe", EN);
    expect((await transcribe()).status).toBe(409);
    w.jobs[0]!.status = "failed";
    expect((await transcribe()).status).toBe(202);
  });
});

describe("command and voice logs", () => {
  const withScript = async () => {
    const s = await setup();
    const p = sampleProject();
    s.w.documents.push({ project_id: P1, owner_id: U1, version: p.version, document: serializeDocument(p) });
    const command = () => s.app.request(`/api/projects/${P1}/command`, { method: "POST", headers: auth(U1), body: JSON.stringify({ command: "cut fillers", expectedVersion: p.version }) });
    const voice = () => s.app.request(`/api/projects/${P1}/command/voice`, { method: "POST", headers: { ...auth(U1), "content-type": "audio/webm" }, body: new Uint8Array([1]) });
    return { ...s, command, voice };
  };
  it("never hold a provider's error body, and voice gives up sooner than a clip", async () => {
    const { w, command, voice } = await withScript();
    w.deps.planner = createPlanner("anthropic", { apiKey: "k", model: "claude-haiku-5-5", fetch: async () => new Response("SECRET", { status: 400 }) });
    w.setTranscriber(async () => { throw new TranscriberError("http", "ElevenLabs returned 400: SECRET", 400); });
    expect((await command()).status).toBe(502);
    expect((await voice()).status).toBe(502);
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(logged).toContain("400");
    expect(logged).not.toContain("SECRET");
    expect(w.transcribeCalls[0]!.timeoutMs).toBe(45_000);
  });
  it("keep the tokens of a reply that had no text", async () => {
    const { w, command } = await withScript();
    w.deps.planner = createPlanner("google", { apiKey: "k", model: "gemini-3.5-flash-lite", fetch: async () => Response.json({ usageMetadata: { promptTokenCount: 900, thoughtsTokenCount: 4000 } }) });
    await command();
    expect(w.commandLog[0]).toMatchObject({ outcome: "provider_error", input_tokens: 900, output_tokens: 4000 });
  });
});

describe("database requests", () => {
  it("asks for both finished and live transcriptions of one project", async () => {
    const seen: string[] = [];
    const db = createDb("https://db", "anon", "svc", async (url) => {
      seen.push(decodeURIComponent(String(url)));
      return Response.json(String(url).includes("/jobs?") ? [{ asset_id: "a", assets: { duration_ms: 5 } }] : [{ asset_id: "b", audio_ms: 7 }]);
    });
    expect(await db.transcribedInProject("p")).toEqual([{ assetId: "a", audioMs: 5 }, { assetId: "b", audioMs: 7 }]);
    expect(seen.join(" ")).toContain("transcripts?project_id=eq.p&select=asset_id,audio_ms");
    expect(seen.join(" ")).toContain("jobs?kind=eq.transcribe&status=in.(queued,running)&select=asset_id,assets!inner(duration_ms)&assets.project_id=eq.p");
  });
});

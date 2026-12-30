// Section 5 audit: transcribing again, refunds, and what each failed paid call costs the person.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlannerError, TranscriberError, parseScribeResponse, serializeDocument, type Planner } from "@reelwright/core";
import { LIMITS, assetPrefix, keys, type TranscribeParams } from "@reelwright/media";
import { createApi } from "../src/api";
import { handleJob } from "../src/consumer";
import { transcribed } from "../src/transcribe";
import { sampleProject } from "../scripts/plan-cases";
import { P1, U1, auth, makeWorld, tok } from "./fakes";

const fixture = JSON.parse(readFileSync(new URL("../../../packages/core/fixtures/scribe-v3-invented.json", import.meta.url), "utf8"));
const answer = () => parseScribeResponse(fixture);
beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());

async function clip() {
  const w = makeWorld();
  const a = w.addAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" });
  await w.deps.db.updateAsset(a.id, { status: "ready", has_audio: true, duration_ms: 20_000 });
  const audio = keys.audio(assetPrefix(U1, P1, a.id));
  w.blobs.set(audio, new Uint8Array([1])); w.objects.set(audio, 1);
  w.setTranscriber(async () => answer());
  const app = createApi(() => w.deps, () => []);
  const ask = (body: Partial<TranscribeParams>) => app.request(`/api/assets/${a.id}/transcribe`, { method: "POST", headers: auth(U1), body: JSON.stringify(body) });
  const run = async () => { const job = w.jobs.filter((j) => j.kind === "transcribe").at(-1)!; await handleJob({ jobId: job.id }, w.deps); return job; };
  return { w, a, ask, run };
}

describe("transcribing again", () => {
  const first = { mainLanguage: "en" as const, secondaryLanguages: ["sw" as const] };
  it("needs to be asked for, and needs other languages", async () => {
    const { ask, run } = await clip();
    await ask(first); await run();
    expect((await (await ask(first)).json() as { error: string }).error).toBe("already_transcribed");
    expect((await (await ask({ ...first, replace: true })).json() as { error: string }).error).toBe("same_languages");
  });
  it("puts the new transcript in place of the old one", async () => {
    const { w, ask, run } = await clip();
    await ask(first); await run();
    expect((await ask({ mainLanguage: "sw", secondaryLanguages: [], replace: true })).status).toBe(202);
    expect((await run()).status).toBe("done");
    expect(w.transcribeCalls).toHaveLength(2);
    expect(w.transcripts).toHaveLength(1);
    expect(w.transcripts[0]).toMatchObject({ main_language: "sw", secondary_languages: [] });
  });
  it("keeps the old one when the new try fails", async () => {
    const { w, ask, run } = await clip();
    await ask(first); await run();
    w.setTranscriber(async () => ({ ...answer(), words: [] }));
    await ask({ mainLanguage: "sw", secondaryLanguages: [], replace: true });
    expect(await run()).toMatchObject({ error: "no_speech" });
    expect(w.transcripts[0]).toMatchObject({ main_language: "en" });
  });
});

describe("a failed transcription", () => {
  it.each([
    ["timeout", new TranscriberError("timeout", "late"), "transcribe_timeout", 1],
    ["no credit", new TranscriberError("http", "x", 402, "quota"), "transcribe_quota", 0],
    ["unreadable answer", new TranscriberError("bad_response", "x"), "transcribe_bad_response", 1],
  ] as const)("%s: fails once, is refunded, and its cost is recorded when billed", async (_name, error, code, costs) => {
    const { w, ask, run } = await clip();
    w.setTranscriber(async () => { throw error; });
    await ask({});
    const job = await run();
    expect(job).toMatchObject({ status: "failed", error: code });
    expect(w.transcribeCalls).toHaveLength(1);
    expect(w.costs).toHaveLength(costs);
    expect(await w.deps.db.spend(U1, "transcribe_ms", LIMITS.maxTranscribeMsPerDay, LIMITS.maxTranscribeMsPerDay)).toBeTruthy(); // nothing is still taken
  });
});

const project = sampleProject();
function bar(planner: Partial<Planner> = {}) {
  const w = makeWorld();
  w.deps.planner = { provider: "anthropic", model: "claude-haiku-5-5", plan: async () => ({ text: '{"operations":[]}', inputTokens: 1, outputTokens: 1 }), ...planner };
  w.documents.push({ project_id: P1, owner_id: U1, version: project.version, document: serializeDocument(project) });
  const app = createApi(() => w.deps, () => []);
  const send = () => app.request(`/api/projects/${P1}/command`, { method: "POST", headers: auth(U1), body: JSON.stringify({ command: "cut fillers", expectedVersion: project.version }) });
  const speak = () => app.request(`/api/projects/${P1}/command/voice`, { method: "POST", headers: { authorization: `Bearer ${tok(U1)}`, "content-type": "audio/webm" }, body: new Uint8Array(100) });
  const reply = async (r: Response) => ({ status: r.status, ...(await r.json() as { error?: string }) });
  return { w, send: async () => reply(await send()), speak: async () => reply(await speak()) };
}
const throws = (e: Error) => ({ plan: async () => { throw e; } });

describe("a failed command", () => {
  it.each([
    [new PlannerError("timeout", "x"), "planner_timeout", "timeout", true],
    [new PlannerError("http", "x", 529), "planner_unavailable", "unavailable", false],
    [new PlannerError("http", "x", 401), "planner_auth", "unavailable", false],
    [new PlannerError("http", "x", 400), "planner_setup", "unavailable", false],
  ] as const)("%o", async (error, code, outcome, counts) => {
    const { w, send } = bar(throws(error));
    expect((await send()).error).toBe(code);
    expect(w.commandLog[0]!.outcome).toBe(outcome);
    expect(await w.deps.db.commandCountSince(U1, "command", "2000")).toBe(counts ? 1 : 0);
    if (outcome === "timeout") expect(w.commandLog[0]!.cost_usd).toBeGreaterThan(0);
  });
  it("says when the reply was cut off or refused", async () => {
    for (const [stopped, code] of [["length", "plan_cut_off"], ["refused", "plan_refused"]] as const) {
      const { send } = bar({ plan: async () => ({ text: "", inputTokens: 1, outputTokens: 1, stopped }) });
      expect((await send()).error).toBe(code);
    }
  });
});

describe("a spoken command", () => {
  it("is heard in the languages of the project's videos, and in English", async () => {
    const { w, speak } = bar();
    w.transcripts.push({ id: "t", asset_id: "x", project_id: P1, main_language: "sw", secondary_languages: [] } as never);
    w.setTranscriber(async () => answer());
    expect((await speak()).status).toBe(200);
    expect(w.transcribeCalls[0]).toMatchObject({ mainLanguage: "sw", secondaryLanguages: ["en"] });
  });
  it("is not used when the recording turns out far longer than the browser makes", async () => {
    const { w, speak } = bar();
    w.setTranscriber(async () => ({ ...answer(), raw: { audio_duration_secs: 300 } }));
    expect(await speak()).toMatchObject({ status: 413, error: "voice_too_long" });
    expect(w.commandLog[0]).toMatchObject({ audio_ms: 300_000 });
    expect(await w.deps.db.spend(U1, "voice_ms", LIMITS.maxVoiceMsPerDay - 299_999, LIMITS.maxVoiceMsPerDay)).toBeNull();
  });
  it("records a likely cost on a timeout, and says when the account is out of credit", async () => {
    const late = bar();
    late.w.setTranscriber(async () => { throw new TranscriberError("timeout", "x"); });
    await late.speak();
    expect(late.w.commandLog[0]).toMatchObject({ outcome: "timeout", audio_ms: LIMITS.voiceReserveMs });
    const broke = bar();
    broke.w.setTranscriber(async () => { throw new TranscriberError("http", "x", 402, "quota"); });
    expect((await broke.speak()).error).toBe("voice_quota");
    expect(broke.w.commandLog[0]!.outcome).toBe("unavailable");
  });
});

describe("a re-transcription that died", () => {
  it("is refunded although the old transcript is still there", async () => {
    const { w, a, ask, run } = await clip();
    await ask({ mainLanguage: "en" }); await run();
    await ask({ mainLanguage: "sw", replace: true });
    const job = w.jobs.at(-1)!;
    expect(await transcribed(job, w.deps)).toBe(false);
    await handleJob({ jobId: job.id }, w.deps);
    expect(await transcribed(job, w.deps)).toBe(true);
    expect(w.transcripts.filter((t) => t.asset_id === a.id)).toHaveLength(1);
  });
});

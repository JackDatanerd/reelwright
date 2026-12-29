// Section 5 audit, round 2: what a failed paid call costs, and how often it is made.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScribeV3Transcriber, createPlanner, serializeDocument } from "@reelwright/core";
import { LIMITS, assetPrefix, keys } from "@reelwright/media";
import { createApi } from "../src/api";
import { handleJob } from "../src/consumer";
import { sweep } from "../src/sweep";
import { P1, U1, auth, makeWorld } from "./fakes";
import { sampleProject } from "../scripts/plan-cases";

const fixture = readFileSync(new URL("../../../packages/core/fixtures/scribe-v3-invented.json", import.meta.url), "utf8");
beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());

const cutOff = (status = 200) => new Response(new ReadableStream({ start(c) { c.error(new TypeError("Network connection lost.")); } }), { status });

async function clip(reply: () => Response = () => new Response(fixture)) {
  const w = makeWorld();
  const a = w.addAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" });
  await w.deps.db.updateAsset(a.id, { status: "ready", has_audio: true, duration_ms: 600_000 });
  const audio = keys.audio(assetPrefix(U1, P1, a.id));
  w.blobs.set(audio, new Uint8Array([1])); w.objects.set(audio, 1);
  const sent = { n: 0 };
  const t = new ScribeV3Transcriber({ apiKey: "k", fetch: (async () => { sent.n++; return reply(); }) as typeof fetch });
  w.setTranscriber((r) => t.transcribe(r));
  const app = createApi(() => w.deps, () => []);
  const ask = () => app.request(`/api/assets/${a.id}/transcribe`, { method: "POST", headers: auth(U1), body: "{}" });
  await ask();
  const job = () => w.jobs.filter((j) => j.kind === "transcribe").at(-1)!;
  const runAll = async () => { const j = job(); for (let i = 0; i < 4 && j.status !== "done" && j.status !== "failed"; i++) await handleJob({ jobId: j.id }, w.deps); return j; };
  /** Everything taken for transcription has been given back. */
  const refunded = async () => {
    const all = await w.deps.db.spend(U1, "transcribe_ms", LIMITS.maxTranscribeMsPerDay, LIMITS.maxTranscribeMsPerDay);
    if (all) await w.deps.db.unspend(all);
    return Boolean(all);
  };
  return { w, sent, job, runAll, ask, refunded };
}

describe("a transcription is paid for once", () => {
  it("is not sent again when a good reply is cut off on the way", async () => {
    const { w, sent, runAll, refunded } = await clip(() => cutOff());
    expect(await runAll()).toMatchObject({ status: "failed", error: "transcribe_bad_response" });
    expect(sent.n).toBe(1);
    expect(w.costs).toHaveLength(1);
    expect(await refunded()).toBe(true);
  });
  it("still saves the transcript when storage will not take the answer", async () => {
    const { w, sent, runAll } = await clip();
    w.deps.storage.putBytes = async () => { throw new Error("r2 down"); };
    expect(await runAll()).toMatchObject({ status: "done" });
    expect(sent.n).toBe(1);
    expect(w.transcripts).toHaveLength(1);
  });
  it("leaves it to the person when neither storage nor the database will take it", async () => {
    const { w, sent, runAll, refunded } = await clip();
    w.deps.storage.putBytes = async () => { throw new Error("r2 down"); };
    w.deps.db.createTranscript = async () => { throw new Error("db_503"); };
    expect(await runAll()).toMatchObject({ status: "failed", error: "storage_failed" });
    expect(sent.n).toBe(1);
    expect(await refunded()).toBe(true);
  });
  it("saves it for nothing on the next try when only the database failed", async () => {
    const { w, sent, runAll } = await clip();
    const create = w.deps.db.createTranscript;
    let fails = 1;
    w.deps.db.createTranscript = async (...args) => { if (fails-- > 0) throw new Error("db_503"); return create(...args); };
    expect(await runAll()).toMatchObject({ status: "done" });
    expect(sent.n).toBe(1);
  });
  it("does not send again by itself after the worker stopped during the call", async () => {
    const { w, sent, job, runAll, ask, refunded } = await clip();
    // What the dead worker left behind, once the sweeper has put the job back in the queue.
    Object.assign(job(), { status: "queued", attempts: 1, params: { ...(job().params as object), sending: true } });
    await handleJob({ jobId: job().id }, w.deps);
    expect(job()).toMatchObject({ status: "failed", error: "transcribe_interrupted" });
    expect(sent.n).toBe(0);
    expect(w.costs).toHaveLength(1);
    expect(await refunded()).toBe(true);
    // Asked again by the person, it goes ahead.
    expect(w.transcripts).toHaveLength(0);
    await ask(); await runAll();
    expect(sent.n).toBe(1);
  });
  it("records the call when the worker stopped during the last attempt", async () => {
    const { w, sent, job, refunded } = await clip();
    Object.assign(job(), { status: "running", attempts: 3, params: { ...(job().params as object), sending: true } });
    w.stale.add(job().id);
    await sweep(w.deps);
    expect(job()).toMatchObject({ status: "failed", error: "transcribe_interrupted" });
    expect(sent.n).toBe(0);
    expect(w.costs).toHaveLength(1);
    expect(await refunded()).toBe(true);
  });
  it("closes a re-transcription as done when it was saved and only the closing was lost", async () => {
    const { w, sent, job, runAll } = await clip();
    await runAll();
    Object.assign(job(), { status: "queued", attempts: 1, params: { mainLanguage: "en", secondaryLanguages: [], replace: true, sending: true } });
    w.transcripts[0]!.main_language = "en";
    w.transcripts[0]!.secondary_languages = [];
    for (const k of [...w.blobs.keys()]) if (k.includes("transcript")) w.blobs.delete(k);
    await handleJob({ jobId: job().id }, w.deps);
    expect(job()).toMatchObject({ status: "done" });
    expect(sent.n).toBe(1);
    expect(w.costs).toHaveLength(1);
  });
  it("tries again by itself after a failure the worker saw", async () => {
    let n = 0;
    const { sent, runAll } = await clip(() => (n++ === 0 ? new Response("busy", { status: 503 }) : new Response(fixture)));
    expect(await runAll()).toMatchObject({ status: "done" });
    expect(sent.n).toBe(2);
  });
});

describe("a command that cannot be answered", () => {
  async function ask(fetchImpl: () => Promise<Response>) {
    const w = makeWorld(); const project = sampleProject();
    w.documents.push({ project_id: P1, owner_id: U1, version: project.version, document: serializeDocument(project) });
    w.deps.planner = createPlanner("anthropic", { apiKey: "k", model: "claude-haiku-5-5", fetch: fetchImpl as typeof fetch });
    const app = createApi(() => w.deps, () => []);
    const r = await app.request(`/api/projects/${P1}/command`, { method: "POST", headers: auth(U1), body: JSON.stringify({ command: "cut fillers", expectedVersion: project.version }) });
    return { status: r.status, error: ((await r.json()) as { error: string }).error, log: w.commandLog[0]! };
  }
  it("counts and estimates a reply lost on the way", async () => {
    const r = await ask(async () => cutOff());
    expect(r).toMatchObject({ status: 502, error: "planner_lost", log: { outcome: "provider_error" } });
    expect(r.log.input_tokens).toBeGreaterThan(0);
    expect(r.log.cost_usd).toBeGreaterThan(0);
  });
  it.each([400, 404])("says the setup is wrong for a %i, and does not use up a command", async (status) => {
    const r = await ask(async () => new Response("no such model", { status }));
    expect(r).toMatchObject({ error: "planner_setup", log: { outcome: "unavailable" } });
  });
  it("keeps the status of an error whose text is cut off", async () => {
    expect(await ask(async () => cutOff(401))).toMatchObject({ error: "planner_auth" });
  });
});

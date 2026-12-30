import { describe, expect, it, vi } from "vitest";
import { buildTokens, createClip, emptyProject } from "@reelwright/core";
import { keys, type QueueMessage } from "@reelwright/media";
import { handleJob } from "../src/consumer";
import { handleExport } from "../src/export";
import { fakeStorage } from "./fake-do-storage";
import { P1, U1, makeWorld } from "./fakes";
vi.mock("cloudflare:workers", () => ({ DurableObject: class { constructor(public ctx: unknown, public env: unknown) {} } }));
const { MediaContainer, MAX_LOST } = await import("../src/container");

/** A container and its object. `object()` again is the same object after a restart: only storage is kept. */
function box(respond: () => Promise<Response> | Response = () => new Response(null, { status: 202 })) {
  const calls: string[] = [];
  const storage = fakeStorage();
  const container = {
    running: false, images: { base: {} },
    start: () => { calls.push("start"); container.running = true; },
    destroy: async () => { calls.push("destroy"); container.running = false; },
    interceptOutboundHttp: async () => {}, setInactivityTimeout: async () => {},
    getTcpPort: () => ({ fetch: async (url: string) => (url.endsWith("/health") ? new Response("ok") : respond()) }),
  };
  const ctx = { container, storage, exports: { StorageGate: () => ({}) }, blockConcurrencyWhile: async (f: () => Promise<void>) => f() };
  const object = () => new (MediaContainer as any)(ctx, {});
  let it_ = object();
  const req = { jobId: "j", prefix: "p", originalKey: "p/o" };
  return { calls, container, storage, run: (attempt = 1) => it_.run(req, attempt), stop: () => it_.stop(), restart: () => { it_ = object(); } };
}
const starts = (calls: string[]) => calls.filter((c) => c === "start").length;
const lost = async (): Promise<never> => { throw new Error("Network connection lost."); };

describe("a container that dies between two deliveries", () => {
  it("is a failed attempt, not a silent start from the beginning", async () => {
    const b = box();
    expect(await b.run()).toEqual({ pending: true });
    b.container.running = false;
    b.restart();
    expect(await b.run()).toEqual({ ok: false, error: "ffmpeg_failed" });
    expect(starts(b.calls)).toBe(1);
    expect(b.storage.kept.size).toBe(0);
  });

  it("does not hold back the next attempt", async () => {
    const b = box();
    await b.run(1);
    b.container.running = false;
    expect(await b.run(2)).toEqual({ pending: true });
    expect(starts(b.calls)).toBe(2);
  });

  it("is the same failure when it dies while being set up again", async () => {
    const b = box();
    await b.run();
    b.container.interceptOutboundHttp = async () => { b.container.running = false; throw new Error("reset"); };
    expect(await b.run()).toEqual({ ok: false, error: "ffmpeg_failed" });
  });

  it("starts afresh after a cancel, and after an answer", async () => {
    let status = 202;
    const b = box(() => new Response(status === 202 ? null : JSON.stringify({ ok: true }), { status }));
    await b.run();
    await b.stop();
    await b.run();
    status = 200;
    await b.run();
    status = 202;
    expect(await b.run()).toEqual({ pending: true });
    expect(starts(b.calls)).toBe(3);
  });
});

describe("a container that will not take the work", () => {
  it.each([409, 500, 400, 404])("reports %i as our failure, not the file's", async (status) => {
    expect(await box(() => new Response("{}", { status })).run()).toEqual({ ok: false, error: "unavailable" });
  });
});

describe("a container that cannot be reached", () => {
  it("is given up on even when the object is restarted between calls", async () => {
    const b = box(lost);
    for (let i = 1; i < MAX_LOST; i++) { expect(await b.run()).toEqual({ pending: true }); b.restart(); }
    expect(await b.run()).toEqual({ ok: false, error: "unavailable" });
  });
});

type World = ReturnType<typeof makeWorld>;
const info = { durationMs: 2000, width: 10, height: 10, fps: 30, hasAudio: false };
const next = (w: World): any => w.queue.at(-1) as QueueMessage;
function clip(w: World, patch: object = {}) {
  const a = w.addAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" });
  Object.assign(a, { status: "uploaded" }, patch);
  return a;
}
/** The database refuses the next `times` writes that match. */
function failing(w: World, match: (patch: any) => boolean, times = 1) {
  const rows = w.deps.db.updateIfUnchanged, assets = w.deps.db.updateAsset;
  let left = times;
  const trip = (p: unknown) => { if (left > 0 && match(p)) { left--; throw new Error("db_503"); } };
  w.deps.db.updateIfUnchanged = async (t, r, p) => { trip(p); return rows(t, r, p); };
  w.deps.db.updateAsset = async (i, p) => { trip(p); return assets(i, p); };
}

describe("a database blip after the work is done", () => {
  async function processing(w: World) {
    const a = clip(w);
    const jobId = (await w.deps.db.createJobIfNone(a.id, U1))!.id;
    let runs = 0;
    w.deps.runMedia = async (r) => { runs++; await w.deps.storage.putBytes(keys.proxy(r.prefix), "x", "video/mp4"); return { ok: true, info, outputs: {} } as any; };
    return { a, jobId, runs: () => runs };
  }

  it.each([
    ["marking the clip ready", (p: any) => p.status === "ready"],
    ["closing the job", (p: any) => p.status === "done"],
  ])("does not process again: %s", async (_, match) => {
    const w = makeWorld();
    const { a, jobId, runs } = await processing(w);
    failing(w, match);
    expect(await handleJob({ jobId }, w.deps)).toBe("ack");
    expect(await handleJob(next(w), w.deps)).toBe("ack");
    expect(runs()).toBe(1);
    expect(a.status).toBe("ready");
    expect(w.jobs[0]).toMatchObject({ status: "done", attempts: 1 });
  });

  it("keeps a failed answer too", async () => {
    const w = makeWorld();
    const { a, jobId } = await processing(w);
    let runs = 0;
    w.deps.runMedia = async () => { runs++; return { ok: false, error: "too_long" }; };
    failing(w, (p) => p.status === "failed");
    await handleJob({ jobId }, w.deps);
    await handleJob(next(w), w.deps);
    expect(runs).toBe(1);
    expect(a.error).toBe("too_long");
    expect(w.jobs[0]).toMatchObject({ status: "failed", error: "too_long" });
  });

  it("does not search for faces again", async () => {
    const w = makeWorld();
    const a = clip(w, { status: "ready", duration_ms: 2000 });
    const jobId = (await w.deps.db.createJobIfNone(a.id, U1, "faces"))!.id;
    let runs = 0;
    w.deps.runFaces = async (r) => { runs++; await w.deps.storage.putBytes(keys.faces(r.prefix), "{}", "application/json"); return { ok: true } as any; };
    failing(w, (p) => p.status === "done");
    await handleJob({ jobId }, w.deps);
    await handleJob(next(w), w.deps);
    expect(runs).toBe(1);
    expect(w.jobs[0]).toMatchObject({ status: "done", attempts: 1 });
  });

  it("does not render an export again", async () => {
    const w = makeWorld();
    const a = clip(w, { status: "ready", duration_ms: 2000, has_audio: true });
    const tokens = buildTokens({ assetId: a.id, words: [{ text: "Hello", startMs: 300, endMs: 700 }, { text: "friend.", startMs: 700, endMs: 1500 }], durationMs: 2000 });
    const project = createClip({ ...emptyProject(), version: 1, tokens }, { id: "c1", firstTokenId: tokens[0]!.id, lastTokenId: tokens[1]!.id });
    const row = (await w.deps.db.createExportIfNone({ projectId: P1, ownerId: U1, docVersion: 1, document: { schemaVersion: 1, project }, ratio: "9:16" }))!;
    let runs = 0;
    w.deps.runExport = async (r) => {
      runs++;
      const videoKey = keys.exportVideo(r.prefix);
      await w.deps.storage.putBytes(videoKey, "x", "video/mp4");
      return { ok: true, info: { durationMs: 1200, frames: 36, bytes: 1 }, outputs: { videoKey } };
    };
    failing(w, (p) => p.status === "done", 3); // outlasts the tries
    expect(await handleExport({ exportId: row.id }, w.deps)).toBe("ack");
    expect(await handleExport(next(w), w.deps)).toBe("ack");
    expect(runs).toBe(1);
    expect(w.exportRows[0]).toMatchObject({ status: "done", attempts: 1 });
  });
});

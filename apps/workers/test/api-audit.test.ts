import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));
import { LIMITS } from "@reelwright/media";
import { unknownFields } from "@reelwright/core";
import { createApi } from "../src/api";
import { handleJob } from "../src/consumer";
import { handleExport } from "../src/export";
import { handleTranscribe } from "../src/transcribe";
import { createDb, AuthUnavailable } from "../src/supabase";
import { sweep } from "../src/sweep";
import { configProblems } from "../src/env";
import worker from "../src/index";
import { makeWorld, auth, U1, U2, P1 } from "./fakes";

let w: ReturnType<typeof makeWorld>;
let app: ReturnType<typeof createApi>;
beforeEach(() => { w = makeWorld(); app = createApi(() => w.deps, () => ["https://web"]); });
const call = (method: string, path: string, uid = U1) => app.request(path, { method, headers: auth(uid) });
const clip = (patch: object = {}) => Object.assign(w.addAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" }), { status: "ready", has_audio: true, duration_ms: 60_000 }, patch);
const exportRow = async (patch: object) => { await w.deps.db.createExportIfNone({ projectId: P1, ownerId: U1, docVersion: 1, document: {}, ratio: "9:16" }); return Object.assign(w.exportRows.at(-1)!, patch); };
const once = <A extends unknown[], R>(fn: (...a: A) => Promise<R>) => { let failed = false; return async (...a: A) => { if (!failed) { failed = true; throw new Error("db_503"); } return fn(...a); }; };

describe("a blip after the claim", () => {
  it("gives the job back so the queue's retry takes it", async () => {
    const a = clip({ status: "uploaded" });
    const job = (await w.deps.db.createJobIfNone(a.id, U1))!;
    w.setRunner(async () => ({ ok: false, error: "probe_failed" }));
    const d = { ...w.deps, db: { ...w.deps.db, updateAsset: once(w.deps.db.updateAsset) } };
    await expect(handleJob({ jobId: job.id }, d)).rejects.toThrow("db_503");
    expect(w.jobs[0]).toMatchObject({ status: "queued", attempts: 1 });
    await handleJob({ jobId: job.id }, d);
    expect(w.runs).toHaveLength(1);
  });
  it("leaves the last attempt for the sweeper to end", async () => {
    const a = clip({ status: "uploaded" });
    const job = (await w.deps.db.createJobIfNone(a.id, U1))!;
    job.attempts = 2;
    const d = { ...w.deps, db: { ...w.deps.db, updateAsset: async () => { throw new Error("db_503"); } } };
    await expect(handleJob({ jobId: job.id }, d)).rejects.toThrow();
    expect(w.jobs[0]).toMatchObject({ status: "running", attempts: 3 });
  });
});

describe("containers do not outlive their work", () => {
  it("deleting a clip or the account stops them", async () => {
    const a = clip({ status: "processing" }), b = clip({ status: "processing" });
    const one = (await w.deps.db.createJobIfNone(a.id, U1))!, two = (await w.deps.db.createJobIfNone(b.id, U1))!;
    expect((await call("DELETE", `/api/assets/${a.id}`)).status).toBe(200);
    expect(w.stopped).toEqual([one.id]);
    await app.request("/api/account", { method: "DELETE", headers: auth(U1), body: '{"confirm":"delete"}' });
    expect(w.stopped).toContain(two.id);
  });
  it("a continuation whose row is gone stops the container", async () => {
    await handleJob({ jobId: "gone-job", cont: true }, w.deps);
    await handleExport({ exportId: "gone-export", cont: true }, w.deps);
    expect(w.stopped).toEqual(["gone-job", "gone-export"]);
  });
});

describe("export retry", () => {
  it("never reuses an attempt number, and shows a fresh count", async () => {
    const row = await exportRow({ status: "failed", attempts: 1 });
    expect((await call("POST", `/api/exports/${row.id}/retry`)).status).toBe(202);
    expect(row).toMatchObject({ status: "queued", attempts: 1, attempt_base: 1 });
    const list = (await (await call("GET", `/api/projects/${P1}/exports`)).json()) as { exports: { attempts: number }[] };
    expect(list.exports[0]!.attempts).toBe(0);
  });
  it("a late continuation of an older attempt drives nothing", async () => {
    const row = await exportRow({ status: "running", attempts: 2 });
    await handleExport({ exportId: row.id, cont: true, attempt: 1 }, w.deps);
    expect(w.exportRuns).toHaveLength(0);
  });
});

describe("sign-in and limits", () => {
  it.each([["no network", async () => { throw new TypeError("fetch failed"); }], ["not JSON", async () => new Response("<html>")]])("%s is 'cannot say', not an error", async (_n, f) => {
    await expect(createDb("https://x", "a", "s", f as unknown as typeof fetch).verifyUser("t")).rejects.toBeInstanceOf(AuthUnavailable);
  });
  it("too many requests are refused before the sign-in service is asked", async () => {
    let asked = 0;
    const limited = createApi(() => ({ ...w.deps, verifyUser: async () => { asked++; return U1; } }), () => ["https://web"], { allow: async () => false });
    const r = await limited.request("/api/results", { headers: { ...auth(U1), "cf-connecting-ip": "203.0.113.1", origin: "https://web" } });
    expect(r.status).toBe(429);
    expect(r.headers.get("access-control-allow-origin")).toBe("https://web");
    expect(asked).toBe(0);
  });
  it("/health fails while settings are missing", async () => {
    const r = await worker.fetch(new Request("https://x/health"), {} as never, {} as never);
    expect(r.status).toBe(503);
    expect(configProblems({ SUPABASE_URL: "REPLACE_WITH_URL" })).toContain("SUPABASE_URL");
  });
});

describe("the daily allowance", () => {
  it("comes back when the job cannot be recorded", async () => {
    const a = clip();
    const broken = createApi(() => ({ ...w.deps, db: { ...w.deps.db, createJobIfNone: async () => { throw new Error("db_503"); } } }), () => []);
    for (const path of ["transcribe", "faces"]) expect((await broken.request(`/api/assets/${a.id}/${path}`, { method: "POST", headers: auth(U1) })).status).toBe(500);
    expect(w.spends).toHaveLength(0);
  });
  it.each([["audio_missing", 0], ["no_audio", 0]])("comes back when transcription fails with %s", async (code, left) => {
    const a = clip();
    await call("POST", `/api/assets/${a.id}/transcribe`);
    if (code === "no_audio") a.has_audio = false;
    await handleTranscribe(w.jobs[0]!, w.deps);
    expect(w.jobs[0]).toMatchObject({ status: "failed", error: code });
    expect(w.spends).toHaveLength(left);
  });
});

describe("sweeper", () => {
  it("fails a clip left processing with no job", async () => {
    const a = clip({ status: "processing" }), b = clip({ status: "processing" });
    await w.deps.db.createJobIfNone(b.id, U1);
    w.stale.add(a.id); w.stale.add(b.id);
    await sweep(w.deps);
    expect(a).toMatchObject({ status: "failed", error: "timeout" });
    expect(b.status).toBe("processing");
  });
});

describe("deleting an export", () => {
  it("frees its space, only for its owner, and not while it runs", async () => {
    const row = await exportRow({ status: "running" });
    expect((await call("DELETE", `/api/exports/${row.id}`)).status).toBe(409);
    Object.assign(row, { status: "done", video_bytes: 100 });
    expect((await call("DELETE", `/api/exports/${row.id}`, U2)).status).toBe(404);
    expect((await call("DELETE", `/api/exports/${row.id}`)).status).toBe(200);
    expect(await w.deps.db.storageUsed(U1)).toBe(0);
    expect((await call("DELETE", `/api/exports/${row.id}`)).status).toBe(200);
  });
  it("is what a full account needs before another export", async () => {
    const row = await exportRow({ status: "done", video_bytes: LIMITS.maxUserStorageBytes });
    Object.assign(row, { status: "failed" });
    const full = createApi(() => ({ ...w.deps, db: { ...w.deps.db, storageUsed: async () => LIMITS.maxUserStorageBytes } }), () => []);
    const r = await full.request(`/api/exports/${row.id}/retry`, { method: "POST", headers: auth(U1) });
    expect(await r.json()).toEqual({ error: "storage_quota" });
    expect(w.spends).toHaveLength(0);
  });
});

describe("fields from a newer page", () => {
  it("are named wherever they are, instead of dropped", () => {
    const project = {
      tokens: [], captionStyle: {}, version: 1,
      sequence: [{ fx: { n1: 1 }, speed: [{ t: 0, pct: 100, n2: 1 }], reframe: { keys: [{ t: 0, x: 0, n3: 1 }] }, reframeAt: { "4:5": { n4: 1, keys: [] }, "1:1": "fit" } }],
      audio: { n5: 1 }, music: { n6: 1, duck: { n7: 1 } }, overlays: [{ n8: 1 }], sfx: [{ anchor: { n9: 1 } }],
      publish: { cover: { n10: 1 } }, brand: { colors: { n11: 1 }, endCard: { n12: 1 } },
    };
    const found = unknownFields({ schemaVersion: 1, project }).map((f) => f.split(".").at(-1)).sort();
    expect(found).toEqual(Array.from({ length: 12 }, (_, i) => `n${i + 1}`).sort());
  });
});

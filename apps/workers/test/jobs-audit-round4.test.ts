import { fakeStorage } from "./fake-do-storage";
import { describe, expect, it, vi } from "vitest";
import { buildTokens, createClip, emptyProject } from "@reelwright/core";
import { exportPrefix, keys, LIMITS, TRANSIENT_JOB_ERRORS } from "@reelwright/media";
import { handleJob, MEDIA_REFUNDED } from "../src/consumer";
import { handleExport } from "../src/export";
import { P1, U1, makeWorld } from "./fakes";
vi.mock("cloudflare:workers", () => ({ DurableObject: class { constructor(public ctx: unknown, public env: unknown) {} } }));
const { MediaContainer, MAX_LOST } = await import("../src/container");

type World = ReturnType<typeof makeWorld>;
const pending = async () => ({ pending: true as const });
const throws = async (): Promise<never> => { throw new Error("Network connection lost."); };
const info = { durationMs: 2000, width: 10, height: 10, fps: 30, hasAudio: false };

function clip(w: World) {
  const a = w.addAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" });
  a.status = "uploaded"; return a;
}
const prefixOf = (id: string) => `u/${U1}/${P1}/${id}/`;
async function job(w: World, patch: object = {}) {
  const a = clip(w);
  const id = (await w.deps.db.createJobIfNone(a.id, U1))!.id;
  Object.assign(w.jobs[0]!, patch);
  return { a, id };
}
async function faceJob(w: World, patch: object = {}) {
  const a = clip(w);
  Object.assign(a, { status: "ready", duration_ms: 2000 });
  const id = (await w.deps.db.createJobIfNone(a.id, U1, "faces"))!.id;
  Object.assign(w.jobs[0]!, patch);
  return { a, id };
}
async function exporting(w: World, patch: object = {}) {
  const a = clip(w);
  Object.assign(a, { status: "ready", duration_ms: 2000, has_audio: true });
  const tokens = buildTokens({ assetId: a.id, words: [{ text: "Hello", startMs: 300, endMs: 700 }, { text: "friend.", startMs: 700, endMs: 1500 }], durationMs: 2000 });
  const project = createClip({ ...emptyProject(), version: 1, tokens }, { id: "c1", firstTokenId: tokens[0]!.id, lastTokenId: tokens[1]!.id });
  const row = (await w.deps.db.createExportIfNone({ projectId: P1, ownerId: U1, docVersion: 1, document: { schemaVersion: 1, project }, ratio: "9:16" }))!;
  Object.assign(w.exportRows[0]!, patch);
  return { row, video: keys.exportVideo(exportPrefix(U1, P1, row.id)) };
}
/** Storage that cannot be asked about one key until `heal` is called. */
function blip(w: World, part: string) {
  const real = w.deps.storage.head;
  w.deps.storage.head = async (k) => { if (k.includes(part)) throw new Error("r2_503"); return real(k); };
  return () => { w.deps.storage.head = real; };
}
const unspent = (w: World) => { const out: string[] = []; w.deps.db.unspend = async (x: string) => { out.push(x); }; return out; };

describe("a call that fails while the container may be working", () => {
  it("on a follow-up, last attempt: the export is asked about again and finishes", async () => {
    const w = makeWorld(); const { row, video } = await exporting(w, { attempts: 2 });
    w.setExportRunner(pending);
    await handleExport({ exportId: row.id }, w.deps);
    w.setExportRunner(throws);
    await handleExport(w.queue.shift() as never, w.deps);
    expect(w.exportRows[0]).toMatchObject({ status: "running", attempts: 3 });
    expect(w.stopped).toHaveLength(0);
    w.setExportRunner(async () => { w.objects.set(video, 5); return { ok: true, info: { durationMs: 2000, frames: 60, bytes: 5 }, outputs: { videoKey: video } }; });
    await handleExport(w.queue.shift() as never, w.deps);
    expect(w.exportRows[0]!.status).toBe("done");
  });

  it("on a follow-up of a clip and of a face search: no attempt is used", async () => {
    for (const make of [job, faceJob]) {
      const w = makeWorld(); const { id } = await make(w, { attempts: 2 });
      w.setRunner(pending); w.setFaceRunner(pending);
      await handleJob({ jobId: id }, w.deps);
      w.setRunner(throws); w.setFaceRunner(throws);
      await handleJob(w.queue.shift() as never, w.deps);
      expect(w.jobs[0]).toMatchObject({ status: "running", attempts: 3 });
      expect(w.queue).toHaveLength(1);
    }
  });

  it("until the attempt's time is over: then it is our failure, and paid back", async () => {
    const w = makeWorld(); const { row } = await exporting(w, { spend_id: "s1" });
    const paid = unspent(w);
    w.setExportRunner(pending);
    await handleExport({ exportId: row.id }, w.deps);
    const msg = w.queue.shift() as never;
    w.exportRows[0]!.attempts = 1; w.exportRows[0]!.attempt_base = -2; // the last attempt
    const now = w.deps.now;
    w.deps.now = () => now() + LIMITS.maxJobSec * 1000 + 1;
    w.setExportRunner(throws);
    await handleExport(msg, w.deps);
    expect(w.exportRows[0]).toMatchObject({ status: "failed", error: "unavailable" });
    expect(w.stopped).toHaveLength(1);
    expect(paid).toEqual(["s1"]);
  });
});

describe("finished work and a storage blip", () => {
  it("an export is checked again, not rendered again", async () => {
    const w = makeWorld(); const { row, video } = await exporting(w, { attempts: 2 });
    let renders = 0;
    w.setExportRunner(async () => { renders++; w.objects.set(video, 5); return { ok: true, info: { durationMs: 2000, frames: 60, bytes: 5 }, outputs: { videoKey: video } }; });
    const heal = blip(w, "export");
    await handleExport({ exportId: row.id }, w.deps);
    expect(w.exportRows[0]!.status).toBe("running");
    heal();
    await handleExport(w.queue.shift() as never, w.deps);
    expect(w.exportRows[0]).toMatchObject({ status: "done", video_bytes: 5, duration_ms: 2000 });
    expect(renders).toBe(1);
  });

  it("a clip is checked again, not processed again", async () => {
    const w = makeWorld(); const { a, id } = await job(w, { attempts: 2 });
    let runs = 0;
    w.setRunner(async () => { runs++; w.objects.set(keys.proxy(prefixOf(a.id)), 7); return { ok: true, info } as never; });
    const heal = blip(w, "proxy");
    await handleJob({ jobId: id }, w.deps);
    heal();
    await handleJob(w.queue.shift() as never, w.deps);
    expect([w.jobs[0]!.status, a.status]).toEqual(["done", "ready"]);
    expect(runs).toBe(1);
  });

  it("a face search is checked again, not run again", async () => {
    const w = makeWorld(); const { a, id } = await faceJob(w, { attempts: 2 });
    let runs = 0;
    w.setFaceRunner(async () => { runs++; w.objects.set(keys.faces(prefixOf(a.id)), 7); return { ok: true } as never; });
    const heal = blip(w, "faces.json");
    await handleJob({ jobId: id }, w.deps);
    heal();
    await handleJob(w.queue.shift() as never, w.deps);
    expect(w.jobs[0]!.status).toBe("done");
    expect(runs).toBe(1);
  });
});

describe("a kept answer", () => {
  it("survives an outage that also covers the original file", async () => {
    for (const exportToo of [false, true]) {
      const w = makeWorld();
      let runs = 0;
      let id: string, video = "", a: ReturnType<typeof clip> | undefined;
      if (exportToo) {
        const e = await exporting(w); id = e.row.id; video = e.video;
        for (const x of w.assets) { x.source_etag = "etag-10"; w.objects.set(keys.original(prefixOf(x.id), x.ext), 10); }
        w.setExportRunner(async () => { runs++; w.objects.set(video, 5); heal = blip(w, "u/"); return { ok: true, info: { durationMs: 2000, frames: 60, bytes: 5 }, outputs: { videoKey: video } }; });
      } else {
        const j = await job(w); id = j.id; a = j.a; a.source_etag = "etag-10"; w.objects.set(keys.original(prefixOf(a.id), a.ext), 10);
        w.setRunner(async () => { runs++; w.objects.set(keys.proxy(prefixOf(a!.id)), 7); heal = blip(w, "u/"); return { ok: true, info } as never; });
      }
      let heal = () => {};
      const run = (m: never) => (exportToo ? handleExport(m, w.deps) : handleJob(m, w.deps));
      await run((exportToo ? { exportId: id } : { jobId: id }) as never);
      for (let i = 0; i < 6; i++) await run(w.queue.shift() as never);
      heal();
      await run(w.queue.shift() as never);
      expect((exportToo ? w.exportRows[0]! : w.jobs[0]!).status).toBe("done");
      expect(runs).toBe(1);
    }
  }, 30_000);

  it("is not used again by a later attempt", async () => {
    const w = makeWorld(); const { a, id } = await job(w);
    const proxy = keys.proxy(prefixOf(a.id));
    let runs = 0;
    w.setRunner(async () => { if (++runs > 1) w.objects.set(proxy, 7); return { ok: true, info } as never; });
    const heal = blip(w, "proxy");
    await handleJob({ jobId: id }, w.deps);
    const msg = w.queue.shift() as never;
    heal(); w.objects.delete(proxy); // and the file turns out not to be there
    expect(await handleJob(msg, w.deps)).toBe("retry");
    await handleJob(msg, w.deps); // the queue delivers the same message again
    expect([w.jobs[0]!.status, runs]).toEqual(["done", 2]);
  });
});

describe("no container to be had", () => {
  it("is not reported as the video's fault, and can be tried again", async () => {
    const w = makeWorld(); const { a, id } = await job(w, { refused: LIMITS.maxStartRefusals - 1 });
    w.setRunner(async () => ({ unstarted: true }) as never);
    await handleJob({ jobId: id }, w.deps);
    expect([(w.jobs[0] as { error?: string }).error, a.error]).toEqual(["unavailable", "unavailable"]);
    expect(TRANSIENT_JOB_ERRORS).toContain("unavailable");
  });

  it("is paid back also when the job could only be closed by a later delivery", async () => {
    const w = makeWorld(); const { a, id } = await job(w, { spend_id: "s1" });
    Object.assign(a, { status: "failed", error: "unavailable" });
    const paid = unspent(w);
    await handleJob({ jobId: id }, w.deps);
    expect(MEDIA_REFUNDED.has("unavailable")).toBe(true);
    expect(paid).toEqual(["s1"]);
  });
});

describe("the container that cannot be reached", () => {
  function box(o: { attach?: boolean; fetch?: () => Promise<Response>; dies?: boolean }) {
    const calls: string[] = [];
    const container = {
      running: true, images: { base: {} }, start: () => {}, destroy: async () => { calls.push("destroy"); },
      interceptOutboundHttp: async () => { if (o.attach === false) throw new Error("Network connection lost."); },
      setInactivityTimeout: async () => {},
      getTcpPort: () => ({ fetch: async (url: string) => {
        if (url.endsWith("/health")) return new Response("{}");
        if (o.dies) container.running = false;
        return o.fetch!();
      } }),
    };
    const ctx = { container, exports: { StorageGate: () => ({}) }, storage: fakeStorage(), blockConcurrencyWhile: async (f: () => Promise<void>) => f() };
    const it = new (MediaContainer as any)(ctx, {});
    return { calls, run: () => it.runExport({ exportId: "e", prefix: "p", planKey: "p/plan.json", inputs: [] }, 1) };
  }

  it("is left working, and is destroyed only once it has been out of reach too often", async () => {
    for (const o of [{ attach: false }, { fetch: throws }]) {
      const b = box(o);
      for (let i = 1; i < MAX_LOST; i++) expect(await b.run()).toEqual({ pending: true });
      expect(b.calls).toEqual([]);
      expect(await b.run()).toEqual({ ok: false, error: "unavailable" });
      expect(b.calls).toEqual(["destroy"]);
    }
  });

  it("forgets earlier failures once it answers", async () => {
    let n = 0;
    const b = box({ fetch: async () => { if (++n % 2) throw new Error("lost"); return new Response("{}", { status: 202 }); } });
    for (let i = 0; i < MAX_LOST * 3; i++) expect(await b.run()).toEqual({ pending: true });
    expect(b.calls).toEqual([]);
  });

  it("that has stopped is an ordinary failure at once", async () => {
    const b = box({ fetch: throws, dies: true });
    expect(await b.run()).toEqual({ ok: false, error: "ffmpeg_failed" });
    expect(b.calls).toEqual(["destroy"]);
  });
});

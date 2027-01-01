import { beforeEach, describe, expect, it } from "vitest";
import { LIMITS, assetPrefix, keys } from "@reelwright/media";
import { createApi } from "../src/api";
import { handleJob, MAX_ATTEMPTS } from "../src/consumer";
import { sweep } from "../src/sweep";
import { createDb } from "../src/supabase";
import { createStore } from "../src/r2";
import { P1, U1, U2, auth, makeWorld } from "./fakes";

let w: ReturnType<typeof makeWorld>;
let app: ReturnType<typeof createApi>;
beforeEach(() => { w = makeWorld(); app = createApi(() => w.deps, () => ["https://app.test"]); });
const call = (method: string, path: string, uid = U1, body?: unknown) =>
  app.request(path, { method, headers: auth(uid), ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}) });
const upload = (size = 10, filename = "a.mp4") => call("POST", `/api/projects/${P1}/uploads`, U1, { filename, contentType: "video/mp4", size });
const clip = (over: Record<string, unknown> = {}) => {
  const a = w.addAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" });
  Object.assign(a, over); return a;
};
const originalOf = (id: string) => keys.original(assetPrefix(U1, P1, id), "mp4");
const down = async () => { throw new Error("queue down"); };
const doc = (assetId: string, version: number, text: string, onTimeline = true) => ({ schemaVersion: 1, project: {
  version, music: null, captionStyle: {},
  tokens: [{ id: "t1", assetId, kind: "word", start: 0, end: 100, text }],
  sequence: onTimeline ? [{ id: "c1", assetId, firstTokenId: "t1", lastTokenId: "t1", removed: [] }] : [],
} });

describe("a queue that refuses", () => {
  it("the request still succeeds and the sweeper sends the job again", async () => {
    const a = clip(); w.objects.set(originalOf(a.id), 10);
    const good = w.deps.enqueue; w.deps.enqueue = down;
    expect((await call("POST", `/api/assets/${a.id}/complete`)).status).toBe(202);
    w.deps.enqueue = good; w.stale.add(w.jobs[0]!.id);
    await sweep(w.deps);
    expect(w.queue).toEqual([{ jobId: w.jobs[0]!.id }]);
  });
  it("a clip left uploaded with no job gets one", async () => {
    const a = clip({ status: "uploaded" }); w.stale.add(a.id);
    await sweep(w.deps);
    expect(w.jobs).toHaveLength(1);
    expect(w.queue).toHaveLength(1);
  });
});

describe("a killed consumer", () => {
  it("a second delivery does not run a job that is being run", async () => {
    const a = clip({ status: "uploaded" });
    const job = (await w.deps.db.createJobIfNone(a.id, U1))!;
    job.status = "running"; job.attempts = 1;
    expect(await handleJob({ jobId: job.id }, w.deps)).toBe("ack");
    expect(w.runs).toHaveLength(0);
  });
  it("after the last attempt the sweeper fails the job and its unfinished clip, but never a ready one", async () => {
    for (const status of ["processing", "ready"]) {
      const a = clip({ status });
      const job = (await w.deps.db.createJobIfNone(a.id, U1))!;
      job.status = "running"; job.attempts = MAX_ATTEMPTS; w.stale.add(job.id);
      await sweep(w.deps);
      expect(job.status).toBe(status === "ready" ? "done" : "failed");
      expect(a.status).toBe(status === "ready" ? "ready" : "failed");
    }
  });
});

describe("files", () => {
  it("one bad deletion does not hold up the others", async () => {
    w.objects.set("p/one", 1); w.objects.set("q/two", 1);
    w.deletions.push({ id: 1, prefix: "bad/" }, { id: 2, prefix: "q/" });
    const real = w.deps.storage.deletePrefix;
    w.deps.storage.deletePrefix = async (p) => { if (p === "bad/") throw new Error("no"); await real(p); };
    await sweep(w.deps);
    expect(w.deletions.map((x) => x.id)).toEqual([1]);
    expect([...w.objects.keys()]).toEqual(["p/one"]);
  });
  it("deletePrefix refuses anything wider than one folder", async () => {
    const store = createStore({ accountId: "a", bucketName: "b", accessKeyId: "k", secretAccessKey: "s", bucket: {} as R2Bucket });
    await expect(store.deletePrefix("")).rejects.toThrow("bad_prefix");
    await expect(store.deletePrefix(`u/${U1}/`)).rejects.toThrow("bad_prefix");
  });
  it("the upload link binds the size", async () => {
    const store = createStore({ accountId: "a", bucketName: "b", accessKeyId: "k", secretAccessKey: "s", bucket: {} as R2Bucket });
    const u = new URL(await store.presignPut("u/x/original.mp4", "video/mp4", 5, 60));
    expect(u.searchParams.get("X-Amz-SignedHeaders")).toBe("content-length;content-type;host");
  });
  it("a file swapped after it was accepted is not processed", async () => {
    const a = clip(); w.objects.set(originalOf(a.id), 10);
    await call("POST", `/api/assets/${a.id}/complete`);
    w.etags.set(originalOf(a.id), "other");
    expect(await handleJob({ jobId: w.jobs[0]!.id }, w.deps)).toBe("ack");
    expect(w.runs).toHaveLength(0);
    expect(a.status).toBe("failed");
  });
});

describe("limits", () => {
  it("parallel uploads cannot pass the quota", async () => {
    const rs = await Promise.all(Array.from({ length: 10 }, () => upload(LIMITS.maxUploadBytes)));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(LIMITS.maxUserStorageBytes / LIMITS.maxUploadBytes);
  });
  it("transcription and face finding stop at the daily limit; a refused duplicate costs nothing", async () => {
    const a = clip({ status: "ready", has_audio: true, duration_ms: LIMITS.maxTranscribeMsPerDay });
    const b = clip({ status: "ready", has_audio: true, duration_ms: 1000 });
    expect((await call("POST", `/api/assets/${a.id}/transcribe`)).status).toBe(202);
    expect((await call("POST", `/api/assets/${b.id}/transcribe`)).status).toBe(429);
    await call("POST", `/api/assets/${b.id}/faces`);
    await call("POST", `/api/assets/${b.id}/faces`);
    expect(w.spends.filter((x) => x.kind === "faces")).toHaveLength(1);
  });
  it("long filenames are cut between characters, and big bodies are refused", async () => {
    expect((await upload(10, "a".repeat(254) + "😀.mp4")).status).toBe(201);
    expect(Array.from(w.assets[0]!.filename)).toHaveLength(255);
    expect(w.assets[0]!.filename.endsWith("😀")).toBe(true);
    expect((await call("POST", `/api/projects/${P1}/uploads`, U1, "x".repeat(20_000))).status).toBe(413);
  });
});

describe("saving", () => {
  const put = (body: unknown, expectedVersion: number | null = null) => call("PUT", `/api/projects/${P1}/document`, U1, { expectedVersion, document: body });
  it("never passes on text the database cannot store", async () => {
    const a = clip({ status: "ready" });
    // Refusing it would stop every later save over one character nobody can see, so it is taken out instead.
    expect((await put(doc(a.id, 1, "a\u0000b\ud800c 😀"))).status).toBe(200);
    expect(JSON.stringify(w.documents[0]!.document)).toContain('"abc 😀"');
  });
  it("the same save twice succeeds; a different one is still a conflict", async () => {
    const a = clip({ status: "ready" });
    await put(doc(a.id, 1, "x"));
    expect((await put(doc(a.id, 1, "x"))).status).toBe(200);
    expect((await put(doc(a.id, 1, "y"))).status).toBe(409);
  });
});

describe("deleting", () => {
  it("a clip on the timeline is kept; leftover words are removed with the clip", async () => {
    const a = clip({ status: "ready" });
    w.documents.push({ project_id: P1, owner_id: U1, version: 1, document: doc(a.id, 1, "x") });
    expect((await call("DELETE", `/api/assets/${a.id}`)).status).toBe(409);
    w.documents[0]!.document = doc(a.id, 1, "x", false);
    expect(await (await call("DELETE", `/api/assets/${a.id}`)).json()).toEqual({ deleted: true, documentChanged: true });
    expect(w.assets).toHaveLength(0);
    expect(w.documents[0]).toMatchObject({ version: 2 });
  });
  it("someone else's clip is not found", async () => {
    const a = clip();
    expect((await call("DELETE", `/api/assets/${a.id}`, U2)).status).toBe(404);
    expect(w.assets).toHaveLength(1);
  });
  it("deleting the account needs the confirmation and only ever deletes the caller", async () => {
    expect((await call("DELETE", "/api/account")).status).toBe(400);
    expect((await call("DELETE", "/api/account", U2, { confirm: "delete" })).status).toBe(200);
    expect(w.deletedUsers).toEqual([U2]);
  });
});

describe("the database client", () => {
  const seen: { url: string; method: string }[] = [];
  const db = (status: number, body: unknown = []) => createDb("https://sb.test", "A", "S", (async (url: string, i?: RequestInit) => {
    seen.push({ url, method: i?.method ?? "GET" }); return new Response(JSON.stringify(body), { status });
  }) as typeof fetch);
  it("a duplicate transcript is aimed at the asset, and an auth outage is a 503", async () => {
    expect(await db(200).createTranscript({} as never)).toBe("exists");
    expect(seen.at(-1)!.url).toContain("transcripts?on_conflict=asset_id");
    await expect(db(503).verifyUser("t")).rejects.toThrow("auth_unavailable");
    w.deps.verifyUser = db(429).verifyUser;
    expect((await call("GET", "/api/results")).status).toBe(503);
  });
});

describe("export files (section 3)", () => {
  const exportRow = async (over: Record<string, unknown>) => {
    const row = (await w.deps.db.createExportIfNone({ projectId: P1, ownerId: U1, docVersion: 1, document: {}, ratio: "9:16" }))!;
    Object.assign(w.exportRows.find((x) => x.id === row.id)!, over);
    return row.id;
  };
  it("the sweeper asks for retention: an hour for superseded files, a week for failed ones", async () => {
    await sweep(w.deps);
    expect(w.prunes).toEqual([{ superseded: new Date(w.deps.now() - LIMITS.playbackTtlSec * 1000).toISOString(), failed: new Date(w.deps.now() - 7 * 86_400_000).toISOString(), limit: 20 }]);
  });
  it("an export whose files were removed gives no links", async () => {
    const id = await exportRow({ status: "done", files_removed_at: "2026-12-26T00:00:00Z" });
    const r = await call("GET", `/api/exports/${id}/downloads`);
    expect(r.status).toBe(410);
    expect(await r.json()).toEqual({ error: "files_removed" });
  });
  it("a failed export whose files were cleared cannot be tried again, and costs nothing", async () => {
    const id = await exportRow({ status: "failed", files_removed_at: "2026-12-26T00:00:00Z" });
    const r = await call("POST", `/api/exports/${id}/retry`);
    expect(r.status).toBe(410);
    expect(await r.json()).toEqual({ error: "export_expired" });
    expect(w.spends).toHaveLength(0);
    expect(await w.deps.db.requeueFailedExport(id, 0)).toBeNull();
  });
  it("a finished clip records the size of what was made from it", async () => {
    const a = clip({ status: "uploaded" });
    const p = assetPrefix(U1, P1, a.id);
    w.objects.set(originalOf(a.id), 10); a.source_etag = "etag-10";
    for (const [k, n] of [[keys.proxy(p), 100], [keys.audio(p), 20], [keys.waveform(p), 3]] as const) w.objects.set(k, n);
    const job = (await w.deps.db.createJobIfNone(a.id, U1))!;
    w.deps.runMedia = async () => ({ ok: true as const, info: { durationMs: 1000, width: 2, height: 2, fps: 30, hasAudio: true, rotation: 0, videoCodec: "h264", audioCodec: "aac" }, outputs: { proxyKey: keys.proxy(p), audioKey: keys.audio(p), waveformKey: keys.waveform(p) } });
    await handleJob({ jobId: job.id }, w.deps);
    expect(a).toMatchObject({ status: "ready", derived_bytes: 123 });
  });
  it("storage not answering before a run is a storage failure, not FFmpeg's", async () => {
    const a = clip({ status: "uploaded", source_etag: "e" });
    const job = (await w.deps.db.createJobIfNone(a.id, U1))!;
    w.deps.storage.head = async () => { throw new Error("r2 down"); };
    expect(await handleJob({ jobId: job.id }, w.deps)).toBe("retry");
    expect(job).toMatchObject({ status: "queued", error: "storage_failed" });
    expect(w.runs).toHaveLength(0);
  });
});

describe("face search over parts of a long recording", () => {
  const ask = (id: string, body?: object) => call("POST", `/api/assets/${id}/faces`, U1, body);
  const long = () => clip({ status: "ready", has_audio: true, duration_ms: 3_600_000 });
  it("refuses to search an hour at once, and keeps the parts asked for on the job", async () => {
    const a = long();
    expect((await ask(a.id)).status).toBe(422);
    expect((await ask(a.id, { ranges: [[0, 1_500_000]] })).status).toBe(422);
    expect((await ask(a.id, { ranges: [[60_000, 30_000]] })).status).toBe(400);
    expect((await ask(a.id, { ranges: [[0, 4_000_000]] })).status).toBe(400);
    expect((await ask(a.id, { ranges: [[60_000, 90_000], [600_000, 660_000]] })).status).toBe(202);
    expect(w.jobs.at(-1)!.params).toEqual({ ranges: [[60_000, 90_000], [600_000, 660_000]] });
  });
});

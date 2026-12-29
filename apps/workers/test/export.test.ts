import { beforeEach, describe, expect, it } from "vitest";
import { buildTokens, createClip, emptyProject, parseDocument, parseExportPlan, renderKey, setPublish, type Project } from "@reelwright/core";
import { assetPrefix, exportPrefix, keys, type ExportRunResult } from "@reelwright/media";
import { createApi } from "../src/api";
import { EXPORT_MAX_ATTEMPTS, handleExport } from "../src/export";
import { P1, P2, U1, U2, auth, makeWorld } from "./fakes";

let w: ReturnType<typeof makeWorld>;
let assetId: string;
const api = () => createApi(() => w.deps, () => []);
const call = (method: string, path: string, uid: string | null, body?: unknown) =>
  api().request(path, { method, headers: uid ? auth(uid) : { "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const json = async (r: Response) => (await r.json()) as Record<string, unknown>;

const doc = (version: number, style: Record<string, unknown> = {}) => {
  const tokens = buildTokens({ assetId, words: [["Hello", 300, 700], ["there,", 700, 1000], ["friend.", 1000, 1500]].map(([text, startMs, endMs]) => ({ text: text as string, startMs: startMs as number, endMs: endMs as number })), durationMs: 2000 });
  let p: Project = { ...emptyProject(), version, tokens, captionStyle: style };
  p = createClip(p, { id: "c1", firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id });
  return { schemaVersion: 1, project: p };
};
const setDoc = (version: number, style: Record<string, unknown> = {}) => {
  const row = w.documents.find((d) => d.project_id === P1);
  if (row) { row.version = version; row.document = doc(version, style); } else w.documents.push({ project_id: P1, owner_id: U1, version, document: doc(version, style) });
};
const okRun = (prefix: string): ExportRunResult => {
  w.objects.set(keys.exportVideo(prefix), 123_456);
  return { ok: true, info: { durationMs: 2000, frames: 60, bytes: 123_456 }, outputs: { videoKey: keys.exportVideo(prefix) } };
};
const start = async (uid = U1, body?: unknown) => call("POST", `/api/projects/${P1}/exports`, uid, body);
const startOk = async () => (await json(await start())).exportId as string;

beforeEach(async () => {
  w = makeWorld();
  const a = w.addAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" });
  await w.deps.db.updateAsset(a.id, { status: "ready", duration_ms: 2000 });
  assetId = a.id;
  setDoc(3);
});

describe("auth", () => {
  it("every export route needs a verified user", async () => {
    for (const [m, p] of [["POST", `/api/projects/${P1}/exports`], ["GET", `/api/projects/${P1}/exports`], ["POST", `/api/exports/${P1}/retry`], ["GET", `/api/exports/${P1}/downloads`]] as const) {
      expect((await call(m, p, null)).status).toBe(401);
    }
  });
});

describe("POST /api/projects/:id/exports", () => {
  it("queues one export with a snapshot of the saved document", async () => {
    const r = await start(U1, { expectedVersion: 3 });
    expect(r.status).toBe(202);
    const b = await json(r);
    expect(w.exportRows).toHaveLength(1);
    expect(w.exportRows[0]).toMatchObject({ id: b.exportId, project_id: P1, owner_id: U1, status: "queued", doc_version: 3 });
    expect(w.exportRows[0]!.document).toEqual(doc(3));
    expect(w.queue).toEqual([{ exportId: b.exportId }]);
  });
  it("needs a signed-in owner; somebody else's project is the same 404 as a missing one", async () => {
    expect((await call("POST", `/api/projects/${P1}/exports`, null)).status).toBe(401);
    expect((await start(U2)).status).toBe(404);
    expect((await call("POST", `/api/projects/${P2}/exports`, U1)).status).toBe(404);
    expect((await call("POST", "/api/projects/not-a-uuid/exports", U1)).status).toBe(404);
    expect(w.exportRows).toHaveLength(0);
    expect(w.queue).toHaveLength(0);
  });
  it("refuses with a clear code and queues nothing", async () => {
    w.documents.length = 0;
    expect(await json(await start())).toEqual({ error: "no_document" });
    setDoc(3);
    expect(await json(await start(U1, { expectedVersion: 2 }))).toEqual({ error: "document_changed", version: 3 });
    expect((await start(U1, { expectedVersion: -1 })).status).toBe(400);
    expect((await start(U1, { expectedVersion: "3" })).status).toBe(400);
    expect((await start(U1, [])).status).toBe(400);
    w.assets[0]!.status = "processing";
    expect(await json(await start())).toEqual({ error: "asset_not_ready" });
    w.assets[0]!.status = "ready";
    const empty = doc(3); (empty.project as Project).sequence = [];
    w.documents[0]!.document = empty;
    const r = await start();
    expect([r.status, await json(r)]).toEqual([422, { error: "empty" }]);
    expect(w.exportRows).toHaveLength(0);
    expect(w.queue).toHaveLength(0);
  });
  it("a clip from another project, or another owner, can never be rendered", async () => {
    w.assets[0]!.project_id = P2;
    expect(await json(await start())).toEqual({ error: "asset_not_ready" });
  });
  it("one live export per project: a second press does not start a second render", async () => {
    expect((await start()).status).toBe(202);
    const r = await start();
    expect([r.status, await json(r)]).toEqual([409, { error: "already_running" }]);
    expect(w.queue).toHaveLength(1);
  });
});

describe("GET exports, retry, downloads", () => {
  it("lists the owner's exports without the snapshot; others get 404", async () => {
    const id = await startOk();
    const r = await call("GET", `/api/projects/${P1}/exports`, U1);
    const b = (await json(r)) as { exports: Array<Record<string, unknown>> };
    expect(b.exports).toHaveLength(1);
    expect(b.exports[0]).toMatchObject({ id, status: "queued", error: null, docVersion: 3 });
    expect(JSON.stringify(b)).not.toContain("document");
    expect((await call("GET", `/api/projects/${P1}/exports`, U2)).status).toBe(404);
  });

  it("retry only works on a failed export, only for its owner, and only when nothing else is live", async () => {
    const id = await startOk();
    const notFailed = await call("POST", `/api/exports/${id}/retry`, U1); // still queued
    expect(notFailed.status).toBe(409);
    expect(await notFailed.json()).toEqual({ error: "not_failed" });
    w.exportRows[0]!.status = "failed"; w.exportRows[0]!.error = "ffmpeg_failed"; w.exportRows[0]!.attempts = 3;
    expect((await call("POST", `/api/exports/${id}/retry`, U2)).status).toBe(404);
    expect((await call("POST", `/api/exports/nope/retry`, U1)).status).toBe(404);
    w.queue.length = 0;
    const r = await call("POST", `/api/exports/${id}/retry`, U1);
    expect(r.status).toBe(202);
    expect(w.exportRows[0]).toMatchObject({ status: "queued", error: null, attempts: 3, attempt_base: 3 });
    expect(w.exportRows[0]!.document).toEqual(doc(3)); // the same snapshot
    expect(w.queue).toEqual([{ exportId: id }]);
    // Twice in a row: the second finds it no longer failed.
    expect((await call("POST", `/api/exports/${id}/retry`, U1)).status).toBe(409);
  });
  it("retry is refused while a newer export of the project is live", async () => {
    const id = await startOk();
    w.exportRows[0]!.status = "failed";
    expect((await start()).status).toBe(202); // a fresh export
    w.queue.length = 0;
    const r = await call("POST", `/api/exports/${id}/retry`, U1);
    expect([r.status, await json(r)]).toEqual([409, { error: "already_running" }]);
    expect(w.queue).toHaveLength(0);
  });

  it("downloads: only when done, only the three files of that export, saved under fixed names", async () => {
    const id = await startOk();
    expect((await call("GET", `/api/exports/${id}/downloads`, U1)).status).toBe(409);
    w.exportRows[0]!.status = "done";
    expect((await call("GET", `/api/exports/${id}/downloads`, U2)).status).toBe(404);
    const r = await call("GET", `/api/exports/${id}/downloads`, U1);
    expect(r.status).toBe(200);
    const b = await json(r);
    const prefix = exportPrefix(U1, P1, id);
    expect(w.signed.map((s) => s.key).sort()).toEqual([keys.exportSrt(prefix), keys.exportVideo(prefix), keys.exportVtt(prefix)].sort());
    expect(w.signed.every((s) => s.op === "get" && s.ttl === 3600)).toBe(true);
    expect(String(b.videoUrl)).toContain("name=reelwright-export.mp4");
  });
});

describe("downloads also tell what the finished file measures (Session 16)", () => {
  const readyExport = async () => { const id = await startOk(); w.exportRows[0]!.status = "done"; return id; };
  const put = (id: string, body: unknown) => w.blobs.set(keys.exportLoudness(exportPrefix(U1, P1, id)), new TextEncoder().encode(typeof body === "string" ? body : JSON.stringify(body)));
  const good = { v: 1, silent: false, integratedLufs: -14.2, truePeakDb: -1.7, lra: 5, targetLufs: -14, targetPeakDb: -1.5 };

  it("returns the report the container wrote, and signs no new file for it", async () => {
    const id = await readyExport();
    put(id, good);
    const b = await json(await call("GET", `/api/exports/${id}/downloads`, U1));
    expect(b.loudness).toEqual(good);
    expect(w.signed.map((s) => s.key).sort()).toEqual([keys.exportSrt(exportPrefix(U1, P1, id)), keys.exportVideo(exportPrefix(U1, P1, id)), keys.exportVtt(exportPrefix(U1, P1, id))].sort());
  });
  it("says 'silent' when the exporter found no sound", async () => {
    const id = await readyExport();
    put(id, { v: 1, silent: true });
    expect((await json(await call("GET", `/api/exports/${id}/downloads`, U1))).loudness).toEqual({ v: 1, silent: true });
  });
  it("is null when there is no report (an export from before this session), and the links still work", async () => {
    const id = await readyExport();
    const r = await call("GET", `/api/exports/${id}/downloads`, U1);
    const b = await json(r);
    expect(r.status).toBe(200);
    expect(b.loudness).toBeNull();
    expect(String(b.videoUrl)).toContain("name=reelwright-export.mp4");
  });
  it.each([
    ["not JSON", "not json {"],
    ["wrong version", { ...good, v: 2 }],
    ["a text where a number belongs", { ...good, integratedLufs: "-14" }],
    ["a number out of any real range", { ...good, truePeakDb: 9000 }],
    ["a missing field", { v: 1, silent: false, integratedLufs: -14 }],
    ["an array", [good]],
  ])("a damaged report is never passed on to the browser: %s", async (_n, body) => {
    const id = await readyExport();
    put(id, body);
    const r = await call("GET", `/api/exports/${id}/downloads`, U1);
    expect(r.status).toBe(200);
    expect((await json(r)).loudness).toBeNull();
  });
  it("another user still cannot read it", async () => {
    const id = await readyExport();
    put(id, good);
    expect((await call("GET", `/api/exports/${id}/downloads`, U2)).status).toBe(404);
  });
});

describe("the API checks ownership itself, even if the database layer wrongly returned another user's row", () => {
  it("downloads, retry and list refuse a row that is not the caller's", async () => {
    const id = await startOk();
    w.exportRows[0]!.status = "failed";
    const realUserExport = w.deps.db.userExport;
    const realUserExports = w.deps.db.userExports;
    // A broken row-level security: it hands back U1's export to anybody.
    w.deps.db.userExport = async (_t, eid) => realUserExport(`tok-${U1}`, eid);
    w.deps.db.userExports = async (_t, pid, n) => realUserExports(`tok-${U1}`, pid, n);
    expect((await call("POST", `/api/exports/${id}/retry`, U2)).status).toBe(404);
    w.exportRows[0]!.status = "done";
    expect((await call("GET", `/api/exports/${id}/downloads`, U2)).status).toBe(404);
    expect(w.signed).toHaveLength(0);
    expect(w.exportRows[0]!.status).toBe("done");
  });
});

describe("export consumer", () => {
  let id: string;
  beforeEach(async () => { id = await startOk(); });

  it("success: sends the container ids-derived keys only, stores plan + SRT + VTT, marks done", async () => {
    w.setExportRunner(async (r) => okRun(r.prefix));
    expect(await handleExport({ exportId: id }, w.deps)).toBe("ack");
    const prefix = exportPrefix(U1, P1, id);
    expect(w.exportRuns).toEqual([{
      exportId: id, prefix, planKey: keys.exportPlan(prefix),
      inputs: [{ assetId, key: keys.original(assetPrefix(U1, P1, assetId), "mp4") }],
    }]);
    expect(w.exportRows[0]).toMatchObject({ status: "done", error: null, attempts: 1, duration_ms: 2000, video_bytes: 123_456 });
    const plan = JSON.parse(new TextDecoder().decode(w.blobs.get(keys.exportPlan(prefix))!));
    const parsed = parseExportPlan(plan);
    expect(parsed.ok).toBe(true);
    const srt = new TextDecoder().decode(w.blobs.get(keys.exportSrt(prefix))!);
    expect(srt).toMatch(/^1\n00:00:00,300 --> 00:00:01,\d{3}\n/);
    expect(new TextDecoder().decode(w.blobs.get(keys.exportVtt(prefix))!).startsWith("WEBVTT\n\n00:00:00.300 --> ")).toBe(true);
  });

  it("renders the SNAPSHOT: editing the project after pressing Export changes nothing", async () => {
    setDoc(4, { templateId: "boxed-word" });
    w.setExportRunner(async (r) => okRun(r.prefix));
    await handleExport({ exportId: id }, w.deps);
    const plan = JSON.parse(new TextDecoder().decode(w.blobs.get(keys.exportPlan(exportPrefix(U1, P1, id)))!));
    expect(plan.captionStyle).toEqual({});
  });

  it("transient failures retry, then fail for good after the last attempt, with the reason kept", async () => {
    w.setExportRunner(async () => ({ ok: false, error: "ffmpeg_failed" }));
    for (let i = 1; i < EXPORT_MAX_ATTEMPTS; i++) {
      expect(await handleExport({ exportId: id }, w.deps)).toBe("retry");
      expect(w.exportRows[0]).toMatchObject({ status: "queued", error: "ffmpeg_failed", attempts: i });
    }
    expect(await handleExport({ exportId: id }, w.deps)).toBe("ack");
    expect(w.exportRows[0]).toMatchObject({ status: "failed", error: "ffmpeg_failed", attempts: EXPORT_MAX_ATTEMPTS });
    expect(w.exportRows[0]!.finished_at).not.toBeNull();
  });
  it("failures a second try cannot fix fail at once", async () => {
    for (const error of ["plan_invalid", "font_failed", "timeout"] as const) {
      w.exportRows[0]!.status = "queued"; w.exportRows[0]!.attempts = 0;
      w.setExportRunner(async () => ({ ok: false, error }));
      expect(await handleExport({ exportId: id }, w.deps)).toBe("ack");
      expect(w.exportRows[0]).toMatchObject({ status: "failed", error, attempts: 1 });
    }
  });
  it("a crashed container, a failed input fetch and a storage outage are transient", async () => {
    w.setExportRunner(async () => { throw new Error("container_not_healthy"); });
    expect(await handleExport({ exportId: id }, w.deps)).toBe("retry");
    expect(w.exportRows[0]!.error).toBe("ffmpeg_failed");
    w.setExportRunner(async () => ({ ok: false, error: "input_failed" }));
    expect(await handleExport({ exportId: id }, w.deps)).toBe("retry");
    w.failStoragePuts(true);
    expect(await handleExport({ exportId: id }, w.deps)).toBe("ack"); // third attempt
    expect(w.exportRows[0]).toMatchObject({ status: "failed", error: "storage_failed" });
  });
  it("retry then success ends done", async () => {
    let n = 0;
    w.setExportRunner(async (r) => (++n === 1 ? { ok: false, error: "ffmpeg_failed" } : okRun(r.prefix)));
    expect(await handleExport({ exportId: id }, w.deps)).toBe("retry");
    expect(await handleExport({ exportId: id }, w.deps)).toBe("ack");
    expect(w.exportRows[0]).toMatchObject({ status: "done", attempts: 2 });
  });
  it("a container that says ok but left no file is not believed", async () => {
    w.setExportRunner(async (r) => ({ ok: true, info: { durationMs: 1, frames: 1, bytes: 1 }, outputs: { videoKey: keys.exportVideo(r.prefix) } }));
    expect(await handleExport({ exportId: id }, w.deps)).toBe("retry");
    expect(w.exportRows[0]!.error).toBe("output_failed");
  });
  it("a container that names some other key as its output is not believed either", async () => {
    w.objects.set("u/x/y/z/export.mp4", 10);
    w.setExportRunner(async () => ({ ok: true, info: { durationMs: 1, frames: 1, bytes: 10 }, outputs: { videoKey: "u/x/y/z/export.mp4" } }));
    expect(await handleExport({ exportId: id }, w.deps)).toBe("retry");
    expect(w.exportRows[0]!.error).toBe("output_failed");
  });
  it("an asset that is gone or not ready fails at once and the container is never started", async () => {
    w.assets[0]!.status = "failed";
    expect(await handleExport({ exportId: id }, w.deps)).toBe("ack");
    expect(w.exportRows[0]).toMatchObject({ status: "failed", error: "asset_not_ready" });
    expect(w.exportRuns).toHaveLength(0);
    expect(w.writes).toHaveLength(0);
  });
  it("a snapshot that names another owner's clip fails the same way", async () => {
    w.assets[0]!.owner_id = U2;
    expect(await handleExport({ exportId: id }, w.deps)).toBe("ack");
    expect(w.exportRows[0]!.error).toBe("asset_not_ready");
    expect(w.exportRuns).toHaveLength(0);
  });
  it("a damaged snapshot fails as an invalid project", async () => {
    w.exportRows[0]!.document = { schemaVersion: 9 };
    expect(await handleExport({ exportId: id }, w.deps)).toBe("ack");
    expect(w.exportRows[0]!.error).toBe("invalid_project");
  });
  it("duplicate delivery of a finished or failed export, and unknown ids, run nothing", async () => {
    w.setExportRunner(async (r) => okRun(r.prefix));
    await handleExport({ exportId: id }, w.deps);
    expect(await handleExport({ exportId: id }, w.deps)).toBe("ack");
    expect(w.exportRuns).toHaveLength(1);
    expect(await handleExport({ exportId: "00000000-0000-4000-8000-000000000999" }, w.deps)).toBe("ack");
    w.exportRows[0]!.status = "failed";
    expect(await handleExport({ exportId: id }, w.deps)).toBe("ack");
    expect(w.exportRuns).toHaveLength(1);
  });
});

describe("output shapes (Session 17)", () => {
  const planOf = (id: string) => JSON.parse(new TextDecoder().decode(w.blobs.get(keys.exportPlan(exportPrefix(U1, P1, id)))!)) as { width: number; height: number; captionStyle: unknown };
  const run = async (body?: unknown) => {
    const r = await start(U1, body);
    expect(r.status).toBe(202);
    const id = (await json(r)).exportId as string;
    w.setExportRunner(async (x) => okRun(x.prefix));
    await handleExport({ exportId: id }, w.deps);
    return id;
  };
  const style = { templateId: "boxed-word", box: { cx: 0.5, cy: 0.5, w: 0.8 }, boxes: { "1:1": { cx: 0.5, cy: 0.3, w: 0.7 } } };

  it("no ratio is 9:16, with the style stored as it was", async () => {
    setDoc(3, style);
    const id = await run();
    expect(w.exportRows[0]!.ratio).toBe("9:16");
    expect(planOf(id)).toMatchObject({ width: 1080, height: 1920, captionStyle: style });
  });
  it("renders the asked shape with that shape's caption box, lists it, and names the downloads after it", async () => {
    setDoc(3, style);
    const square = await run({ ratio: "1:1", expectedVersion: 3 });
    expect(planOf(square)).toMatchObject({ width: 1080, height: 1080, captionStyle: { templateId: "boxed-word", box: style.boxes["1:1"] } });
    const tall = await run({ ratio: "4:5" });
    expect(planOf(tall)).toMatchObject({ height: 1350, captionStyle: { box: style.box } });
    const list = (await json(await call("GET", `/api/projects/${P1}/exports`, U1))).exports as Array<{ id: string; ratio: string }>;
    expect(list.map((e) => e.ratio)).toEqual(["4:5", "1:1"]);
    const b = await json(await call("GET", `/api/exports/${square}/downloads`, U1));
    for (const [url, name] of [[b.videoUrl, "export-1x1.mp4"], [b.srtUrl, "captions-1x1.srt"], [b.vttUrl, "captions-1x1.vtt"]]) expect(String(url)).toContain(`name=reelwright-${name}`);
  });
  it("refuses a shape that is not one of the three, and queues nothing", async () => {
    for (const ratio of ["16:9", "", 1, null]) expect((await start(U1, { ratio })).status).toBe(400);
    expect(w.exportRows).toHaveLength(0);
    expect(w.queue).toHaveLength(0);
  });
});

describe("downloads also say what the video was made from (Session 26)", () => {
  const load = () => { const r = parseDocument(w.documents[0]!.document); if (!r.ok) throw new Error(r.reason); return r.project; };
  const downloads = async (id: string) => json(await call("GET", `/api/exports/${id}/downloads`, U1));

  it("matches the project after the post details are edited, and not after the captions are", async () => {
    const id = await startOk();
    w.exportRows[0]!.status = "done";
    const key = (await downloads(id)).renderKey;
    expect(key).toBe(renderKey(load()));
    setDoc(4);
    expect(renderKey(setPublish(load(), { caption: "New words for the post" }))).toBe(key);
    setDoc(5, { templateId: "first-pop" });
    expect(renderKey(load())).not.toBe(key);
    expect((await downloads(id)).renderKey).toBe(key); // still what was rendered
  });
  it("is null for a Hook lab opening, and when the snapshot cannot be read", async () => {
    const id = await startOk();
    w.exportRows[0]!.status = "done";
    w.exportRows[0]!.document = { schemaVersion: 1, project: "damaged" };
    const b = await downloads(id);
    expect(b.renderKey).toBeNull();
    expect(b.videoUrl).toBeTruthy();
    w.exportRows[0]!.document = doc(3);
    w.exportRows[0]!.opening = "command";
    expect((await downloads(id)).renderKey).toBeNull();
  });
});

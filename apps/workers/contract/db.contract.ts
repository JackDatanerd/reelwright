/**
 * The Worker's real database client and queue handlers against a real database API. The unit tests use a fake `Db`,
 * which cannot know what PostgREST does with a request: that is how a claim that was reported lost, and an empty
 * update that matched nothing, shipped and left every job unable to finish. Storage and containers are faked here.
 */
import { documentAssetIds, emptyProject, serializeDocument, type Project } from "@reelwright/core";
import { LIMITS, exportPrefix, keys } from "@reelwright/media";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handleJob } from "../src/consumer";
import type { Deps } from "../src/env";
import { handleExport } from "../src/export";
import { createDb } from "../src/supabase";
import { migratedDb } from "../../../packages/db-tests/src/migrated";
import { differences, fingerprintOf, type Fingerprint } from "../../../packages/db-tests/src/schema";
import { sweep } from "../src/sweep";
import { api, jwt, restFetch, sql, sqlLater, startStack } from "./stack";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const service = jwt({ role: "service_role" }), tokenA = jwt({ role: "authenticated", sub: A }), tokenB = jwt({ role: "authenticated", sub: B });

const real = createDb("http://supabase.test", "anon", service, ((u: string, i?: RequestInit) => restFetch(String(u).replace("http://supabase.test", api), i)) as typeof fetch);
// Every method that is called is noted, so that a new one cannot be added without being tried here.
const called = new Set<string>();
const db = new Proxy(real, { get: (t, name: string) => { called.add(name); return t[name as keyof typeof t]; } });

/** The browser's own requests: its token, the database's rules. */
async function web(token: string, path: string, method = "GET", body?: unknown) {
  const r = await fetch(`${api}/${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", prefer: "return=representation" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: (await r.json().catch(() => null)) as never };
}

let stop: () => void;
beforeAll(async () => {
  stop = await startStack();
  sql(`insert into auth.users (id) values ('${A}'), ('${B}')`);
});
afterAll(() => stop?.());

let queue: { jobId?: string; exportId?: string; cont?: boolean }[] = [];
let replies: unknown[] = []; // what the container answers, in order
let words: { text: string; startMs: number; endMs: number; type: "word" }[] = [];
const deps = {
  db, now: () => Date.now(),
  enqueue: async (m: never) => { queue.push(m); },
  stopTask: async () => {},
  storage: {
    head: async () => ({ size: 10, etag: "e" }), getBytes: async (key: string) => (key.endsWith(".m4a") ? new Uint8Array(4) : null),
    putBytes: async () => {}, delete: async () => {}, deletePrefix: async () => {}, list: async () => ({ objects: [], more: false }), presignGet: async () => "", presignPut: async () => "",
  },
  runMedia: async () => replies.shift(), runExport: async () => replies.shift(), runFaces: async () => replies.shift(),
  transcriber: { transcribe: async () => ({ provider: "p", model: "m", language: "en", words, audioEvents: [], warnings: [], raw: {} }) },
} as unknown as Deps;

/** Delivers everything on the queue, continuations included. */
async function drain() {
  for (let i = 0; queue.length && i < 20; i++) {
    const m = queue.shift()!;
    await (m.exportId ? handleExport(m as never, deps) : handleJob(m as never, deps));
  }
}

let project = "", asset = "";
const newProject = () => sql(`insert into public.projects (owner_id, name) values ('${A}', 'p') returning id`);
const newAsset = (status: string, extra = "") => sql(`insert into public.assets (project_id, owner_id, filename, content_type, size_bytes, ext, status, has_audio, duration_ms)
  values ('${project}', '${A}', 'a.mp4', 'video/mp4', 5, 'mp4', '${status}', true, 4000) returning id${extra}`);
beforeEach(() => {
  sql("delete from public.projects");
  sql("delete from public.storage_deletions");
  queue = []; replies = []; words = [];
  project = newProject();
  asset = newAsset("ready");
});

const jobState = (id: string) => sql(`select status || ' ' || attempts || ' ' || coalesce(error, '-') from public.jobs where id = '${id}'`);
const anyLanguage = { mainLanguage: null, secondaryLanguages: [] };
const media = { ok: true, info: { durationMs: 4000, width: 10, height: 10, fps: 30, hasAudio: false } };
const script = (assetId: string, version: number): Project => ({
  ...emptyProject(), version,
  tokens: [{ id: "w0", assetId, kind: "word", start: 0, end: 1000, text: "hello" }, { id: "w1", assetId, kind: "word", start: 1000, end: 2000, text: "there" }],
  sequence: [{ id: "c1", assetId, firstTokenId: "w0", lastTokenId: "w1", removed: [] }],
});

describe("background work finishes", () => {
  it("processes a clip whose container takes longer than one delivery", async () => {
    sql(`update public.assets set status = 'uploaded' where id = '${asset}'`);
    const job = (await db.createJobIfNone(asset, A))!;
    replies = [{ pending: true }, { pending: true }, media];
    queue = [{ jobId: job.id }];
    await drain();
    expect(jobState(job.id)).toBe("done 1 -");
    expect(sql(`select status from public.assets where id = '${asset}'`)).toBe("ready");
  });

  it("finds faces over several deliveries", async () => {
    const job = (await db.createJobIfNone(asset, A, "faces"))!;
    replies = [{ pending: true }, { ok: true }];
    queue = [{ jobId: job.id }];
    await drain();
    expect(jobState(job.id)).toBe("done 1 -");
  });

  it("transcribes, and records the cost of an answer with no speech too", async () => {
    sql("delete from public.usage_log");
    words = [{ text: "hello", startMs: 0, endMs: 500, type: "word" }];
    const job = (await db.createJobIfNone(asset, A, "transcribe", anyLanguage))!;
    await handleJob({ jobId: job.id }, deps);
    expect(jobState(job.id)).toBe("done 1 -");
    expect((await db.userTranscript(tokenA, asset))?.audio_ms).toBe(4000);

    asset = newAsset("ready");
    words = [];
    const silent = (await db.createJobIfNone(asset, A, "transcribe", anyLanguage))!;
    await handleJob({ jobId: silent.id }, deps);
    expect(jobState(silent.id)).toBe("failed 1 no_speech");
    expect(sql("select count(*) from public.usage_log where kind = 'transcribe' and duration_ms = 4000")).toBe("2");
  });

  it("renders an export, and keeps what results will need", async () => {
    const created = (await db.createExportIfNone({ projectId: project, ownerId: A, docVersion: 1, document: serializeDocument(script(asset, 1)), ratio: "9:16" }))!;
    const outputs = { videoKey: keys.exportVideo(exportPrefix(A, project, created.id)) };
    replies = [{ pending: true }, { ok: true, outputs, info: { durationMs: 2000 } }];
    queue = [{ exportId: created.id }];
    await drain();
    expect(sql(`select status || ' ' || coalesce(error, '-') || ' ' || (results_meta -> 'features' is not null) from public.exports where id = '${created.id}'`)).toBe("done - true");
  });

  it("passes the wait on once, and keeps what an export was paid from", async () => {
    const made = (await db.createExportIfNone({ projectId: project, ownerId: A, docVersion: 1, document: serializeDocument(script(asset, 1)), ratio: "9:16", spendId: "11111111-1111-4111-8111-111111111111" }))!;
    expect(await db.startContainerWork("exports", made.id, 0, new Date(0).toISOString(), new Date().toISOString(), 20, 3)).toBe("claimed");
    expect(await db.passOn("exports", made.id, 1, 0)).toBe(true);
    expect(await db.passOn("exports", made.id, 1, 0)).toBe(false);
    expect((await db.getExport(made.id))?.hop).toBe(1);
    expect(await db.assetInLiveExport(asset)).toBe(true);
    expect(await db.deleteAsset(asset)).toBe("in_use");
    const stale = await db.staleExports(new Date().toISOString(), new Date(Date.now() + 60_000).toISOString(), 5);
    expect(stale).toEqual([{ id: made.id, status: "running", attempts: 1, attempt_base: 0, spend_id: "11111111-1111-4111-8111-111111111111" }]);
  });

  it("the sweeper gives a dead delivery's job to a new one", async () => {
    sql(`update public.assets set status = 'uploaded' where id = '${asset}'`);
    const job = (await db.createJobIfNone(asset, A))!;
    expect(await db.claimJob(job.id, 0, new Date(Date.now() - 1000).toISOString(), new Date().toISOString())).toBe(true);
    const later = { ...deps, now: () => Date.now() + (LIMITS.runningLeaseSec + 60) * 1000 };
    await sweep(later);
    expect(jobState(job.id)).toContain("queued 1");
    replies = [media];
    await drain();
    expect(jobState(job.id)).toBe("done 2 -");
  });
});

describe("room for containers", () => {
  const start = (id: string, max: number, per: number, table: "jobs" | "exports" = "jobs") =>
    db.startContainerWork(table, id, 0, new Date(Date.now() - 60_000).toISOString(), new Date().toISOString(), max, per);
  const queued = async () => (await db.createJobIfNone(newAsset("uploaded"), A))!.id;

  it("claims only while there is room, in all and for its owner", async () => {
    sql("delete from public.projects"); project = newProject();
    const one = await queued(), two = await queued();
    expect(await start(one, 5, 1)).toBe("claimed");
    expect(await start(one, 5, 1)).toBe("taken");
    expect(await start(two, 5, 1)).toBe("full");
    expect(await start(two, 1, 5)).toBe("full");
    const made = (await db.createExportIfNone({ projectId: project, ownerId: A, docVersion: 1, document: serializeDocument(emptyProject()), ratio: "9:16" }))!;
    expect(await start(made.id, 5, 1, "exports")).toBe("full");
    expect(await start(made.id, 5, 2, "exports")).toBe("full"); // the second place is for the job that has waited longer
    expect(await start(two, 5, 2)).toBe("claimed");
    expect(sql(`select waiting_since is not null from public.jobs where id = '${two}'`)).toBe("t");
    expect(await start(made.id, 5, 3, "exports")).toBe("claimed");
    const three = await queued();
    expect(await start(three, 5, 3)).toBe("full");
    expect(jobState(three)).toBe("queued 0 -");
    expect(await db.passOn("jobs", three, 0, 0, "queued")).toBe(true);
    expect(await db.passOn("jobs", three, 0, 0, "queued")).toBe(false);
  });

  it("gives the last place to only one of two claims at once", async () => {
    sql("delete from public.projects"); project = newProject();
    const ids = [await queued(), await queued()];
    expect((await Promise.all(ids.map((id) => start(id, 1, 5)))).sort()).toEqual(["claimed", "full"]);
  });
});

describe("two writers at once", () => {
  const stored = (version: number) => serializeDocument(script(asset, version));
  const empty = (version: number) => serializeDocument({ ...emptyProject(), version });
  /** Until the other writer has done its write and is holding the transaction open. */
  async function holding() {
    for (let i = 0; i < 200; i++) {
      if (sql("select count(*) from pg_stat_activity where wait_event = 'PgSleep'") !== "0") return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("the other writer never got there");
  }

  it("a delete waits for a save that is writing the clip in, and then refuses", async () => {
    await db.saveDocument({ projectId: project, ownerId: A, expectedVersion: null, version: 0, document: empty(0) });
    const saving = sqlLater(`begin; update public.project_documents set version = 1, document = '${JSON.stringify(stored(1))}' where project_id = '${project}'; select pg_sleep(2); commit`);
    await holding();
    expect(await db.deleteAsset(asset)).toBe("in_use");
    await saving;
  });

  it("a save waits for a delete in progress, and then refuses", async () => {
    await db.saveDocument({ projectId: project, ownerId: A, expectedVersion: null, version: 0, document: empty(0) });
    const deleting = sqlLater(`begin; select public.delete_asset('${asset}'); select pg_sleep(2); commit`);
    await holding();
    expect(await db.saveDocument({ projectId: project, ownerId: A, expectedVersion: 0, version: 1, document: stored(1) })).toBe("unknown_asset");
    await deleting;
  });

  it("a delete waits for an export that is being queued, and then refuses", async () => {
    const queued = JSON.stringify(stored(1));
    const exporting = sqlLater(`begin; insert into public.exports (project_id, owner_id, doc_version, document, ratio) values ('${project}', '${A}', 1, '${queued}', '9:16'); select pg_sleep(2); commit`);
    await holding();
    expect(await db.deleteAsset(asset)).toBe("in_use");
    await exporting;
    expect(await db.assetInLiveExport(asset)).toBe(true);
    sql(`delete from public.exports where project_id = '${project}'`);
  });
});

// The deploy check compares this with what the tests' own Postgres makes of the same migrations. Another version of
// Postgres must word them alike, or a database that is up to date would be refused.
describe("what the database is made of", () => {
  it("reads the same here, over the API, as in the tests", async () => {
    const mine = await migratedDb();
    const want = await fingerprintOf(mine);
    await mine.close();
    const asked = await restFetch(`${api}/rest/v1/rpc/schema_fingerprint`, { method: "POST", headers: { authorization: `Bearer ${jwt({ role: "service_role" })}`, "content-type": "application/json" }, body: "{}" });
    expect(asked.status).toBe(200);
    expect(differences(want, (await asked.json()) as Fingerprint)).toEqual([]);
  }, 60_000);
});

describe("the database and the app agree on which clips a project names", () => {
  it("finds every kind of reference", () => {
    const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    // Only the fields that hold a reference: documentAssetIds() reads nothing else.
    const project = {
      tokens: [{ assetId: id(1) }], sequence: [{ assetId: id(2) }], overlays: [{ assetId: id(3) }],
      music: { assetId: id(4) }, publish: { cover: { assetId: id(5) } }, sfx: [{ assetId: id(6) }, { kind: "pop" }],
    } as unknown as Project;
    const found = sql(`select unnest(public.document_asset_ids('${JSON.stringify({ schemaVersion: 1, project })}')) order by 1`).split("\n");
    expect(found).toEqual([...documentAssetIds(project)].sort());
    expect(found).toHaveLength(6);
  });
});

describe("every other request", () => {
  it("keeps a person's own fonts and caption styles", async () => {
    const font = await db.addFont({ ownerId: A, name: "F", bytes: 10 });
    if (font === "full") throw new Error("full");
    expect((await db.fonts(A)).map((f) => f.id)).toEqual([font.id]);
    expect(await db.deleteFont(font.id, B)).toBe(false);
    expect(await db.deleteFont(font.id, A)).toBe(true);
    const save = (weight: number) => db.savePreset({ ownerId: A, name: "Mine", style: { weight } });
    await save(400);
    const again = await save(900);
    if (again === "full") throw new Error("full");
    expect((await db.presets(A)).map((p) => p.style)).toEqual([{ weight: 900 }]);
    expect(await db.deletePreset(again.id, B)).toBe(false);
    expect(await db.deletePreset(again.id, A)).toBe(true);
    expect(await db.resultExports(["00000000-0000-4000-8000-000000000000"])).toEqual([]);
    const moment = { asset_id: asset, owner_id: A, project_id: project, length: "short", items: [] };
    await db.saveMoments(moment, new Date().toISOString());
    await db.saveMoments({ ...moment, length: "medium" }, new Date().toISOString());
    expect((await db.projectMoments(project)).map((x) => x.length)).toEqual(["medium"]);
  });

  it("reads and writes what the Worker reads and writes", async () => {
    expect((await db.userProject(tokenA, project))?.id).toBe(project);
    expect(await db.userProject(tokenB, project)).toBeNull();
    const reserved = await db.reserveAsset({ project_id: project, owner_id: A, filename: "b.mp4", content_type: "video/mp4", size_bytes: 9, ext: "mp4" });
    expect(reserved.code).toBe("ok");
    const up = (reserved as { asset: { id: string } }).asset.id;
    expect((await db.userAsset(tokenA, up))?.status).toBe("uploading");
    expect(await db.markUploaded(up, "e")).toBe(true);
    expect(await db.markUploaded(up, "e")).toBe(false);
    expect(await db.uploadedAssets(new Date(Date.now() + 60_000).toISOString(), 5)).toHaveLength(1);
    await db.failUnfinishedAsset(up, "timeout");
    expect(await db.retryAsset(up)).toBe(true);
    await db.touchUploaded(up);
    await db.updateAsset(up, { status: "ready" });
    expect((await db.getAsset(up))?.status).toBe("ready");

    const job = (await db.createJobIfNone(up, A))!;
    expect(await db.createJobIfNone(up, A)).toBeNull();
    expect((await db.getJob(job.id))?.id).toBe(job.id);
    expect((await db.liveJob(up, "process_media"))?.id).toBe(job.id);
    await db.updateJob(job.id, { status: "failed" });
    expect(await db.staleJobs(new Date().toISOString(), new Date().toISOString(), 5)).toEqual([]);

    const transcript = { asset_id: up, project_id: project, owner_id: A, provider: "p", model: "m", language: null, main_language: null, secondary_languages: [], audio_ms: 1, word_count: 0, warnings: [], tokens: [] };
    expect(await db.hasTranscript(up)).toBe(false);
    expect(await db.createTranscript(transcript)).toBe("created");
    expect(await db.createTranscript(transcript)).toBe("exists");
    expect(await db.createTranscript({ ...transcript, main_language: "sw", secondary_languages: ["en"] }, true)).toBe("created");
    expect(await db.transcriptLanguages({ assetId: up })).toEqual({ main_language: "sw", secondary_languages: ["en"], sound_track: null });
    expect(await db.transcriptLanguages({ projectId: project })).not.toBeNull();
    expect(await db.transcribedInProject(project)).toEqual(expect.any(Array));
    expect(await db.assetIdsInProject(project)).toContain(up);
    expect(await db.audioAssetIdsInProject(project)).toEqual([]);

    const doc = (version: number) => serializeDocument({ ...emptyProject(), version });
    const save = (expectedVersion: number | null, version: number) => db.saveDocument({ projectId: project, ownerId: A, expectedVersion, version, document: doc(version) });
    expect(await save(null, 0)).toBe("saved");
    expect(await save(null, 0)).toBe("conflict");
    expect(await save(0, 1)).toBe("saved");
    expect(await save(0, 2)).toBe("conflict");
    expect((await db.userDocument(tokenA, project))?.version).toBe(1);
    expect(await db.userDocument(tokenB, project)).toBeNull();

    const made = (await db.createExportIfNone({ projectId: project, ownerId: A, docVersion: 1, document: doc(1), ratio: "9:16" }))!;
    expect(await db.createExportIfNone({ projectId: project, ownerId: A, docVersion: 1, document: doc(1), ratio: "9:16" })).toBeNull();
    expect((await db.getExport(made.id))?.status).toBe("queued");
    expect((await db.userExport(tokenA, made.id))?.id).toBe(made.id);
    expect(await db.userExports(tokenB, project, 30)).toEqual([]);
    expect(await db.userExports(tokenA, project, 30)).toHaveLength(1);
    expect(await db.startContainerWork("exports", made.id, 0, new Date(0).toISOString(), new Date().toISOString(), 20, 3)).toBe("claimed");
    await db.updateExport(made.id, { status: "failed" });
    expect(await db.passOn("exports", made.id, 1, 0)).toBe(false); // not running
    expect(await db.requeueFailedExport(made.id, 0)).toBeNull(); // it has moved on since it was read
    expect(await db.requeueFailedExport(made.id, 1)).toMatchObject({ status: "queued", attempts: 1, attempt_base: 1 });
    expect((await db.userExport(tokenA, made.id))?.attempt_base).toBe(1);
    expect(await db.staleExports(new Date(Date.now() + 60_000).toISOString(), new Date().toISOString(), 5)).toHaveLength(1);
    await db.updateExport(made.id, { status: "done" });
    await db.pruneExports(new Date().toISOString(), new Date().toISOString(), 5);
    expect(await db.liveContainerIds(A)).toEqual(expect.any(Array));
    expect(await db.processingAssets(new Date().toISOString(), 5)).toEqual(expect.any(Array));
    expect(await db.storageUsed(A)).toBeGreaterThan(0);
    expect((await db.storageByProject(A)).map((p) => p.projectId)).toContain(project);
    expect((await db.userKeptExports(tokenA, project)).map((e) => e.id)).toContain(made.id);
    expect(await db.userKeptExports(tokenB, project)).toEqual([]);
    // The unfinished upload of the same bytes is found, and only by all of what names it.
    const sent = (await db.reserveAsset({ project_id: project, owner_id: A, filename: "c.mp4", content_type: "video/mp4", size_bytes: 9, ext: "mp4" })) as { asset: { id: string } };
    const print = { ownerId: A, projectId: project, fingerprint: "a".repeat(64), size: 9, kind: "video" as const };
    await db.updateAsset(sent.asset.id, { upload_id: "u1", fingerprint: print.fingerprint });
    expect((await db.findUpload(print))?.id).toBe(sent.asset.id);
    expect(await db.findUpload({ ...print, size: 8 })).toBeNull();
    expect(await db.findUpload({ ...print, ownerId: B })).toBeNull();
    expect(await db.deleteAsset(sent.asset.id)).toBe("deleted");
    expect(await db.removeExport(made.id, B)).toBe(false);
    expect(await db.removeExport(made.id, A)).toBe(true);
    expect(await db.assetInLiveExport(up)).toBe(false);
    const paid = (await db.createJobIfNone(up, A, "transcribe", undefined, "11111111-1111-4111-8111-111111111111"))!;
    expect((await db.getJob(paid.id))?.spend_id).toBe("11111111-1111-4111-8111-111111111111");

    const spent = await db.spend(A, "faces", 1, 5);
    expect(spent).toBeTruthy();
    await db.unspend(spent!);
    await db.deleteUsageBefore(new Date().toISOString());
    await db.logTranscribeCost({ owner_id: A, project_id: "99999999-9999-4999-8999-999999999999", duration_ms: 5 }); // a deleted project

    const log = await db.addCommandLog({ owner_id: A, project_id: project, kind: "command", provider: "p", model: "m", outcome: "pending", input_tokens: null, output_tokens: null, audio_ms: null, cost_usd: null }, new Date().toISOString());
    await db.updateCommandLog(log, { outcome: "ok", cost_usd: 0.000123 });
    expect(await db.commandCountSince(A, "command", new Date(0).toISOString())).toBeGreaterThan(0);
    const counted = await db.commandCountSince(A, "command", new Date(0).toISOString());
    await db.updateCommandLog(log, { outcome: "unavailable" });
    expect(await db.commandCountSince(A, "command", new Date(0).toISOString())).toBe(counted - 1);
    await db.updateCommandLog(log, { outcome: "timeout" });
    expect(await db.commandCountSince(A, "voice", new Date(0).toISOString())).toBe(0); // counted apart
    expect(await db.commandCountSince(A, "command", new Date(0).toISOString())).toBe(counted);
    expect(await db.spend(A, "voice_ms", 20_000, 20_000)).toBeTruthy();
    expect(await db.spend(A, "voice_ms", 1, 20_000)).toBeNull();
    expect(await db.spend(A, "voice_ms", 1, Number.MAX_SAFE_INTEGER)).toBeTruthy();

    const result = { owner_id: A, project_id: project, export_id: made.id, platform: "tiktok" as const, render_key: "old", posted_on: "2026-12-01", views: 1, avg_watch_ms: 5, features: {} };
    expect(await db.savePostResult(result)).toBe("no_consent");
    await db.giveResultConsent(A);
    await db.giveResultConsent(A);
    expect(await db.userResultConsent(tokenA)).toBe(true);
    expect(await db.savePostResult(result)).toBe("saved");
    await db.rekeyPostResult(A, project, "tiktok", "old", "new");
    expect(await db.savePostResult({ ...result, render_key: "new", views: 2 })).toBe("saved");
    const rows = await db.userPostResults(tokenA);
    expect(rows.map((r) => r.views)).toEqual([2]);
    await db.deletePostResult(A, rows[0]!.id);
    await db.withdrawResultConsent(A);

    sql(`select public.queue_storage_deletion('u/${A}/${project}/${up}/')`);
    const due = await db.dueDeletions(new Date(Date.now() + 1000).toISOString(), 5);
    await db.deferDeletion(due[0]!.id, new Date(Date.now() + 3_600_000).toISOString());
    expect((await db.dueDeletions(new Date(Date.now() + 1000).toISOString(), 1000)).map((x) => x.id)).not.toContain(due[0]!.id);
    await db.finishDeletion(due[0]!.id);
    const never = new Date(0).toISOString(), soon = new Date(Date.now() + 60_000).toISOString();
    expect(Array.isArray(await db.uploadingAssets(soon, 5))).toBe(true);
    expect(await db.abandonedUploads(never, 5)).toEqual([]);
    // `up` is past uploading, so it stays; the answer says whether a row went.
    expect(await db.deleteAbandonedUpload(up, soon)).toBe(false);
    expect(await db.deleteAsset(up)).toBe("deleted");
  });

  it("sweeps an upload nobody is working on, and leaves one that is being continued", async () => {
    const owned = (await web(tokenA, "projects", "POST", { name: "uploads" })).body as { id: string }[];
    const make = (id: string, seen: string) => sql(`insert into public.assets (id, project_id, owner_id, filename, ext, content_type, size_bytes, status, created_at, upload_seen_at)
      values ('${id}', '${owned[0]!.id}', '${A}', 'a.mp4', 'mp4', 'video/mp4', 10, 'uploading', now() - interval '2 days', ${seen})`);
    const old = "c0000000-0000-4000-8000-000000000001", stopped = "c0000000-0000-4000-8000-000000000002", going = "c0000000-0000-4000-8000-000000000003";
    make(old, "null"); make(stopped, "now() - interval '2 days'"); make(going, "now()");
    const dayAgo = new Date(Date.now() - 86_400_000).toISOString();
    expect((await db.abandonedUploads(dayAgo, 10)).map((a) => a.id).sort()).toEqual([old, stopped]);
    for (const id of [old, stopped]) expect(await db.deleteAbandonedUpload(id, dayAgo)).toBe(true);
    expect(await db.deleteAbandonedUpload(going, dayAgo)).toBe(false);
    expect(sql(`select id from public.assets where project_id = '${owned[0]!.id}'`)).toBe(going);
  });

  it("serves the browser's own queries under row-level security", async () => {
    const made = await web(tokenA, "projects", "POST", { name: "mine" });
    expect(made.status).toBe(201);
    const id = (made.body as { id: string }[])[0]!.id;
    expect((await web(tokenA, `projects?id=eq.${id}`, "PATCH", { name: "renamed" })).status).toBe(200);
    // As apps/web asks them.
    for (const q of [
      "projects?select=id,name,created_at&order=created_at.desc",
      `projects?select=name&id=eq.${project}`,
      `assets?select=id,filename,status,error,size_bytes,duration_ms,has_audio,width,height,kind,warning,sound_tracks,sound_used&project_id=eq.${project}&order=created_at.desc`,
      `jobs?select=asset_id,kind,status,error,params&kind=in.(transcribe,process_media)&asset_id=in.(${asset})&order=created_at.desc`,
      `jobs?select=status,error&kind=eq.faces&asset_id=eq.${asset}&order=created_at`,
      `jobs?select=status,error&kind=eq.transcribe&asset_id=eq.${asset}`,
      `transcripts?select=asset_id,warnings,sound_track&project_id=eq.${project}&order=created_at`,
      `transcripts?select=asset_id&asset_id=eq.${asset}`,
    ]) expect((await web(tokenA, q)).status).toBe(200);
    expect((await web(tokenB, "projects?select=id")).body).toEqual([]);
    expect((await web(tokenA, "rpc/claim_job", "POST", { p_id: asset, p_attempts: 0, p_lease_before: new Date(), p_started_at: new Date() })).status).toBe(403);
    expect((await web(tokenA, `projects?id=eq.${id}`, "DELETE")).status).toBe(200);
  });

  it("keeps an earlier copy of a saved project that only its owner can read", async () => {
    const doc = (version: number) => serializeDocument({ ...emptyProject(), version });
    await db.saveDocument({ projectId: project, ownerId: A, expectedVersion: null, version: 0, document: doc(0) });
    expect(await db.userDocumentBackup(tokenA, project)).toEqual({ previous_document: null, previous_saved_at: null });
    expect(await db.saveDocument({ projectId: project, ownerId: A, expectedVersion: 0, version: 1, document: doc(1) })).toBe("saved");
    expect((await db.userDocumentBackup(tokenA, project))?.previous_document).toEqual(doc(0));
    expect(await db.userDocumentBackup(tokenB, project)).toBeNull();
    expect(await db.userSetAsideAt(tokenA, project)).toBeNull();
    // A file set aside goes in with the save that replaces it, and only for its owner to read.
    expect(await db.saveDocument({ projectId: project, ownerId: A, expectedVersion: 1, version: 2, document: doc(2), setAside: doc(1) })).toBe("saved");
    const aside = `project_documents?project_id=eq.${project}&select=set_aside_document,set_aside_at`;
    expect((await web(tokenA, aside)).body).toEqual([{ set_aside_document: doc(1), set_aside_at: expect.any(String) }]);
    expect((await web(tokenB, aside)).body).toEqual([]);
    expect(await db.userSetAsideAt(tokenA, project)).toEqual(expect.any(String));
    expect(await db.userSetAside(tokenA, project)).toMatchObject({ set_aside_document: doc(1), set_aside_previous_document: doc(0) });
    expect(await db.userSetAsideAt(tokenB, project)).toBeNull();
    expect(await db.userSetAside(tokenB, project)).toBeNull();
    // A later one keeps the one before it, again for its owner only.
    expect(await db.userSetAsideOlder(tokenA, project)).toEqual([]);
    expect(await db.saveDocument({ projectId: project, ownerId: A, expectedVersion: 2, version: 3, document: doc(3), setAside: doc(2) })).toBe("saved");
    const [older] = await db.userSetAsideOlder(tokenA, project);
    expect(older).toEqual({ id: expect.any(Number), at: expect.any(String) });
    expect(await db.userSetAsideCopy(tokenA, project, older!.id)).toMatchObject({ set_aside_document: doc(1), set_aside_previous_document: doc(0), set_aside_at: expect.any(String) });
    expect(await db.userSetAsideOlder(tokenB, project)).toEqual([]);
    expect(await db.userSetAsideCopy(tokenB, project, older!.id)).toBeNull();
    // The ordinary read does not carry the copy along.
    expect(await db.userDocument(tokenA, project)).not.toHaveProperty("previous_document");
  });

  it("sets room aside for exports, and finds folders nothing claims", async () => {
    const owned = (await web(tokenA, "projects", "POST", { name: "room" })).body as { id: string }[];
    const made = await db.createExportIfNone({ projectId: owned[0]!.id, ownerId: A, docVersion: 1, document: { schemaVersion: 1 }, ratio: "9:16", reserveBytes: 1000 });
    expect(made).toMatchObject({ status: "queued", reserved_bytes: 1000 });
    const full = { projectId: project, ownerId: A, docVersion: 1, document: { schemaVersion: 1 }, ratio: "9:16", reserveBytes: LIMITS.maxUserStorageBytes + 1 };
    await expect(db.createExportIfNone(full)).rejects.toThrow("storage_quota");
    await db.updateExport(made!.id, { status: "failed" });
    await expect(db.requeueFailedExport(made!.id, 0, undefined, LIMITS.maxUserStorageBytes + 1)).rejects.toThrow("storage_quota");

    const gone = "99999999-9999-4999-8999-999999999999";
    const orphan = `u/${A}/${gone}/${gone}/`, live = `u/${A}/${project}/${asset}/`;
    expect(await db.orphanPrefixes([orphan, live], false)).toEqual([orphan]);
    expect(await db.orphanPrefixes([orphan], true)).toEqual([orphan]);
    expect((await db.dueDeletions(new Date(Date.now() + 60_000).toISOString(), 1000)).map((x) => x.prefix)).toContain(orphan);

    expect(await db.sweepCursor("orphans-test")).toBe("");
    await db.setSweepCursor("orphans-test", "u/a");
    await db.setSweepCursor("orphans-test", "u/b");
    expect(await db.sweepCursor("orphans-test")).toBe("u/b");
  });

  it("keeps the latest moments found in each video", async () => {
    const row = { asset_id: asset, owner_id: A, project_id: project, length: "short", items: [{ n: 1 }] };
    await db.saveMoments(row, new Date().toISOString());
    await db.saveMoments({ ...row, length: "long", items: [] }, new Date().toISOString());
    expect(await db.projectMoments(project)).toEqual([{ ...row, length: "long", items: [] }]);
  });

  it("has tried every method of the database client", () => {
    const auth = ["verifyUser", "deleteUser"]; // Supabase Auth, not the database API
    expect(Object.keys(real).filter((name) => !auth.includes(name) && !called.has(name))).toEqual([]);
  });
});

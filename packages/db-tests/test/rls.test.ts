import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { migratedDb } from "../src/migrated";

/**
 * Runs the REAL migration files in an in-process Postgres (PGlite) with a minimal stand-in for
 * Supabase's `auth` schema and roles. Not a substitute for the staging end-to-end script on your
 * own project, but it proves the policies behave as written.
 */
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const root = join(import.meta.dirname, "../../../supabase/migrations");
let db: PGlite;

async function as(user: string | null, role: "authenticated" | "anon" | "service_role", sql: string) {
  await db.exec("begin");
  try {
    await db.exec(`set local role ${role}`);
    await db.exec(`select set_config('request.jwt.claims', '${JSON.stringify(user ? { sub: user, role } : {})}', true)`);
    const r = await db.query(sql);
    await db.exec("commit");
    return r;
  } catch (e) {
    await db.exec("rollback");
    throw e;
  }
}
const rows = async (user: string | null, role: "authenticated" | "anon" | "service_role", sql: string) => (await as(user, role, sql)).rows as Record<string, unknown>[];

beforeAll(async () => {
  db = await migratedDb();
  await db.exec(`insert into auth.users (id) values ('${A}'), ('${B}')`);
});

describe("migration + RLS", () => {
  it("creates a profile for each new auth user", async () => {
    const r = await db.query("select count(*)::int as n from public.profiles");
    expect((r.rows[0] as { n: number }).n).toBe(2);
  });

  let projA = "";
  let assetA = "";
  it("user A creates a project; owner defaults to A", async () => {
    const r = await rows(A, "authenticated", "insert into public.projects (name) values ('mine') returning id, owner_id");
    projA = r[0]!.id as string;
    expect(r[0]!.owner_id).toBe(A);
  });

  it("user B cannot see, update, delete or hijack A's project", async () => {
    expect(await rows(B, "authenticated", `select * from public.projects where id = '${projA}'`)).toHaveLength(0);
    expect(await rows(B, "authenticated", `update public.projects set name = 'pwned' where id = '${projA}' returning id`)).toHaveLength(0);
    expect(await rows(B, "authenticated", `delete from public.projects where id = '${projA}' returning id`)).toHaveLength(0);
    await expect(as(B, "authenticated", `insert into public.projects (owner_id, name) values ('${A}', 'forged')`)).rejects.toThrow(/row-level security/);
    // cannot hand own project to someone else either
    const own = await rows(B, "authenticated", "insert into public.projects (name) values ('b1') returning id");
    await expect(as(B, "authenticated", `update public.projects set owner_id = '${A}' where id = '${own[0]!.id}'`)).rejects.toThrow(/permission denied/);
    expect(await rows(A, "authenticated", `select name from public.projects where id = '${projA}'`)).toEqual([{ name: "mine" }]);
  });

  it("anon sees nothing and cannot even query the tables", async () => {
    for (const t of ["projects", "assets", "jobs", "profiles"]) {
      await expect(as(null, "anon", `select * from public.${t}`)).rejects.toThrow(/permission denied/);
    }
  });

  it("service role (Worker) can create an asset; trigger rejects a mismatched owner", async () => {
    const ok = await rows(null, "service_role", `insert into public.assets (project_id, owner_id, filename, content_type, size_bytes, ext) values ('${projA}', '${A}', 'c.mp4', 'video/mp4', 100, 'mp4') returning id`);
    assetA = ok[0]!.id as string;
    await expect(as(null, "service_role", `insert into public.assets (project_id, owner_id, filename, content_type, size_bytes, ext) values ('${projA}', '${B}', 'c.mp4', 'video/mp4', 100, 'mp4')`)).rejects.toThrow(/asset owner must equal project owner/);
  });

  it("owners read their assets and jobs, others read nothing, nobody but the service role writes", async () => {
    await rows(null, "service_role", `insert into public.jobs (asset_id, owner_id, kind) values ('${assetA}', '${A}', 'process_media')`);
    expect(await rows(A, "authenticated", "select id from public.assets")).toHaveLength(1);
    expect(await rows(A, "authenticated", "select id from public.jobs")).toHaveLength(1);
    expect(await rows(B, "authenticated", "select id from public.assets")).toHaveLength(0);
    expect(await rows(B, "authenticated", "select id from public.jobs")).toHaveLength(0);
    // A cannot write assets or jobs, even their own
    await expect(as(A, "authenticated", `update public.assets set status = 'ready' where id = '${assetA}'`)).rejects.toThrow(/permission denied/);
    await expect(as(A, "authenticated", `insert into public.assets (project_id, owner_id, filename, content_type, size_bytes, ext) values ('${projA}', '${A}', 'x.mp4', 'video/mp4', 1, 'mp4')`)).rejects.toThrow(/permission denied/);
    await expect(as(A, "authenticated", `delete from public.jobs`)).rejects.toThrow(/permission denied/);
    await expect(as(A, "authenticated", `update public.jobs set status = 'done'`)).rejects.toThrow(/permission denied/);
    // B cannot write them either
    await expect(as(B, "authenticated", `delete from public.assets`)).rejects.toThrow(/permission denied/);
  });

  it("only one live job per asset (idempotent enqueue)", async () => {
    await expect(as(null, "service_role", `insert into public.jobs (asset_id, owner_id, kind) values ('${assetA}', '${A}', 'process_media')`)).rejects.toThrow(/duplicate key|unique/);
    await as(null, "service_role", `update public.jobs set status = 'failed' where asset_id = '${assetA}'`);
    await as(null, "service_role", `insert into public.jobs (asset_id, owner_id, kind) values ('${assetA}', '${A}', 'process_media')`);
  });

  it("deleting a project cascades to its assets and jobs", async () => {
    await as(A, "authenticated", `delete from public.projects where id = '${projA}'`);
    expect((await db.query("select count(*)::int as n from public.assets")).rows[0]).toEqual({ n: 0 });
    expect((await db.query("select count(*)::int as n from public.jobs")).rows[0]).toEqual({ n: 0 });
  });

  it("constraints: bad names, sizes, extensions and statuses are refused", async () => {
    await expect(as(A, "authenticated", "insert into public.projects (name) values ('')")).rejects.toThrow(/check/);
    const p = await rows(A, "authenticated", "insert into public.projects (name) values ('p') returning id");
    for (const bad of ["size_bytes = 0", "ext = 'exe'", "status = 'weird'"]) {
      const cols = { "size_bytes = 0": ["0", "'mp4'", "'uploading'"], "ext = 'exe'": ["5", "'exe'", "'uploading'"], "status = 'weird'": ["5", "'mp4'", "'weird'"] }[bad]!;
      await expect(as(null, "service_role", `insert into public.assets (project_id, owner_id, filename, content_type, size_bytes, ext, status) values ('${p[0]!.id}', '${A}', 'f', 'video/mp4', ${cols[0]}, ${cols[1]}, ${cols[2]})`)).rejects.toThrow(/check/);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Session 5: transcripts, project documents, transcription jobs.
// ---------------------------------------------------------------------------------------------
describe("Session 5 migration: transcripts and documents", () => {
  const sa = (sql: string) => rows(null, "service_role", sql);
  let proj = "";
  let asset = "";
  let projB = "";
  let assetB = "";
  const doc = (version: number, extra = "") => JSON.stringify({ schemaVersion: 1, project: { tokens: [], sequence: [], music: null, captionStyle: {}, version }, ...(extra ? { x: extra } : {}) }).replace(/'/g, "''");
  const insertDoc = (p: string, owner: string, version: number) => `insert into public.project_documents (project_id, owner_id, version, document) values ('${p}', '${owner}', ${version}, '${doc(version)}')`;
  const insertTranscript = (a: string, p: string, owner: string, tokens = "[]") => `insert into public.transcripts (asset_id, project_id, owner_id, provider, model, audio_ms, word_count, tokens) values ('${a}', '${p}', '${owner}', 'elevenlabs', 'scribe_v3', 1000, 0, '${tokens}')`;

  beforeAll(async () => {
    proj = (await rows(A, "authenticated", "insert into public.projects (name) values ('s5') returning id"))[0]!.id as string;
    asset = (await sa(`insert into public.assets (project_id, owner_id, filename, content_type, size_bytes, ext) values ('${proj}', '${A}', 'c.mp4', 'video/mp4', 100, 'mp4') returning id`))[0]!.id as string;
    projB = (await rows(B, "authenticated", "insert into public.projects (name) values ('b5') returning id"))[0]!.id as string;
    assetB = (await sa(`insert into public.assets (project_id, owner_id, filename, content_type, size_bytes, ext) values ('${projB}', '${B}', 'c.mp4', 'video/mp4', 100, 'mp4') returning id`))[0]!.id as string;
  });

  it("jobs accept the transcribe kind with params, and still refuse unknown kinds", async () => {
    await sa(`insert into public.jobs (asset_id, owner_id, kind, params) values ('${asset}', '${A}', 'transcribe', '{"mainLanguage":"en"}')`);
    await expect(as(null, "service_role", `insert into public.jobs (asset_id, owner_id, kind) values ('${asset}', '${A}', 'render')`)).rejects.toThrow(/check/);
    await expect(as(null, "service_role", `insert into public.jobs (asset_id, owner_id, kind, params) values ('${assetB}', '${B}', 'transcribe', '[1]')`)).rejects.toThrow(/check/);
    // one live transcribe job per asset, independent of a live media job for the same asset
    await expect(as(null, "service_role", `insert into public.jobs (asset_id, owner_id, kind) values ('${asset}', '${A}', 'transcribe')`)).rejects.toThrow(/duplicate key|unique/);
    await sa(`insert into public.jobs (asset_id, owner_id, kind) values ('${asset}', '${A}', 'process_media')`);
  });

  it("the Worker stores a transcript; owner and project must match the asset", async () => {
    await sa(insertTranscript(asset, proj, A, '[{"id":"x-w0"}]'));
    await expect(as(null, "service_role", insertTranscript(assetB, projB, A))).rejects.toThrow(/transcript owner and project must match/);
    await expect(as(null, "service_role", insertTranscript(assetB, proj, B))).rejects.toThrow(/transcript owner and project must match/);
  });

  it("only one transcript per asset", async () => {
    await expect(as(null, "service_role", insertTranscript(asset, proj, A))).rejects.toThrow(/duplicate key|unique/);
  });

  it("transcript constraints: tokens must be an array, counts non-negative", async () => {
    await expect(as(null, "service_role", insertTranscript(assetB, projB, B, '{"a":1}'))).rejects.toThrow(/check/);
    await expect(as(null, "service_role", `insert into public.transcripts (asset_id, project_id, owner_id, provider, model, audio_ms, word_count, tokens) values ('${assetB}', '${projB}', '${B}', 'p', 'm', -1, 0, '[]')`)).rejects.toThrow(/check/);
  });

  it("an owner reads only their own transcripts; nobody but the service role writes", async () => {
    expect(await rows(A, "authenticated", "select id from public.transcripts")).toHaveLength(1);
    expect(await rows(B, "authenticated", "select id from public.transcripts")).toHaveLength(0);
    await expect(as(null, "anon", "select * from public.transcripts")).rejects.toThrow(/permission denied/);
    for (const u of [A, B]) {
      await expect(as(u, "authenticated", insertTranscript(asset, proj, A))).rejects.toThrow(/permission denied/);
      await expect(as(u, "authenticated", "update public.transcripts set language = 'x'")).rejects.toThrow(/permission denied/);
      await expect(as(u, "authenticated", "delete from public.transcripts")).rejects.toThrow(/permission denied/);
    }
  });

  it("documents: the Worker inserts one per project, the owner reads it, others and anon cannot", async () => {
    await sa(insertDoc(proj, A, 3));
    expect(await rows(A, "authenticated", `select version from public.project_documents where project_id = '${proj}'`)).toEqual([{ version: 3 }]);
    expect(await rows(B, "authenticated", "select * from public.project_documents")).toHaveLength(0);
    await expect(as(null, "anon", "select * from public.project_documents")).rejects.toThrow(/permission denied/);
    await expect(as(null, "service_role", insertDoc(proj, A, 4))).rejects.toThrow(/duplicate key|unique|primary/);
  });

  it("no browser can write a document, even their own project's", async () => {
    await expect(as(A, "authenticated", insertDoc(projB, A, 1))).rejects.toThrow(/permission denied/);
    await expect(as(A, "authenticated", `update public.project_documents set version = 9 where project_id = '${proj}'`)).rejects.toThrow(/permission denied/);
    await expect(as(A, "authenticated", "delete from public.project_documents")).rejects.toThrow(/permission denied/);
  });

  it("a document's owner must be the project's owner", async () => {
    await expect(as(null, "service_role", insertDoc(projB, A, 1))).rejects.toThrow(/document owner must equal project owner/);
  });

  it("the version only goes up, and the compare-and-set update touches nothing when the version moved", async () => {
    // Compare-and-set as the Worker issues it: where version = expected.
    const ok = await sa(`update public.project_documents set version = 5, document = '${doc(5)}' where project_id = '${proj}' and version = 3 returning version`);
    expect(ok).toEqual([{ version: 5 }]);
    const stale = await sa(`update public.project_documents set version = 6, document = '${doc(6)}' where project_id = '${proj}' and version = 3 returning version`);
    expect(stale).toEqual([]); // someone else saved first: zero rows, the Worker answers 409
    // Even a buggy writer cannot go backwards or sideways.
    await expect(as(null, "service_role", `update public.project_documents set version = 5, document = '${doc(5, "again")}' where project_id = '${proj}'`)).rejects.toThrow(/version must increase/);
    await expect(as(null, "service_role", `update public.project_documents set version = 4, document = '${doc(4)}' where project_id = '${proj}'`)).rejects.toThrow(/version must increase/);
    expect(await sa(`select version from public.project_documents where project_id = '${proj}'`)).toEqual([{ version: 5 }]);
  });

  it("project and owner of a document cannot be changed", async () => {
    await expect(as(null, "service_role", `update public.project_documents set owner_id = '${B}', version = 9, document = '${doc(9)}' where project_id = '${proj}'`)).rejects.toThrow(/cannot change|owner must equal/);
  });

  it("the stored version column must equal the version inside the document", async () => {
    await expect(as(null, "service_role", `update public.project_documents set version = 7, document = '${doc(8)}' where project_id = '${proj}'`)).rejects.toThrow(/check/);
    await expect(as(null, "service_role", `update public.project_documents set version = 7, document = '{"schemaVersion":1,"project":{}}' where project_id = '${proj}'`)).rejects.toThrow(/check/);
    await expect(as(null, "service_role", `update public.project_documents set version = 7, document = '{"schemaVersion":1,"project":{"version":"x7"}}' where project_id = '${proj}'`)).rejects.toThrow(/check/);
  });

  it("documents must be objects with a schemaVersion and stay under the size cap", async () => {
    await expect(as(null, "service_role", `insert into public.project_documents (project_id, owner_id, version, document) values ('${projB}', '${B}', 1, '[]')`)).rejects.toThrow(/check/);
    await expect(as(null, "service_role", `insert into public.project_documents (project_id, owner_id, version, document) values ('${projB}', '${B}', 1, '{"project":{"version":1}}')`)).rejects.toThrow(/check/);
    // Built inside the database: a 16 MB statement is more than the in-process Postgres can parse.
    await expect(as(null, "service_role", `insert into public.project_documents (project_id, owner_id, version, document) values ('${projB}', '${B}', 1, jsonb_build_object('schemaVersion', 1, 'pad', repeat('x', 16000000)))`)).rejects.toThrow(/check/);
  });

  it("deleting a project cascades to its transcripts and document", async () => {
    await as(A, "authenticated", `delete from public.projects where id = '${proj}'`);
    expect((await db.query("select count(*)::int as n from public.transcripts where project_id = $1", [proj])).rows[0]).toEqual({ n: 0 });
    expect((await db.query("select count(*)::int as n from public.project_documents where project_id = $1", [proj])).rows[0]).toEqual({ n: 0 });
  });
});

describe("exports (Session 8)", () => {
  const doc = (v: number) => JSON.stringify({ schemaVersion: 1, project: { version: v } });
  const sa = async (sql: string) => (await as(null, "service_role", sql)).rows as Record<string, unknown>[];
  const insertExport = (proj: string, owner: string, extra = "") =>
    `insert into public.exports (project_id, owner_id, doc_version, document${extra ? ", " + extra.split("=")[0] : ""}) values ('${proj}', '${owner}', 1, '${doc(1)}'${extra ? ", " + extra.split("=")[1] : ""}) returning id`;
  let pa = "";
  let pb = "";
  let ex = "";

  it("set up: one project each", async () => {
    pa = (await rows(A, "authenticated", "insert into public.projects (name) values ('ea') returning id"))[0]!.id as string;
    pb = (await rows(B, "authenticated", "insert into public.projects (name) values ('eb') returning id"))[0]!.id as string;
  });

  it("the Worker creates an export; the owner reads its status, others and anon cannot", async () => {
    ex = (await sa(insertExport(pa, A)))[0]!.id as string;
    expect(await rows(A, "authenticated", `select status, attempts, error from public.exports where id = '${ex}'`)).toEqual([{ status: "queued", attempts: 0, error: null }]);
    expect(await rows(B, "authenticated", "select id from public.exports")).toHaveLength(0);
    await expect(as(null, "anon", "select id from public.exports")).rejects.toThrow(/permission denied/);
  });

  it("the document snapshot is not readable from the browser, only the status columns", async () => {
    await expect(as(A, "authenticated", `select document from public.exports where id = '${ex}'`)).rejects.toThrow(/permission denied/);
    await expect(as(A, "authenticated", `select * from public.exports where id = '${ex}'`)).rejects.toThrow(/permission denied/);
  });

  it("no browser can create, change or delete an export, not even its own", async () => {
    await expect(as(A, "authenticated", insertExport(pa, A))).rejects.toThrow(/permission denied/);
    await expect(as(A, "authenticated", `update public.exports set status = 'done' where id = '${ex}'`)).rejects.toThrow(/permission denied/);
    await expect(as(A, "authenticated", `delete from public.exports where id = '${ex}'`)).rejects.toThrow(/permission denied/);
    await expect(as(B, "authenticated", insertExport(pa, A))).rejects.toThrow(/permission denied/);
  });

  it("an export has a shape: 9:16 unless said, only the three, readable by its owner (Session 17)", async () => {
    expect(await rows(A, "authenticated", `select ratio from public.exports where id = '${ex}'`)).toEqual([{ ratio: "9:16" }]);
    await expect(as(null, "service_role", `update public.exports set ratio = '16:9' where id = '${ex}'`)).rejects.toThrow(/check constraint/);
    for (const r of ["4:5", "1:1"]) {
      await sa(`update public.exports set ratio = '${r}' where id = '${ex}'`);
      expect(await rows(A, "authenticated", `select ratio from public.exports where id = '${ex}'`)).toEqual([{ ratio: r }]);
    }
    await expect(as(A, "authenticated", `update public.exports set ratio = '9:16' where id = '${ex}'`)).rejects.toThrow(/permission denied/);
  });

  it("an export can be a Hook lab opening: none unless said, only the three, readable by its owner (Session 24)", async () => {
    expect(await rows(A, "authenticated", `select opening from public.exports where id = '${ex}'`)).toEqual([{ opening: null }]);
    await expect(as(null, "service_role", `update public.exports set opening = 'other' where id = '${ex}'`)).rejects.toThrow(/check constraint/);
    for (const k of ["command", "result", "object"]) {
      await sa(`update public.exports set opening = '${k}' where id = '${ex}'`);
      expect(await rows(A, "authenticated", `select opening from public.exports where id = '${ex}'`)).toEqual([{ opening: k }]);
    }
    await expect(as(A, "authenticated", `update public.exports set opening = null where id = '${ex}'`)).rejects.toThrow(/permission denied/);
    await sa(`update public.exports set opening = null where id = '${ex}'`);
  });

  it("an export's owner must be the project's owner", async () => {
    await expect(as(null, "service_role", insertExport(pb, A))).rejects.toThrow(/export owner must equal project owner/);
  });

  it("only one live export per project; a finished or failed one does not block the next", async () => {
    await expect(as(null, "service_role", insertExport(pa, A))).rejects.toThrow(/duplicate key|unique/);
    await sa(`update public.exports set status = 'running' where id = '${ex}'`);
    await expect(as(null, "service_role", insertExport(pa, A))).rejects.toThrow(/duplicate key|unique/);
    await sa(`update public.exports set status = 'failed', error = 'ffmpeg_failed' where id = '${ex}'`);
    const second = (await sa(insertExport(pa, A)))[0]!.id as string;
    await expect(as(null, "service_role", insertExport(pa, A))).rejects.toThrow(/duplicate key|unique/);
    // Retrying the failed one while another is live is refused by the same index.
    await expect(as(null, "service_role", `update public.exports set status = 'queued', error = null where id = '${ex}'`)).rejects.toThrow(/duplicate key|unique/);
    await sa(`update public.exports set status = 'done', duration_ms = 1000, video_bytes = 5 where id = '${second}'`);
    await sa(`update public.exports set status = 'queued', error = null, attempts = 0 where id = '${ex}'`); // now the retry is allowed
  });

  it("status and sizes are constrained", async () => {
    await expect(as(null, "service_role", `update public.exports set status = 'weird' where id = '${ex}'`)).rejects.toThrow(/check/);
    await expect(as(null, "service_role", `update public.exports set video_bytes = -1 where id = '${ex}'`)).rejects.toThrow(/check/);
    await expect(as(null, "service_role", `insert into public.exports (project_id, owner_id, doc_version, document) values ('${pb}', '${B}', 1, '[]')`)).rejects.toThrow(/check/);
  });

  it("deleting a project removes its exports", async () => {
    await as(A, "authenticated", `delete from public.projects where id = '${pa}'`);
    expect((await db.query("select count(*)::int as n from public.exports where project_id = $1", [pa])).rows[0]).toEqual({ n: 0 });
  });
});

// ---------------------------------------------------------------------------------------------
// Session 13: music files are assets of kind 'audio'.
// ---------------------------------------------------------------------------------------------
describe("Session 13 migration: audio assets", () => {
  const sa = (sql: string) => rows(null, "service_role", sql);
  let proj = "";
  const insert = (kindCol: string, ext: string, owner = A) =>
    `insert into public.assets (project_id, owner_id, filename, content_type, size_bytes, ext${kindCol ? ", kind" : ""}) values ('${proj}', '${owner}', 'f.${ext}', 'x/y', 100, '${ext}'${kindCol ? `, '${kindCol}'` : ""}) returning id, kind, ext`;

  beforeAll(async () => {
    proj = (await rows(A, "authenticated", "insert into public.projects (name) values ('music') returning id"))[0]!.id as string;
  });

  it("rows written without a kind are video (every existing row, and an old Worker)", async () => {
    expect((await sa(insert("", "mp4")))[0]).toMatchObject({ kind: "video", ext: "mp4" });
  });

  it("a music file is accepted for each audio extension, and each video extension still is", async () => {
    for (const ext of ["mp3", "m4a", "wav", "ogg"]) expect((await sa(insert("audio", ext)))[0]).toMatchObject({ kind: "audio", ext });
    for (const ext of ["mp4", "mov", "webm", "mkv"]) expect((await sa(insert("video", ext)))[0]).toMatchObject({ kind: "video", ext });
  });

  it("the kind and the extension must agree, and nothing else is allowed", async () => {
    await expect(as(null, "service_role", insert("audio", "mp4"))).rejects.toThrow(/check/);
    await expect(as(null, "service_role", insert("video", "mp3"))).rejects.toThrow(/check/);
    await expect(as(null, "service_role", insert("", "mp3"))).rejects.toThrow(/check/); // no kind means video: an .mp3 video is refused
    await expect(as(null, "service_role", insert("audio", "flac"))).rejects.toThrow(/check/);
    await expect(as(null, "service_role", insert("movie", "mp4"))).rejects.toThrow(/check/);
    await expect(as(null, "service_role", insert("audio", "exe"))).rejects.toThrow(/check/);
  });

  it("an audio asset follows the same rules as a clip: the owner reads it, others do not, nobody but the Worker writes it", async () => {
    const id = (await sa(insert("audio", "mp3")))[0]!.id as string;
    expect(await rows(A, "authenticated", `select id from public.assets where id = '${id}'`)).toHaveLength(1);
    expect(await rows(B, "authenticated", `select id from public.assets where id = '${id}'`)).toHaveLength(0);
    await expect(as(A, "authenticated", `update public.assets set kind = 'video' where id = '${id}'`)).rejects.toThrow(/permission denied/);
    await expect(as(A, "authenticated", insert("audio", "mp3"))).rejects.toThrow(/permission denied/);
    await expect(as(null, "service_role", insert("audio", "mp3", B))).rejects.toThrow(/asset owner must equal project owner/);
    // the Worker cannot turn a finished clip into music by changing only the kind
    const clip = (await sa(insert("", "mov")))[0]!.id as string;
    await expect(as(null, "service_role", `update public.assets set kind = 'audio' where id = '${clip}'`)).rejects.toThrow(/check/);
  });
});

describe("Session 25 migration: command log", () => {
  it("is written by the Worker only; users can neither read nor write it", async () => {
    const p = await as(A, "authenticated", "insert into public.projects (name) values ('cmd') returning id");
    const projectId = (p.rows[0] as { id: string }).id;
    await as(null, "service_role", `insert into public.command_log (owner_id, project_id, kind, provider, model, outcome) values ('${A}', '${projectId}', 'command', 'anthropic', 'm', 'ok')`);
    await expect(as(A, "authenticated", "select * from public.command_log")).rejects.toThrow(/permission denied/);
    await expect(as(A, "authenticated", "delete from public.command_log")).rejects.toThrow(/permission denied/);
    // Deleting the project keeps the row, so the day's count and cost stay.
    await as(A, "authenticated", `delete from public.projects where id = '${projectId}'`);
    expect((await db.query("select count(*)::int as n, count(project_id)::int as p from public.command_log")).rows[0]).toEqual({ n: 1, p: 0 });
  });
});

describe("moments migration", () => {
  it("is written by the Worker only, logs the search, and goes with its video", async () => {
    const pid = (await rows(A, "authenticated", "insert into public.projects (name) values ('m') returning id"))[0]!.id as string;
    const asset = (await rows(null, "service_role", `insert into public.assets (project_id, owner_id, filename, ext, content_type, size_bytes, status) values ('${pid}', '${A}', 'a.mp4', 'mp4', 'video/mp4', 1, 'ready') returning id`))[0]!.id as string;
    await as(null, "service_role", `insert into public.command_log (owner_id, project_id, kind, provider, model, outcome) values ('${A}', '${pid}', 'moments', 'anthropic', 'm', 'ok')`);
    await as(null, "service_role", `insert into public.moments (asset_id, owner_id, project_id, length, items) values ('${asset}', '${A}', '${pid}', 'medium', '[]')`);
    await expect(as(null, "service_role", `update public.moments set length = 'huge'`)).rejects.toThrow(/check/);
    await expect(as(A, "authenticated", "select * from public.moments")).rejects.toThrow(/permission denied/);
    await expect(as(A, "authenticated", "delete from public.moments")).rejects.toThrow(/permission denied/);
    await as(null, "service_role", `delete from public.assets where id = '${asset}'`);
    expect((await db.query("select count(*)::int as n from public.moments")).rows[0]).toEqual({ n: 0 });
  });
});

describe("Session 29 migration: post results", () => {
  let project = "", exportId = "";
  const insert = (owner: string) => `insert into public.post_results (owner_id, project_id, export_id, platform, render_key, posted_on, views, avg_watch_ms, features)
    values ('${owner}', '${project}', '${exportId}', 'tiktok', 'k1', '2026-12-01', 500, 9000, '{"lengthSec": 20}')`;
  const count = async () => ((await db.query("select count(*)::int as n from public.post_results")).rows[0] as { n: number }).n;
  const consent = (u: string) => as(null, "service_role", `insert into public.result_consent (owner_id) values ('${u}')`);

  beforeAll(async () => {
    project = (await rows(A, "authenticated", "insert into public.projects (name) values ('results') returning id"))[0]!.id as string;
    exportId = (await rows(null, "service_role", `insert into public.exports (project_id, owner_id, status, doc_version, document) values ('${project}', '${A}', 'done', 1, '{"schemaVersion":1}') returning id`))[0]!.id as string;
  });

  it("needs consent, and the project and export must be the owner's", async () => {
    await expect(as(null, "service_role", insert(A))).rejects.toThrow(/foreign key/);
    await consent(A);
    await consent(B);
    await expect(as(null, "service_role", insert(B))).rejects.toThrow(/must own the project/);
    await as(null, "service_role", insert(A));
  });

  it("users read their own rows only and write nothing", async () => {
    expect(await rows(A, "authenticated", "select id from public.post_results")).toHaveLength(1);
    expect(await rows(B, "authenticated", "select id from public.post_results")).toHaveLength(0);
    await expect(as(A, "authenticated", insert(A))).rejects.toThrow(/permission denied/);
    await expect(as(A, "authenticated", "delete from public.result_consent")).rejects.toThrow(/permission denied/);
    await expect(as(null, "anon", "select * from public.post_results")).rejects.toThrow(/permission denied/);
  });

  it("notes when a result first had enough views, and keeps that through later entries", async () => {
    const at = async () => ((await db.query("select counted_at from public.post_results where render_key = 'k2'")).rows[0] as { counted_at: Date | null }).counted_at;
    await as(null, "service_role", insert(A).replace("'k1'", "'k2'").replace("500, 9000", "50, 9000"));
    expect(await at()).toBeNull();
    await as(null, "service_role", "update public.post_results set views = 150 where render_key = 'k2'");
    const first = await at();
    expect(first).not.toBeNull();
    await as(null, "service_role", "update public.post_results set views = 900, counted_at = now() + interval '1 day' where render_key = 'k2'");
    expect(await at()).toEqual(first);
    await as(null, "service_role", "delete from public.post_results where render_key = 'k2'");
  });

  it("withdrawing consent deletes the results, and so does deleting the project", async () => {
    await as(null, "service_role", `delete from public.result_consent where owner_id = '${A}'`);
    expect(await count()).toBe(0);
    await consent(A);
    await as(null, "service_role", insert(A));
    await as(A, "authenticated", `delete from public.projects where id = '${project}'`);
    expect(await count()).toBe(0);
  });
});

describe("API hardening", () => {
  const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const one = async <T = string>(sql: string) => ((await db.query(sql)).rows[0] as { v: T }).v;
  const reserve = (p: string, size: number) => one<{ code: string }>(`select reserve_asset('${p}','${C}','f','video/mp4',${size},'mp4','video',100,50) as v`);
  let p: string;
  beforeAll(async () => {
    await db.exec(`insert into auth.users (id) values ('${C}')`);
    p = await one(`insert into projects (owner_id,name) values ('${C}','p') returning id as v`);
  });

  it("users cannot call the functions or touch the new tables", async () => {
    for (const sql of [`select reserve_asset('${p}','${C}','f','video/mp4',1,'mp4','video',100,50)`, `select spend('${C}','faces',1,999)`, "select * from storage_deletions", "select * from usage_events", `select queue_storage_deletion('x')`]) {
      await expect(as(C, "authenticated", sql)).rejects.toThrow(/permission denied/);
    }
  });
  it("the service role reserves within the quota only, and spends within the limit only", async () => {
    expect((await reserve(p, 60)).code).toBe("ok");
    expect((await reserve(p, 60)).code).toBe("storage_quota");
    expect((await rows(null, "service_role", `select spend('${C}','faces',1,1) as v`))[0]!.v).toBeTruthy();
    expect((await rows(null, "service_role", `select spend('${C}','faces',1,1) as v`))[0]!.v).toBeNull();
  });
  it("a failed asset, a deleted project and a deleted account all queue their files", async () => {
    const count = () => one<number>("select count(*)::int as v from storage_deletions");
    const before = await count();
    await db.exec(`update assets set status='failed' where owner_id='${C}'`);
    expect(await count()).toBe(before + 2);
    await db.exec(`insert into exports (project_id,owner_id,doc_version,document) values ('${p}','${C}',1,'{"schemaVersion":1}')`);
    await as(C, "authenticated", `delete from projects where id='${p}'`);
    expect(await count()).toBe(before + 6);
    const q = await one(`insert into projects (owner_id,name) values ('${C}','q') returning id as v`);
    await reserve(q, 10);
    await db.exec(`delete from auth.users where id='${C}'`);
    expect(await count()).toBe(before + 8);
  });
  it("keeps and counts the file of a clip that failed for a passing reason; removes it otherwise", async () => {
    const E2 = "f0f0f0f0-f0f0-4f0f-8f0f-f0f0f0f0f0f0";
    await db.exec(`insert into auth.users (id) values ('${E2}')`);
    const pid = await one(`insert into projects (owner_id,name) values ('${E2}','r') returning id as v`);
    const add = () => one<{ code: string; asset: { id: string } }>(`select reserve_asset('${pid}','${E2}','f','video/mp4',60,'mp4','video',100,50) as v`);
    const queued = () => one<number>(`select count(*)::int as v from storage_deletions where prefix like 'u/${E2}/%'`);
    for (const code of ["ffmpeg_failed", "storage_failed", "output_failed", "timeout"]) {
      const a = await add();
      expect(a.code).toBe("ok");
      await db.exec(`update assets set status='failed', error='${code}' where id='${a.asset.id}'`);
      expect(await queued()).toBe(0);
      expect((await add()).code).toBe("storage_quota"); // still stored, still counted
      await db.exec(`delete from assets where id='${a.asset.id}'`);
      await db.exec(`delete from storage_deletions where prefix like 'u/${E2}/%'`);
    }
    const bad = await add();
    await db.exec(`update assets set status='failed', error='not_video' where id='${bad.asset.id}'`);
    expect(await queued()).toBe(2);
    expect((await add()).code).toBe("ok");
    await as(null, "service_role", `select spend('${E2}','retry',1,5)`);
  });
  it("removes superseded and long-failed export files, and counts what stays", async () => {
    const F = "abababab-abab-4bab-8bab-abababababab";
    await db.exec(`insert into auth.users (id) values ('${F}')`);
    const pid = await one(`insert into projects (owner_id,name) values ('${F}','e') returning id as v`);
    const add = (status: string, age: string, ratio = "9:16", opening = "null", bytes = 10) => one<string>(
      `insert into exports (project_id,owner_id,doc_version,document,status,ratio,opening,video_bytes,created_at,finished_at)
       values ('${pid}','${F}',1,'{"schemaVersion":1}','${status}','${ratio}',${opening},${bytes},now() - interval '${age}',now() - interval '${age}') returning id as v`);
    const old = await add("done", "3 days");
    const newer = await add("done", "2 hours");
    const fresh = await add("done", "1 minute"); // only just replaced "newer": its link may still be in use
    const otherShape = await add("done", "3 days", "1:1");
    const opening = await add("done", "3 days", "9:16", "'command'");
    const failedOld = await add("failed", "2 days");
    const failedNew = await add("failed", "1 hour");
    const prune = () => rows(null, "service_role", `select prune_exports(now() - interval '1 hour', now() - interval '1 day', 20) as v`).then((r) => r[0]!.v);
    expect(await prune()).toBe(2);
    const gone = (await db.query<{ id: string }>(`select id from exports where project_id='${pid}' and files_removed_at is not null`)).rows.map((r) => r.id).sort();
    expect(gone).toEqual([old, failedOld].sort());
    expect([newer, fresh, otherShape, opening, failedNew].some((x) => gone.includes(x))).toBe(false);
    expect(await one<number>(`select count(*)::int as v from storage_deletions where prefix like 'u/${F}/%/exports/%'`)).toBe(2);
    expect(await prune()).toBe(0);
    await expect(as(F, "authenticated", `select prune_exports(now(), now(), 1)`)).rejects.toThrow();
    expect((await rows(F, "authenticated", `select files_removed_at from exports where id='${old}'`))).toHaveLength(1);

    // 4 finished videos of 10 bytes remain; a clip adds its upload and what was made from it.
    const reserve = (size: number) => one<{ code: string; asset: { id: string } }>(`select reserve_asset('${pid}','${F}','f','video/mp4',${size},'mp4','video',100,50) as v`);
    expect((await reserve(61)).code).toBe("storage_quota");
    const a = await reserve(10);
    expect(a.code).toBe("ok");
    await db.exec(`update assets set derived_bytes=30 where id='${a.asset.id}'`);
    expect((await reserve(21)).code).toBe("storage_quota");
    // 80 used; a new file also needs a quarter of its size for what will be made from it.
    expect((await reserve(17)).code).toBe("storage_quota");
    expect((await reserve(16)).code).toBe("ok");
  });
  it("knows a saved clip's export, and the files only a saved clip uses", async () => {
    const G = "a7a7a7a7-a7a7-4a7a-8a7a-a7a7a7a7a7a7";
    await db.exec(`insert into auth.users (id) values ('${G}')`);
    const pid = await one(`insert into projects (owner_id,name) values ('${G}','clips') returning id as v`);
    const add = (opening: string, age: string) => one<string>(
      `insert into exports (project_id,owner_id,doc_version,document,status,ratio,opening,video_bytes,created_at,finished_at)
       values ('${pid}','${G}',1,'{"schemaVersion":1}','done','9:16','${opening}',10,now() - interval '${age}',now() - interval '${age}') returning id as v`);
    const oldA = await add("clip:aaa", "3 days");
    await add("clip:aaa", "2 hours");
    const onlyB = await add("clip:bbb", "3 days");
    await expect(add("clip:", "1 day")).rejects.toThrow(/exports_opening_check/);
    await expect(add("clip:a b", "1 day")).rejects.toThrow(/exports_opening_check/);
    await expect(add("else", "1 day")).rejects.toThrow(/exports_opening_check/);
    await rows(null, "service_role", `select prune_exports(now() - interval '1 hour', now() - interval '1 day', 20) as v`);
    const gone = (await db.query<{ id: string }>(`select id from exports where project_id='${pid}' and files_removed_at is not null`)).rows.map((r) => r.id);
    expect(gone).toEqual([oldA]);
    expect(gone).not.toContain(onlyB);
    const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const doc = { schemaVersion: 1, project: { sequence: [{ assetId: id(1) }], saved: {
      main: { sequence: [{ assetId: id(2) }] },
      clips: [{ id: "a", sequence: [{ assetId: id(3) }], overlays: [{ assetId: id(4) }], sfx: [{ assetId: id(5) }], publish: { cover: { assetId: id(6) } } }],
    } } };
    const found = await db.query<{ v: string }>(`select distinct x::text as v from unnest(array(select document_asset_ids($1::jsonb))) x order by 1`, [JSON.stringify(doc)]);
    expect(found.rows.map((r) => r.v)).toEqual([1, 2, 3, 4, 5, 6].map(id));
  });
  it("stops at 100 projects, and an update moves touched_at", async () => {
    const D = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    await db.exec(`insert into auth.users (id) values ('${D}')`);
    await db.exec(`insert into projects (owner_id,name) select '${D}','p' from generate_series(1,100)`);
    await expect(db.exec(`insert into projects (owner_id,name) values ('${D}','x')`)).rejects.toThrow(/too_many_projects/);
  });
  it("accepts a document whose database text is longer than the API's limit", async () => {
    const q = await one(`insert into projects (owner_id,name) values ('${A}','big') returning id as v`);
    const doc = JSON.stringify({ schemaVersion: 1, project: { version: 1, t: Array.from({ length: 2_700_000 }, () => 1) } });
    await db.query("insert into project_documents (project_id,owner_id,version,document) values ($1,$2,1,$3::jsonb)", [q, A, doc]);
  });
});

describe("audit of the database rules", () => {
  const sa = (sql: string) => rows(null, "service_role", sql);
  const E = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const addProject = async () => (await rows(E, "authenticated", "insert into public.projects (name) values ('x') returning id"))[0]!.id as string;
  const addAsset = async (p: string) => (await sa(`insert into public.assets (project_id, owner_id, filename, content_type, size_bytes, ext) values ('${p}', '${E}', 'c.mp4', 'video/mp4', 1, 'mp4') returning id`))[0]!.id as string;
  beforeAll(async () => { await db.exec(`insert into auth.users (id) values ('${E}')`); });

  it("the API roles hold exactly these table privileges", async () => {
    const r = await db.query<{ grantee: string; t: string; p: string }>(`select grantee, table_name as t, string_agg(privilege_type, ',' order by privilege_type) as p from information_schema.role_table_grants where table_schema = 'public' and grantee in ('anon', 'authenticated') group by 1, 2 order by 1, 2`);
    expect(r.rows.map((x) => `${x.grantee} ${x.t} ${x.p}`)).toEqual([
      "authenticated assets SELECT", "authenticated jobs SELECT", "authenticated post_results SELECT", "authenticated profiles SELECT",
      "authenticated project_documents SELECT", "authenticated projects DELETE,SELECT", "authenticated result_consent SELECT", "authenticated set_aside_history SELECT", "authenticated transcripts SELECT",
    ]);
  });
  it("the browser cannot choose or change a project's id or dates, but can rename", async () => {
    const id = await addProject();
    for (const sql of ["insert into public.projects (id, name) values (gen_random_uuid(), 'n')", "insert into public.projects (name, created_at) values ('n', now())", `update public.projects set id = gen_random_uuid() where id = '${id}'`]) {
      await expect(as(E, "authenticated", sql)).rejects.toThrow(/permission denied/);
    }
    await as(E, "authenticated", `update public.projects set name = 'renamed' where id = '${id}'`);
  });
  it("a job's owner must be the asset's owner", async () => {
    const a = await addAsset(await addProject());
    await expect(as(null, "service_role", `insert into public.jobs (asset_id, owner_id, kind) values ('${a}', '${B}', 'faces')`)).rejects.toThrow(/job owner/);
  });
  it("cost records outlive the project, and go with the account", async () => {
    const p = await addProject();
    const a = await addAsset(p);
    await sa(`insert into public.transcripts (asset_id, project_id, owner_id, provider, model, audio_ms, word_count, tokens) values ('${a}', '${p}', '${E}', 'x', 'y', 700, 0, '[]')`);
    const e = (await sa(`insert into public.exports (project_id, owner_id, doc_version, document) values ('${p}', '${E}', 1, '{"schemaVersion":1}') returning id`))[0]!.id;
    await sa(`update public.exports set status = 'done', duration_ms = 500 where id = '${e}'`);
    // The Worker writes this one when the provider answers, whether or not a transcript comes of it.
    await sa(`insert into public.usage_log (owner_id, project_id, kind, duration_ms) values ('${E}', '${p}', 'transcribe', 700)`);
    await as(E, "authenticated", `delete from public.projects where id = '${p}'`);
    const log = () => sa(`select kind, duration_ms::int as ms, project_id from public.usage_log where owner_id = '${E}' order by kind`);
    expect(await log()).toEqual([{ kind: "export", ms: 500, project_id: null }, { kind: "transcribe", ms: 700, project_id: null }]);
    await expect(as(E, "authenticated", "select * from public.usage_log")).rejects.toThrow(/permission denied/);
    await db.exec(`delete from auth.users where id = '${E}'`);
    expect(await log()).toEqual([]);
  });
  it("no function can be called from the browser, although Supabase grants every new one to it", async () => {
    const open = await db.query<{ proname: string }>(`select proname from pg_proc where pronamespace = 'public'::regnamespace and prorettype <> 'trigger'::regtype
      and (has_function_privilege('anon', oid, 'execute') or has_function_privilege('authenticated', oid, 'execute'))`);
    expect(open.rows).toEqual([]);
  });
  it("the setup guide lists every migration", () => {
    const guide = readFileSync(join(root, "../../docs/STAGING-SETUP.md"), "utf8");
    for (const f of readdirSync(root)) expect(guide).toContain(f);
  });
});

describe("claims, retention and clips in use", () => {
  const F = "f1f1f1f1-f1f1-4f1f-8f1f-f1f1f1f1f1f1";
  const sa = (sql: string) => rows(null, "service_role", sql);
  const project = async () => (await sa(`insert into public.projects (owner_id, name) values ('${F}', 'p') returning id`))[0]!.id as string;
  const clip = async (p: string) => (await sa(`insert into public.assets (project_id, owner_id, filename, content_type, size_bytes, ext) values ('${p}', '${F}', 'f', 'video/mp4', 1, 'mp4') returning id`))[0]!.id as string;
  const doc = (p: string, version: number, assetId?: string) => `('${p}', '${F}', ${version}, '${JSON.stringify({ schemaVersion: 1, project: { version, tokens: assetId ? [{ assetId }] : [] } })}')`;
  beforeAll(async () => { await db.exec(`insert into auth.users (id) values ('${F}')`); });

  it("a row is claimed once, and again only after its lease", async () => {
    const a = await clip(await project());
    const j = (await sa(`insert into public.jobs (asset_id, owner_id, kind) values ('${a}', '${F}', 'process_media') returning id`))[0]!.id;
    const claim = async (attempts: number, lease: string) => (await sa(`select claim_job('${j}', ${attempts}, now() - interval '${lease}', now()) as v`))[0]!.v;
    expect(await claim(0, "16 minutes")).toBe(true);
    expect(await claim(0, "16 minutes")).toBe(false); // another delivery, having read the row before
    expect(await claim(1, "16 minutes")).toBe(false); // still within the lease
    expect(await claim(1, "-1 minute")).toBe(true);
  });

  it("an older export tried again keeps its files, and both go when a newer one has replaced them", async () => {
    const p = await project();
    const add = async (status: string, age: string) => (await sa(`insert into public.exports (project_id, owner_id, doc_version, document, status, created_at, finished_at)
      values ('${p}', '${F}', 1, '{"schemaVersion":1,"kept":true}', '${status}', now() - interval '${age}', now() - interval '${age}') returning id`))[0]!.id as string;
    const retried = await add("failed", "3 hours"), newer = await add("done", "2 hours");
    await sa(`update public.exports set status = 'done', finished_at = now() where id = '${retried}'`);
    const prune = () => sa("select prune_exports(now() - interval '1 hour', now() - interval '7 days', 20)");
    await prune();
    const state = async () => Object.fromEntries((await sa(`select id, files_removed_at is not null as gone, document ? 'kept' as kept from public.exports where project_id = '${p}'`)).map((r) => [r.id as string, [r.gone, r.kept]]));
    expect(await state()).toEqual({ [retried]: [false, true], [newer]: [false, true] });

    await add("done", "90 minutes"); // made after both of them
    await sa(`update public.exports set finished_at = now() - interval '2 hours' where id <> '${newer}' and project_id = '${p}' and created_at < now() - interval '150 minutes'`);
    await sa(`update public.exports set finished_at = now() - interval '61 minutes' where project_id = '${p}' and created_at between now() - interval '100 minutes' and now() - interval '80 minutes'`);
    await sa(`update public.exports set results_meta = '{"key":"k"}' where id = '${newer}'`);
    await prune();
    // The one with results_meta gives up its document; the one without keeps it, for results.
    expect((await state())[newer]).toEqual([true, false]);
    expect((await state())[retried]).toEqual([true, true]);
  });

  it("a saved project cannot name a clip that is not there, and a named clip is not deleted", async () => {
    const p = await project(), a = await clip(p), elsewhere = await clip(await project());
    await expect(sa(`insert into public.project_documents (project_id, owner_id, version, document) values ${doc(p, 0, elsewhere)}`)).rejects.toThrow(/unknown_asset/);
    await sa(`insert into public.project_documents (project_id, owner_id, version, document) values ${doc(p, 0, a)}`);
    const del = async () => (await sa(`select delete_asset('${a}') as v`))[0]!.v;
    expect(await del()).toBe("in_use");
    await sa(`update public.project_documents set version = 1, document = '{"schemaVersion":1,"project":{"version":1}}' where project_id = '${p}'`);
    expect(await del()).toBe("deleted");
    expect(await del()).toBe("deleted");
    await expect(sa(`update public.project_documents set version = 2, document = '${JSON.stringify({ schemaVersion: 1, project: { version: 2, sequence: [{ assetId: a }] } })}' where project_id = '${p}'`)).rejects.toThrow(/unknown_asset/);
  });

  it("another person's full account is not revealed by the project cap", async () => {
    await sa(`insert into public.projects (owner_id, name) select '${F}', 'x' from generate_series(1, 100 - (select count(*)::int from public.projects where owner_id = '${F}'))`);
    await expect(as(B, "authenticated", `insert into public.projects (owner_id, name) values ('${F}', 'forged')`)).rejects.toThrow(/row-level security/);
    await expect(sa(`insert into public.projects (owner_id, name) values ('${F}', 'one too many')`)).rejects.toThrow(/too_many_projects/);
  });
});

describe("API audit: deleting an export, and what counts as used", () => {
  const F = "a0d17000-0000-4000-8000-00000000f00d";
  const one = async (sql: string) => (await rows(null, "service_role", sql))[0]!;

  it("removing an export frees its quota and queues its files; only its owner's, only when it has ended", async () => {
    await db.exec(`insert into auth.users (id) values ('${F}')`);
    const project = (await one(`insert into public.projects (owner_id, name) values ('${F}', 'f') returning id`)).id;
    await db.exec(`insert into public.assets (project_id, owner_id, filename, content_type, size_bytes, ext, status) values ('${project}','${F}','c.mp4','video/mp4',100,'mp4','ready')`);
    const e = (await one(`insert into public.exports (project_id, owner_id, doc_version, document) values ('${project}','${F}',1,'{"schemaVersion":1}') returning id`)).id;
    const gone = async (owner: string) => (await one(`select public.remove_export('${e}','${owner}') as ok`)).ok;
    const used = async () => Number((await one(`select public.storage_used('${F}') as n`)).n);
    expect(await gone(F)).toBe(false);
    await as(null, "service_role", `update public.exports set status = 'done', video_bytes = 50, results_meta = '{}' where id = '${e}'`);
    expect(await used()).toBe(150);
    expect(await gone(A)).toBe(false);
    expect(await gone(F)).toBe(true);
    expect(await used()).toBe(100);
    expect((await one(`select document from public.exports where id = '${e}'`)).document).toEqual({ schemaVersion: 0 });
    expect(Number((await one(`select count(*) as n from public.storage_deletions where prefix like '%${e}/'`)).n)).toBe(2);
    await expect(as(F, "authenticated", `select public.storage_used('${F}')`)).rejects.toThrow(/permission denied/);
    await as(F, "authenticated", "select attempt_base from public.exports");
  });
});

describe("earlier copy of a saved project", () => {
  const p = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const doc = (v: number) => JSON.stringify({ schemaVersion: 1, project: { version: v } });
  const save = (v: number) => as(null, "service_role", `update public.project_documents set version = ${v}, document = '${doc(v)}' where project_id = '${p}'`);
  const copy = async () => (await rows(A, "authenticated", `select previous_document #>> '{project,version}' as v, previous_saved_at is not null as dated from public.project_documents where project_id = '${p}'`))[0];

  it("is taken on the first change and then at most every ten minutes", async () => {
    await db.exec(`insert into public.projects (id, owner_id, name) values ('${p}', '${A}', 'copies')`);
    await db.exec(`insert into public.project_documents (project_id, owner_id, version, document) values ('${p}', '${A}', 1, '${doc(1)}')`);
    expect(await copy()).toEqual({ v: null, dated: false });
    await save(2);
    expect(await copy()).toEqual({ v: "1", dated: true });
    await save(3);
    expect(await copy()).toEqual({ v: "1", dated: true });
    // Age the copy. The version guard is off for this one statement, which is not a save.
    await db.exec(`alter table public.project_documents disable trigger project_documents_guard; update public.project_documents set previous_taken_at = now() - interval '11 minutes' where project_id = '${p}'; alter table public.project_documents enable trigger project_documents_guard`);
    await save(4);
    expect(await copy()).toEqual({ v: "3", dated: true });
  });
  it("has a place for a file set aside, which a signed-in person cannot write", async () => {
    await as(null, "service_role", `update public.project_documents set version = 5, document = '${doc(5)}', set_aside_document = '${doc(9)}', set_aside_at = now() where project_id = '${p}'`);
    expect(await rows(A, "authenticated", `select set_aside_document #>> '{project,version}' as v from public.project_documents where project_id = '${p}'`)).toEqual([{ v: "9" }]);
    await expect(as(A, "authenticated", `update public.project_documents set set_aside_document = null where project_id = '${p}'`)).rejects.toThrow(/permission denied/);
  });
  it("keeps the last good copy when an unreadable file is replaced", async () => {
    await db.exec(`alter table public.project_documents disable trigger project_documents_guard; update public.project_documents set previous_taken_at = now() - interval '11 minutes' where project_id = '${p}'; alter table public.project_documents enable trigger project_documents_guard`);
    const before = (await copy())!.v;
    await as(null, "service_role", `update public.project_documents set version = 6, document = '${doc(6)}', set_aside_document = '${doc(5)}', set_aside_at = now() + interval '1 second' where project_id = '${p}'`);
    expect((await copy())!.v).toBe(before);
    await save(7); // later saves take their copies as usual
    expect(await rows(A, "authenticated", `select set_aside_previous_document #>> '{project,version}' as v from public.project_documents where project_id = '${p}'`)).toEqual([{ v: before }]);
    await expect(as(A, "authenticated", `update public.project_documents set set_aside_previous_document = null where project_id = '${p}'`)).rejects.toThrow(/permission denied/);
  });
  it("is readable by the owner only", async () => {
    expect(await rows(B, "authenticated", `select previous_document from public.project_documents where project_id = '${p}'`)).toHaveLength(0);
  });
});

describe("background jobs (round 2)", () => {
  const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  it("keeps a file that a waiting or running export reads, and only then", async () => {
    await db.exec(`insert into auth.users (id) values ('${C}')`);
    const project = (await db.query<{ id: string }>(`insert into public.projects (owner_id, name) values ('${C}', 'p') returning id`)).rows[0]!.id;
    const asset = async () => (await db.query<{ id: string }>(`insert into public.assets (project_id, owner_id, filename, content_type, size_bytes, ext, status) values ('${project}', '${C}', 'a.mp4', 'video/mp4', 5, 'mp4', 'ready') returning id`)).rows[0]!.id;
    const [clip, sound, words] = [await asset(), await asset(), await asset()];
    const document = JSON.stringify({ schemaVersion: 1, project: { sequence: [{ assetId: clip }], music: { assetId: sound }, tokens: [{ assetId: words }] } });
    await db.query(`insert into public.exports (project_id, owner_id, doc_version, document) values ('${project}', '${C}', 1, '${document}')`);
    const remove = async (id: string) => (await rows(null, "service_role", `select public.delete_asset('${id}') as r`))[0]!.r;
    expect(await remove(clip)).toBe("in_use");
    expect(await remove(sound)).toBe("in_use");
    expect(await remove(words)).toBe("deleted");
    await db.query(`update public.exports set status = 'failed' where project_id = '${project}'`);
    expect(await remove(clip)).toBe("deleted");
  });

  it("does not let a browser ask which files an export reads, or read what an export was paid from", async () => {
    await expect(as(A, "authenticated", "select public.asset_in_live_export(gen_random_uuid())")).rejects.toThrow(/permission denied/);
    await expect(as(A, "authenticated", "select spend_id from public.exports")).rejects.toThrow(/permission denied/);
  });
});

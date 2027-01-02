import type { PGlite } from "@electric-sql/pglite";
import { documentAssetIds, RESULT_RULES, type Project } from "@reelwright/core";
import { LIMITS, TRANSIENT_JOB_ERRORS, type JobError } from "@reelwright/media";
import { beforeAll, describe, expect, it } from "vitest";
import { migratedDb } from "../src/migrated";

/** Database audit (Section 1): what 20270121000100 changed, and the numbers and lists that SQL repeats from the code. */
let db: PGlite;
beforeAll(async () => { db = await migratedDb(); });

const rows = async (sql: string) => (await db.query(sql)).rows as Record<string, any>[];
const one = async <T = any>(sql: string) => (await rows(sql))[0]!.v as T;
const uuid = (n: number) => `${String(70_000_000 + n)}-0000-4000-8000-000000000000`;
let n = 0;
async function account() {
  const id = uuid(++n);
  await db.exec(`insert into auth.users (id) values ('${id}')`);
  const project = await one<string>(`insert into projects (owner_id,name) values ('${id}','p') returning id as v`);
  return { id, project };
}
type Acc = Awaited<ReturnType<typeof account>>;
const clip = (a: Acc, size = 100, status = "ready") => one<string>(
  `insert into assets (project_id,owner_id,filename,content_type,size_bytes,ext,status) values ('${a.project}','${a.id}','c.mp4','video/mp4',${size},'mp4','${status}') returning id as v`);

// Every reason a clip can fail for. A new one will not compile until it is listed here.
const ERRORS = Object.keys({
  probe_failed: 0, not_video: 0, not_audio: 0, no_audio_stream: 0, no_video_stream: 0, unsupported_codec: 0, too_long: 0,
  too_big_dimensions: 0, unavailable: 0, ffmpeg_failed: 0, timeout: 0, output_failed: 0, storage_failed: 0, upload_missing: 0,
} satisfies Record<JobError, 0>) as JobError[];

describe("the database and the code agree", () => {
  it("on which failures keep the file, in the total and in each project's share", async () => {
    for (const e of ERRORS) {
      const a = await account();
      const id = await clip(a, 1000, "processing");
      await db.exec(`update assets set status='failed', error='${e}' where id='${id}'`);
      const held = (TRANSIENT_JOB_ERRORS as readonly string[]).includes(e) ? 1000 : 0;
      expect(await one(`select asset_error_passes('${e}') as v`), e).toBe(held > 0);
      expect(Number(await one(`select storage_used('${a.id}') as v`)), e).toBe(held);
      const shares = await one<{ bytes: number }[]>(`select storage_by_project('${a.id}') as v`);
      expect(shares.reduce((sum, s) => sum + s.bytes, 0), e).toBe(held);
    }
  });

  it("on how many projects an account may have", async () => {
    const a = await account();
    await db.exec(`insert into projects (owner_id,name) select '${a.id}', 'p' from generate_series(2, ${LIMITS.maxProjectsPerUser})`);
    await expect(db.exec(`insert into projects (owner_id,name) values ('${a.id}','one too many')`)).rejects.toThrow(/too_many_projects/);
  });

  it("on how many views make a post count", async () => {
    const source = await one<string>(`select prosrc as v from pg_proc where proname = 'mark_result_counted'`);
    expect(source).toContain(`new.views >= ${RESULT_RULES.minViews} `);
  });

  it("on which clips a project names, saved clips included, and which an export reads", async () => {
    const id = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    const timeline = (from: number) => ({
      sequence: [{ assetId: id(from) }], overlays: [{ assetId: id(from + 1) }], sfx: [{ assetId: id(from + 2) }, { kind: "pop" }],
      publish: { cover: { assetId: id(from + 3) } },
    });
    const project = { tokens: [{ assetId: id(1) }], music: { assetId: id(2) }, ...timeline(10), saved: { clips: [timeline(20)], main: timeline(30) } };
    const doc = JSON.stringify({ schemaVersion: 1, project });
    const named = async (fn: string, d = doc) => (await rows(`select x as v from unnest(public.${fn}('${d}')) x order by 1`)).map((r) => r.v);
    expect(await named("document_asset_ids")).toEqual([...documentAssetIds(project as unknown as Project)].sort());
    // An export reads the timeline on screen and the music: not the words, not the cover, and no saved clip.
    expect(await named("export_asset_ids")).toEqual([id(2), id(10), id(11), id(12)]);
  });
});

describe("audit fixes", () => {
  it("clears storage holds that have run out, and keeps the others", async () => {
    const a = await account();
    await db.exec(`insert into storage_holds (owner_id,bytes,until) values ('${a.id}',1,now() - interval '1 second'), ('${a.id}',2,now() + interval '1 hour')`);
    await db.exec("select prune_exports(now() - interval '1 hour', now() - interval '7 days', 20)");
    expect((await rows(`select bytes::int as v from storage_holds where owner_id='${a.id}'`)).map((r) => r.v)).toEqual([2]);
  });

  const doc = (version: number) => JSON.stringify({ schemaVersion: 1, project: { version } });
  it("keeps earlier set-aside files, five of each project, readable by the owner only", async () => {
    const a = await account(), b = await account();
    await db.exec(`insert into project_documents (project_id,owner_id,version,document) values ('${a.project}','${a.id}',0,'${doc(0)}')`);
    for (let i = 1; i <= 8; i++) {
      await db.exec(`update project_documents set version=${i}, document='${doc(i)}', set_aside_document='{"file":${i}}', set_aside_at=now() + interval '${i} seconds' where project_id='${a.project}'`);
    }
    // The latest stays on the project; the five before it are kept here.
    const kept = async () => (await rows(`select (document->>'file')::int as v from set_aside_history where project_id='${a.project}' order by id desc`)).map((r) => r.v);
    expect(await kept()).toEqual([7, 6, 5, 4, 3]);
    const as = async (user: string, sql: string) => {
      await db.exec("begin");
      try {
        await db.exec(`set local role authenticated`);
        await db.exec(`select set_config('request.jwt.claims', '${JSON.stringify({ sub: user, role: "authenticated" })}', true)`);
        return (await db.query(sql)).rows;
      } finally { await db.exec("rollback"); }
    };
    expect(await as(a.id, "select id from set_aside_history")).toHaveLength(5);
    expect(await as(b.id, "select id from set_aside_history")).toHaveLength(0);
    await expect(as(a.id, "delete from set_aside_history")).rejects.toThrow(/permission denied/);
    await db.exec(`delete from auth.users where id='${a.id}'`);
    expect(await kept()).toEqual([]);
  });

  it("dates a transcript from when it was last made", async () => {
    const a = await account();
    const id = await clip(a);
    await db.exec(`insert into transcripts (asset_id,project_id,owner_id,provider,model,secondary_languages,audio_ms,word_count,warnings,tokens,created_at)
      values ('${id}','${a.project}','${a.id}','p','m','{}',1,0,'[]','[]',now() - interval '1 day')`);
    const old = () => one<boolean>(`select created_at < now() - interval '1 hour' as v from transcripts where asset_id='${id}'`);
    await db.exec(`update transcripts set warnings='[]' where asset_id='${id}'`);
    expect(await old()).toBe(true);
    await db.exec(`update transcripts set tokens='[]' where asset_id='${id}'`);
    expect(await old()).toBe(false);
  });

  it("refuses moments under another owner or project than their video's, and a sound track list that is not a list", async () => {
    const a = await account(), b = await account();
    const id = await clip(a);
    const add = (owner: string, project: string) => db.exec(`insert into moments (asset_id,owner_id,project_id,length,items) values ('${id}','${owner}','${project}','short','[]')`);
    await expect(add(b.id, a.project)).rejects.toThrow(/must match their asset/);
    await expect(add(a.id, b.project)).rejects.toThrow(/must match their asset/);
    await add(a.id, a.project);
    await expect(db.exec(`update moments set owner_id='${b.id}'`)).rejects.toThrow(/must match their asset/);
    await expect(db.exec(`update assets set sound_tracks='{}' where id='${id}'`)).rejects.toThrow(/assets_sound_tracks_check/);
    await db.exec(`update assets set sound_tracks='[]' where id='${id}'`);
  });

  it("has row-level security forced on every table, and no sequence the browser can use", async () => {
    expect(await rows("select relname as v from pg_class where relnamespace='public'::regnamespace and relkind='r' and not (relrowsecurity and relforcerowsecurity)")).toEqual([]);
    expect(await rows("select relname as v from pg_class where relnamespace='public'::regnamespace and relkind='S' and (has_sequence_privilege('anon', oid, 'usage') or has_sequence_privilege('authenticated', oid, 'usage'))")).toEqual([]);
    expect(await rows("select proname as v from pg_proc where pronamespace='public'::regnamespace and not exists (select 1 from unnest(coalesce(proconfig,'{}')) c where c like 'search_path=%')")).toEqual([]);
  });
});

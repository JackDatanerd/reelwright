import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { migratedDb } from "../src/migrated";
import { TRANSIENT_JOB_ERRORS } from "../../media/src/jobs";

/** Storage audit (Section 3): the real migrations, in an in-process Postgres. */
let db: PGlite;
beforeAll(async () => { db = await migratedDb(); });

const rows = async (sql: string) => (await db.query(sql)).rows as Record<string, any>[];
const one = async <T = any>(sql: string) => (await rows(sql))[0]!.v as T;
let n = 0;
async function account() {
  const id = `${String(50_000_000 + ++n)}-0000-4000-8000-000000000000`;
  await db.exec(`insert into auth.users (id) values ('${id}')`);
  const project = await one<string>(`insert into projects (owner_id,name) values ('${id}','p') returning id as v`);
  return { id, project };
}
type Acc = Awaited<ReturnType<typeof account>>;
const clip = (a: Acc, size = 100, status = "ready") => one<string>(
  `insert into assets (project_id,owner_id,filename,content_type,size_bytes,ext,status) values ('${a.project}','${a.id}','c.mp4','video/mp4',${size},'mp4','${status}') returning id as v`);
const done = (a: Acc, age: string) => one<string>(
  `insert into exports (project_id,owner_id,doc_version,document,status,video_bytes,created_at,finished_at) values ('${a.project}','${a.id}',1,'{"schemaVersion":1}','done',10,now() - interval '${age}',now() - interval '${age}') returning id as v`);
const used = async (a: Acc) => Number(await one(`select storage_used('${a.id}') as v`));
const prune = () => db.exec(`select prune_exports(now() - interval '1 hour', now() - interval '7 days', 100)`);
const removed = (id: string) => one<boolean>(`select files_removed_at is not null as v from exports where id='${id}'`);

describe("superseded videos", () => {
  it("keeps the older video when the person has deleted the newer one", async () => {
    const a = await account();
    const older = await done(a, "3 hours"), newer = await done(a, "2 hours");
    expect(await one(`select remove_export('${newer}','${a.id}') as v`)).toBe(true);
    await prune();
    expect(await removed(older)).toBe(false);
  });
  it("still removes every replaced one of a chain", async () => {
    const a = await account();
    const [x, y, z] = [await done(a, "4 hours"), await done(a, "3 hours"), await done(a, "2 hours")];
    await prune();
    expect([await removed(x), await removed(y), await removed(z)]).toEqual([true, true, false]);
  });
});

describe("deleting a file record", () => {
  it("queues the unfinished multipart upload to be aborted, also when the whole project goes", async () => {
    const a = await account();
    const id = await clip(a, 100, "uploading");
    await db.exec(`update assets set upload_id='UP1' where id='${id}'`);
    await db.exec(`delete from projects where id='${a.project}'`);
    expect(await rows(`select upload_key, upload_id from storage_deletions where upload_id is not null and prefix like 'u/${a.id}/%'`))
      .toEqual([{ upload_key: `u/${a.id}/${a.project}/${id}/original.mp4`, upload_id: "UP1" }]);
  });
  it("keeps the size counted while a single-piece link could still write the file", async () => {
    const a = await account();
    const id = await clip(a, 100, "uploading");
    await db.exec(`update assets set link_until = now() + interval '15 minutes' where id='${id}'`);
    await db.exec(`delete from assets where id='${id}'`);
    expect(await used(a)).toBe(100);
    expect(await one(`select count(*)::int as v from storage_deletions where prefix like '%${id}/' and not_before > now() + interval '19 minutes' and not_before < now() + interval '21 minutes'`)).toBe(1);
    await db.exec(`update storage_holds set until = now() - interval '1 second'`);
    expect(await used(a)).toBe(0);
  });
  it("holds nothing for an upload in parts, and holds once for a failed file deleted afterwards", async () => {
    const a = await account();
    const parts = await clip(a, 100, "uploading");
    await db.exec(`delete from assets where id='${parts}'`);
    expect(await used(a)).toBe(0);
    const bad = await clip(a, 40, "processing");
    await db.exec(`update assets set link_until = now() + interval '15 minutes' where id='${bad}'`);
    await db.exec(`update assets set status='failed', error='not_video' where id='${bad}'`);
    expect(await used(a)).toBe(40);
    await db.exec(`delete from assets where id='${bad}'`);
    expect(await used(a)).toBe(40);
  });
});

describe("room set aside", () => {
  const create = (a: Acc, bytes: number, max: number) => one<{ code: string; export?: { id: string; reserved_bytes: number } }>(
    `select create_export('${a.project}','${a.id}',1,'{"schemaVersion":1}','9:16',null,null,${bytes},${max}) as v`);

  it("counts a quarter more for a file not yet processed, then what was made from it", async () => {
    const a = await account();
    const id = await clip(a, 100, "processing");
    expect(await used(a)).toBe(125);
    await db.exec(`update assets set status='ready', derived_bytes=7 where id='${id}'`);
    expect(await used(a)).toBe(107);
    const reserve = (size: number) => one<{ code: string }>(`select reserve_asset('${a.project}','${a.id}','f','video/mp4',${size},'mp4','video',207,50) as v`);
    expect((await reserve(81)).code).toBe("storage_quota");
    expect((await reserve(80)).code).toBe("ok");
  });
  it("reserves an export's size until it has finished or failed", async () => {
    const a = await account();
    await clip(a, 100);
    expect((await create(a, 401, 500)).code).toBe("storage_quota");
    const made = await create(a, 300, 500);
    expect(made.code).toBe("ok");
    expect(await used(a)).toBe(400);
    expect((await create(a, 50, 500)).code).toBe("live");
    expect((await create(a, 300, 500)).code).toBe("live"); // not "no room": the running one is what holds it
    const id = made.export!.id;
    await db.exec(`update exports set status='failed', error='timeout', finished_at=now() where id='${id}'`);
    expect(await used(a)).toBe(100);
    const again = (bytes: number) => one<{ code: string }>(`select requeue_export('${id}',0,null,${bytes},500) as v`);
    expect((await again(401)).code).toBe("storage_quota");
    expect((await again(200)).code).toBe("ok");
    expect(await used(a)).toBe(300);
    expect((await again(200)).code).toBe("live"); // already queued
    expect((await again(401)).code).toBe("live");
    await db.exec(`update exports set status='done', video_bytes=60, finished_at=now() where id='${id}'`);
    expect(await used(a)).toBe(160);
  });
  it("is for the service role only", async () => {
    for (const f of ["create_export(uuid,uuid,integer,jsonb,text,text,uuid,bigint,bigint)", "requeue_export(uuid,integer,uuid,bigint,bigint)", "orphan_prefixes(text[],boolean)"]) {
      expect(await one(`select has_function_privilege('authenticated','public.${f}','execute') as v`)).toBe(false);
      expect(await one(`select has_function_privilege('anon','public.${f}','execute') as v`)).toBe(false);
    }
  });
});

describe("folders nothing claims", () => {
  const gone = "99999999-9999-4999-8999-999999999999";
  const find = (list: string[], del: boolean) => one<string[]>(`select orphan_prefixes(array[${list.map((x) => `'${x}'`).join()}]::text[], ${del}) as v`);
  it("names only those, and queues them only when asked", async () => {
    const a = await account(), other = await account();
    const live = `u/${a.id}/${a.project}/${await clip(a)}/`;
    const kept = `u/${a.id}/${a.project}/exports/${await done(a, "1 hour")}/`;
    const removedExport = await done(a, "2 hours");
    await db.exec(`update exports set files_removed_at = now() where id='${removedExport}'`);
    await db.exec(`delete from storage_deletions`);
    const orphans = [`u/${a.id}/${a.project}/${gone}/`, `u/${a.id}/${a.project}/exports/${removedExport}/`,
      `u/${other.id}/${a.project}/${live.split("/")[3]}/`]; // right file, wrong owner
    const list = [live, kept, ...orphans, "u/short/", "u/"];
    expect((await find(list, false)).sort()).toEqual([...orphans].sort());
    expect(await one(`select count(*)::int as v from storage_deletions`)).toBe(0);
    await find(list, true);
    expect(await one(`select count(*)::int as v from storage_deletions`)).toBe(3);
    expect(await find(list, true)).toEqual([]); // already queued
  });
  it("finds nothing in a database that has no files at all", async () => {
    await db.exec(`delete from assets`);
    expect(await find([`u/${gone}/${gone}/${gone}/`], false)).toEqual([]);
  });
});

describe("storage by project", () => {
  it("counts a failed clip for every reason that keeps its file, and for no other", async () => {
    for (const error of [...TRANSIENT_JOB_ERRORS, "probe_failed"]) {
      const a = await account();
      const id = await clip(a, 1000, "processing");
      await db.exec(`update assets set status='failed', error='${error}' where id='${id}'`);
      const kept = error === "probe_failed" ? [] : [{ projectId: a.project, bytes: 1000 }];
      expect(await one(`select storage_by_project('${a.id}') as v`), error).toEqual(kept);
      expect(await used(a), error).toBe(kept.length ? 1000 : 0);
    }
  });
  it("adds up to what storage_used counts, and only the service may ask", async () => {
    const a = await account();
    await db.exec(`insert into assets (project_id,owner_id,filename,content_type,size_bytes,ext,status,fingerprint) values ('${a.project}','${a.id}','c.mp4','video/mp4',1000,'mp4','uploading','${"a".repeat(64)}')`);
    await done(a, "1 hour");
    expect(await one(`select storage_by_project('${a.id}') as v`)).toEqual([{ projectId: a.project, bytes: 1260 }]);
    expect(await used(a)).toBe(1260);
    expect(await one(`select has_function_privilege('authenticated', 'public.storage_by_project(uuid)', 'execute') as v`)).toBe(false);
  });
});

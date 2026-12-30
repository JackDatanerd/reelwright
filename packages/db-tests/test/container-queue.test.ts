import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";
import { migratedDb } from "../src/migrated";

/** Background jobs audit, round 4: the order in which waiting work gets a container. */
let db: PGlite;
let n = 0;
beforeEach(async () => { db = await migratedDb(); }, 60_000);

const one = async <T = string>(sql: string) => ((await db.query(sql)).rows[0] as { v: T }).v;
async function account() {
  const id = `6000000${(++n) % 10}-0000-4000-8000-${String(n).padStart(12, "0")}`;
  await db.exec(`insert into auth.users (id) values ('${id}')`);
  const project = await one(`insert into projects (owner_id,name) values ('${id}','p') returning id as v`);
  return { id, project };
}
type Acc = Awaited<ReturnType<typeof account>>;
async function job(a: Acc) {
  const asset = await one(`insert into assets (project_id,owner_id,filename,content_type,size_bytes,ext,status) values ('${a.project}','${a.id}','c.mp4','video/mp4',1,'mp4','ready') returning id as v`);
  return one(`insert into jobs (asset_id,owner_id,kind) values ('${asset}','${a.id}','process_media') returning id as v`);
}
const exportOf = (a: Acc) => one(`insert into exports (project_id,owner_id,doc_version,document) values ('${a.project}','${a.id}',1,'{"schemaVersion":1}') returning id as v`);
const claim = (id: string, table = "jobs", max = 2, each = 2) =>
  one(`select start_container_work('${table}','${id}',(select attempts from ${table} where id='${id}'),now() - interval '16 minutes',now(),${max},${each}) as v`);
const finish = (id: string) => db.exec(`update jobs set status='done' where id='${id}'`);
const since = (id: string, table = "jobs") => one<string | null>(`select waiting_since::text as v from ${table} where id='${id}'`);

describe("waiting for a container", () => {
  it("gives a freed place to what has waited longest, whoever asks first", async () => {
    const [a, b, c] = [await account(), await account(), await account()];
    const busy = [await job(a), await job(a)];
    for (const j of busy) expect(await claim(j)).toBe("claimed");
    const older = await exportOf(b);
    expect(await claim(older, "exports")).toBe("full");
    await finish(busy[0]!);
    const newer = await job(c);
    expect(await claim(newer)).toBe("full");
    expect(await claim(older, "exports")).toBe("claimed");
    // A container that then fails to start does not cost it its place.
    const place = await since(older, "exports");
    await db.exec(`update exports set status='queued' where id='${older}'`);
    expect(await since(older, "exports")).toBe(place);
    await db.exec(`update exports set status='done' where id='${older}'`);
    expect(await since(older, "exports")).toBeNull();
  });

  it("does not hold a place for someone who is at their own limit", async () => {
    const [a, b] = [await account(), await account()];
    expect(await claim(await job(a), "jobs", 3, 1)).toBe("claimed");
    const blocked = await job(a);
    expect(await claim(blocked, "jobs", 3, 1)).toBe("full");
    expect(await claim(await job(b), "jobs", 3, 1)).toBe("claimed");
  });

  it("keeps one owner's own work in order", async () => {
    const a = await account();
    const busy = await job(a);
    expect(await claim(busy, "jobs", 5, 1)).toBe("claimed");
    const older = await job(a), newer = await job(a);
    expect(await claim(older, "jobs", 5, 1)).toBe("full");
    await finish(busy);
    expect(await claim(newer, "jobs", 5, 1)).toBe("full");
    expect(await claim(older, "jobs", 5, 1)).toBe("claimed");
  });

  it("passes over work that has stopped asking, and work that was cancelled", async () => {
    const [a, b, c] = [await account(), await account(), await account()];
    const busy = await job(a);
    expect(await claim(busy, "jobs", 1)).toBe("claimed");
    const lost = await job(b), cancelled = await job(c);
    for (const j of [lost, cancelled]) expect(await claim(j, "jobs", 1)).toBe("full");
    await finish(busy);
    await db.exec(`update jobs set status='failed' where id='${cancelled}'`);
    expect(await since(cancelled)).toBeNull();
    await db.exec(`alter table jobs disable trigger jobs_touch; update jobs set touched_at = now() - interval '5 minutes' where id='${lost}'; alter table jobs enable trigger jobs_touch`);
    expect(await claim(await job(a), "jobs", 1)).toBe("claimed");
  });
});

describe("a clip that failed because no server could be had", () => {
  it("keeps its file and stays counted", async () => {
    const a = await account();
    const id = await one(`insert into assets (project_id,owner_id,filename,content_type,size_bytes,ext,status) values ('${a.project}','${a.id}','c.mp4','video/mp4',100,'mp4','processing') returning id as v`);
    await db.exec(`update assets set status='failed', error='unavailable' where id='${id}'`);
    expect(await one<number>(`select count(*)::int as v from storage_deletions where prefix like 'u/${a.id}/%'`)).toBe(0);
    expect(Number(await one(`select storage_used('${a.id}') as v`))).toBe(100);
  });
});

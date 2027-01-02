import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { migratedDb } from "../src/migrated";

/** API entry and auth audit (Section 2, round 2): 20270123000100. */
let db: PGlite;
beforeAll(async () => { db = await migratedDb(); });
const one = async <T = any>(sql: string) => ((await db.query(sql)).rows[0] as { v: T }).v;
let n = 0;
async function account() {
  const id = `${String(60_000_000 + ++n)}-0000-4000-8000-000000000000`;
  await db.exec(`insert into auth.users (id) values ('${id}')`);
  const project = await one<string>(`insert into projects (owner_id,name) values ('${id}','p') returning id as v`);
  const clip = await one<string>(`insert into assets (project_id,owner_id,filename,content_type,size_bytes,ext,status) values ('${project}','${id}','c.mp4','video/mp4',10,'mp4','ready') returning id as v`);
  return { id, project, clip };
}
type Acc = Awaited<ReturnType<typeof account>>;
const spend = (a: Acc) => one<string>(`select spend('${a.id}','transcribe_ms',1000,100000) as v`);
const spent = (a: Acc) => one<number>(`select count(*)::int as v from usage_events where owner_id='${a.id}'`);
const job = (a: Acc, id: string, attempts: number, status = "queued") =>
  db.exec(`insert into jobs (asset_id,owner_id,kind,status,attempts,spend_id) values ('${a.clip}','${a.id}','transcribe','${status}',${attempts},'${id}')`);

describe("work deleted before it ran", () => {
  it("is paid back, when its clip or its whole project is deleted", async () => {
    for (const what of ["clip", "project"] as const) {
      const a = await account();
      await job(a, await spend(a), 0);
      await db.exec(what === "clip" ? `delete from assets where id='${a.clip}'` : `delete from projects where id='${a.project}'`);
      expect(await spent(a)).toBe(0);
    }
  });
  it("stays spent once it has run", async () => {
    for (const [attempts, status] of [[1, "queued"], [1, "running"], [1, "done"]] as const) {
      const a = await account();
      await job(a, await spend(a), attempts, status);
      await db.exec(`delete from assets where id='${a.clip}'`);
      expect(await spent(a)).toBe(1);
    }
  });
});

describe("a face search's parts", () => {
  it("fits all 60 a search may name", async () => {
    const a = await account();
    const ranges = JSON.stringify(Array.from({ length: 60 }, (_, i) => [10_000_000 + i * 20_000, 10_000_000 + i * 20_000 + 10_000]));
    await db.exec(`insert into jobs (asset_id,owner_id,kind,params) values ('${a.clip}','${a.id}','faces','{"ranges":${ranges}}')`);
  });
});

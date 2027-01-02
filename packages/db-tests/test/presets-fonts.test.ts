import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { migratedDb } from "../src/migrated";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
let db: PGlite;
const rows = async (sql: string) => (await db.query(sql)).rows as Record<string, unknown>[];
const font = (name: string) => rows(`insert into public.user_fonts (owner_id, name, bytes) values ('${A}', '${name}', 100) returning id`);
const preset = (name: string, extra = "") => rows(`insert into public.caption_presets (owner_id, name, style) values ('${A}', '${name}', '{}') ${extra} returning id`);

beforeAll(async () => {
  db = await migratedDb();
  await db.exec(`insert into auth.users (id) values ('${A}')`);
});

describe("saved styles and fonts", () => {
  it("are closed to the browser", async () => {
    for (const table of ["caption_presets", "user_fonts"]) {
      for (const role of ["authenticated", "anon"]) {
        await db.exec(`set role ${role}`);
        await expect(db.query(`select * from public.${table}`)).rejects.toThrow(/permission denied/);
        await db.exec("reset role");
      }
    }
  });

  it("are capped, and saving over a style at the cap still works", async () => {
    for (let i = 0; i < 50; i++) await preset(`p${i}`);
    await expect(preset("one more")).rejects.toThrow(/too_many_presets/);
    expect(await preset("p1", "on conflict (owner_id, name) do update set style = excluded.style")).toHaveLength(1);
    for (let i = 0; i < 20; i++) await font(`f${i}`);
    await expect(font("one more")).rejects.toThrow(/too_many_fonts/);
  });

  it("queue a font's folder when its row goes, also when the account does", async () => {
    await db.exec("delete from public.storage_deletions");
    const [one] = await rows("select id from public.user_fonts limit 1");
    await db.exec(`delete from public.user_fonts where id = '${one!.id}'`);
    expect((await rows("select prefix from public.storage_deletions")).map((r) => r.prefix)).toContain(`u/${A}/fonts/${one!.id}/`);
    await db.exec(`delete from auth.users where id = '${A}'`);
    expect(await rows("select 1 from public.user_fonts")).toHaveLength(0);
    expect(new Set((await rows("select prefix from public.storage_deletions where prefix like '%/fonts/%'")).map((r) => r.prefix)).size).toBe(20);
  });
});

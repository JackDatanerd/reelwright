import { describe, expect, it } from "vitest";
import { migratedDb } from "../src/migrated";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { BOOTSTRAP_SQL } from "../src/bootstrap";
import { differences, expectedSchema, fingerprintOf, missingFrom, type Fingerprint, type OpenApi } from "../src/schema";

describe("staging schema check", () => {
  it("passes a complete database and names what an older one lacks", async () => {
    const db = await migratedDb();
    const want = await expectedSchema(db);
    await db.close();
    expect(want.functions).toContain("reserve_asset");
    const live: Required<OpenApi> = { definitions: {}, paths: Object.fromEntries(want.functions.map((f) => [`/rpc/${f}`, {}])) };
    for (const c of want.columns) {
      const [t, col] = c.split(".") as [string, string];
      ((live.definitions[t] ??= { properties: {} }).properties!)[col] = {};
    }
    expect(missingFrom(want, live)).toEqual([]);
    delete live.paths["/rpc/reserve_asset"];
    delete live.definitions.assets!.properties!.source_etag;
    expect(missingFrom(want, live)).toEqual(["column assets.source_etag", "function reserve_asset()"]);
  });
});

const dir = join(import.meta.dirname, "../../../supabase/migrations");
const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();

async function without(skip: string): Promise<Fingerprint | null> {
  const db = new PGlite();
  try {
    await db.exec(BOOTSTRAP_SQL);
    await db.exec("set role migrator");
    for (const f of files) if (f !== skip) await db.exec(readFileSync(join(dir, f), "utf8"));
    await db.exec("reset role");
    return await fingerprintOf(db);
  } catch {
    return null; // a later migration cannot run without it: that is noticed anyway
  } finally {
    await db.close();
  }
}

describe("what the database is made of", () => {
  it("shows every migration that was skipped, also one that only changes a rule", async () => {
    const db = await migratedDb();
    const want = await fingerprintOf(db);
    expect(differences(want, { ...want, "table something_of_the_owners": "x" })).toEqual([]);
    // The last one makes the function that answers: without it there is nothing to ask, which the check reports.
    const unseen: string[] = [];
    for (const f of files.slice(0, -1)) {
      const got = await without(f);
      if (got && "function schema_fingerprint()" in got && !differences(want, got).length) unseen.push(f);
    }
    // Everything the intake migration made has since been made again, so a database without it is the same database.
    expect(unseen).toEqual(["20261230000100_media_intake.sql"]);
    // One statement left out of a migration pasted by hand.
    await db.exec("alter table public.assets disable trigger assets_failed");
    expect(differences(want, await fingerprintOf(db))).toEqual(["differs: trigger assets.assets_failed"]);
    await db.close();
  }, 300_000);

  it("is not for the browser", async () => {
    const db = await migratedDb();
    const r = await db.query<{ a: boolean; b: boolean }>("select has_function_privilege('anon', 'public.schema_fingerprint()', 'execute') as a, has_function_privilege('authenticated', 'public.schema_fingerprint()', 'execute') as b");
    expect(r.rows[0]).toEqual({ a: false, b: false });
    await db.close();
  });
});

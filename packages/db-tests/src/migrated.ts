import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { BOOTSTRAP_SQL } from "./bootstrap";

const root = join(import.meta.dirname, "../../../supabase/migrations");

/** An in-process Postgres with a stand-in for Supabase's `auth` schema and roles, and every migration run. */
export async function migratedDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(BOOTSTRAP_SQL);
  await db.exec("set role migrator");
  for (const f of readdirSync(root).filter((x) => x.endsWith(".sql")).sort()) await db.exec(readFileSync(join(root, f), "utf8"));
  await db.exec("reset role");
  return db;
}

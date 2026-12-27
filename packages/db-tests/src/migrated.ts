import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";

const root = join(import.meta.dirname, "../../../supabase/migrations");

/** An in-process Postgres with a minimal stand-in for Supabase's `auth` schema and roles, and every migration run. */
export async function migratedDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    -- Like the Supabase postgres role: not a superuser, but it bypasses row-level security (sign-up depends on that).
    create role migrator nologin bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif((current_setting('request.jwt.claims', true))::jsonb ->> 'sub', '')::uuid $$;
    grant usage on schema auth to anon, authenticated, service_role;
    grant usage on schema public to anon, authenticated, service_role;
    grant usage on schema auth to migrator;
    grant references, trigger on auth.users to migrator;
    grant execute on all functions in schema auth to migrator;
    grant usage, create on schema public to migrator;
    -- Supabase hands every new table to the API roles. Without this a forgotten revoke would go unnoticed.
    alter default privileges for role migrator in schema public grant all on tables to anon, authenticated, service_role;
  `);
  await db.exec("set role migrator");
  for (const f of readdirSync(root).filter((x) => x.endsWith(".sql")).sort()) await db.exec(readFileSync(join(root, f), "utf8"));
  await db.exec("reset role");
  return db;
}

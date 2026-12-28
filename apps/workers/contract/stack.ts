/**
 * A real Postgres with every migration, behind a real PostgREST: what a Supabase project puts between the Worker and
 * its tables. Needs `psql` able to reach a throwaway server as a superuser (the usual PG* variables) and the
 * PostgREST binary in POSTGREST_BIN.
 */
import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHmac } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { BOOTSTRAP_SQL } from "../../../packages/db-tests/src/bootstrap";

const migrations = join(import.meta.dirname, "../../../supabase/migrations");
const DB = "rw_contract";
const SECRET = "contract-secret-contract-secret-contract-secret";
const PORT = Number(process.env.POSTGREST_PORT ?? 3999);
const psqlArgs = (database: string) => ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-d", database];

export const sql = (query: string, database = DB): string => execFileSync("psql", [...psqlArgs(database), "-tAc", query], { encoding: "utf8" }).trim();
/** A second connection that runs beside the test: for two writers at once. */
export const sqlLater = (script: string) => promisify(execFile)("psql", [...psqlArgs(DB), "-c", script]);

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
export function jwt(claims: object): string {
  const signed = `${b64({ alg: "HS256", typ: "JWT" })}.${b64(claims)}`;
  return `${signed}.${createHmac("sha256", SECRET).update(signed).digest("base64url")}`;
}

export const api = `http://127.0.0.1:${PORT}`;
/** What createDb calls fetch with: Supabase serves PostgREST under /rest/v1. */
export const restFetch = ((url: string, init?: RequestInit) => fetch(String(url).replace("/rest/v1", ""), init)) as typeof fetch;

export async function startStack(): Promise<() => void> {
  const bin = process.env.POSTGREST_BIN;
  if (!bin) throw new Error("POSTGREST_BIN is not set: see contract/stack.ts");
  sql(`drop database if exists ${DB} with (force)`, "postgres");
  sql("drop role if exists anon, authenticated, service_role, authenticator, migrator", "postgres");
  sql(`create database ${DB}`, "postgres");
  const script = (input: string) => execFileSync("psql", [...psqlArgs(DB), "-f", "-"], { input, stdio: ["pipe", "ignore", "inherit"] });
  script(BOOTSTRAP_SQL);
  script("create role authenticator login noinherit password 'contract'; grant anon, authenticated, service_role to authenticator;");
  for (const f of readdirSync(migrations).filter((x) => x.endsWith(".sql")).sort()) script(`set role migrator;\n${readFileSync(join(migrations, f), "utf8")}`);

  const host = process.env.PGHOST?.startsWith("/") ? "127.0.0.1" : process.env.PGHOST ?? "127.0.0.1";
  const server: ChildProcess = spawn(bin, [], {
    stdio: "ignore",
    env: {
      ...process.env,
      PGRST_DB_URI: `postgres://authenticator:contract@${host}:${process.env.PGPORT ?? 5432}/${DB}`,
      PGRST_DB_SCHEMAS: "public", PGRST_DB_ANON_ROLE: "anon", PGRST_JWT_SECRET: SECRET,
      PGRST_SERVER_HOST: "127.0.0.1", PGRST_SERVER_PORT: String(PORT), PGRST_DB_MAX_ROWS: "1000",
    },
  });
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) break;
    try { if ((await fetch(`${api}/`)).ok) return () => { server.kill(); }; } catch { /* not listening yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  server.kill();
  throw new Error("PostgREST did not start");
}

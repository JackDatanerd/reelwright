/**
 * Stops a deploy when the staging database is behind `supabase/migrations`. Compares the tables, columns and functions
 * the migrations create with what the project's API says it has, and then every definition (constraints, triggers,
 * function bodies, indexes, policies, permissions) through public.schema_fingerprint().
 */
import { migratedDb } from "../src/migrated";
import { differences, expectedSchema, fingerprintOf, missingFrom, type Fingerprint, type OpenApi } from "../src/schema";

const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) { console.error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are needed"); process.exit(2); }

const headers = { apikey: key, ...(key.startsWith("sb_") ? {} : { authorization: `Bearer ${key}` }) };
const res = await fetch(`${url}/rest/v1/`, { headers });
if (!res.ok) { console.error(`Could not read the database's API description (HTTP ${res.status}). Check the URL and the secret key.`); process.exit(1); }
const db = await migratedDb();
const missing = missingFrom(await expectedSchema(db), (await res.json()) as OpenApi);
const want = await fingerprintOf(db);
await db.close();
if (!missing.length) {
  const asked = await fetch(`${url}/rest/v1/rpc/schema_fingerprint`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: "{}" });
  if (!asked.ok) { console.error(`Could not ask the database what it is made of (HTTP ${asked.status}).`); process.exit(1); }
  missing.push(...differences(want, (await asked.json()) as Fingerprint));
}
if (missing.length) {
  console.error(`The staging database is behind the code. Run the migrations in supabase/migrations that have not been run.\nFound:\n${missing.map((m) => `  - ${m}`).join("\n")}`);
  process.exit(1);
}
console.log("The staging database matches the migrations.");

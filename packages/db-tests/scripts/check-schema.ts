/**
 * Stops a deploy when the staging database is behind `supabase/migrations`. Compares the tables, columns and functions
 * the migrations create with what the project's API says it has. It cannot see a migration that only changes
 * policies, grants or constraints.
 */
import { migratedDb } from "../src/migrated";
import { expectedSchema, missingFrom, type OpenApi } from "../src/schema";

const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) { console.error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are needed"); process.exit(2); }

const res = await fetch(`${url}/rest/v1/`, { headers: { apikey: key, ...(key.startsWith("sb_") ? {} : { authorization: `Bearer ${key}` }) } });
if (!res.ok) { console.error(`Could not read the database's API description (HTTP ${res.status}). Check the URL and the secret key.`); process.exit(1); }
const db = await migratedDb();
const missing = missingFrom(await expectedSchema(db), (await res.json()) as OpenApi);
await db.close();
if (missing.length) {
  console.error(`The staging database is behind the code. Run the migrations in supabase/migrations that have not been run.\nMissing:\n${missing.map((m) => `  - ${m}`).join("\n")}`);
  process.exit(1);
}
console.log("The staging database has every table, column and function the migrations create.");

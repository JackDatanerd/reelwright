import type { PGlite } from "@electric-sql/pglite";

export interface Schema { columns: string[]; functions: string[] }

/** What the Worker must be able to reach: `table.column`, and the functions it may call. */
export async function expectedSchema(db: PGlite): Promise<Schema> {
  const cols = await db.query<{ n: string }>(`select table_name || '.' || column_name as n from information_schema.columns where table_schema = 'public' order by 1`);
  const fns = await db.query<{ n: string }>(`
    select distinct p.proname as n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
    where s.nspname = 'public' and p.prorettype <> 'trigger'::regtype and has_function_privilege('service_role', p.oid, 'execute') order by 1`);
  return { columns: cols.rows.map((r) => r.n), functions: fns.rows.map((r) => r.n) };
}

/** The API description PostgREST serves at /rest/v1/. */
export interface OpenApi { definitions?: Record<string, { properties?: Record<string, unknown> }>; paths?: Record<string, unknown> }

export function missingFrom(want: Schema, live: OpenApi): string[] {
  const missing = want.columns.filter((c) => {
    const [table, column] = c.split(".") as [string, string];
    return !live.definitions?.[table]?.properties?.[column];
  }).map((c) => `column ${c}`);
  return [...missing, ...want.functions.filter((f) => !live.paths?.[`/rpc/${f}`]).map((f) => `function ${f}()`)];
}

/** Every definition in `public`, as public.schema_fingerprint() words it: "trigger assets.assets_failed" and so on. */
export type Fingerprint = Record<string, string>;

export async function fingerprintOf(db: PGlite): Promise<Fingerprint> {
  return (await db.query<{ v: Fingerprint }>("select public.schema_fingerprint() as v")).rows[0]!.v;
}

/** What the live database lacks or words differently. What it has besides (the owner's own) is left alone. */
export function differences(want: Fingerprint, live: Fingerprint): string[] {
  return Object.keys(want).sort().flatMap((k) => (!(k in live) ? [`missing: ${k}`] : live[k] !== want[k] ? [`differs: ${k}`] : []));
}

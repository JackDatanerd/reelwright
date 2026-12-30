import { describe, expect, it } from "vitest";
import { migratedDb } from "../src/migrated";

describe("paid-call records (Section 5 audit)", () => {
  it("accept the new command outcomes and the voice meter, and still refuse anything else", async () => {
    const db = await migratedDb();
    const owner = "00000000-0000-0000-0000-000000000001";
    const checks = async (sql: string) => {
      const r = await db.query<{ def: string }>(sql);
      return r.rows.map((x) => x.def).join(" ");
    };
    const def = (name: string) => checks(`select pg_get_constraintdef(oid) as def from pg_constraint where conname = '${name}'`);
    for (const v of ["timeout", "unavailable", "provider_error"]) expect(await def("command_log_outcome_check")).toContain(`'${v}'`);
    for (const v of ["voice_ms", "transcribe_ms", "retry", "transcribe_lost_ms"]) expect(await def("usage_events_kind_check")).toContain(`'${v}'`);
    await expect(db.query(`insert into public.usage_events (owner_id, kind, amount) values ('${owner}', 'other', 1)`)).rejects.toThrow();
    await db.close();
  });
});

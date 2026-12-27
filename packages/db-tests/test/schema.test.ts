import { describe, expect, it } from "vitest";
import { migratedDb } from "../src/migrated";
import { expectedSchema, missingFrom, type OpenApi } from "../src/schema";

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

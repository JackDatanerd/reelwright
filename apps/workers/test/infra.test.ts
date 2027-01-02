import { describe, expect, it } from "vitest";
import { createDb } from "../src/supabase";
import { createStore } from "../src/r2";

describe("PostgREST client", () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const mk = (status = 200, body: unknown = []) =>
    createDb("https://sb.test", "ANON", "SERVICE", (async (u: string, i: RequestInit) => { calls.push({ url: String(u), init: i }); return new Response(JSON.stringify(body), { status }); }) as never);
  const hdr = (i: RequestInit, k: string) => (i.headers as Record<string, string>)[k];

  it("reads that must respect RLS use the USER token and the anon key, never the service key", async () => {
    calls.length = 0;
    const db = mk(200, [{ id: "p", owner_id: "o", name: "n" }]);
    await db.userProject("USERTOKEN", "pid");
    await db.userAsset("USERTOKEN", "aid");
    for (const c of calls) {
      expect(hdr(c.init, "authorization")).toBe("Bearer USERTOKEN");
      expect(hdr(c.init, "apikey")).toBe("ANON");
    }
  });
  it("writes use the service key", async () => {
    calls.length = 0;
    const db = mk(200, [{ id: "x" }]);
    await db.updateAsset("aid", { status: "ready" });
    expect(hdr(calls[0]!.init, "authorization")).toBe("Bearer SERVICE");
    expect(calls[0]!.init.method).toBe("PATCH");
  });
  it("encodes ids in query strings", async () => {
    calls.length = 0;
    await mk().userProject("t", "a&select=*");
    expect(calls[0]!.url).toContain("id=eq.a%26select%3D*");
  });
  it("verifyUser returns id for 200, null otherwise", async () => {
    expect(await mk(200, { id: "u1" }).verifyUser("t")).toBe("u1");
    expect(await mk(401, {}).verifyUser("t")).toBeNull();
    expect(await mk(200, {}).verifyUser("t")).toBeNull();
  });
  it("a duplicate live job (409) yields null, other errors throw", async () => {
    expect(await mk(409, {}).createJobIfNone("a", "o")).toBeNull();
    await expect(mk(500, {}).createJobIfNone("a", "o")).rejects.toThrow();
  });
  it("RLS-filtered read returning no rows yields null", async () => {
    expect(await mk(200, []).userProject("t", "p")).toBeNull();
  });
});

describe("R2 presigning", () => {
  const store = createStore({ accountId: "acct", bucketName: "bkt", accessKeyId: "AKID", secretAccessKey: "SECRET", bucket: {} as R2Bucket });
  it("PUT url is signed in the query, expires, binds host and content-type, and carries no secret", async () => {
    const u = new URL(await store.presignPut("u/x/y/z/original.mp4", "video/mp4", 1234, 900));
    expect(u.host).toBe("acct.r2.cloudflarestorage.com");
    expect(u.pathname).toBe("/bkt/u/x/y/z/original.mp4");
    expect(u.searchParams.get("X-Amz-Expires")).toBe("900");
    expect(u.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    expect(u.searchParams.get("X-Amz-SignedHeaders")).toContain("content-type");
    expect(u.toString()).not.toContain("SECRET");
  });
  it("GET url is signed and expires", async () => {
    const u = new URL(await store.presignGet("u/x/y/z/proxy.mp4", 3600));
    expect(u.searchParams.get("X-Amz-Expires")).toBe("3600");
    expect(u.searchParams.get("X-Amz-Signature")).toBeTruthy();
  });
  it("signature depends on the key (cannot be reused for another object)", async () => {
    const a = new URL(await store.presignGet("a", 60)).searchParams.get("X-Amz-Signature");
    const b = new URL(await store.presignGet("b", 60)).searchParams.get("X-Amz-Signature");
    expect(a).not.toBe(b);
  });
});

describe("PostgREST client: Session 5", () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const mk = (status = 200, body: unknown = []) =>
    createDb("https://sb.test", "ANON", "SERVICE", (async (u: string, i: RequestInit) => { calls.push({ url: String(u), init: i }); return new Response(JSON.stringify(body), { status }); }) as never);
  const hdr = (i: RequestInit, k: string) => (i.headers as Record<string, string>)[k];

  it("transcript and document reads use the USER token and the anon key, so row-level security decides", async () => {
    calls.length = 0;
    const db = mk(200, [{ asset_id: "a" }]);
    await db.userTranscript("USERTOKEN", "aid");
    await db.userDocument("USERTOKEN", "pid");
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      expect(hdr(c.init, "authorization")).toBe("Bearer USERTOKEN");
      expect(hdr(c.init, "apikey")).toBe("ANON");
    }
  });
  it("writes and the owner-blind checks use the service key", async () => {
    calls.length = 0;
    const db = mk(200, [{ id: "x" }]);
    await db.hasTranscript("aid");
    await db.assetIdsInProject("pid");
    await db.createTranscript({ asset_id: "a", project_id: "p", owner_id: "o", provider: "x", model: "m", language: null, main_language: null, secondary_languages: [], audio_ms: 1, word_count: 1, warnings: [], tokens: [] });
    for (const c of calls) expect(hdr(c.init, "authorization")).toBe("Bearer SERVICE");
  });
  it("hasTranscript and createTranscript read the answer correctly", async () => {
    expect(await mk(200, [{ id: "t" }]).hasTranscript("a")).toBe(true);
    expect(await mk(200, []).hasTranscript("a")).toBe(false);
    const t = { asset_id: "a", project_id: "p", owner_id: "o", provider: "x", model: "m", language: null, main_language: null, secondary_languages: [], audio_ms: 1, word_count: 1, warnings: [], tokens: [] };
    expect(await mk(201, [{ id: "new" }]).createTranscript(t)).toBe("created");
    expect(await mk(201, []).createTranscript(t)).toBe("exists"); // ON CONFLICT DO NOTHING returned no row
    await expect(mk(500, {}).createTranscript(t)).rejects.toThrow();
  });
  it("createTranscript asks the database to ignore a duplicate rather than fail", async () => {
    calls.length = 0;
    await mk(201, [{ id: "n" }]).createTranscript({ asset_id: "a", project_id: "p", owner_id: "o", provider: "x", model: "m", language: null, main_language: null, secondary_languages: [], audio_ms: 1, word_count: 1, warnings: [], tokens: [] });
    expect(hdr(calls[0]!.init, "prefer")).toContain("resolution=ignore-duplicates");
  });
  it("a transcription job is created with its kind and params", async () => {
    calls.length = 0;
    await mk(201, [{ id: "j" }]).createJobIfNone("aid", "oid", "transcribe", { mainLanguage: "en", secondaryLanguages: [] });
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ asset_id: "aid", owner_id: "oid", kind: "transcribe", params: { mainLanguage: "en", secondaryLanguages: [] } });
    calls.length = 0;
    await mk(201, [{ id: "j" }]).createJobIfNone("aid", "oid");
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ asset_id: "aid", owner_id: "oid", kind: "process_media" }); // unchanged for media jobs
  });
  it("saving the FIRST document is an insert that ignores a duplicate; an existing row means conflict", async () => {
    calls.length = 0;
    expect(await mk(201, [{ project_id: "p" }]).saveDocument({ projectId: "p", ownerId: "o", expectedVersion: null, version: 2, document: { d: 1 } })).toBe("saved");
    expect(await mk(201, []).saveDocument({ projectId: "p", ownerId: "o", expectedVersion: null, version: 2, document: {} })).toBe("conflict");
    expect(calls[0]!.init.method).toBe("POST");
    expect(hdr(calls[0]!.init, "prefer")).toContain("resolution=ignore-duplicates");
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ project_id: "p", owner_id: "o", version: 2, document: { d: 1 } });
  });
  it("saving later is ONE conditional update: where project, owner and the expected version match", async () => {
    calls.length = 0;
    expect(await mk(200, [{ version: 5 }]).saveDocument({ projectId: "p", ownerId: "o", expectedVersion: 3, version: 5, document: { d: 1 } })).toBe("saved");
    expect(calls).toHaveLength(1); // no separate read-then-write
    expect(calls[0]!.init.method).toBe("PATCH");
    expect(calls[0]!.url).toBe("https://sb.test/rest/v1/project_documents?project_id=eq.p&owner_id=eq.o&version=eq.3&select=project_id");
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ version: 5, document: { d: 1 } });
    expect(hdr(calls[0]!.init, "prefer")).toBe("return=representation");
  });
  it("no row matched means someone saved first: conflict. A database error is an error, not a conflict", async () => {
    expect(await mk(200, []).saveDocument({ projectId: "p", ownerId: "o", expectedVersion: 3, version: 5, document: {} })).toBe("conflict");
    await expect(mk(500, {}).saveDocument({ projectId: "p", ownerId: "o", expectedVersion: 3, version: 5, document: {} })).rejects.toThrow();
    await expect(mk(400, {}).saveDocument({ projectId: "p", ownerId: "o", expectedVersion: null, version: 5, document: {} })).rejects.toThrow();
    // Except a document the database will not hold: that one is named, so that it is not sent again for ever.
    expect(await mk(400, { code: "23514" }).saveDocument({ projectId: "p", ownerId: "o", expectedVersion: 3, version: 5, document: {} })).toBe("refused");
  });
  it("encodes ids in the new queries", async () => {
    calls.length = 0;
    await mk().userTranscript("t", "a&select=*");
    await mk().userDocument("t", "p&x=1");
    await mk().assetIdsInProject("p&limit=9999");
    expect(calls[0]!.url).toContain("asset_id=eq.a%26select%3D*");
    expect(calls[1]!.url).toContain("project_id=eq.p%26x%3D1");
    expect(calls[2]!.url).toContain("project_id=eq.p%26limit%3D9999");
  });
});

describe("R2 store: Session 5", () => {
  const fake = () => {
    const objs = new Map<string, { bytes: Uint8Array; meta?: unknown }>();
    const bucket = {
      async get(k: string) { const o = objs.get(k); return o ? { arrayBuffer: async () => o.bytes.slice().buffer } : null; },
      async put(k: string, v: Uint8Array | string, meta?: unknown) { objs.set(k, { bytes: typeof v === "string" ? new TextEncoder().encode(v) : v, meta }); },
    } as unknown as R2Bucket;
    return { objs, store: createStore({ accountId: "a", bucketName: "b", accessKeyId: "k", secretAccessKey: "s", bucket }) };
  };
  it("reads back what it wrote, with the content type", async () => {
    const { objs, store } = fake();
    await store.putBytes("u/x/raw.json", '{"a":1}', "application/json");
    expect(new TextDecoder().decode((await store.getBytes("u/x/raw.json"))!)).toBe('{"a":1}');
    expect(objs.get("u/x/raw.json")!.meta).toEqual({ httpMetadata: { contentType: "application/json" } });
  });
  it("a missing object is null, not an error", async () => {
    expect(await fake().store.getBytes("nope")).toBeNull();
  });
});

describe("PostgREST client: claiming a row", () => {
  // What these requests DO is checked against a real database in contract/.
  it("asks a database function, so that the answer is not filtered by the row's new state", async () => {
    let url = "", body = "";
    const db = createDb("https://sb.test", "A", "S", (async (u: string, i: RequestInit) => { url = u; body = String(i.body); return new Response("true"); }) as never);
    expect(await db.claimJob("j", 1, "2026-01-01T00:00:00.000Z", "2026-01-01T00:16:00.000Z")).toBe(true);
    expect(url).toBe("https://sb.test/rest/v1/rpc/claim_job");
    expect(JSON.parse(body)).toEqual({ p_id: "j", p_attempts: 1, p_lease_before: "2026-01-01T00:00:00.000Z", p_started_at: "2026-01-01T00:16:00.000Z" });
  });
  it("writes the status back when there is nothing else to write", async () => {
    const bodies: string[] = [];
    const db = createDb("https://sb.test", "A", "S", (async (_u: string, i: RequestInit) => { bodies.push(String(i.body)); return new Response("[{}]"); }) as never);
    const row = { id: "j", status: "running", attempts: 1 };
    await db.updateIfUnchanged("jobs", row, {});
    await db.updateIfUnchanged("jobs", row, { status: "queued" });
    expect(bodies).toEqual(['{"status":"running"}', '{"status":"queued"}']);
  });
});

describe("Supabase secret keys", () => {
  it.each([["sb_secret_abc", null], ["legacy.jwt.key", "Bearer legacy.jwt.key"]])("sends %s correctly", async (key, bearer) => {
    let sent = new Headers();
    const db = createDb("https://p.supabase.co", "anon", key, (async (_u: unknown, init?: RequestInit) => { sent = new Headers(init?.headers); return new Response("[]"); }) as typeof fetch);
    await db.getJob("00000000-0000-4000-8000-000000000000");
    expect(sent.get("apikey")).toBe(key);
    expect(sent.get("authorization")).toBe(bearer);
  });
});

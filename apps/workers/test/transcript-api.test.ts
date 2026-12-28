import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { addTranscript, emptyProject, editWordText, parseScribeResponse, serializeDocument, transcriptTokens, type Project } from "@reelwright/core";
import { LIMITS } from "@reelwright/media";
import { createApi } from "../src/api";
import { P1, P2, U1, U2, auth, makeWorld } from "./fakes";

const fixture = JSON.parse(readFileSync(new URL("../../../packages/core/fixtures/scribe-v3-invented.json", import.meta.url), "utf8"));
const words = parseScribeResponse(fixture).words;

let w: ReturnType<typeof makeWorld>;
let app: ReturnType<typeof createApi>;
let a1: string; // ready asset of U1 in P1
let a2: string; // ready asset of U2 in P2
let a1b: string; // another asset of U1, in a different project (P3)
const P3 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const call = (method: string, path: string, uid: string | null, body?: unknown, extra: Record<string, string> = {}) =>
  app.request(path, { method, headers: { ...(uid ? auth(uid) : { "content-type": "application/json" }), ...extra }, ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}) });
const json = async (r: Response) => (await r.json()) as Record<string, unknown>;

async function readyAsset(owner: string, project: string, over: Record<string, unknown> = {}) {
  const a = w.addAsset({ project_id: project, owner_id: owner, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" });
  await w.deps.db.updateAsset(a.id, { status: "ready", has_audio: true, duration_ms: 20_000, ...over });
  return a.id;
}
/** A saved-document body for one asset, at a given version, optionally with an edited first word. */
function docFor(assetId: string, version = 1, text?: string): Project {
  let p = addTranscript(emptyProject(), assetId, transcriptTokens({ assetId, words, durationMs: 20_000 })).project; // version 1
  if (text) p = editWordText(p, p.tokens.find((t) => t.kind === "word")!.id, text).project;
  return { ...p, version };
}
const put = (uid: string | null, project: string, p: Project | unknown, expectedVersion: number | null, extra: Record<string, string> = {}) =>
  call("PUT", `/api/projects/${project}/document`, uid, { expectedVersion, document: p && typeof p === "object" && "tokens" in (p as object) ? serializeDocument(p as Project) : p }, extra);
const get = (uid: string | null, project: string) => call("GET", `/api/projects/${project}/document`, uid);

beforeEach(async () => {
  w = makeWorld();
  w.projects.push({ id: P3, owner_id: U1, name: "three" });
  app = createApi(() => w.deps, () => ["https://app.test"]);
  a1 = await readyAsset(U1, P1);
  a2 = await readyAsset(U2, P2);
  a1b = await readyAsset(U1, P3);
});

describe("auth on the new routes", () => {
  it("rejects missing and unknown tokens", async () => {
    const routes: [string, string][] = [["POST", `/api/assets/${a1}/transcribe`], ["GET", `/api/assets/${a1}/transcript`], ["GET", `/api/projects/${P1}/document`], ["PUT", `/api/projects/${P1}/document`]];
    for (const [m, p] of routes) {
      expect((await call(m, p, null)).status, `${m} ${p}`).toBe(401);
      expect((await app.request(p, { method: m, headers: { authorization: "Bearer not-a-token-that-verifies-0000" } })).status).toBe(401);
    }
  });
  it("CORS allows PUT from the app origin only", async () => {
    const ok = await app.request(`/api/projects/${P1}/document`, { method: "OPTIONS", headers: { origin: "https://app.test" } });
    expect(ok.headers.get("access-control-allow-methods")).toContain("PUT");
    const bad = await app.request(`/api/projects/${P1}/document`, { method: "OPTIONS", headers: { origin: "https://evil.test" } });
    expect(bad.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("POST /transcribe", () => {
  it("queues one transcription job with the chosen languages", async () => {
    const r = await call("POST", `/api/assets/${a1}/transcribe`, U1, { mainLanguage: "en", secondaryLanguages: ["sw"] });
    expect(r.status).toBe(202);
    const body = await json(r);
    expect(w.jobs).toHaveLength(1);
    expect(w.jobs[0]).toMatchObject({ id: body.jobId, asset_id: a1, owner_id: U1, kind: "transcribe", status: "queued", params: { mainLanguage: "en", secondaryLanguages: ["sw"] } });
    expect(w.queue).toEqual([{ jobId: body.jobId }]);
  });
  it("an empty body means auto-detect", async () => {
    const r = await call("POST", `/api/assets/${a1}/transcribe`, U1);
    expect(r.status).toBe(202);
    expect(w.jobs[0]!.params).toEqual({ mainLanguage: null, secondaryLanguages: [] });
  });
  it("a second click while one is running queues nothing more", async () => {
    await call("POST", `/api/assets/${a1}/transcribe`, U1);
    const r = await call("POST", `/api/assets/${a1}/transcribe`, U1);
    expect(r.status).toBe(202);
    expect(await json(r)).toEqual({ status: "already_running", jobId: null });
    expect(w.jobs).toHaveLength(1);
    expect(w.queue).toHaveLength(1);
  });
  it("after a failed job the user can try again", async () => {
    await call("POST", `/api/assets/${a1}/transcribe`, U1);
    w.jobs[0]!.status = "failed";
    expect((await call("POST", `/api/assets/${a1}/transcribe`, U1)).status).toBe(202);
    expect(w.jobs).toHaveLength(2);
  });
  it("user 2 cannot transcribe user 1's clip; the answer matches a missing clip and nothing is queued", async () => {
    const other = await call("POST", `/api/assets/${a1}/transcribe`, U2);
    const missing = await call("POST", `/api/assets/dddddddd-dddd-4ddd-8ddd-dddddddddddd/transcribe`, U2);
    expect(other.status).toBe(404);
    expect(await json(other)).toEqual(await json(missing));
    expect(w.jobs).toHaveLength(0);
    expect(w.queue).toHaveLength(0);
  });
  it("refuses a clip that is not ready, has no audio, or already has a transcript", async () => {
    const notReady = await readyAsset(U1, P1, { status: "processing" });
    const silent = await readyAsset(U1, P1, { has_audio: false });
    expect(await json(await call("POST", `/api/assets/${notReady}/transcribe`, U1))).toMatchObject({ error: "not_ready" });
    expect(await json(await call("POST", `/api/assets/${silent}/transcribe`, U1))).toMatchObject({ error: "no_audio" });
    w.transcripts.push({ id: "t", asset_id: a1, project_id: P1, owner_id: U1, provider: "p", model: "m", language: "en", main_language: null, secondary_languages: [], audio_ms: 1, word_count: 1, warnings: [], tokens: [] });
    const r = await call("POST", `/api/assets/${a1}/transcribe`, U1);
    expect(r.status).toBe(409);
    expect(await json(r)).toEqual({ error: "already_transcribed" });
    expect(w.jobs).toHaveLength(0);
  });
  it("validates the body", async () => {
    for (const bad of [{ mainLanguage: "fr" }, { secondaryLanguages: ["xx"] }, "[1]", "{oops", { mainLanguage: 5 }, "x".repeat(2000)])
      expect((await call("POST", `/api/assets/${a1}/transcribe`, U1, bad)).status, JSON.stringify(bad).slice(0, 40)).toBe(400);
    expect((await call("POST", `/api/assets/not-a-uuid/transcribe`, U1)).status).toBe(404);
    expect(w.jobs).toHaveLength(0);
  });
});

describe("GET /transcript", () => {
  const tokens = () => transcriptTokens({ assetId: a1, words });
  beforeEach(() => {
    w.transcripts.push({ id: "t1", asset_id: a1, project_id: P1, owner_id: U1, provider: "elevenlabs", model: "scribe_v3", language: "eng", main_language: "en", secondary_languages: [], audio_ms: 20_000, word_count: words.length, warnings: ["w"], tokens: tokens() });
  });
  it("gives the owner the tokens and metadata", async () => {
    const r = await call("GET", `/api/assets/${a1}/transcript`, U1);
    expect(r.status).toBe(200);
    expect(await json(r)).toEqual({ assetId: a1, language: "eng", warnings: ["w"], audioMs: 20_000, wordCount: words.length, tokens: tokens() });
  });
  it("is the same 404 for another user, a missing transcript and a missing asset", async () => {
    const other = await call("GET", `/api/assets/${a1}/transcript`, U2);
    const none = await call("GET", `/api/assets/${a1b}/transcript`, U1);
    expect(other.status).toBe(404);
    expect(none.status).toBe(404);
    expect(await json(other)).toEqual(await json(none));
  });
});

describe("GET and PUT /document", () => {
  it("a project with nothing saved yet returns nulls", async () => {
    const r = await get(U1, P1);
    expect(r.status).toBe(200);
    expect(await json(r)).toEqual({ version: null, document: null });
  });
  it("first save, then read back exactly what was saved", async () => {
    const doc = docFor(a1, 1);
    expect((await put(U1, P1, doc, null)).status).toBe(200);
    expect(await json(await get(U1, P1))).toEqual({ version: 1, document: serializeDocument(doc) });
  });
  it("saves a chain of edits: each save names the version it was based on", async () => {
    await put(U1, P1, docFor(a1, 1), null);
    expect(await json(await put(U1, P1, docFor(a1, 4, "Hello"), 1))).toEqual({ version: 4 });
    expect(await json(await put(U1, P1, docFor(a1, 5, "HelloAgain"), 4))).toEqual({ version: 5 });
    const saved = (await json(await get(U1, P1))).document as { project: Project };
    expect(saved.project.tokens.find((t) => t.kind === "word")!.text).toBe("HelloAgain");
  });
  it("two tabs: the second save, based on the old version, is refused and changes nothing", async () => {
    await put(U1, P1, docFor(a1, 1), null);
    // Both tabs loaded version 1. Tab A saves first.
    expect((await put(U1, P1, docFor(a1, 3, "FromTabA"), 1)).status).toBe(200);
    const b = await put(U1, P1, docFor(a1, 2, "FromTabB"), 1);
    expect(b.status).toBe(409);
    expect(await json(b)).toEqual({ error: "conflict" });
    const saved = (await json(await get(U1, P1))).document as { project: Project };
    expect(saved.project.tokens.find((t) => t.kind === "word")!.text).toBe("FromTabA");
    expect(saved.project.version).toBe(3);
  });
  it("two tabs creating the first document: the loser gets a conflict", async () => {
    expect((await put(U1, P1, docFor(a1, 1, "First"), null)).status).toBe(200);
    expect((await put(U1, P1, docFor(a1, 1, "Second"), null)).status).toBe(409);
    expect(w.documents).toHaveLength(1);
  });
  it("a save whose version does not rise is a client bug, refused before the database", async () => {
    await put(U1, P1, docFor(a1, 3), null);
    for (const v of [3, 2]) expect(await json(await put(U1, P1, docFor(a1, v), 3))).toEqual({ error: "bad_version" });
    expect(w.documents[0]!.version).toBe(3);
  });
  it("never stores fields it does not know, and says so rather than dropping them", async () => {
    const extra = (change: (d: { project: Record<string, unknown> & { tokens: Record<string, unknown>[] } }) => void) => {
      const d = serializeDocument(docFor(a1, 1)) as unknown as { project: Record<string, unknown> & { tokens: Record<string, unknown>[] } };
      change(d);
      return d;
    };
    for (const d of [extra((x) => { x.project.evil = "x"; }), extra((x) => { x.project.tokens[0]!.evil = "<script>alert(1)</script>"; })]) {
      const r = await put(U1, P1, d, null);
      expect(r.status).toBe(422);
      expect(await json(r)).toMatchObject({ error: "newer_app" });
    }
    expect(w.documents).toHaveLength(0);
    // A field this app used to have is dropped quietly: that page is old, not new.
    expect((await put(U1, P1, extra((x) => { x.project.tokens[0]!.timingFlag = "realign_failed"; }), null)).status).toBe(200);
    expect(JSON.stringify(w.documents[0]!.document)).not.toContain("timingFlag");
  });
  it("a document the database will not hold is refused, not reported as a server error", async () => {
    w.deps.db.saveDocument = async () => "refused";
    const r = await put(U1, P1, serializeDocument(docFor(a1, 1)), null);
    expect(r.status).toBe(413);
    expect(await json(r)).toEqual({ error: "document_too_large" });
  });
  it("refuses invalid documents without writing anything", async () => {
    const bad = serializeDocument(docFor(a1, 1)) as unknown as { project: { tokens: { start: number }[] } };
    bad.project.tokens[0]!.start = 1.5;
    const r = await put(U1, P1, bad, null);
    expect(r.status).toBe(400);
    expect(await json(r)).toMatchObject({ error: "invalid_document" });
    for (const junk of [null, 5, "x", [], { schemaVersion: 0, project: {} }]) expect((await put(U1, P1, junk, null)).status).toBe(400);
    // A newer schema is not junk: the person is told the server is behind.
    expect(await json(await put(U1, P1, { schemaVersion: 9, project: {} }, null))).toMatchObject({ error: "newer_app" });
    expect(w.documents).toHaveLength(0);
  });
  it("refuses a bad expectedVersion", async () => {
    for (const v of ["1", -1, 1.5, undefined, 3_000_000_000])
      expect((await call("PUT", `/api/projects/${P1}/document`, U1, { expectedVersion: v, document: serializeDocument(docFor(a1, 5)) })).status, String(v)).toBe(400);
    expect(w.documents).toHaveLength(0);
  });
  it("a document may only name assets of its own project: another user's, or the same user's other project's, are refused", async () => {
    expect(await json(await put(U1, P1, docFor(a2, 1), null))).toEqual({ error: "unknown_asset" }); // U2's asset
    expect(await json(await put(U1, P1, docFor(a1b, 1), null))).toEqual({ error: "unknown_asset" }); // U1's asset in another project
    expect(w.documents).toHaveLength(0);
  });
  it("user 2 can neither read nor write user 1's document; the answers match a missing project", async () => {
    await put(U1, P1, docFor(a1, 1), null);
    const read = await get(U2, P1);
    const readMissing = await get(U2, "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee");
    expect(read.status).toBe(404);
    expect(await json(read)).toEqual(await json(readMissing));
    const before = JSON.stringify(w.documents);
    expect((await put(U2, P1, docFor(a1, 9, "pwned"), 1)).status).toBe(404);
    expect((await put(U2, P1, docFor(a2, 2), null)).status).toBe(404);
    expect(JSON.stringify(w.documents)).toBe(before);
    expect(await json(await get(U2, P2))).toEqual({ version: null, document: null }); // their own project is fine
  });
  it("refuses a body over the limit, whether or not content-length is declared", async () => {
    const big = JSON.stringify({ expectedVersion: null, document: "x".repeat(LIMITS.maxDocumentBodyBytes + 10) });
    expect((await call("PUT", `/api/projects/${P1}/document`, U1, big)).status).toBe(413);
    expect((await call("PUT", `/api/projects/${P1}/document`, U1, big, { "content-length": String(big.length) })).status).toBe(413);
    expect((await call("PUT", `/api/projects/${P1}/document`, U1, "{ not json")).status).toBe(400);
    expect((await call("PUT", `/api/projects/${P1}/document`, U1, "[]")).status).toBe(400);
    expect(w.documents).toHaveLength(0);
  });
  it("bad ids are not found, and an unexpected database error is a plain 500 with no details", async () => {
    expect((await get(U1, "nope")).status).toBe(404);
    expect((await put(U1, "nope", docFor(a1, 1), null)).status).toBe(404);
    w.deps.db.saveDocument = async () => { throw new Error("db_500 secret internals"); };
    const r = await put(U1, P1, docFor(a1, 1), null);
    expect(r.status).toBe(500);
    expect(JSON.stringify(await json(r))).not.toContain("secret");
  });
  it("the saved document the API returns is accepted again unchanged (round trip through the API)", async () => {
    const doc = docFor(a1, 7, "Edited");
    await put(U1, P1, doc, null);
    const read = (await json(await get(U1, P1))).document;
    const again = await put(U1, P1, { ...(read as object) }, null);
    expect(await json(again)).toEqual({ version: 7 }); // not "invalid_document", and the same save twice is not a conflict
    expect(read).toEqual(serializeDocument(doc));
  });
});

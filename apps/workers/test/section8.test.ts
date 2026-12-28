import { beforeEach, describe, expect, it } from "vitest";
import { addTranscript, buildTokens, emptyProject, serializeDocument, type Project } from "@reelwright/core";
import { createApi } from "../src/api";
import { P1, U1, U2, auth, makeWorld } from "./fakes";

let w: ReturnType<typeof makeWorld>;
let app: ReturnType<typeof createApi>;
let asset: string;

const call = (method: string, path: string, uid: string, body?: unknown) => app.request(path, { method, headers: auth(uid), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const tokens = (id: string) => buildTokens({ assetId: id, words: [{ text: "one", startMs: 0, endMs: 300 }, { text: "two", startMs: 400, endMs: 700 }] });
const project = (version: number, id = asset): Project => ({ ...addTranscript(emptyProject(), id, tokens(id)).project, version });
/** Saved by an older rule and no longer accepted. */
const broken = (version: number) => ({ schemaVersion: 1, project: { ...project(version), sequence: "gone" } });
const store = (document: unknown, version: number) => { w.documents.push({ project_id: P1, owner_id: U1, version, document }); };
const backup = (document: unknown) => w.backups.set(P1, { previous_document: document, previous_saved_at: "2026-12-01T00:00:00Z" });
const restore = (uid = U1) => call("POST", `/api/projects/${P1}/document/restore`, uid);
const available = async () => ((await (await call("GET", `/api/projects/${P1}/document/backup`, U1)).json()) as { savedAt: string | null }).savedAt;

beforeEach(async () => {
  w = makeWorld();
  app = createApi(() => w.deps, () => ["https://app.test"]);
  asset = w.addAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" }).id;
  await w.deps.db.updateAsset(asset, { status: "ready", duration_ms: 20_000 });
});

describe("restoring an earlier copy", () => {
  it("replaces a project that cannot be read, at a newer version", async () => {
    store(broken(9), 9);
    backup(serializeDocument(project(4)));
    expect(await available()).toBe("2026-12-01T00:00:00Z");
    expect((await restore()).status).toBe(200);
    expect(w.documents[0]!.version).toBe(10);
    expect((w.documents[0]!.document as { project: Project }).project.sequence).toHaveLength(1);
  });
  it("never replaces one that can", async () => {
    store(serializeDocument(project(9)), 9);
    backup(serializeDocument(project(4)));
    expect((await restore()).status).toBe(409);
    expect(w.documents[0]!.version).toBe(9);
  });
  it("leaves out a video that was deleted since", async () => {
    const gone = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const both = addTranscript(project(3), gone, tokens(gone)).project;
    store(broken(9), 9);
    backup(serializeDocument(both));
    expect((await restore()).status).toBe(200);
    const saved = (w.documents[0]!.document as { project: Project }).project;
    expect(saved.tokens.every((t) => t.assetId === asset)).toBe(true);
    expect(saved.sequence).toHaveLength(1);
  });
  it("says so when there is no copy that can be read, and belongs to the owner only", async () => {
    store(broken(9), 9);
    expect(await available()).toBeNull();
    expect((await restore()).status).toBe(404);
    backup(broken(2));
    expect(await available()).toBeNull();
    expect((await restore()).status).toBe(404);
    backup(serializeDocument(project(4)));
    expect((await restore(U2)).status).toBe(404);
    expect(w.documents[0]!.version).toBe(9);
  });
});

describe("a project from a newer version of the app is left alone", () => {
  const newer = () => { const d = serializeDocument(project(9)) as unknown as { project: Record<string, unknown> }; d.project.music = null; d.project.stickers = []; return d; };
  it.each([
    ["deleting an asset", () => call("DELETE", `/api/assets/${asset}`, U1)],
    ["exporting", () => call("POST", `/api/projects/${P1}/exports`, U1)],
    ["restoring", () => restore()],
  ])("%s", async (_name, act) => {
    const doc = newer();
    store(doc, 9);
    backup(serializeDocument(project(4)));
    const r = await act();
    expect(r.status).toBe(422);
    expect(await r.json()).toEqual({ error: "newer_app" });
    expect(w.documents[0]!.document).toBe(doc);
  });
});

import { beforeEach, describe, expect, it } from "vitest";
import { addTranscript, buildTokens, emptyProject, serializeDocument, type Project } from "@reelwright/core";
import { createApi } from "../src/api";
import { P1, U1, U2, auth, makeWorld } from "./fakes";

let w: ReturnType<typeof makeWorld>;
let app: ReturnType<typeof createApi>;
let asset: string;

const call = (method: string, path: string, uid: string) => app.request(`/api/projects/${P1}${path}`, { method, headers: auth(uid) });
const project = (): Project => ({ ...addTranscript(emptyProject(), asset, buildTokens({ assetId: asset, words: [{ text: "one", startMs: 0, endMs: 300 }] })).project, version: 5 });
/** One brand colour that is not one: everything else is sound. */
const spoiled = () => { const d = serializeDocument(project()); return { ...d, project: { ...d.project, brand: { colors: { text: "red" } } } }; };
const store = (document: unknown) => { w.documents.push({ project_id: P1, owner_id: U1, version: 5, document }); };
const info = async () => (await (await call("GET", "/document/backup", U1)).json()) as { savedAt: string | null; lost: string[] | null };

beforeEach(async () => {
  w = makeWorld();
  app = createApi(() => w.deps, () => ["https://app.test"]);
  asset = w.addAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" }).id;
});

describe("repairing a project that cannot be read", () => {
  it("says what would go, repairs it, and sets the old file aside", async () => {
    const before = spoiled();
    store(before);
    expect((await info()).lost).toEqual(["part of the brand"]);
    expect((await call("POST", "/document/repair", U1)).status).toBe(200);
    const row = w.documents[0]!;
    expect(row.version).toBe(6);
    expect((row.document as { project: Project }).project.tokens).toHaveLength(project().tokens.length);
    expect(w.setAside.get(P1)).toEqual(before);
  });

  it("restoring the earlier copy sets the old file aside too", async () => {
    const before = spoiled();
    store(before);
    w.backups.set(P1, { previous_document: serializeDocument(project()), previous_saved_at: "2026-12-01T00:00:00Z" });
    expect((await call("POST", "/document/restore", U1)).status).toBe(200);
    expect(w.setAside.get(P1)).toEqual(before);
  });

  it("leaves a sound project, another person's, and one beyond repair alone", async () => {
    store(serializeDocument(project()));
    expect((await info()).lost).toBeNull();
    expect((await call("POST", "/document/repair", U1)).status).toBe(409);
    expect((await call("POST", "/document/repair", U2)).status).toBe(404);
    w.documents[0]!.document = { schemaVersion: 1, project: "gone" };
    expect((await info()).lost).toBeNull();
    const r = await call("POST", "/document/repair", U1);
    expect([r.status, await r.json()]).toEqual([404, { error: "cannot_repair" }]);
    expect(w.setAside.size).toBe(0);
  });
});

describe("the files of a project", () => {
  it("are listed for the owner only", async () => {
    expect(await (await call("GET", "/assets", U1)).json()).toEqual({ ids: [asset] });
    expect((await call("GET", "/assets", U2)).status).toBe(404);
  });
});

describe("files deleted since", () => {
  it("are counted for both ways out, before either is chosen", async () => {
    const gone = () => JSON.parse(JSON.stringify(serializeDocument(project())).replaceAll(asset, "0b0f7a52-1111-4222-8333-944455556666")) as ReturnType<typeof serializeDocument>;
    const d = gone();
    store({ ...d, project: { ...d.project, brand: { colors: { text: "red" } } } });
    w.backups.set(P1, { previous_document: gone(), previous_saved_at: "2026-12-01T00:00:00Z" });
    expect(await info()).toMatchObject({ copyGone: 1, repairGone: 1 });
  });
});

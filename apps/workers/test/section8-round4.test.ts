import { beforeEach, describe, expect, it } from "vitest";
import { addTranscript, buildTokens, emptyProject, serializeDocument, type Project } from "@reelwright/core";
import { createApi } from "../src/api";
import { P1, U1, U2, auth, makeWorld } from "./fakes";

let w: ReturnType<typeof makeWorld>;
let app: ReturnType<typeof createApi>;
let asset: string;

const call = (method: string, path: string, uid: string) => app.request(`/api/projects/${P1}${path}`, { method, headers: auth(uid) });
const project = (): Project => ({ ...addTranscript(emptyProject(), asset, buildTokens({ assetId: asset, words: [{ text: "one", startMs: 0, endMs: 300 }] })).project, version: 5 });

beforeEach(() => {
  w = makeWorld();
  app = createApi(() => w.deps, () => ["https://app.test"]);
  asset = w.addAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" }).id;
});

describe("the files set aside by a repair", () => {
  it("are none until something is set aside, then both can be had, by the owner only", async () => {
    const d = serializeDocument(project());
    const broken = { ...d, project: { ...d.project, brand: { colors: { text: "red" } } } };
    w.documents.push({ project_id: P1, owner_id: U1, version: 5, document: broken });
    w.backups.set(P1, { previous_document: d, previous_saved_at: "2026-12-01T00:00:00Z" });
    expect(await (await call("GET", "/document/set-aside", U1)).json()).toEqual({ at: null });
    expect((await call("GET", "/document/set-aside/files", U1)).status).toBe(404);

    expect((await call("POST", "/document/repair", U1)).status).toBe(200);
    expect(await (await call("GET", "/document/set-aside", U1)).json()).toEqual({ at: expect.any(String) });
    expect(await (await call("GET", "/document/set-aside/files", U1)).json()).toEqual({
      at: expect.any(String), document: broken, previous: d, previousSavedAt: "2026-12-01T00:00:00Z",
    });
    for (const path of ["/document/set-aside", "/document/set-aside/files"]) expect((await call("GET", path, U2)).status).toBe(404);
  });

  it("are all kept when a second file has to be set aside later", async () => {
    const d = serializeDocument(project());
    const broken = (n: number) => ({ ...d, project: { ...d.project, version: n, brand: { colors: { text: "red" } } } });
    w.documents.push({ project_id: P1, owner_id: U1, version: 5, document: broken(5) });
    w.backups.set(P1, { previous_document: d, previous_saved_at: "2026-12-01T00:00:00Z" });
    expect((await call("POST", "/document/repair", U1)).status).toBe(200);
    const row = w.documents[0]!;
    row.document = broken(row.version);
    const second = row.document;
    expect((await call("POST", "/document/repair", U1)).status).toBe(200);

    const listed = (await (await call("GET", "/document/set-aside", U1)).json()) as { older: { id: number; at: string }[] };
    expect(listed.older).toHaveLength(1);
    const path = `/document/set-aside/files?older=${listed.older[0]!.id}`;
    expect(((await (await call("GET", path, U1)).json()) as { document: unknown }).document).toEqual(broken(5));
    expect(((await (await call("GET", "/document/set-aside/files", U1)).json()) as { document: unknown }).document).toEqual(second);
    expect((await call("GET", path, U2)).status).toBe(404);
    for (const bad of ["999", "0", "x", ""]) expect((await call("GET", `/document/set-aside/files?older=${bad}`, U1)).status).toBe(404);
  });
});

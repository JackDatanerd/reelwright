import { beforeEach, describe, expect, it } from "vitest";
import { buildTokens, createClip, createTimeMap, emptyProject, openSaved, saveStretch, viewSaved, type Project } from "@reelwright/core";
import { createApi } from "../src/api";
import { P1, U1, U2, auth, makeWorld } from "./fakes";

let w: ReturnType<typeof makeWorld>;
let project: Project;
let assetId: string;
const call = (method: string, path: string, uid: string, body?: unknown) =>
  createApi(() => w.deps, () => []).request(path, { method, headers: auth(uid), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const json = async (r: Response) => (await r.json()) as Record<string, unknown>;
const start = (body: unknown, uid = U1) => call("POST", `/api/projects/${P1}/exports`, uid, body);

beforeEach(async () => {
  w = makeWorld();
  const a = w.addAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" });
  assetId = a.id;
  await w.deps.db.updateAsset(a.id, { status: "ready", duration_ms: 6000 });
  const words = ([["Welcome", 0, 400], ["back.", 400, 800], ["Put", 1500, 1800], ["it", 1800, 2000], ["down.", 2000, 2400]] as const).map(([text, startMs, endMs]) => ({ text, startMs, endMs }));
  const tokens = buildTokens({ assetId: a.id, words, durationMs: 3000 });
  let p = createClip({ ...emptyProject(), version: 4, tokens }, { id: "c1", firstTokenId: tokens[0]!.id, lastTokenId: tokens[4]!.id });
  for (const [id, name, first, last] of [["one", "Put it: down?", 2, 4], ["two", "Hello", 0, 1]] as const) {
    const r = saveStretch(p, { id, name, assetId: a.id, firstTokenId: tokens[first]!.id, lastTokenId: tokens[last]!.id },
      (base) => ({ project: createClip({ ...base, sequence: [] }, { id: `m-${id}`, firstTokenId: tokens[first]!.id, lastTokenId: tokens[last]!.id }), changed: true }));
    if (!r.changed) throw new Error(r.reason);
    p = r.project;
  }
  project = p;
  w.documents.push({ project_id: P1, owner_id: U1, version: 4, document: { schemaVersion: 1, project } });
});

describe("exporting a saved clip", () => {
  it("renders that clip's lines from the SAVED project, marks the export, and leaves the project alone", async () => {
    const r = await start({ expectedVersion: 4, clip: "one" });
    expect(r.status).toBe(202);
    expect(await json(r)).toMatchObject({ clip: "one" });
    const row = w.exportRows[0]!;
    expect(row).toMatchObject({ opening: "clip:one", doc_version: 4 });
    const snapshot = (row.document as { project: Project }).project;
    expect(createTimeMap(snapshot).segments).toEqual(createTimeMap(viewSaved(project, "one")!).segments);
    expect(createTimeMap(snapshot).duration).toBeLessThan(createTimeMap(project).duration);
    expect(snapshot.saved).toBeUndefined();
    expect((w.documents[0]!.document as { project: Project }).project).toBe(project);
  });
  it("different clips can be told apart in the list", async () => {
    await start({ clip: "one" });
    w.exportRows[0]!.status = "done";
    await start({ clip: "two" });
    const list = await json(await call("GET", `/api/projects/${P1}/exports`, U1));
    expect((list.exports as Array<{ opening: string }>).map((e) => e.opening).sort()).toEqual(["clip:one", "clip:two"]);
  });
  it("refuses an unknown clip, a clip that is not text, and a clip together with an opening", async () => {
    expect(await json(await start({ clip: "nope" }))).toEqual({ error: "clip_unavailable" });
    expect((await start({ clip: 7 })).status).toBe(400);
    expect((await start({ clip: "bad id!" })).status).toBe(400);
    expect((await start({ clip: "one", opening: { kind: "command" } })).status).toBe(400);
    expect(w.exportRows).toHaveLength(0);
    expect(w.queue).toHaveLength(0);
  });
  it("will not render a Hook lab opening of a saved clip under the whole video's name", async () => {
    const r = openSaved(project, "one");
    (w.documents[0]!.document as { project: Project }).project = r.project;
    const line = { clipId: r.project.sequence[0]!.id, firstTokenId: r.project.sequence[0]!.firstTokenId, lastTokenId: r.project.sequence[0]!.lastTokenId };
    expect(await json(await start({ opening: { kind: "command", line, punch: true, sound: true } }))).toEqual({ error: "opening_in_clip" });
    expect(w.exportRows).toHaveLength(0);
  });
  it("somebody else gets the same 404 as for a missing project", async () => {
    expect((await start({ clip: "one" }, U2)).status).toBe(404);
  });
  it("names the downloaded files after the clip", async () => {
    await start({ clip: "one" });
    const row = w.exportRows[0]!;
    row.status = "done";
    const names: string[] = [];
    const real = w.deps.storage.presignGet.bind(w.deps.storage);
    w.deps.storage.presignGet = (key, ttl, name) => { names.push(name ?? ""); return real(key, ttl, name); };
    await call("GET", `/api/exports/${row.id}/downloads`, U1);
    expect(names).toHaveLength(3);
    expect(names[0]).toMatch(/put-it-down.*\.mp4$/i);
  });
  it("will not delete a video that only a saved clip uses", async () => {
    // The timeline on screen no longer uses it; the saved clips still do.
    (w.documents[0]!.document as { project: Project }).project = { ...project, sequence: [] };
    const r = await call("DELETE", `/api/assets/${assetId}`, U1);
    expect(await json(r)).toMatchObject({ error: "asset_in_use" });
  });
});

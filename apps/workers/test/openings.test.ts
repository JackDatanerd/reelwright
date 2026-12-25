import { beforeEach, describe, expect, it } from "vitest";
import { buildOpening, buildTokens, createClip, createTimeMap, emptyProject, openingLines, type OpeningChoice, type Project } from "@reelwright/core";
import { createApi } from "../src/api";
import { P1, U1, U2, auth, makeWorld } from "./fakes";

let w: ReturnType<typeof makeWorld>;
let project: Project;
let choice: OpeningChoice;
const call = (method: string, path: string, uid: string, body?: unknown) =>
  createApi(() => w.deps, () => []).request(path, { method, headers: auth(uid), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const json = async (r: Response) => (await r.json()) as Record<string, unknown>;
const start = (body: unknown, uid = U1) => call("POST", `/api/projects/${P1}/exports`, uid, body);
const saved = () => w.documents[0]!.document as { project: Project };

beforeEach(async () => {
  w = makeWorld();
  const a = await w.deps.db.createAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" });
  await w.deps.db.updateAsset(a.id, { status: "ready", duration_ms: 6000 });
  const words = ([["Welcome", 0, 400], ["back.", 400, 800], ["Put", 1500, 1800], ["it", 1800, 2000], ["down.", 2000, 2400]] as const).map(([text, startMs, endMs]) => ({ text, startMs, endMs }));
  const tokens = buildTokens({ assetId: a.id, words, durationMs: 3000 });
  project = createClip({ ...emptyProject(), version: 4, tokens }, { id: "c1", firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id });
  w.documents.push({ project_id: P1, owner_id: U1, version: 4, document: { schemaVersion: 1, project } });
  const { clipId, firstTokenId, lastTokenId } = openingLines(project)[1]!;
  choice = { kind: "command", line: { clipId, firstTokenId, lastTokenId }, punch: true, sound: true };
});

describe("exporting a Hook lab opening (Session 24)", () => {
  it("renders what core builds from the SAVED project, and marks the export with the opening", async () => {
    const r = await start({ expectedVersion: 4, opening: choice });
    expect(r.status).toBe(202);
    expect(await json(r)).toMatchObject({ opening: "command" });
    const made = buildOpening(project, choice);
    if (!made.ok) throw new Error(made.reason);
    const row = w.exportRows[0]!;
    expect(row).toMatchObject({ opening: "command", doc_version: 4 });
    const snapshot = (row.document as { project: Project }).project;
    expect(createTimeMap(snapshot).segments).toEqual(createTimeMap(made.project).segments);
    expect(snapshot.sfx).toEqual(made.project.sfx);
    expect(saved().project).toBe(project); // the saved project is untouched
    const list = await json(await call("GET", `/api/projects/${P1}/exports`, U1));
    expect((list.exports as Array<{ opening: string }>)[0]!.opening).toBe("command");
  });
  it("an ordinary export has no opening and keeps the saved document as it is", async () => {
    const r = await start({ expectedVersion: 4 });
    expect(await json(r)).not.toHaveProperty("opening");
    expect(w.exportRows[0]!.opening).toBeNull();
    expect(w.exportRows[0]!.document).toBe(w.documents[0]!.document);
  });
  it("refuses a choice that is not one, a line that is not there, and an opening that changes nothing", async () => {
    expect((await start({ opening: { kind: "other" } })).status).toBe(400);
    expect((await start({ opening: "command" })).status).toBe(400);
    expect(await json(await start({ opening: { ...choice, line: { ...choice.line, firstTokenId: "nope" } } }))).toEqual({ error: "opening_unavailable" });
    const { clipId, firstTokenId, lastTokenId } = openingLines(project)[0]!;
    expect(await json(await start({ opening: { kind: "command", line: { clipId, firstTokenId, lastTokenId } } }))).toEqual({ error: "opening_unavailable" });
    expect(w.exportRows).toHaveLength(0);
    expect(w.queue).toHaveLength(0);
  });
  it("a B-roll video that is not this project's cannot be rendered", async () => {
    const r = await start({ opening: { ...choice, kind: "object", brollAssetId: "00000000-0000-4000-8000-000000000999" } });
    expect(await json(r)).toEqual({ error: "asset_not_ready" });
    expect(w.exportRows).toHaveLength(0);
  });
  it("somebody else gets the same 404 as for a missing project", async () => {
    expect((await start({ opening: choice }, U2)).status).toBe(404);
  });
  it("names the downloaded files after the opening", async () => {
    await start({ opening: choice });
    const row = w.exportRows[0]!;
    row.status = "done";
    const names: string[] = [];
    const real = w.deps.storage.presignGet.bind(w.deps.storage);
    w.deps.storage.presignGet = (key, ttl, name) => { names.push(name ?? ""); return real(key, ttl, name); };
    await call("GET", `/api/exports/${row.id}/downloads`, U1);
    expect(names).toEqual(["reelwright-export-command-opening.mp4", "reelwright-captions-command-opening.srt", "reelwright-captions-command-opening.vtt"]);
  });
});

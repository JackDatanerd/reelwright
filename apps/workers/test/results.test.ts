import { beforeEach, describe, expect, it } from "vitest";
import { buildTokens, createClip, emptyProject, parseDocument, renderKey, serializeDocument } from "@reelwright/core";
import { createApi } from "../src/api";
import { P1, U1, U2, auth, makeWorld } from "./fakes";

let w: ReturnType<typeof makeWorld>;
let exportId: string;
const call = (method: string, path: string, uid: string, body?: unknown) =>
  createApi(() => w.deps, () => []).request(path, { method, headers: auth(uid), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const json = async (r: Response) => (await r.json()) as { consent: boolean; results: Array<Record<string, unknown>> };
// The fake clock is in November 2023.
const entry = (over: object = {}) => ({ exportId, platform: "tiktok", postedOn: "2023-11-01", views: 900, avgWatchMs: 1500, ...over });
const consent = (on: boolean, uid = U1) => call("PUT", "/api/results/consent", uid, { consent: on });
const list = async (uid = U1) => json(await call("GET", "/api/results", uid));

beforeEach(async () => {
  w = makeWorld();
  const words = ([["Put", 0, 400], ["it", 400, 800], ["down.", 800, 1400]] as const).map(([text, startMs, endMs]) => ({ text, startMs, endMs }));
  const tokens = buildTokens({ assetId: "asset-1", words, durationMs: 2000 });
  const project = createClip({ ...emptyProject(), tokens }, { id: "c1", firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id });
  const e = (await w.deps.db.createExportIfNone({ projectId: P1, ownerId: U1, docVersion: 1, document: serializeDocument(project), ratio: "9:16" }))!;
  await w.deps.db.updateExport(e.id, { status: "done" });
  exportId = e.id;
});

describe("post results (Session 29)", () => {
  it("stores nothing without consent", async () => {
    expect((await call("POST", "/api/results", U1, entry())).status).toBe(403);
    expect(w.postResults).toHaveLength(0);
  });

  it("measures the video from the export's snapshot, and entering it again replaces the numbers", async () => {
    await consent(true);
    expect((await call("POST", "/api/results", U1, entry({ features: { lengthSec: 999 } }))).status).toBe(201);
    expect((await call("POST", "/api/results", U1, entry({ views: 2000 }))).status).toBe(201);
    const r = await list();
    expect(r.consent).toBe(true);
    expect(r.results).toHaveLength(1);
    expect(r.results[0]).toMatchObject({ projectId: P1, views: 2000, platform: "tiktok" });
    expect((r.results[0]!.features as { lengthSec: number }).lengthSec).toBeLessThan(3);
    expect(JSON.stringify(r)).not.toContain("down."); // numbers only, no words
  });

  it("refuses bad numbers and exports that cannot have been posted", async () => {
    await consent(true);
    expect((await call("POST", "/api/results", U1, entry({ views: -1 }))).status).toBe(400);
    expect((await call("POST", "/api/results", U1, entry({ postedOn: "2024-03-01" }))).status).toBe(400);
    expect((await call("POST", "/api/results", U1, entry({ avgWatchMs: 60_000 }))).status).toBe(422);
    await w.deps.db.updateExport(exportId, { ratio: "1:1" });
    expect((await call("POST", "/api/results", U1, entry())).status).toBe(409);
  });

  it("keeps each person to their own", async () => {
    await consent(true);
    await consent(true, U2);
    await call("POST", "/api/results", U1, entry());
    expect((await call("POST", "/api/results", U2, entry())).status).toBe(404);
    const id = w.postResults[0]!.id;
    await call("DELETE", `/api/results/${id}`, U2);
    expect(w.postResults).toHaveLength(1);
    expect((await list(U2)).results).toEqual([]);
    await call("DELETE", `/api/results/${id}`, U1);
    expect(w.postResults).toHaveLength(0);
  });

  it("withdrawing consent deletes the results", async () => {
    await consent(true);
    await call("POST", "/api/results", U1, entry());
    await consent(false);
    expect(await list()).toEqual({ consent: false, results: [] });
    expect(w.postResults).toHaveLength(0);
  });
  it("a result saved under the older fingerprint is updated, not doubled", async () => {
    await consent(true);
    const framed = (await w.deps.db.getExport(exportId))!;
    (framed.document as { project: { sequence: Array<Record<string, unknown>> } }).project.sequence[0]!.reframeAt = { "1:1": "fit" };
    await call("POST", "/api/results", U1, entry());
    const parsed = parseDocument(framed.document);
    w.postResults[0]!.render_key = "an-older-fingerprint";
    await call("POST", "/api/results", U1, entry({ views: 2000 }));
    expect(w.postResults).toHaveLength(1);
    expect(w.postResults[0]).toMatchObject({ views: 2000, render_key: parsed.ok ? renderKey(parsed.project) : "" });
  });
  it("drops a second old row for the same video", async () => {
    await consent(true);
    await call("POST", "/api/results", U1, entry());
    w.postResults[0]!.render_key = "old-one";
    w.postResults.push({ ...w.postResults[0]!, id: "99999999-9999-4999-8999-999999999999", render_key: "old-two" });
    await call("POST", "/api/results", U1, entry({ views: 3000 }));
    expect(w.postResults).toHaveLength(1);
    expect(w.postResults[0]).toMatchObject({ views: 3000 });
  });
  it("lists a posted video's export however many renders came after it", async () => {
    const posted = w.exportRows[0]!;
    for (let i = 0; i < 40; i++) w.exportRows.push({ ...posted, id: `${String(i).padStart(8, "0")}-0000-4000-8000-000000000000`, ratio: "1:1" });
    const ids = async (query: string) => ((await (await call("GET", `/api/projects/${posted.project_id}/exports${query}`, U1)).json()) as { exports: Array<{ id: string }> }).exports.map((e) => e.id);
    expect(await ids("")).toContain(posted.id); // still kept, so still listed
    expect(await ids("?postable=1")).toContain(posted.id);
  });
});

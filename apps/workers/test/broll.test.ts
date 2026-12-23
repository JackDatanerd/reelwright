import { beforeEach, describe, expect, it } from "vitest";
import { exportPrefix, keys, type ExportRunResult } from "@reelwright/media";
import { addOverlay, buildTokens, createClip, emptyProject, parseExportPlan, type Project } from "@reelwright/core";
import { createApi } from "../src/api";
import { handleExport } from "../src/export";
import { P1, P2, U1, U2, auth, makeWorld } from "./fakes";

// Session 21: B-roll in saved documents and exports.

let w: ReturnType<typeof makeWorld>;
let clipId: string;
let brollId: string;
const api = () => createApi(() => w.deps, () => []);
const call = (method: string, path: string, body?: unknown) => api().request(path, { method, headers: auth(U1), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const json = async (r: Response) => (await r.json()) as Record<string, unknown>;

const asset = async (name: string, extra: { kind?: "audio"; project?: string; owner?: string } = {}) => {
  const a = await w.deps.db.createAsset({ project_id: extra.project ?? P1, owner_id: extra.owner ?? U1, filename: name, content_type: extra.kind ? "audio/mpeg" : "video/mp4", size_bytes: 10, ext: extra.kind ? "mp3" : "mp4", ...(extra.kind ? { kind: extra.kind } : {}) });
  await w.deps.db.updateAsset(a.id, { status: "ready", duration_ms: 2000 });
  return a.id;
};
const project = (broll: string): Project => {
  const tokens = buildTokens({ assetId: clipId, words: [{ text: "Hello", startMs: 300, endMs: 700 }, { text: "friend.", startMs: 700, endMs: 1500 }], durationMs: 2000 });
  let p: Project = { ...emptyProject(), tokens };
  p = createClip(p, { id: "c1", firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id });
  const word = tokens.find((t) => t.text === "friend.")!.id;
  return { ...addOverlay(p, { id: "br-1", clipId: "c1", firstTokenId: word, lastTokenId: word, assetId: broll }).project, version: 3 };
};
const put = (p: Project) => call("PUT", `/api/projects/${P1}/document`, { expectedVersion: null, document: { schemaVersion: 1, project: p } });
const setDoc = (p: Project) => { w.documents.length = 0; w.documents.push({ project_id: P1, owner_id: U1, version: p.version, document: { schemaVersion: 1, project: p } }); };
const start = () => call("POST", `/api/projects/${P1}/exports`);
const okRun = (prefix: string): ExportRunResult => { w.objects.set(keys.exportVideo(prefix), 1000); return { ok: true, info: { durationMs: 1500, frames: 45, bytes: 1000 }, outputs: { videoKey: keys.exportVideo(prefix) } }; };

beforeEach(async () => {
  w = makeWorld();
  clipId = await asset("a.mp4");
  brollId = await asset("cutaway.mp4");
});

describe("B-roll on the Worker", () => {
  it("saves the B-roll of a video of this project, unchanged", async () => {
    expect((await put(project(brollId))).status).toBe(200);
    const saved = w.documents[0]!.document as { project: Project };
    expect(saved.project.overlays).toEqual(project(brollId).overlays);
  });
  it("refuses another project's video, and a music file used as B-roll", async () => {
    const theirs = await asset("x.mp4", { project: P2, owner: U2 });
    expect(await json(await put(project(theirs)))).toMatchObject({ error: "unknown_asset" });
    const song = await asset("s.mp3", { kind: "audio" });
    expect(await json(await put(project(song)))).toMatchObject({ error: "bad_music_asset" });
    expect(w.documents).toHaveLength(0);
  });
  it("gives the container the B-roll video as an input and a plan that says where it shows", async () => {
    setDoc(project(brollId));
    const id = (await json(await start())).exportId as string;
    w.setExportRunner(async (r) => okRun(r.prefix));
    expect(await handleExport({ exportId: id }, w.deps)).toBe("ack");
    expect(w.exportRuns[0]!.inputs.map((i) => i.assetId)).toEqual([clipId, brollId]);
    const plan = parseExportPlan(JSON.parse(new TextDecoder().decode(w.blobs.get(keys.exportPlan(exportPrefix(U1, P1, id)))!)));
    expect(plan.ok && plan.plan.broll).toEqual([expect.objectContaining({ assetId: brollId, srcStart: 0 })]);
  });
  it("does not start, or stops before the container, when the B-roll video is not ready", async () => {
    setDoc(project(brollId));
    const video = w.assets.find((a) => a.id === brollId)!;
    video.status = "processing";
    expect(await json(await start())).toEqual({ error: "asset_not_ready" });
    video.status = "ready";
    const id = (await json(await start())).exportId as string;
    video.status = "failed";
    w.setExportRunner(async (r) => okRun(r.prefix));
    await handleExport({ exportId: id }, w.deps);
    expect(w.exportRows.find((e) => e.id === id)).toMatchObject({ status: "failed", error: "asset_not_ready" });
    expect(w.exportRuns).toHaveLength(0);
  });
});

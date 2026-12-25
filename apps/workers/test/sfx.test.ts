import { beforeEach, describe, expect, it } from "vitest";
import { addSfx, buildTokens, createClip, emptyProject, type Project } from "@reelwright/core";
import { createApi } from "../src/api";
import { P1, U1, auth, makeWorld } from "./fakes";

// Session 23: uploaded sound effects in saved documents and exports.

let w: ReturnType<typeof makeWorld>;
let clipId: string;
let soundId: string;
const call = (method: string, path: string, body?: unknown) =>
  createApi(() => w.deps, () => []).request(path, { method, headers: auth(U1), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const json = async (r: Response) => (await r.json()) as Record<string, unknown>;

const project = (assetId: string): Project => {
  const tokens = buildTokens({ assetId: clipId, words: [{ text: "Hello", startMs: 300, endMs: 700 }, { text: "friend.", startMs: 1000, endMs: 1500 }], durationMs: 2000 });
  const p = createClip({ ...emptyProject(), version: 1, tokens }, { id: "c1", firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id });
  return { ...addSfx(p, { assetId, licence: "CC0", hitMs: 0 }, [{ on: "beat", atMs: 500 }]).project, version: 1 };
};
const put = (p: Project) => call("PUT", `/api/projects/${P1}/document`, { expectedVersion: null, document: { schemaVersion: 1, project: p } });

beforeEach(async () => {
  w = makeWorld();
  const clip = await w.deps.db.createAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" });
  await w.deps.db.updateAsset(clip.id, { status: "ready", duration_ms: 2000 });
  clipId = clip.id;
  const s = await w.deps.db.createAsset({ project_id: P1, owner_id: U1, filename: "boom.wav", content_type: "audio/wav", size_bytes: 10, ext: "wav", kind: "audio" });
  await w.deps.db.updateAsset(s.id, { status: "ready", duration_ms: 900, has_audio: true });
  soundId = s.id;
});

describe("sound effects through the API", () => {
  it("saves an effect that is a sound file of this project, and keeps its licence", async () => {
    expect((await put(project(soundId))).status).toBe(200);
    expect((w.documents[0]!.document as { project: Project }).project.sfx![0]).toMatchObject({ assetId: soundId, licence: "CC0" });
  });
  it("refuses a video as an effect, an unknown file, and an effect with no licence", async () => {
    expect(await json(await put(project(clipId)))).toMatchObject({ error: "bad_sfx_asset" });
    expect(await json(await put(project("nothing")))).toMatchObject({ error: "unknown_asset" });
    const p = project(soundId);
    delete p.sfx![0]!.licence;
    expect(await json(await put(p))).toMatchObject({ error: "invalid_document" });
    expect(w.documents).toHaveLength(0);
  });
  it("exports with a short effect file, and refuses a long one", async () => {
    await put(project(soundId));
    w.assets.find((a) => a.id === soundId)!.duration_ms = 30_000;
    const long = await call("POST", `/api/projects/${P1}/exports`, {});
    expect([long.status, await json(long)]).toEqual([409, { error: "sfx_too_long" }]);
    w.assets.find((a) => a.id === soundId)!.duration_ms = 900;
    expect((await call("POST", `/api/projects/${P1}/exports`, {})).status).toBe(202);
  });
});

import { beforeEach, describe, expect, it } from "vitest";
import { AUDIO_LIMITS, assetPrefix, exportPrefix, keys, type ExportRunResult, type RunResult } from "@reelwright/media";
import { buildTokens, createClip, emptyProject, parseExportPlan, setMusicTrack, type Project } from "@reelwright/core";
import { createApi } from "../src/api";
import { handleJob } from "../src/consumer";
import { handleExport } from "../src/export";
import { P1, P2, U1, U2, auth, makeWorld } from "./fakes";

// Session 13: music files as assets, and music in documents and exports.

let w: ReturnType<typeof makeWorld>;
let clipId: string;
let musicId: string;
const api = () => createApi(() => w.deps, () => []);
const call = (method: string, path: string, uid: string | null, body?: unknown) =>
  api().request(path, { method, headers: uid ? auth(uid) : { "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const json = async (r: Response) => (await r.json()) as Record<string, unknown>;
const upload = (uid: string, filename: string, contentType: string, size: number) => call("POST", `/api/projects/${P1}/uploads`, uid, { filename, contentType, size });

const project = (version: number, music: boolean, clip = clipId): Project => {
  const tokens = buildTokens({ assetId: clip, words: [["Hello", 300, 700], ["there,", 700, 1000], ["friend.", 1000, 1500]].map(([text, startMs, endMs]) => ({ text: text as string, startMs: startMs as number, endMs: endMs as number })), durationMs: 2000 });
  let p: Project = { ...emptyProject(), version, tokens };
  p = createClip(p, { id: "c1", firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id });
  return music ? { ...setMusicTrack(p, musicId), version } : p;
};
const put = (p: Project, uid = U1, projectId = P1) => call("PUT", `/api/projects/${projectId}/document`, uid, { expectedVersion: null, document: { schemaVersion: 1, project: p } });

beforeEach(async () => {
  w = makeWorld();
  const clip = await w.deps.db.createAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" });
  await w.deps.db.updateAsset(clip.id, { status: "ready", duration_ms: 2000 });
  clipId = clip.id;
  const m = await w.deps.db.createAsset({ project_id: P1, owner_id: U1, filename: "song.mp3", content_type: "audio/mpeg", size_bytes: 10, ext: "mp3", kind: "audio" });
  await w.deps.db.updateAsset(m.id, { status: "ready", duration_ms: 30_000, has_audio: true });
  musicId = m.id;
});

describe("uploading music", () => {
  it("an mp3 becomes an audio asset; a video upload stays a video asset", async () => {
    const r = await upload(U1, "Song.MP3", "audio/mpeg", 4_000_000);
    expect(r.status).toBe(201);
    const aid = (await json(r)).assetId;
    const a = w.assets.find((x) => x.id === aid)!;
    expect(a).toMatchObject({ kind: "audio", ext: "mp3", content_type: "audio/mpeg" });
    const vid = (await json(await upload(U1, "c.mov", "video/quicktime", 5_000_000))).assetId;
    const v = w.assets.find((x) => x.id === vid)!;
    expect(v).toMatchObject({ kind: "video", ext: "mov" });
  });
  it("the kind is the extension's: mismatched types and too-big music are refused before anything is stored", async () => {
    const before = w.assets.length;
    expect((await upload(U1, "s.mp3", "video/mp4", 1000)).status).toBe(400);
    expect((await upload(U1, "c.mp4", "audio/mpeg", 1000)).status).toBe(400);
    expect((await upload(U1, "s.flac", "audio/flac", 1000)).status).toBe(400);
    expect((await upload(U1, "s.mp3", "audio/mpeg", AUDIO_LIMITS.maxUploadBytes + 1)).status).toBe(413);
    expect(w.assets).toHaveLength(before);
  });
});

describe("playing music", () => {
  it("a ready music file gives its audio copy and waveform, and no picture; someone else's is a 404", async () => {
    const r = await call("GET", `/api/assets/${musicId}/playback`, U1);
    expect(r.status).toBe(200);
    const b = await json(r);
    expect(b).toMatchObject({ kind: "audio", durationMs: 30_000 });
    expect(b.audioUrl).toContain(keys.audio(assetPrefix(U1, P1, musicId)));
    expect(b.waveformUrl).toContain(keys.waveform(assetPrefix(U1, P1, musicId)));
    expect(b).not.toHaveProperty("videoUrl");
    expect((await call("GET", `/api/assets/${musicId}/playback`, U2)).status).toBe(404);
    w.assets.find((a) => a.id === musicId)!.status = "processing";
    expect((await call("GET", `/api/assets/${musicId}/playback`, U1)).status).toBe(409);
  });
  it("a clip's playback is unchanged", async () => {
    w.assets.find((a) => a.id === clipId)!.has_audio = true; w.assets.find((a) => a.id === clipId)!.width = 720; w.assets.find((a) => a.id === clipId)!.height = 1280;
    const b = await json(await call("GET", `/api/assets/${clipId}/playback`, U1));
    expect(b).toHaveProperty("videoUrl");
    expect(b).not.toHaveProperty("audioUrl");
  });
  it("music is never transcribed", async () => {
    const r = await call("POST", `/api/assets/${musicId}/transcribe`, U1, {});
    expect([r.status, await json(r)]).toEqual([409, { error: "not_a_clip" }]);
    expect(w.jobs).toHaveLength(0);
    expect(w.queue).toHaveLength(0);
  });
});

describe("processing music", () => {
  const okAudio = (prefix: string): RunResult => ({
    ok: true,
    info: { durationMs: 30_000, width: 0, height: 0, fps: 0, hasAudio: true, rotation: 0, videoCodec: "none", audioCodec: "mp3" },
    outputs: { proxyKey: null, audioKey: keys.audio(prefix), waveformKey: keys.waveform(prefix) },
  });
  const queued = async (assetId: string) => { await w.deps.db.updateAsset(assetId, { status: "uploaded" }); return (await w.deps.db.createJobIfNone(assetId, U1))!.id; };

  it("tells the container it is audio, and stores no picture size for it", async () => {
    const jobId = await queued(musicId);
    w.setRunner(async (r) => okAudio(r.prefix));
    expect(await handleJob({ jobId }, w.deps)).toBe("ack");
    expect(w.runs[0]).toMatchObject({ kind: "audio", originalKey: keys.original(assetPrefix(U1, P1, musicId), "mp3") });
    expect(w.assets.find((a) => a.id === musicId)).toMatchObject({ status: "ready", duration_ms: 30_000, width: null, height: null, fps: null, has_audio: true });
  });
  it("a clip's job carries no kind", async () => {
    const jobId = await queued(clipId);
    w.setRunner(async (r) => ({ ...okAudio(r.prefix), info: { durationMs: 2000, width: 720, height: 1280, fps: 30, hasAudio: true, rotation: 0, videoCodec: "h264", audioCodec: "aac" } }));
    await handleJob({ jobId }, w.deps);
    expect(w.runs[0]).not.toHaveProperty("kind");
  });
  it("a file that is not music fails for good, without a retry", async () => {
    for (const error of ["not_audio", "no_audio_stream"] as const) {
      w = makeWorld();
      const m = await w.deps.db.createAsset({ project_id: P1, owner_id: U1, filename: "s.mp3", content_type: "audio/mpeg", size_bytes: 10, ext: "mp3", kind: "audio" });
      const jobId = await queued(m.id);
      w.setRunner(async () => ({ ok: false, error }));
      expect(await handleJob({ jobId }, w.deps)).toBe("ack");
      expect(w.assets[0]).toMatchObject({ status: "failed", error });
    }
  });
});

describe("saving a document with music", () => {
  it("saves music that points at a music file of this project", async () => {
    const r = await put(project(1, true));
    expect(r.status).toBe(200);
    const saved = w.documents[0]!.document as { project: Project };
    expect(saved.project.music).toMatchObject({ assetId: musicId, gainDb: -18 });
  });
  it("refuses music that is a clip, a missing file, someone else's file, or a music file also used as a clip", async () => {
    const asClip = { ...project(1, false), music: { assetId: clipId, gainDb: -18, duck: { on: true, amountDb: 12 } } };
    expect(await json(await put(asClip))).toMatchObject({ error: "bad_music_asset" });
    const missing = { ...project(1, false), music: { assetId: "no-such-asset", gainDb: -18, duck: { on: true, amountDb: 12 } } };
    expect(await json(await put(missing))).toMatchObject({ error: "unknown_asset" });
    const other = await w.deps.db.createAsset({ project_id: P2, owner_id: U2, filename: "s.mp3", content_type: "audio/mpeg", size_bytes: 10, ext: "mp3", kind: "audio" });
    const stolen = { ...project(1, false), music: { assetId: other.id, gainDb: -18, duck: { on: true, amountDb: 12 } } };
    expect(await json(await put(stolen))).toMatchObject({ error: "unknown_asset" });
    // the music file used as the clip of the project
    expect(await json(await put(project(1, true, musicId)))).toMatchObject({ error: "bad_music_asset" });
    expect(w.documents).toHaveLength(0);
  });
  it("a document without music does not ask the database about music files", async () => {
    let asked = 0;
    const orig = w.deps.db.audioAssetIdsInProject;
    w.deps.db.audioAssetIdsInProject = async (id) => { asked++; return orig(id); };
    expect((await put(project(1, false))).status).toBe(200);
    expect(asked).toBe(0);
    expect((await put(project(1, true), U1, P1)).status).toBeGreaterThan(0);
    expect(asked).toBeLessThanOrEqual(1);
  });
});

describe("exporting with music", () => {
  const setDoc = (p: Project) => { w.documents.length = 0; w.documents.push({ project_id: P1, owner_id: U1, version: p.version, document: { schemaVersion: 1, project: p } }); };
  const start = () => call("POST", `/api/projects/${P1}/exports`, U1);
  const okRun = (prefix: string): ExportRunResult => { w.objects.set(keys.exportVideo(prefix), 1000); return { ok: true, info: { durationMs: 1500, frames: 45, bytes: 1000 }, outputs: { videoKey: keys.exportVideo(prefix) } }; };

  it("starts when both the clip and the music file are ready, and not when the music is not", async () => {
    setDoc(project(3, true));
    expect((await start()).status).toBe(202);
    w.exportRows.length = 0;
    w.assets.find((a) => a.id === musicId)!.status = "processing";
    expect(await json(await start())).toEqual({ error: "asset_not_ready" });
    // a music asset that is really a clip is refused the same way
    w.assets.find((a) => a.id === musicId)!.status = "ready";
    w.assets.find((a) => a.id === musicId)!.kind = "video";
    expect(await json(await start())).toEqual({ error: "asset_not_ready" });
  });
  it("gives the container the music file as an input, and a plan that carries the music and its duck blocks", async () => {
    setDoc(project(3, true));
    const id = (await json(await start())).exportId as string;
    w.setExportRunner(async (r) => okRun(r.prefix));
    expect(await handleExport({ exportId: id }, w.deps)).toBe("ack");
    const req = w.exportRuns[0]!;
    expect(req.inputs.map((i) => i.assetId)).toEqual([clipId, musicId]);
    expect(req.inputs[1]!.key).toBe(keys.original(assetPrefix(U1, P1, musicId), "mp3"));
    const planBytes = w.blobs.get(keys.exportPlan(exportPrefix(U1, P1, id)))!;
    const parsed = parseExportPlan(JSON.parse(new TextDecoder().decode(planBytes)));
    expect(parsed.ok && parsed.plan.music).toMatchObject({ assetId: musicId, gainDb: -18, duck: { on: true, amountDb: 12 } });
    expect(parsed.ok && parsed.plan.music!.blocks.length).toBeGreaterThan(0);
  });
  it("an export of a document without music is unchanged: one input, no music in the plan", async () => {
    setDoc(project(3, false));
    const id = (await json(await start())).exportId as string;
    w.setExportRunner(async (r) => okRun(r.prefix));
    await handleExport({ exportId: id }, w.deps);
    expect(w.exportRuns[0]!.inputs.map((i) => i.assetId)).toEqual([clipId]);
    const plan = JSON.parse(new TextDecoder().decode(w.blobs.get(keys.exportPlan(exportPrefix(U1, P1, id)))!)) as Record<string, unknown>;
    expect(plan).not.toHaveProperty("music");
  });
  it("the Worker stops an export whose music file has gone or changed kind, without calling the container", async () => {
    setDoc(project(3, true));
    const id = (await json(await start())).exportId as string;
    w.assets.find((a) => a.id === musicId)!.kind = "video";
    w.setExportRunner(async (r) => okRun(r.prefix));
    expect(await handleExport({ exportId: id }, w.deps)).toBe("ack");
    expect(w.exportRows.find((e) => e.id === id)).toMatchObject({ status: "failed", error: "asset_not_ready" });
    expect(w.exportRuns).toHaveLength(0);
  });
});

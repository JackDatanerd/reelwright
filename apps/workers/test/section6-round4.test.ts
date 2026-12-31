import { beforeEach, describe, expect, it } from "vitest";
import { assetPrefix, keys, type RunResult } from "@reelwright/media";
import { createApi } from "../src/api";
import { handleJob } from "../src/consumer";
import { sweep } from "../src/sweep";
import { choiceOf } from "../src/transcribe";
import { P1, U1, auth, makeWorld } from "./fakes";

// Section 6, round 4: changing which sound track a clip is made from, and MKV uploads.

let w: ReturnType<typeof makeWorld>;
let assetId = "";
const asset = () => w.assets.find((a) => a.id === assetId)!;
const tracks = [{ index: 0, channels: 2, name: "System" }, { index: 1, channels: 1, name: "Mic" }];
const call = (path: string, body?: unknown) =>
  createApi(() => w.deps, () => []).request(path, { method: "POST", headers: auth(U1), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const change = (track: unknown) => call(`/api/assets/${assetId}/sound-track`, { track });
const job = () => w.jobs.at(-1)!;
const done = (over: Partial<Extract<RunResult, { ok: true }>["info"]> = {}): RunResult => ({
  ok: true,
  info: { durationMs: 9999, width: 10, height: 10, fps: 30, hasAudio: true, rotation: 0, videoCodec: "h264", audioCodec: "aac", soundTracks: tracks, soundUsed: 1, ...over },
  outputs: { proxyKey: "p", audioKey: "a", waveformKey: "w" },
});
const deliver = async (result: RunResult) => { w.setRunner(async () => result); return handleJob({ jobId: job().id }, w.deps); };

beforeEach(async () => {
  w = makeWorld();
  assetId = w.addAsset({ project_id: P1, owner_id: U1, filename: "a.mkv", content_type: "video/x-matroska", size_bytes: 100, ext: "mkv" }).id;
  await w.deps.db.updateAsset(assetId, { status: "ready", duration_ms: 5000, has_audio: true, sound_tracks: tracks, sound_used: 0 });
  w.objects.set(keys.original(assetPrefix(U1, P1, assetId), "mkv"), 100);
});

describe("choosing a sound track", () => {
  it("prepares the clip again from it, leaving the clip ready and its length alone", async () => {
    expect((await change(1)).status).toBe(202);
    expect(job()).toMatchObject({ kind: "process_media", params: { soundTrack: 1 } });
    expect(await deliver(done())).toBe("ack");
    expect(w.runs.at(-1)).toMatchObject({ soundTrack: 1 });
    expect(asset()).toMatchObject({ status: "ready", duration_ms: 5000, sound_track: 1, sound_used: 1 });
    expect(job().status).toBe("done");
  });

  it("leaves the clip as it was when it fails, and gives the allowance back for our own fault", async () => {
    await change(1);
    const spent = w.spends.length;
    for (let i = 0; i < 3; i++) await deliver({ ok: false, error: "storage_failed" });
    expect(asset()).toMatchObject({ status: "ready", sound_used: 0 });
    expect(asset().sound_track ?? null).toBeNull();
    expect(job()).toMatchObject({ status: "failed", error: "storage_failed" });
    expect(w.spends.length).toBe(spent - 1);
  });

  it("runs even for the track already chosen, to put a half-written change right", async () => {
    await w.deps.db.updateAsset(assetId, { sound_track: 0 });
    expect((await change(0)).status).toBe(202);
    await deliver(done({ soundUsed: 0 }));
    expect(w.runs).toHaveLength(1);
  });

  it("refuses a track the file does not have, a busy clip and one an export is reading", async () => {
    for (const bad of [2, "1", null]) expect((await change(bad)).status).toBe(400);
    await w.deps.db.createJobIfNone(assetId, U1, "faces");
    expect(await (await change(1)).json()).toEqual({ error: "asset_busy" });
    job().status = "done";
    w.deps.db.assetInLiveExport = async () => true;
    expect(await (await change(1)).json()).toEqual({ error: "asset_in_export" });
    expect(w.queue).toHaveLength(0);
  });

  it("holds transcription and face finding until it is over", async () => {
    await change(1);
    for (const path of ["transcribe", "faces"]) {
      expect(await (await call(`/api/assets/${assetId}/${path}`, {})).json()).toEqual({ error: "asset_busy" });
    }
  });

  it("is not marked done by the sweeper when it never finished", async () => {
    await change(1);
    Object.assign(job(), { status: "running", attempts: 3 });
    w.stale.add(job().id);
    await sweep(w.deps);
    expect(job().status).toBe("failed");
    expect(asset().status).toBe("ready");
  });
});

describe("transcripts and sound tracks", () => {
  const transcribe = () => call(`/api/assets/${assetId}/transcribe`, { mainLanguage: "en", secondaryLanguages: [], replace: true });
  const had = (sound_track: number | null) => w.transcripts.push({ id: "t", asset_id: assetId, project_id: P1, owner_id: U1, provider: "p", model: "m", language: "en", main_language: "en", secondary_languages: [], audio_ms: 5000, word_count: 1, warnings: [], tokens: [], sound_track });

  it("accepts the same languages again once the sound has changed, and only then", async () => {
    had(0);
    expect(await (await transcribe()).json()).toEqual({ error: "same_languages" });
    await w.deps.db.updateAsset(assetId, { sound_used: 1 });
    expect((await transcribe()).status).toBe(202);
    expect(job().params).toMatchObject({ soundTrack: 1 });
  });

  it("keeps each track's paid answer under its own name", () => {
    const base = { mainLanguage: "en" as const, secondaryLanguages: [] };
    expect(choiceOf(base)).toBe("en");
    expect(choiceOf({ ...base, soundTrack: 1 })).toBe("en_track1");
  });
});

describe("MKV", () => {
  it("is accepted as a clip", async () => {
    const r = await call(`/api/projects/${P1}/uploads`, { filename: "obs.mkv", contentType: "video/x-matroska", size: 1000 });
    expect(r.status).toBeLessThan(300);
    expect(w.assets.at(-1)).toMatchObject({ ext: "mkv" });
  });
});

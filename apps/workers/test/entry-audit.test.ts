import { describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));
import { buildTokens, createClip, emptyProject, FEATURE_NAMES, saveStretch, serializeDocument, type Project } from "@reelwright/core";
import { createApi } from "../src/api";
import { createDb } from "../src/supabase";
import { makeWorld, auth, U1, P1 } from "./fakes";

// API entry and auth audit (Section 2, round 2).
const setup = () => {
  const w = makeWorld();
  const app = createApi(() => w.deps, () => []);
  const add = async (kind: "video" | "audio" = "video") => {
    const a = w.addAsset({ project_id: P1, owner_id: U1, filename: kind === "video" ? "a.mp4" : "s.mp3", content_type: "x", size_bytes: 10, ext: kind === "video" ? "mp4" : "mp3", ...(kind === "audio" ? { kind } : {}) });
    await w.deps.db.updateAsset(a.id, { status: "ready", has_audio: true, duration_ms: 600_000 });
    return a;
  };
  const call = (method: string, path: string, body?: unknown) => app.request(path, { method, headers: auth(U1), ...(body ? { body: JSON.stringify(body) } : {}) });
  return { w, add, call };
};

/** A saved clip that has its own uploaded sound effect; the timeline on screen has none. */
function withSavedSfx(video: string, sfx: string): Project {
  const tokens = buildTokens({ assetId: video, words: [{ text: "Hi", startMs: 0, endMs: 400 }, { text: "there.", startMs: 400, endMs: 900 }], durationMs: 3000 });
  const p = createClip({ ...emptyProject(), tokens }, { id: "c1", firstTokenId: tokens[0]!.id, lastTokenId: tokens[1]!.id });
  const r = saveStretch(p, { id: "one", name: "One", assetId: video, firstTokenId: tokens[0]!.id, lastTokenId: tokens[1]!.id },
    (base) => ({ project: createClip({ ...base, sequence: [] }, { id: "m1", firstTokenId: tokens[0]!.id, lastTokenId: tokens[1]!.id }), changed: true }));
  if (!r.changed) throw new Error(r.reason);
  r.project.saved!.clips[0]!.sfx = [{ id: "s1", assetId: sfx, licence: "mine", hitMs: 0, gainDb: 0, anchor: { on: "beat", atMs: 0 } }];
  return r.project;
}

describe("saving a project with saved clips", () => {
  it("accepts a saved clip's sound beside music on the timeline", async () => {
    const { add, call } = setup();
    const v = await add(), fx = await add("audio"), music = await add("audio");
    const p: Project = { ...withSavedSfx(v.id, fx.id), music: { assetId: music.id, gainDb: -18, startMs: 0, loop: true, duck: { on: false, amountDb: 12 } } as Project["music"] };
    const res = await call("PUT", `/api/projects/${P1}/document`, { expectedVersion: null, document: serializeDocument({ ...p, version: 1 }) });
    expect(res.status).toBe(200);
  });
  it("refuses a video as a saved clip's sound", async () => {
    const { add, call } = setup();
    const v = await add(), other = await add();
    const res = await call("PUT", `/api/projects/${P1}/document`, { expectedVersion: null, document: serializeDocument({ ...withSavedSfx(v.id, other.id), version: 1 }) });
    expect(await res.json()).toEqual({ error: "bad_sfx_asset" });
  });
});

describe("other fixes", () => {
  const unreadable = { project_id: P1, owner_id: U1, version: 1, document: { schemaVersion: 1, project: { version: 1 } } };
  it("deletes a file that an unreadable project does not name", async () => {
    const { w, add, call } = setup();
    const a = await add();
    w.deps.db.userDocument = async () => unreadable;
    expect((await call("DELETE", `/api/assets/${a.id}`)).status).toBe(200);
  });
  it("does not count a clip's old words when its transcript is replaced", async () => {
    const { w, add, call } = setup();
    const a = await add();
    w.deps.db.hasTranscript = async () => true;
    w.deps.db.transcriptLanguages = async () => ({ main_language: "en", secondary_languages: [] });
    // 7.7 MB of saved file, nearly all of it this clip's words.
    const tokens = [{ id: "t1", assetId: a.id, kind: "word", start: 0, end: 100, text: "a".repeat(200), conf: 1 }];
    const many = Array.from({ length: 20_000 }, (_, i) => ({ ...tokens[0]!, id: `t${i}`, start: i * 20, end: i * 20 + 10 }));
    w.deps.db.userDocument = async () => ({ ...unreadable, document: { schemaVersion: 1, project: { ...serializeDocument(emptyProject()).project, version: 1, tokens: many } } });
    const res = await call("POST", `/api/assets/${a.id}/transcribe`, { mainLanguage: "sw", replace: true });
    expect(res.status).toBe(202);
  });
  it("saves a post result without reading every other posted video", async () => {
    const { w, call } = setup();
    const E = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const features = Object.fromEntries(FEATURE_NAMES.map((n) => [n, n === "lengthSec" ? 30 : 0]));
    let documents = 0;
    w.deps.db.userResultConsent = async () => true;
    w.deps.db.userExport = async () => ({ id: E, owner_id: U1, project_id: P1, status: "done", ratio: "9:16" }) as never;
    w.deps.db.getExport = async () => { documents++; return { document: { schemaVersion: 0 }, results_meta: { key: "now", legacyKey: "old", features } } as never; };
    w.deps.db.resultExports = async (ids) => ids.map((id) => ({ id, results_meta: { key: `k${id}`, legacyKey: `l${id}`, features } }));
    w.deps.db.userPostResults = async () => Array.from({ length: 60 }, (_, i) => ({ id: `r${i}`, owner_id: U1, project_id: P1, platform: "tiktok", export_id: `x${i}`, render_key: `k${i}`, features: { ...features, lengthSec: 31 + i } })) as never;
    w.deps.db.savePostResult = async () => "saved";
    const res = await call("POST", "/api/results", { exportId: E, platform: "tiktok", postedOn: "2016-01-01", views: 10, avgWatchMs: 1000 });
    expect(res.status).toBe(201);
    expect(documents).toBe(1); // the video being posted
  });
  it("gives every database call a time limit", async () => {
    const signals: unknown[] = [];
    const db = createDb("https://x", "a", "sb_s", (async (_u: string, i: RequestInit) => { signals.push(i.signal); return new Response("[]"); }) as unknown as typeof fetch);
    await db.resultExports(["a"]);
    await db.getAsset("a");
    await db.verifyUser("t").catch(() => {});
    expect(signals.length).toBe(3);
    expect(signals.every((s) => s instanceof AbortSignal)).toBe(true);
  });
});

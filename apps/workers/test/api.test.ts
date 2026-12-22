import { beforeEach, describe, expect, it } from "vitest";
import { LIMITS, assetPrefix, keys } from "@reelwright/media";
import { createApi } from "../src/api";
import type { AssetRow } from "../src/env";
import { P1, P2, U1, U2, auth, makeWorld, tok } from "./fakes";

let w: ReturnType<typeof makeWorld>;
let app: ReturnType<typeof createApi>;
beforeEach(() => {
  w = makeWorld();
  app = createApi(() => w.deps, () => ["https://app.test"]);
});
const call = (method: string, path: string, uid: string | null, body?: unknown, extra: Record<string, string> = {}) =>
  app.request(path, { method, headers: { ...(uid ? auth(uid) : { "content-type": "application/json" }), ...extra }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const upload = (uid: string, pid: string, over: Record<string, unknown> = {}) =>
  call("POST", `/api/projects/${pid}/uploads`, uid, { filename: "clip.mov", contentType: "video/quicktime", size: 5_000_000, ...over });

describe("auth", () => {
  it("rejects missing, malformed and unknown tokens on every /api route", async () => {
    const routes: [string, string][] = [["POST", `/api/projects/${P1}/uploads`], ["POST", `/api/assets/${P1}/complete`], ["GET", `/api/assets/${P1}/playback`]];
    for (const [m, p] of routes) {
      expect((await call(m, p, null)).status).toBe(401);
      expect((await app.request(p, { method: m, headers: { authorization: "Bearer short" } })).status).toBe(401);
      expect((await app.request(p, { method: m, headers: { authorization: "Basic xxxxxxxxxxxxxxxxxxxxxxxxxxxx" } })).status).toBe(401);
      expect((await app.request(p, { method: m, headers: { authorization: "Bearer not-a-token-that-verifies-0000" } })).status).toBe(401);
    }
  });
  it("health needs no auth", async () => { expect((await call("GET", "/health", null)).status).toBe(200); });
});

describe("POST /uploads", () => {
  it("issues a signed PUT for the owner and creates an uploading asset owned by the verified user", async () => {
    const r = await upload(U1, P1);
    expect(r.status).toBe(201);
    const j = (await r.json()) as { assetId: string; uploadUrl: string; headers: Record<string, string>; expiresIn: number };
    const a = w.assets[0]!;
    expect(a).toMatchObject({ id: j.assetId, owner_id: U1, project_id: P1, status: "uploading", ext: "mov", size_bytes: 5_000_000 });
    expect(w.signed[0]).toEqual({ op: "put", key: keys.original(assetPrefix(U1, P1, a.id), "mov"), ttl: LIMITS.presignTtlSec });
    expect(j.headers["content-type"]).toBe("video/quicktime");
    expect(j.uploadUrl).toContain(`u/${U1}/${P1}/${a.id}/original.mov`);
  });
  it("user 2 cannot upload into user 1's project; response matches a missing project and nothing is created", async () => {
    const other = await upload(U2, P1);
    const missing = await upload(U2, "cccccccc-cccc-4ccc-8ccc-cccccccccccc");
    expect(other.status).toBe(404);
    expect(await other.json()).toEqual(await missing.json());
    expect(w.assets).toHaveLength(0);
    expect(w.signed).toHaveLength(0);
  });
  it("validates type, size and ids", async () => {
    expect((await upload(U1, P1, { filename: "x.exe" })).status).toBe(400);
    expect((await upload(U1, P1, { contentType: "text/html" })).status).toBe(400);
    expect((await upload(U1, P1, { size: LIMITS.maxUploadBytes + 1 })).status).toBe(413);
    expect((await upload(U1, P1, { size: "5" })).status).toBe(400);
    expect((await upload(U1, "not-a-uuid")).status).toBe(404);
    expect((await app.request(`/api/projects/${P1}/uploads`, { method: "POST", headers: auth(U1), body: "{oops" })).status).toBe(400);
    expect(w.assets).toHaveLength(0);
  });
  it("enforces storage quota and asset count", async () => {
    await w.deps.db.createAsset({ project_id: P1, owner_id: U1, filename: "a", content_type: "video/mp4", size_bytes: LIMITS.maxUserStorageBytes - 100, ext: "mp4" });
    expect((await upload(U1, P1, { size: 1000 })).status).toBe(403);
    w.assets.length = 0;
    for (let i = 0; i < LIMITS.maxAssetsPerProject; i++) await w.deps.db.createAsset({ project_id: P1, owner_id: U1, filename: "a", content_type: "video/mp4", size_bytes: 1, ext: "mp4" });
    const r = await upload(U1, P1, { size: 10 });
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: "too_many_assets" });
  });
  it("failed assets do not count against quota", async () => {
    const a = await w.deps.db.createAsset({ project_id: P1, owner_id: U1, filename: "a", content_type: "video/mp4", size_bytes: LIMITS.maxUserStorageBytes, ext: "mp4" });
    await w.deps.db.updateAsset(a.id, { status: "failed" });
    expect((await upload(U1, P1, { size: 1000 })).status).toBe(201);
  });
  it("sanitises the filename", async () => {
    await upload(U1, P1, { filename: "../../a\u0000b/c.mp4", contentType: "video/mp4" });
    expect(w.assets[0]!.filename).toBe(".._.._a_b_c.mp4");
  });
});

describe("POST /complete", () => {
  async function newAsset(size = 5_000_000) {
    await upload(U1, P1, { size });
    return w.assets[0]!;
  }
  const keyOf = (a: { owner_id: string; project_id: string; id: string; ext: AssetRow["ext"] }) => keys.original(assetPrefix(a.owner_id, a.project_id, a.id), a.ext);

  it("409 when the object is not there yet", async () => {
    const a = await newAsset();
    expect((await call("POST", `/api/assets/${a.id}/complete`, U1)).status).toBe(409);
    expect(w.queue).toHaveLength(0);
  });
  it("verifies size, marks uploaded, creates one job and enqueues once (idempotent)", async () => {
    const a = await newAsset();
    w.objects.set(keyOf(a), 5_000_000);
    const r1 = await call("POST", `/api/assets/${a.id}/complete`, U1);
    expect(r1.status).toBe(202);
    const r2 = await call("POST", `/api/assets/${a.id}/complete`, U1);
    expect(r2.status).toBe(200);
    expect(w.queue).toHaveLength(1);
    expect(w.jobs).toHaveLength(1);
    expect((w.queue[0] as { jobId: string }).jobId).toBe(w.jobs[0]!.id);
    expect(a.status).toBe("uploaded");
  });
  it("wrong size: deletes the object, fails the asset, queues nothing", async () => {
    const a = await newAsset();
    w.objects.set(keyOf(a), 9_999_999);
    const r = await call("POST", `/api/assets/${a.id}/complete`, U1);
    expect(r.status).toBe(422);
    expect(w.deleted).toEqual([keyOf(a)]);
    expect(a).toMatchObject({ status: "failed", error: "size_mismatch" });
    expect(w.queue).toHaveLength(0);
  });
  it("user 2 cannot complete user 1's asset", async () => {
    const a = await newAsset();
    w.objects.set(keyOf(a), 5_000_000);
    expect((await call("POST", `/api/assets/${a.id}/complete`, U2)).status).toBe(404);
    expect(a.status).toBe("uploading");
    expect(w.queue).toHaveLength(0);
  });
});

describe("GET /playback", () => {
  it("not ready yet: 409", async () => {
    await upload(U1, P1);
    expect((await call("GET", `/api/assets/${w.assets[0]!.id}/playback`, U1)).status).toBe(409);
  });
  it("ready: signed GET urls derived from ids, with the playback ttl", async () => {
    await upload(U1, P1);
    const a = w.assets[0]!;
    Object.assign(a, { status: "ready", has_audio: true, duration_ms: 4000, width: 720, height: 1280 });
    w.signed.length = 0; // forget the PUT signed by the upload above
    const r = await call("GET", `/api/assets/${a.id}/playback`, U1);
    expect(r.status).toBe(200);
    const j = (await r.json()) as { videoUrl: string; waveformUrl: string };
    const p = assetPrefix(U1, P1, a.id);
    expect(j.videoUrl).toContain(keys.proxy(p));
    expect(j.waveformUrl).toContain(keys.waveform(p));
    expect(w.signed.every((s) => s.op === "get" && s.ttl === LIMITS.playbackTtlSec && s.key.startsWith(`u/${U1}/`))).toBe(true);
  });
  it("user 2 gets 404 and no URL is ever signed", async () => {
    await upload(U1, P1);
    const a = w.assets[0]!;
    Object.assign(a, { status: "ready", has_audio: true });
    w.signed.length = 0;
    const r = await call("GET", `/api/assets/${a.id}/playback`, U2);
    expect(r.status).toBe(404);
    expect(w.signed).toHaveLength(0);
    expect(await r.text()).not.toContain("r2.test");
  });
  it("a forged row pointing elsewhere cannot redirect signing: keys come from ids", async () => {
    await upload(U1, P1);
    const a = w.assets[0]!;
    Object.assign(a, { status: "ready", has_audio: false, proxy_key: `u/${U2}/${P2}/x/proxy.mp4` });
    w.signed.length = 0;
    await call("GET", `/api/assets/${a.id}/playback`, U1);
    expect(w.signed.map((s) => s.key)).toEqual([keys.proxy(assetPrefix(U1, P1, a.id))]);
  });
});

describe("CORS and headers", () => {
  it("echoes only allowed origins; no-store everywhere", async () => {
    const ok = await app.request("/health", { headers: { origin: "https://app.test" } });
    expect(ok.headers.get("access-control-allow-origin")).toBe("https://app.test");
    const bad = await app.request("/health", { headers: { origin: "https://evil.test" } });
    expect(bad.headers.get("access-control-allow-origin")).toBeNull();
    expect(bad.headers.get("cache-control")).toBe("no-store");
    const pre = await app.request("/api/assets/x/complete", { method: "OPTIONS", headers: { origin: "https://app.test" } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-headers")).toContain("authorization");
    const preBad = await app.request("/api/assets/x/complete", { method: "OPTIONS", headers: { origin: "https://evil.test" } });
    expect(preBad.headers.get("access-control-allow-origin")).toBeNull();
  });
  it("unknown route is a plain 404", async () => { expect((await call("GET", "/nope", null)).status).toBe(404); });
});

void tok;

describe("defence in depth: the API refuses even if the DB layer misbehaves", () => {
  it("a DB layer that leaks another user's rows (RLS misconfigured) still yields 404 on uploads, complete and playback", async () => {
    await upload(U1, P1);
    const a = w.assets[0]!;
    Object.assign(a, { status: "ready", has_audio: true });
    w.objects.set(keys.original(assetPrefix(U1, P1, a.id), a.ext), a.size_bytes);
    w.deps.db.userProject = async (_t, pid) => w.projects.find((p) => p.id === pid) ?? null; // ignores the caller
    w.deps.db.userAsset = async (_t, aid) => w.assets.find((x) => x.id === aid) ?? null;
    w.signed.length = 0;
    expect((await upload(U2, P1)).status).toBe(404);
    expect((await call("POST", `/api/assets/${a.id}/complete`, U2)).status).toBe(404);
    expect((await call("GET", `/api/assets/${a.id}/playback`, U2)).status).toBe(404);
    expect(w.signed).toHaveLength(0);
    expect(w.queue).toHaveLength(0);
  });
  it("a verifier that returns something that is not a uuid is treated as unauthenticated", async () => {
    w.deps.verifyUser = async () => "../../etc";
    expect((await call("POST", `/api/projects/${P1}/uploads`, U1, { filename: "a.mp4", contentType: "video/mp4", size: 5 })).status).toBe(401);
  });
});

import { beforeEach, describe, expect, it } from "vitest";
import { exportPrefix, keys } from "@reelwright/media";
import { createApi, fileStem } from "../src/api";
import { sweep } from "../src/sweep";
import { P1, U1, auth, makeWorld } from "./fakes";

let w: ReturnType<typeof makeWorld>;
beforeEach(() => { w = makeWorld(); });
const call = (method: string, path: string, body?: unknown) =>
  createApi(() => w.deps, () => []).request(path, { method, headers: auth(U1), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });

const PRINT = "a".repeat(64);
const upload = (extra: Record<string, unknown> = {}) =>
  call("POST", `/api/projects/${P1}/uploads`, { filename: "a.mp4", contentType: "video/mp4", size: 1000, resumable: true, fingerprint: PRINT, ...extra });

describe("continuing an upload begun elsewhere", () => {
  const quiet = () => { for (const a of w.assets) a.upload_seen_at = new Date(w.deps.now() - 10 * 60_000).toISOString(); };
  it("hands back the unfinished upload of the same bytes, and makes no second record", async () => {
    const first = (await (await upload()).json()) as { assetId: string };
    quiet();
    const again = await upload({ filename: "renamed.mp4" });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ assetId: first.assetId, resume: true });
    expect(w.assets).toHaveLength(1);
  });
  it("leaves one that is being sent right now alone", async () => {
    await upload();
    for (const a of w.assets) a.upload_seen_at = new Date(w.deps.now()).toISOString();
    const again = await upload();
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "upload_elsewhere" });
  });
  it("starts a new one for other bytes, another size, or no fingerprint", async () => {
    await upload(); quiet();
    await upload({ fingerprint: "b".repeat(64) });
    await upload({ size: 1001 });
    await upload({ fingerprint: undefined });
    await upload({ fingerprint: "not a hash" });
    expect(w.assets).toHaveLength(5);
  });
});

describe("files of an export that failed", () => {
  const exportRow = (status: "queued" | "running") => {
    const row = { id: "00000009-0000-4000-8000-000000000000", project_id: P1, owner_id: U1, status, attempts: 1, error: null, doc_version: 1, ratio: "9:16", opening: null, duration_ms: null, video_bytes: null, created_at: new Date(w.deps.now()).toISOString(), finished_at: null, document: {} };
    w.exportRows.push(row as unknown as (typeof w.exportRows)[number]);
    const video = keys.exportVideo(exportPrefix(U1, P1, row.id));
    w.objects.set(video, 500);
    return { row, video };
  };
  it("lose their video when the export is cancelled", async () => {
    const { row, video } = exportRow("running");
    expect((await call("POST", `/api/exports/${row.id}/cancel`)).status).toBe(200);
    expect(w.objects.has(video)).toBe(false);
  });
});

describe("a removal that fails", () => {
  it("is put back for later and does not stop the others", async () => {
    w.deletions.push({ id: 1, prefix: "u/bad/" }, { id: 2, prefix: "u/good/" });
    const real = w.deps.storage.deletePrefix.bind(w.deps.storage);
    w.deps.storage.deletePrefix = async (p) => { if (p === "u/bad/") throw new Error("r2"); await real(p); };
    await sweep(w.deps);
    expect(w.deletions.map((d) => d.id)).toEqual([1]);
    expect(Date.parse(w.deletions[0]!.not_before!)).toBeGreaterThan(w.deps.now());
  });
});

describe("download names", () => {
  it("come from the project's name, whatever its script", () => {
    expect(fileStem("Summer sale: take 2!")).toBe("Summer-sale-take-2");
    expect(fileStem("Мой ролик")).toBe("Мой-ролик");
    expect(fileStem("  ?? ")).toBe("reelwright");
    expect(fileStem(undefined)).toBe("reelwright");
    expect(Array.from(fileStem("x".repeat(200)))).toHaveLength(60);
  });
});

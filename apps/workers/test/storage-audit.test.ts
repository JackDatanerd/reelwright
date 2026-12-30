import { LIMITS } from "@reelwright/media";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApi } from "../src/api";
import { sweep } from "../src/sweep";
import { auth, makeWorld, P1, U1, U2 } from "./fakes";

/** Storage audit (Section 3). */
let w: ReturnType<typeof makeWorld>;
beforeEach(() => { w = makeWorld(); });
const call = async (method: string, path: string, user = U1, body?: unknown) => {
  const r = await createApi(() => w.deps, () => []).request(path, { method, headers: auth(user), ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: (await r.json()) as Record<string, any> };
};
const start = (resumable: boolean) => call("POST", `/api/projects/${P1}/uploads`, U1, { filename: "Siku ya 1 – pwani.mp4", contentType: "video/mp4", size: 10, ...(resumable ? { resumable: true } : {}) });

describe("single-piece upload links", () => {
  it("records how long the link stays good, and only for a single link", async () => {
    await start(false);
    expect(Date.parse(w.assets.at(-1)!.link_until!)).toBeGreaterThan(w.deps.now() + (LIMITS.presignTtlSec - 60) * 1000);
    await start(true);
    expect(w.assets.at(-1)!.link_until).toBeUndefined();
  });
});

describe("downloading the file that was sent", () => {
  it("gives a link under its own name, to its owner only, while the file is there", async () => {
    const a = (await start(false)).body.assetId as string;
    expect((await call("GET", `/api/assets/${a}/original`)).body).toEqual({ error: "not_ready" });
    Object.assign(w.assets.at(-1)!, { status: "ready" });
    expect((await call("GET", `/api/assets/${a}/original`)).body).toEqual({ error: "files_removed" });
    w.objects.set(`u/${U1}/${P1}/${a}/original.mp4`, 10);
    expect((await call("GET", `/api/assets/${a}/original`, U2)).status).toBe(404);
    const spy = vi.spyOn(w.deps.storage, "presignGet");
    expect((await call("GET", `/api/assets/${a}/original`)).body.url).toBeTruthy();
    expect(spy.mock.calls[0]![2]).toBe("Siku ya 1 – pwani.mp4");
  });
});

describe("sweeper: unfinished uploads of deleted records", () => {
  it("aborts them, and keeps the entry when storage refuses", async () => {
    w.deletions.push({ id: 1, prefix: `u/${U1}/${P1}/x/`, upload_key: "k", upload_id: "UP" });
    const abort = vi.spyOn(w.deps.storage, "abortMultipart").mockRejectedValueOnce(new Error("down"));
    await sweep(w.deps);
    expect(w.deletions).toHaveLength(1);
    await sweep(w.deps);
    expect(abort).toHaveBeenLastCalledWith("k", "UP");
    expect(w.deletions).toHaveLength(0);
  });
});

describe("sweeper: files no record claims", () => {
  const folder = (n: number) => `u/${U1}/${P1}/0000000${n}-0000-4000-8000-000000000000/`;
  const put = (key: string, ageHours: number) => w.listed.push({ key, uploadedMs: w.deps.now() - ageHours * 3600_000 });
  it("only reports them unless removal is switched on, and leaves young and claimed ones", async () => {
    put(`${folder(1)}proxy.mp4`, 100); w.claimed.add(folder(1));
    put(`${folder(2)}proxy.mp4`, 100);
    put(`${folder(3)}original.mp4`, 100); put(`${folder(3)}proxy.mp4`, 1); // something in it is new
    put("u/not-a-folder", 100);
    await sweep(w.deps);
    expect(w.deletions).toHaveLength(0);
    w.deps.removeOrphans = true;
    w.objects.set(`${folder(2)}proxy.mp4`, 5);
    await sweep(w.deps);
    expect(w.objects.has(`${folder(2)}proxy.mp4`)).toBe(false); // queued and removed in the same run
    expect(w.deleted.filter((k) => !k.startsWith(folder(2)))).toEqual([]);
  });
  it("goes through the bucket a page at a time and starts again at the end", async () => {
    for (let i = 0; i < 501; i++) put(`${folder(4)}f${String(i).padStart(3, "0")}`, 100);
    await sweep(w.deps);
    expect(w.cursors.get("orphans")).toBe(`${folder(4)}f499`);
    await sweep(w.deps);
    expect(w.cursors.get("orphans")).toBe("");
  });
});

describe("room for an export", () => {
  it("is asked for by length and shape", async () => {
    const { exportReserve } = await import("../src/api");
    expect(exportReserve(10_000, "9:16")).toBe(10 * LIMITS.exportBytesPerSec);
    expect(exportReserve(10_000, "1:1")).toBeLessThan(exportReserve(10_000, "4:5"));
  });
});

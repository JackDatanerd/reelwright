import { beforeEach, describe, expect, it } from "vitest";
import { LIMITS } from "@reelwright/media";
import { createApi } from "../src/api";
import { sweep } from "../src/sweep";
import { P1, U1, U2, auth, makeWorld } from "./fakes";

let w: ReturnType<typeof makeWorld>;
let app: ReturnType<typeof createApi>;
beforeEach(() => {
  w = makeWorld();
  app = createApi(() => w.deps, () => ["https://app.test"]);
});
const call = (method: string, path: string, uid: string, body?: unknown) =>
  app.request(path, { method, headers: auth(uid), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });

const PART = LIMITS.uploadPartBytes;
const SIZE = PART * 2 + 100;
const start = async (size = SIZE, resumable = true) => {
  const r = await call("POST", `/api/projects/${P1}/uploads`, U1, { filename: "a.mp4", contentType: "video/mp4", size, resumable });
  return ((await r.json()) as { assetId: string }).assetId;
};
const row = (id: string) => w.assets.find((a) => a.id === id);
const fill = (id: string, ...sizes: number[]) => sizes.forEach((s, i) => w.multiparts.get(row(id)!.upload_id!)!.parts.set(i + 1, s));
const key = (id: string) => `u/${row(id)!.owner_id}/${P1}/${id}/original.mp4`;
const jobs = (id: string) => w.jobs.filter((j) => j.asset_id === id);

describe("uploads the page never confirmed", () => {
  it("are finished by the sweeper, from parts or from a single file", async () => {
    const big = await start(), small = await start(1000, false), onePart = await start(1000);
    fill(big, PART, PART, 100);
    fill(onePart, 1000);
    w.objects.set(key(small), 1000);
    w.arrivals.add(big).add(small).add(onePart);
    await sweep(w.deps);
    for (const id of [big, small, onePart]) {
      expect(row(id)!.status).toBe("uploaded");
      expect(jobs(id)).toHaveLength(1);
    }
    expect(w.multiparts.size).toBe(0);
  });

  it("are left alone while parts are still missing", async () => {
    const id = await start();
    fill(id, PART);
    w.arrivals.add(id);
    await sweep(w.deps);
    expect(row(id)!.status).toBe("uploading");
    expect(w.multiparts.size).toBe(1);
  });

  it("are left alone while the page is still working on them", async () => {
    const id = await start();
    fill(id, PART);
    w.stale.add(id);
    await call("POST", `/api/assets/${id}/parts`, U1, { numbers: [2] });
    await sweep(w.deps);
    expect(row(id)).toBeDefined();
    expect(w.multiparts.size).toBe(1);
  });

  it("keep their parts when the person comes back while the sweeper is working", async () => {
    const id = await start();
    fill(id, PART);
    w.stale.add(id);
    w.deps.db.deleteAbandonedUpload = async () => false;
    await sweep(w.deps);
    expect(w.multiparts.size).toBe(1);
  });

  it("after a silent day are removed with their parts, unless the whole file is there", async () => {
    const half = await start(), whole = await start(1000, false);
    fill(half, PART);
    w.objects.set(key(whole), 1000);
    w.stale.add(half).add(whole);
    await sweep(w.deps);
    expect(row(half)).toBeUndefined();
    expect(w.multiparts.size).toBe(0);
    expect(row(whole)!.status).toBe("uploaded");
  });
});

describe("storage used", () => {
  it("is told to the person, with the allowance", async () => {
    await start(1000);
    expect(await (await call("GET", "/api/storage", U1)).json()).toEqual({ usedBytes: expect.any(Number), maxBytes: LIMITS.maxUserStorageBytes, projects: [{ projectId: expect.any(String), bytes: 1000 }] });
  });
});

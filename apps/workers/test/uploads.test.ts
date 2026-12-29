import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIMITS } from "@reelwright/media";
import { createApi } from "../src/api";
import { createStore } from "../src/r2";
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
  const r = await call("POST", `/api/projects/${P1}/uploads`, U1, { filename: "a.mp4", contentType: "video/mp4", size, ...(resumable ? { resumable: true } : {}) });
  return { status: r.status, body: await r.json() as { assetId: string; uploadUrl?: string; multipart?: { partSize: number; parts: number } } };
};
const arrive = (assetId: string, n: number, size: number) => w.multiparts.get(w.assets.find((a) => a.id === assetId)!.upload_id!)!.parts.set(n, size);

describe("uploads in parts", () => {
  it("gives a page that can continue parts whatever the size, and an older page a single link", async () => {
    const big = await start();
    expect(big.status).toBe(201);
    expect(big.body.multipart).toEqual({ partSize: PART, parts: 3 });
    const small = await start(1000);
    expect(small.body.multipart).toEqual({ partSize: PART, parts: 1 });
    // Choosing the file again continues this record.
    expect(await (await call("GET", `/api/assets/${small.body.assetId}/upload`, U1)).json()).toMatchObject({ done: [], size: 1000, parts: 1 });
    arrive(small.body.assetId, 1, 1000);
    expect((await call("POST", `/api/assets/${small.body.assetId}/complete`, U1)).status).toBe(202);
    expect((await start(SIZE, false)).body.uploadUrl).toBeTruthy();
  });

  it("says which parts arrived, ignoring one of the wrong size, and signs only real parts at their true size", async () => {
    const { body } = await start();
    arrive(body.assetId, 1, PART);
    arrive(body.assetId, 2, 5);
    const state = await (await call("GET", `/api/assets/${body.assetId}/upload`, U1)).json() as { done: number[]; size: number };
    expect(state).toMatchObject({ done: [1], size: SIZE });
    const signed = await (await call("POST", `/api/assets/${body.assetId}/parts`, U1, { numbers: [2, 3] })).json() as { urls: Record<string, string> };
    expect(signed.urls["3"]).toContain("size=100");
    for (const numbers of [[], [0], [4], [1.5], Array.from({ length: LIMITS.maxPartsPerRequest + 1 }, () => 1)]) {
      expect((await call("POST", `/api/assets/${body.assetId}/parts`, U1, { numbers })).status).toBe(400);
    }
  });

  it("is only the owner's", async () => {
    const { body } = await start();
    expect((await call("GET", `/api/assets/${body.assetId}/upload`, U2)).status).toBe(404);
    expect((await call("POST", `/api/assets/${body.assetId}/parts`, U2, { numbers: [1] })).status).toBe(404);
  });

  it("refuses to finish with a part missing and keeps the file; finishes once all are there", async () => {
    const { body } = await start();
    arrive(body.assetId, 1, PART);
    arrive(body.assetId, 3, 100);
    const early = await call("POST", `/api/assets/${body.assetId}/complete`, U1);
    expect(early.status).toBe(409);
    expect(await early.json()).toEqual({ error: "upload_incomplete" });
    expect(w.assets.find((a) => a.id === body.assetId)!.status).toBe("uploading");
    arrive(body.assetId, 2, PART);
    expect((await call("POST", `/api/assets/${body.assetId}/complete`, U1)).status).toBe(202);
    expect(w.assets.find((a) => a.id === body.assetId)!.status).toBe("uploaded");
    expect((await call("GET", `/api/assets/${body.assetId}/upload`, U1)).status).toBe(409);
  });

  it("treats an upload already put together as whole, so a lost reply costs nothing", async () => {
    const { body } = await start();
    const asset = w.assets.find((a) => a.id === body.assetId)!;
    // Storage finished it; the record was never updated.
    w.objects.set(`u/${asset.owner_id}/${asset.project_id}/${asset.id}/original.mp4`, SIZE);
    w.multiparts.clear();
    const state = await (await call("GET", `/api/assets/${body.assetId}/upload`, U1)).json() as { done: number[] };
    expect(state.done).toEqual([1, 2, 3]);
    expect((await call("POST", `/api/assets/${body.assetId}/complete`, U1)).status).toBe(202);
  });

  it("aborts the storage upload when the file is deleted", async () => {
    const { body } = await start();
    expect(w.multiparts.size).toBe(1);
    expect((await call("DELETE", `/api/assets/${body.assetId}`, U1)).status).toBe(200);
    expect(w.multiparts.size).toBe(0);
  });
});

describe("storage: uploads in parts (S3 calls)", () => {
  const store = createStore({ accountId: "acc", bucketName: "b", accessKeyId: "k", secretAccessKey: "s", bucket: {} as R2Bucket });
  const key = "u/x/y/z/original.mp4";
  afterEach(() => vi.unstubAllGlobals());
  const answer = (...replies: [number, string][]) => {
    const seen: { method: string; url: string; body: string }[] = [];
    vi.stubGlobal("fetch", async (req: Request) => {
      seen.push({ method: req.method, url: req.url, body: await req.text() });
      const [status, text] = replies.shift()!;
      return new Response(status === 204 ? null : text, { status });
    });
    return seen;
  };

  it("creates, lists across pages, completes and aborts", async () => {
    const part = (n: number) => `<Part><PartNumber>${n}</PartNumber><ETag>&quot;e${n}&quot;</ETag><Size>10</Size></Part>`;
    const seen = answer(
      [200, "<R><UploadId>up 1</UploadId></R>"],
      [200, `<R><IsTruncated>true</IsTruncated><NextPartNumberMarker>1</NextPartNumberMarker>${part(1)}</R>`],
      [200, `<R><IsTruncated>false</IsTruncated>${part(2)}</R>`],
      [200, "<CompleteMultipartUploadResult/>"],
      [204, ""],
    );
    expect(await store.createMultipart(key, "video/mp4")).toBe("up 1");
    const parts = await store.listParts(key, "up 1");
    expect(parts).toEqual([{ number: 1, size: 10, etag: '"e1"' }, { number: 2, size: 10, etag: '"e2"' }]);
    await store.completeMultipart(key, "up 1", parts!);
    await store.abortMultipart(key, "up 1");
    expect(seen.map((s) => s.method)).toEqual(["POST", "GET", "GET", "POST", "DELETE"]);
    expect(seen[2]!.url).toContain("part-number-marker=1");
    expect(seen[3]!.body).toContain("<PartNumber>2</PartNumber>");
  });

  it("treats a gone upload as null, and a 200 that holds an error as a failure", async () => {
    answer([404, ""], [200, "<Error><Code>InternalError</Code></Error>"]);
    expect(await store.listParts(key, "gone")).toBeNull();
    await expect(store.completeMultipart(key, "up", [])).rejects.toThrow("multipart_complete");
  });

  it("signs a part link with its number, the upload and the length", async () => {
    const u = new URL(await store.presignPart(key, "up", 3, 42, 900));
    expect(u.searchParams.get("partNumber")).toBe("3");
    expect(u.searchParams.get("uploadId")).toBe("up");
    expect(u.searchParams.get("X-Amz-SignedHeaders")).toContain("content-length");
  });
});

describe("an upload still being sent", () => {
  it("is noted each time the page works on it, so the sweeper can tell it from an abandoned one", async () => {
    const { body } = await start();
    const asset = () => w.assets.find((a) => a.id === body.assetId)!;
    expect(asset().upload_seen_at ?? null).toBeNull();
    await call("GET", `/api/assets/${body.assetId}/upload`, U1);
    const first = asset().upload_seen_at;
    expect(first).toBeTruthy();
    asset().upload_seen_at = null;
    await call("POST", `/api/assets/${body.assetId}/parts`, U1, { numbers: [1] });
    expect(asset().upload_seen_at).toBeTruthy();
    asset().upload_seen_at = null;
    await call("GET", `/api/assets/${body.assetId}/upload`, U2); // not theirs: nothing is noted
    expect(asset().upload_seen_at).toBeNull();
  });
});

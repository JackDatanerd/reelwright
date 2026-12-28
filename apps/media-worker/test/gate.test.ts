import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assetPrefix, exportPrefix, handleExportGate, handleStorageGate, keys, type BucketLike } from "@reelwright/media";
import { GateStorage } from "../src/storage";

const U = "11111111-1111-4111-8111-111111111111";
const P = "22222222-2222-4222-8222-222222222222";
const A = "33333333-3333-4333-8333-333333333333";
const prefix = assetPrefix(U, P, A);
const original = keys.original(prefix, "mp4");

function fakeBucket() {
  const store = new Map<string, Uint8Array>();
  const mpu = new Map<string, Map<number, Uint8Array>>();
  const bucket: BucketLike = {
    async get(k) { const v = store.get(k); return v ? { body: new Blob([v]).stream(), size: v.length } : null; },
    async put(k, v) { store.set(k, new Uint8Array(v instanceof ReadableStream ? await new Response(v).arrayBuffer() : (v as Uint8Array))); },
    async createMultipartUpload(k) {
      const id = `up-${mpu.size + 1}`; mpu.set(id, new Map());
      return mk(k, id);
    },
    resumeMultipartUpload(k, id) { return mk(k, id); },
  };
  function mk(k: string, id: string) {
    return {
      uploadId: id,
      async uploadPart(n: number, v: ArrayBuffer | Uint8Array) { mpu.get(id)!.set(n, new Uint8Array(v)); return { partNumber: n, etag: `e${n}` }; },
      async abort() { mpu.delete(id); },
      async complete(parts: { partNumber: number }[]) {
        const m = mpu.get(id)!; const all = parts.map((p) => m.get(p.partNumber)!);
        const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0)); let o = 0; for (const a of all) { out.set(a, o); o += a.length; }
        store.set(k, out);
      },
    };
  }
  return { bucket, store };
}

const gateFetch = (b: BucketLike): typeof fetch => async (input, init) => {
  const req = new Request(input as string, init as RequestInit);
  return handleStorageGate(req, b, prefix, original);
};

describe("storage gate + GateStorage client", () => {
  it("container can read its original and write its three outputs", async () => {
    const { bucket, store } = fakeBucket();
    store.set(original, new Uint8Array([1, 2, 3]));
    const dir = mkdtempSync(join(tmpdir(), "gate-"));
    try {
      const gs = new GateStorage("http://storage.internal", gateFetch(bucket));
      await gs.download(original, join(dir, "in"));
      expect([...readFileSync(join(dir, "in"))]).toEqual([1, 2, 3]);
      writeFileSync(join(dir, "p.mp4"), Buffer.from("proxy"));
      await gs.upload(keys.proxy(prefix), join(dir, "p.mp4"), "video/mp4");
      await gs.uploadBytes(keys.waveform(prefix), new TextEncoder().encode("{}"), "application/json");
      expect(new TextDecoder().decode(store.get(keys.proxy(prefix)))).toBe("proxy");
      expect(store.has(keys.waveform(prefix))).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("large files go through multipart and reassemble byte for byte", async () => {
    const { bucket, store } = fakeBucket();
    const dir = mkdtempSync(join(tmpdir(), "gate-"));
    try {
      const big = Buffer.alloc(50 * 1024 * 1024 * 2 + 12345);
      for (let i = 0; i < big.length; i += 997) big[i] = i % 251;
      writeFileSync(join(dir, "big.mp4"), big);
      await new GateStorage("http://storage.internal", gateFetch(bucket)).upload(keys.proxy(prefix), join(dir, "big.mp4"), "video/mp4");
      const got = store.get(keys.proxy(prefix))!;
      expect(got.length).toBe(big.length);
      expect(Buffer.compare(Buffer.from(got), big)).toBe(0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);

  it("a multipart upload that fails part way is dropped", async () => {
    const { bucket, store } = fakeBucket();
    const calls: string[] = [];
    const inner = gateFetch(bucket);
    const f: typeof fetch = async (input, init) => {
      const u = new URL(input as string);
      calls.push(`${init?.method} ${u.searchParams.get("mpu") ?? ""}`);
      if (u.searchParams.get("mpu") === "part") return new Response("no", { status: 500 });
      return inner(input, init);
    };
    const dir = mkdtempSync(join(tmpdir(), "gate-"));
    try {
      writeFileSync(join(dir, "big.mp4"), Buffer.alloc(50 * 1024 * 1024 + 1));
      await expect(new GateStorage("http://storage.internal", f, 0).upload(keys.proxy(prefix), join(dir, "big.mp4"), "video/mp4")).rejects.toThrow("upload_failed_500");
      expect(calls).toEqual(["POST create", "PUT part", "PUT part", "PUT part", "DELETE abort"]);
      expect(store.has(keys.proxy(prefix))).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);

  it("blocks everything else: other jobs, traversal, overwriting the original, reading outputs, bad verbs", async () => {
    const { bucket, store } = fakeBucket();
    store.set(original, new Uint8Array([9]));
    const other = `u/${U}/${P}/99999999-9999-4999-8999-999999999999/original.mp4`;
    store.set(other, new Uint8Array([7]));
    const f = gateFetch(bucket);
    const call = async (method: string, key: string, q = "", body?: string) =>
      (await f(`http://storage.internal/o/${key}${q}`, body === undefined ? { method } : { method, body })).status;
    expect(await call("GET", other)).toBe(403);
    expect(await call("GET", `${prefix}../x`)).toBe(403);
    expect(await call("GET", keys.proxy(prefix))).toBe(403); // reads only the original
    expect(await call("PUT", original, "", "x")).toBe(403); // never overwrite the upload
    expect(await call("PUT", `${prefix}evil.sh`, "", "x")).toBe(403);
    expect(await call("PUT", other.replace("original.mp4", "proxy.mp4"), "", "x")).toBe(403);
    expect(await call("POST", keys.proxy(prefix), "?mpu=create")).toBe(200);
    expect(await call("POST", original, "?mpu=create")).toBe(403);
    expect(await call("DELETE", keys.proxy(prefix))).toBe(405);
    expect(await call("PUT", keys.proxy(prefix), "?mpu=part&n=0&id=x", "x")).toBe(400);
    expect(await (await f("http://storage.internal/elsewhere")).status).toBe(404);
    expect([...store.get(original)!]).toEqual([9]);
  });
});

describe("retries and size limits (section 3)", () => {
  const flaky = (bucket: BucketLike, failures: number, status?: number) => {
    let n = 0;
    const inner = gateFetch(bucket);
    const f: typeof fetch = async (input, init) => {
      if (n++ < failures) { if (status) return new Response("no", { status }); throw new TypeError("fetch failed"); }
      return inner(input, init);
    };
    return { f, count: () => n };
  };

  it("a blip is tried again; a refusal and a missing file are not", async () => {
    const { bucket, store } = fakeBucket();
    store.set(original, new Uint8Array([5]));
    const dir = mkdtempSync(join(tmpdir(), "gate-"));
    try {
      for (const status of [undefined, 503]) {
        const x = flaky(bucket, 2, status);
        await new GateStorage("http://storage.internal", x.f, 0).download(original, join(dir, "in"));
        expect(x.count()).toBe(3);
      }
      const y = flaky(bucket, 9, 403);
      await expect(new GateStorage("http://storage.internal", y.f, 0).uploadBytes(keys.waveform(prefix), new Uint8Array([1]), "application/json")).rejects.toThrow("upload_failed_403");
      expect(y.count()).toBe(1);
      const z = flaky(bucket, 9, 404);
      await expect(new GateStorage("http://storage.internal", z.f, 0).download(original, join(dir, "in"))).rejects.toThrow("download_failed_404");
      expect(z.count()).toBe(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("limits what can be written to the files the Worker reads into memory", async () => {
    const { bucket, store } = fakeBucket();
    const ex = exportPrefix(U, P, "66666666-6666-4666-8666-666666666666");
    const put = (key: string, body: string | ReadableStream, q = "", method = "PUT") => handleExportGate(
      new Request(`http://storage.internal/o/${key}${q}`, { method, body, duplex: "half" } as RequestInit), bucket, ex, keys.exportPlan(ex), []).then((r) => r.status);
    expect(await put(keys.exportProgress(ex), "x".repeat(65 * 1024))).toBe(413);
    // No declared length: the body is cut off as it arrives.
    let sent = 0;
    const endless = new ReadableStream({ pull(c) { sent++; c.enqueue(new Uint8Array(64 * 1024)); } });
    expect(await put(keys.exportLoudness(ex), endless)).toBe(413);
    expect(sent).toBeLessThan(5);
    expect(await put(keys.exportLoudness(ex), "{}", "?mpu=create", "POST")).toBe(403);
    expect(await put(keys.exportVideo(ex), "x", "?mpu=part&n=641&id=a")).toBe(400);
    expect(store.size).toBe(0);
    expect(await put(keys.exportProgress(ex), '{"percent":5}')).toBe(200);
  });
});

describe("export gate (Session 8): the container reads exactly the plan and the plan's originals, writes exactly the video", () => {
  const E = "66666666-6666-4666-8666-666666666666";
  const A2 = "44444444-4444-4444-8444-444444444444";
  const OTHER_USER = "99999999-9999-4999-8999-999999999999";
  const ex = exportPrefix(U, P, E);
  const planKey = keys.exportPlan(ex);
  const inputs = [original, keys.original(assetPrefix(U, P, A2), "mov")];
  const foreign = keys.original(assetPrefix(OTHER_USER, P, A), "mp4"); // somebody else's clip
  const sameProjectUnlisted = keys.original(assetPrefix(U, P, "77777777-7777-4777-8777-777777777777"), "mp4");
  const otherExport = keys.exportVideo(exportPrefix(U, P, "88888888-8888-4888-8888-888888888888"));
  const mk = (b: BucketLike): typeof fetch => async (input, init) => handleExportGate(new Request(input as string, init as RequestInit), b, ex, planKey, inputs);
  const call = (b: BucketLike, method: string, key: string, q = "", body?: string) =>
    mk(b)(`http://storage.internal/o/${key}${q}`, { method, ...(body !== undefined ? { body } : {}) }).then((r) => r.status);

  it("reads the plan and every listed original, and writes the video, through the real client", async () => {
    const { bucket, store } = fakeBucket();
    store.set(planKey, new Uint8Array([1])); store.set(inputs[0]!, new Uint8Array([2])); store.set(inputs[1]!, new Uint8Array([3]));
    const dir = mkdtempSync(join(tmpdir(), "gate-"));
    try {
      const gs = new GateStorage("http://storage.internal", mk(bucket));
      for (const [i, k] of [planKey, ...inputs].entries()) { await gs.download(k, join(dir, `f${i}`)); expect([...readFileSync(join(dir, `f${i}`))]).toEqual([[1], [2], [3]][i]); }
      writeFileSync(join(dir, "v.mp4"), Buffer.from("video"));
      await gs.upload(keys.exportVideo(ex), join(dir, "v.mp4"), "video/mp4");
      expect(new TextDecoder().decode(store.get(keys.exportVideo(ex)))).toBe("video");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("cannot read anything else: another user's clip, an unlisted clip of the same project, another export, the SRT, the video before it exists", async () => {
    const { bucket, store } = fakeBucket();
    for (const k of [foreign, sameProjectUnlisted, otherExport, keys.exportSrt(ex), keys.exportVtt(ex), keys.exportVideo(ex)]) store.set(k, new Uint8Array([9]));
    for (const k of [foreign, sameProjectUnlisted, otherExport, keys.exportSrt(ex), keys.exportVtt(ex), keys.exportVideo(ex)]) expect(await call(bucket, "GET", k), k).toBe(403);
    expect(await call(bucket, "GET", `u/${U}/${P}/../${OTHER_USER}/x`)).toBe(403);
    expect(await call(bucket, "GET", "etc/passwd")).toBe(403);
  });

  it("cannot write anything but the video: not the plan, not an original, not the SRT, not another export's video", async () => {
    const { bucket, store } = fakeBucket();
    for (const k of [planKey, ...inputs, foreign, keys.exportSrt(ex), keys.exportVtt(ex), otherExport, sameProjectUnlisted]) {
      expect(await call(bucket, "PUT", k, "", "x"), k).toBe(403);
      expect(await call(bucket, "POST", k, "?mpu=create"), k).toBe(403);
      expect(await call(bucket, "DELETE", k), k).toBe(403);
      expect(await call(bucket, "DELETE", k, "?mpu=abort&id=x"), k).toBe(403);
    }
    expect(store.size).toBe(0);
    expect(await call(bucket, "DELETE", keys.exportVideo(ex))).toBe(405); // objects cannot be deleted, only an upload dropped
    expect(await call(bucket, "PUT", keys.exportVideo(ex), "", "x")).toBe(200);
    expect(await call(bucket, "POST", keys.exportVideo(ex), "?mpu=create")).toBe(200);
  });

  it("may write the small loudness report at its own exact key (and cannot read it back), but no look-alike key", async () => {
    const { bucket, store } = fakeBucket();
    const loud = keys.exportLoudness(ex);
    expect(await call(bucket, "PUT", loud, "", "{}")).toBe(200);
    expect(store.has(loud)).toBe(true);
    expect(await call(bucket, "GET", loud)).toBe(403);
    for (const k of [loud + ".bak", `${ex}loudness.JSON`, keys.exportLoudness(exportPrefix(U, P, "88888888-8888-4888-8888-888888888888")), keys.exportLoudness(exportPrefix(OTHER_USER, P, E))]) {
      expect(await call(bucket, "PUT", k, "", "x"), k).toBe(403);
    }
  });

  it("a request for a plan or video outside the export's own prefix is refused outright", async () => {
    const { bucket } = fakeBucket();
    const bad = (p: string, plan: string) => handleExportGate(new Request(`http://storage.internal/o/${plan}`), bucket, p, plan, inputs).then((r) => r.status);
    expect(await bad(ex, keys.exportPlan(exportPrefix(U, P, "88888888-8888-4888-8888-888888888888")))).toBe(403);
  });
});

describe("the gate keeps no copy of a video, and finishing can be asked twice (section 3, round 2)", () => {
  const ex = exportPrefix(U, P, "66666666-6666-4666-8666-666666666666");
  const video = keys.exportVideo(ex);
  const gate = (b: BucketLike, method: string, q: string, body: RequestInit["body"], headers: Record<string, string> = {}) =>
    handleExportGate(new Request(`http://storage.internal/o/${video}${q}`, { method, body, headers, duplex: "half" } as RequestInit), b, ex, keys.exportPlan(ex), []);
  /** Records what the bucket was handed. */
  function spy() {
    const got: unknown[] = [];
    let mark = "";
    let done = false;
    const up = {
      uploadId: "u1",
      async uploadPart(n: number, v: unknown) { got.push(v); return { partNumber: n, etag: `e${n}` }; },
      async abort() {},
      async complete() { if (done) throw new Error("no such upload"); done = true; },
    };
    const bucket: BucketLike = {
      async get() { return null; },
      async put(_k, v) { got.push(v); },
      async head() { return done ? { customMetadata: { mark } } : null; },
      async createMultipartUpload(_k, o) { mark = o!.customMetadata!.mark!; return up; },
      resumeMultipartUpload: () => up,
    };
    return { bucket, got };
  }

  it("a body with a declared length is streamed on, in one request or as a part", async () => {
    const { bucket, got } = spy();
    expect((await gate(bucket, "PUT", "", "abcd", { "content-length": "4" })).status).toBe(200);
    expect((await gate(bucket, "PUT", "?mpu=part&id=u1&n=1", "abcd", { "content-length": "4" })).status).toBe(200);
    expect(got.map((v) => v instanceof ReadableStream)).toEqual([true, true]);
    expect((await gate(bucket, "PUT", "", "x", { "content-length": String(65 * 1024 * 1024) })).status).toBe(413);
    expect(got).toHaveLength(2);
  });

  it("a lost answer to 'complete' does not fail the upload; another file under the key is not mistaken for it", async () => {
    const { bucket } = spy();
    const { uploadId, mark } = (await (await gate(bucket, "POST", "?mpu=create", "")).json()) as { uploadId: string; mark: string };
    const parts = JSON.stringify({ parts: [{ partNumber: 1, etag: "e1" }] });
    const finish = (m: string) => gate(bucket, "POST", `?mpu=complete&id=${uploadId}&mark=${m}`, parts).then((r) => r.status);
    expect(await finish(mark)).toBe(200);
    expect(await finish(mark)).toBe(200);
    expect(await finish("another")).toBe(500);
  });

  it("the list that finishes an upload is small and well formed", async () => {
    const { bucket } = spy();
    const finish = (body: string) => gate(bucket, "POST", "?mpu=complete&id=u1", body).then((r) => r.status);
    expect(await finish("x".repeat(2 * 1024 * 1024))).toBe(413);
    for (const bad of ["null", "{}", '{"parts":[]}', '{"parts":[{"partNumber":0,"etag":"e"}]}', '{"parts":[{"partNumber":1}]}', '{"parts":[null]}', "not json"]) expect(await finish(bad), bad).toBe(400);
  });

  it("storage trouble is answered, not thrown", async () => {
    const { bucket } = spy();
    const boom = async () => { throw new Error("r2 down"); };
    const broken: BucketLike = { ...bucket, put: boom, resumeMultipartUpload: () => ({ uploadId: "u1", uploadPart: boom, complete: boom, abort: boom }) };
    expect((await gate(broken, "PUT", "", "x")).status).toBe(500);
    expect((await gate(broken, "PUT", "?mpu=part&id=u1&n=1", "x")).status).toBe(500);
    expect((await gate(broken, "DELETE", "?mpu=abort&id=u1", "")).status).toBe(500);
  });
});

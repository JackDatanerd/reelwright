import { keyAllowed, keys } from "./keys";

/** The slice of the R2 binding API the gate uses (so tests can fake it). */
export interface BucketLike {
  get(key: string): Promise<{ body: ReadableStream; size: number } | null>;
  put(key: string, value: ReadableStream | ArrayBuffer | Uint8Array, opts?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  createMultipartUpload(key: string, opts?: { httpMetadata?: { contentType?: string } }): Promise<MultipartLike>;
  resumeMultipartUpload(key: string, uploadId: string): MultipartLike;
}
export interface MultipartLike {
  uploadId: string;
  uploadPart(n: number, value: ArrayBuffer | Uint8Array): Promise<{ partNumber: number; etag: string }>;
  complete(parts: { partNumber: number; etag: string }[]): Promise<unknown>;
  abort(): Promise<unknown>;
}

export const GATE_MAX_BODY = 64 * 1024 * 1024; // below Cloudflare's 100 MiB outbound-handler cap
/** The Worker reads the JSON files whole into memory, so what the container may write there is small. */
export const GATE_MAX_JSON = 16 * 1024 * 1024;
export const GATE_MAX_REPORT = 64 * 1024; // loudness and progress
/** 200 parts of the container's 50 MiB is about 10 GB: far above any real proxy or export. */
export const GATE_MAX_PARTS = 200;

function maxBytesFor(key: string): number {
  if (!key.endsWith(".json")) return GATE_MAX_BODY;
  return key.endsWith("/loudness.json") || key.endsWith("/progress.json") ? GATE_MAX_REPORT : GATE_MAX_JSON;
}

/** The body, or null once it passes `max`: an undeclared length is never buffered whole first. */
async function readCapped(req: Request, max: number): Promise<ArrayBuffer | null> {
  const declared = Number(req.headers.get("content-length") ?? NaN);
  if (Number.isFinite(declared) && declared > max) return null;
  if (!req.body) return new ArrayBuffer(0);
  const reader = req.body.getReader();
  const pieces: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel().catch(() => {}); return null; }
    pieces.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of pieces) { out.set(p, at); at += p.byteLength; }
  return out.buffer;
}
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

/** A key that is safe to hand to the bucket at all (the allow-lists below are exact keys; this is a second, cheaper check). */
export function plainKey(key: string): boolean {
  return key.startsWith("u/") && !key.includes("..") && !key.includes("//") && !key.includes("\\") && key.length <= 300;
}

export interface GateRules {
  /** Exact keys the container may GET. */
  readKeys: readonly string[];
  /** Exact keys it may PUT / multipart-upload. */
  writeKeys: readonly string[];
}

/** Media job (Session 4): read the one original under the job's prefix, write the three derived files. `prefix` comes from the Worker (trusted), never from the container. */
export function handleStorageGate(req: Request, bucket: BucketLike, prefix: string, originalKey: string): Promise<Response> {
  if (!keyAllowed(prefix, originalKey)) return Promise.resolve(json({ error: "forbidden" }, 403));
  return handleGate(req, bucket, { readKeys: [originalKey], writeKeys: [keys.proxy(prefix), keys.audio(prefix), keys.waveform(prefix)] });
}

/** Face job (Session 14): read the one proxy under the asset's prefix, write the one faces file. */
export function handleFacesGate(req: Request, bucket: BucketLike, prefix: string, proxyKey: string): Promise<Response> {
  if (!keyAllowed(prefix, proxyKey) || proxyKey !== keys.proxy(prefix)) return Promise.resolve(json({ error: "forbidden" }, 403));
  return handleGate(req, bucket, { readKeys: [proxyKey], writeKeys: [keys.faces(prefix)] });
}

/**
 * Export job (Session 8): read the plan (under the export prefix) and exactly the originals the plan uses, which live
 * under OTHER prefixes (the assets'); write the video and (Session 16) the small loudness report. Every key comes from the Worker, which checked that each
 * asset belongs to the export's owner and project.
 */
export function handleExportGate(req: Request, bucket: BucketLike, prefix: string, planKey: string, inputKeys: readonly string[]): Promise<Response> {
  const video = keys.exportVideo(prefix);
  const loudness = keys.exportLoudness(prefix);
  const progress = keys.exportProgress(prefix);
  if (!keyAllowed(prefix, planKey) || !keyAllowed(prefix, video) || !keyAllowed(prefix, loudness)) return Promise.resolve(json({ error: "forbidden" }, 403));
  return handleGate(req, bucket, { readKeys: [planKey, ...inputKeys], writeKeys: [video, loudness, progress] });
}

/**
 * What the sandboxed container can do to storage, and nothing else:
 *   GET  /o/<key>              only keys in `readKeys`
 *   PUT  /o/<key>              only keys in `writeKeys`
 *   POST/PUT/POST ?mpu=...     multipart upload for those same keys
 */
export async function handleGate(req: Request, bucket: BucketLike, rules: GateRules): Promise<Response> {
  const url = new URL(req.url);
  if (!url.pathname.startsWith("/o/")) return json({ error: "not_found" }, 404);
  let key: string;
  try { key = url.pathname.slice(3).split("/").map(decodeURIComponent).join("/"); } catch { return json({ error: "bad_key" }, 400); }
  if (!plainKey(key)) return json({ error: "forbidden" }, 403);
  const writable = rules.writeKeys;

  if (req.method === "GET") {
    if (!rules.readKeys.includes(key)) return json({ error: "forbidden" }, 403);
    const o = await bucket.get(key);
    if (!o) return json({ error: "not_found" }, 404);
    return new Response(o.body, { headers: { "content-length": String(o.size) } });
  }

  if (req.method !== "PUT" && req.method !== "POST" && req.method !== "DELETE") return json({ error: "method_not_allowed" }, 405);
  if (!writable.includes(key)) return json({ error: "forbidden" }, 403);
  const mpu = url.searchParams.get("mpu");
  if (req.method === "DELETE") {
    // Only an unfinished multipart upload can be dropped; the container cannot delete objects.
    const upload = url.searchParams.get("id");
    if (mpu !== "abort" || !upload) return json({ error: "method_not_allowed" }, 405);
    await bucket.resumeMultipartUpload(key, upload).abort();
    return json({ ok: true });
  }
  // JSON files go in one size-limited request.
  if (mpu && key.endsWith(".json")) return json({ error: "forbidden" }, 403);

  if (req.method === "PUT" && !mpu) {
    const b = await readCapped(req, maxBytesFor(key));
    if (!b) return json({ error: "too_large" }, 413);
    await bucket.put(key, b, { httpMetadata: { contentType: contentTypeFor(key) } });
    return json({ ok: true });
  }
  if (req.method === "POST" && mpu === "create") {
    const m = await bucket.createMultipartUpload(key, { httpMetadata: { contentType: contentTypeFor(key) } });
    return json({ uploadId: m.uploadId });
  }
  const id = url.searchParams.get("id");
  if (!id) return json({ error: "bad_request" }, 400);
  if (req.method === "PUT" && mpu === "part") {
    const n = Number(url.searchParams.get("n"));
    if (!Number.isInteger(n) || n < 1 || n > GATE_MAX_PARTS) return json({ error: "bad_request" }, 400);
    const b = await readCapped(req, GATE_MAX_BODY);
    if (!b) return json({ error: "too_large" }, 413);
    return json(await bucket.resumeMultipartUpload(key, id).uploadPart(n, b));
  }
  if (req.method === "POST" && mpu === "complete") {
    let parts: { partNumber: number; etag: string }[];
    try { parts = ((await req.json()) as { parts: typeof parts }).parts; } catch { return json({ error: "bad_request" }, 400); }
    if (!Array.isArray(parts) || parts.length === 0 || parts.length > GATE_MAX_PARTS) return json({ error: "bad_request" }, 400);
    await bucket.resumeMultipartUpload(key, id).complete(parts);
    return json({ ok: true });
  }
  return json({ error: "method_not_allowed" }, 405);
}

function contentTypeFor(key: string): string {
  if (key.endsWith(".mp4")) return "video/mp4";
  if (key.endsWith(".m4a")) return "audio/mp4";
  return "application/json";
}

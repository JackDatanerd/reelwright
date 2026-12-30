import { keyAllowed, keys } from "./keys";

/** The slice of the R2 binding API the gate uses (so tests can fake it). */
export interface BucketLike {
  get(key: string): Promise<{ body: ReadableStream; size: number } | null>;
  head?(key: string): Promise<{ customMetadata?: Record<string, string> } | null>;
  put(key: string, value: ReadableStream | ArrayBuffer | Uint8Array, opts?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  createMultipartUpload(key: string, opts?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> }): Promise<MultipartLike>;
  resumeMultipartUpload(key: string, uploadId: string): MultipartLike;
}
export interface MultipartLike {
  uploadId: string;
  uploadPart(n: number, value: ReadableStream | ArrayBuffer | Uint8Array): Promise<{ partNumber: number; etag: string }>;
  complete(parts: { partNumber: number; etag: string }[]): Promise<unknown>;
  abort(): Promise<unknown>;
}

export const GATE_MAX_BODY = 64 * 1024 * 1024; // below Cloudflare's 100 MiB outbound-handler cap
/** The Worker reads the JSON files whole into memory, so what the container may write there is small. */
export const GATE_MAX_JSON = 16 * 1024 * 1024;
export const GATE_MAX_REPORT = 64 * 1024; // loudness and progress
/** 640 parts of the container's 16 MiB is 10 GB: far above any real proxy or export. */
export const GATE_MAX_PARTS = 640;
/** The list of parts that finishes an upload. */
export const GATE_MAX_COMPLETE = 1024 * 1024;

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
/**
 * The body of a video or sound, handed on without keeping a copy: a Worker has 128 MiB for everything it is doing at
 * once. The declared length is what the runtime holds the body to. Only a body that declares none is collected first.
 */
async function mediaBody(req: Request, max: number): Promise<{ value: ReadableStream | ArrayBuffer; sent: Promise<unknown> } | null> {
  const header = req.headers.get("content-length");
  const declared = header === null ? NaN : Number(header);
  if (Number.isInteger(declared) && declared >= 0) {
    if (declared > max) return null;
    if (declared === 0 || !req.body) return { value: new ArrayBuffer(0), sent: Promise.resolve() };
    // R2 takes a stream only when its length is known. Workers has a stream type that says so.
    const Fixed = (globalThis as { FixedLengthStream?: new (n: number) => TransformStream<Uint8Array, Uint8Array> }).FixedLengthStream;
    if (!Fixed) return { value: req.body, sent: Promise.resolve() };
    const through = new Fixed(declared);
    const sent = req.body.pipeTo(through.writable);
    sent.catch(() => {}); // awaited after the write; a write that fails first must not leave this unhandled
    return { value: through.readable, sent };
  }
  const whole = await readCapped(req, max);
  return whole ? { value: whole, sent: Promise.resolve() } : null;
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

/** Media job (Session 4): read the one original under the job's prefix, write the derived files and the progress report. `prefix` comes from the Worker (trusted), never from the container. */
export function handleStorageGate(req: Request, bucket: BucketLike, prefix: string, originalKey: string): Promise<Response> {
  if (!keyAllowed(prefix, originalKey)) return Promise.resolve(json({ error: "forbidden" }, 403));
  return handleGate(req, bucket, { readKeys: [originalKey], writeKeys: [keys.proxy(prefix), keys.audio(prefix), keys.waveform(prefix), keys.mediaProgress(prefix)] });
}

/** Face job (Session 14): read the one proxy under the asset's prefix, write the faces file and the progress report. */
export function handleFacesGate(req: Request, bucket: BucketLike, prefix: string, proxyKey: string): Promise<Response> {
  if (!keyAllowed(prefix, proxyKey) || proxyKey !== keys.proxy(prefix)) return Promise.resolve(json({ error: "forbidden" }, 403));
  return handleGate(req, bucket, { readKeys: [proxyKey], writeKeys: [keys.faces(prefix), keys.mediaProgress(prefix)] });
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
    try { await bucket.resumeMultipartUpload(key, upload).abort(); } catch { return json({ error: "storage" }, 500); }
    return json({ ok: true });
  }
  // JSON files go in one size-limited request.
  if (mpu && key.endsWith(".json")) return json({ error: "forbidden" }, 403);
  // Storage trouble is an answer the container can act on (it tries again), not a crash of the gate.
  try {
    return await write(req, bucket, url, key, mpu);
  } catch (e) {
    console.error("gate", e instanceof Error ? e.message : "unknown");
    return json({ error: "storage" }, 500);
  }
}

async function write(req: Request, bucket: BucketLike, url: URL, key: string, mpu: string | null): Promise<Response> {
  if (req.method === "PUT" && !mpu) {
    if (key.endsWith(".json")) {
      const b = await readCapped(req, maxBytesFor(key));
      if (!b) return json({ error: "too_large" }, 413);
      await bucket.put(key, b, { httpMetadata: { contentType: contentTypeFor(key) } });
    } else {
      const b = await mediaBody(req, GATE_MAX_BODY);
      if (!b) return json({ error: "too_large" }, 413);
      await bucket.put(key, b.value, { httpMetadata: { contentType: contentTypeFor(key) } });
      await b.sent;
    }
    return json({ ok: true });
  }
  if (req.method === "POST" && mpu === "create") {
    // The mark tells this upload's finished file from an older one under the same key (see "complete").
    const mark = crypto.randomUUID();
    const m = await bucket.createMultipartUpload(key, { httpMetadata: { contentType: contentTypeFor(key) }, customMetadata: { mark } });
    return json({ uploadId: m.uploadId, mark });
  }
  const id = url.searchParams.get("id");
  if (!id) return json({ error: "bad_request" }, 400);
  if (req.method === "PUT" && mpu === "part") {
    const n = Number(url.searchParams.get("n"));
    if (!Number.isInteger(n) || n < 1 || n > GATE_MAX_PARTS) return json({ error: "bad_request" }, 400);
    const b = await mediaBody(req, GATE_MAX_BODY);
    if (!b) return json({ error: "too_large" }, 413);
    const part = await bucket.resumeMultipartUpload(key, id).uploadPart(n, b.value);
    await b.sent;
    return json(part);
  }
  if (req.method === "POST" && mpu === "complete") {
    const raw = await readCapped(req, GATE_MAX_COMPLETE);
    if (!raw) return json({ error: "too_large" }, 413);
    const parts = partList(raw);
    if (!parts) return json({ error: "bad_request" }, 400);
    try {
      await bucket.resumeMultipartUpload(key, id).complete(parts);
    } catch (e) {
      // Asked again after an answer that was lost: the upload is gone because the file is already there.
      const mark = url.searchParams.get("mark");
      if (!mark || (await bucket.head?.(key))?.customMetadata?.mark !== mark) throw e;
    }
    return json({ ok: true });
  }
  return json({ error: "method_not_allowed" }, 405);
}

/** The parts to join, rebuilt from the two fields R2 needs; null when the list is not one. */
function partList(raw: ArrayBuffer): { partNumber: number; etag: string }[] | null {
  let parts: unknown;
  try { parts = (JSON.parse(new TextDecoder().decode(raw)) as { parts?: unknown }).parts; } catch { return null; }
  if (!Array.isArray(parts) || parts.length === 0 || parts.length > GATE_MAX_PARTS) return null;
  const out: { partNumber: number; etag: string }[] = [];
  for (const p of parts as { partNumber?: unknown; etag?: unknown }[]) {
    const n = p?.partNumber, etag = p?.etag;
    if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > GATE_MAX_PARTS || typeof etag !== "string" || etag === "" || etag.length > 1024) return null;
    out.push({ partNumber: n as number, etag });
  }
  return out;
}

function contentTypeFor(key: string): string {
  if (key.endsWith(".mp4")) return "video/mp4";
  if (key.endsWith(".m4a")) return "audio/mp4";
  return "application/json";
}

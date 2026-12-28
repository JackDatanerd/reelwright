import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, stat, writeFile, copyFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { keyAllowed } from "@reelwright/media";

export interface Storage {
  download(key: string, dest: string): Promise<void>;
  upload(key: string, src: string, contentType: string): Promise<void>;
  uploadBytes(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
}

/** Part size for multipart upload. Small, because the Worker that passes each part on has 128 MiB for everything. */
export const PART_BYTES = 16 * 1024 * 1024;

/**
 * Talks to the Worker-side storage gate over plain HTTP. The container has no internet and no
 * credentials: Cloudflare routes this host name to a Worker handler that owns the R2 binding
 * and refuses any key outside this job's prefix.
 */
export class GateStorage implements Storage {
  constructor(private base = "http://storage.internal", private fetchImpl: typeof fetch = fetch, private pauseMs = 1000) {}

  private url(key: string, q = "") {
    return `${this.base}/o/${key.split("/").map(encodeURIComponent).join("/")}${q}`;
  }

  /** One blip must not cost a whole render: no connection and 5xx are tried three times. */
  private async retried<T>(call: () => Promise<T>): Promise<T> {
    for (let n = 1; ; n++) {
      try { return await call(); } catch (e) {
        if (n >= 3 || /_failed_[1-4]\d\d$/.test((e as Error).message)) throw e;
        await new Promise((r) => setTimeout(r, this.pauseMs * n));
      }
    }
  }

  private send(key: string, q: string, init: RequestInit): Promise<Response> {
    return this.retried(async () => {
      const r = await this.fetchImpl(this.url(key, q), init);
      if (!r.ok) throw new Error(`upload_failed_${r.status}`);
      return r;
    });
  }

  async download(key: string, dest: string): Promise<void> {
    await this.retried(async () => {
      const r = await this.fetchImpl(this.url(key));
      if (!r.ok || !r.body) throw new Error(`download_failed_${r.status}`);
      await pipeline(Readable.fromWeb(r.body as never), createWriteStream(dest));
    });
  }

  async uploadBytes(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
    await this.send(key, "", { method: "PUT", body: bytes, headers: { "content-type": contentType } });
  }

  async upload(key: string, src: string, contentType: string): Promise<void> {
    const size = (await stat(src)).size;
    if (size <= PART_BYTES) return this.uploadBytes(key, await readFile(src), contentType);
    const c = await this.send(key, `?mpu=create&ct=${encodeURIComponent(contentType)}`, { method: "POST" });
    const { uploadId, mark } = (await c.json()) as { uploadId: string; mark?: string };
    const parts: { partNumber: number; etag: string }[] = [];
    try {
      let n = 0;
      for await (const chunk of chunks(src, PART_BYTES)) {
        n++;
        const p = await this.send(key, `?mpu=part&id=${encodeURIComponent(uploadId)}&n=${n}`, { method: "PUT", body: chunk });
        parts.push((await p.json()) as { partNumber: number; etag: string });
      }
      await this.send(key, `?mpu=complete&id=${encodeURIComponent(uploadId)}${mark ? `&mark=${encodeURIComponent(mark)}` : ""}`, { method: "POST", body: JSON.stringify({ parts }) });
    } catch (e) {
      // Leave no half-uploaded parts behind. The first error is the one worth reporting.
      try { await this.fetchImpl(this.url(key, `?mpu=abort&id=${encodeURIComponent(uploadId)}`), { method: "DELETE" }); } catch { /* R2 expires it */ }
      throw e;
    }
  }
}

async function* chunks(path: string, size: number): AsyncGenerator<Buffer> {
  let buf: Buffer[] = [];
  let len = 0;
  for await (const piece of createReadStream(path, { highWaterMark: 4 * 1024 * 1024 })) {
    buf.push(piece as Buffer);
    len += (piece as Buffer).length;
    while (len >= size) {
      const all = Buffer.concat(buf);
      yield all.subarray(0, size);
      const rest = all.subarray(size);
      buf = rest.length ? [rest] : [];
      len = rest.length;
    }
  }
  if (len > 0) yield Buffer.concat(buf);
}

/** Directory-backed storage for tests and local runs. Applies the same prefix rule as the gate. */
export class LocalStorage implements Storage {
  constructor(private root: string, private prefix: string) {}
  private path(key: string) {
    if (!keyAllowed(this.prefix, key)) throw new Error("key_not_allowed");
    const p = resolve(join(this.root, key));
    if (!p.startsWith(resolve(this.root))) throw new Error("key_not_allowed");
    return p;
  }
  async download(key: string, dest: string) {
    await copyFile(this.path(key), dest);
  }
  async upload(key: string, src: string) { const p = this.path(key); await mkdir(dirname(p), { recursive: true }); await copyFile(src, p); }
  async uploadBytes(key: string, bytes: Uint8Array) { const p = this.path(key); await mkdir(dirname(p), { recursive: true }); await writeFile(p, bytes); }
}

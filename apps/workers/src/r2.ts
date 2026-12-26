import { AwsClient } from "aws4fetch";
import type { ObjectStore } from "./env";

export function createStore(opts: { accountId: string; bucketName: string; accessKeyId: string; secretAccessKey: string; bucket: R2Bucket }): ObjectStore {
  const aws = new AwsClient({ accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey, service: "s3", region: "auto" });
  const base = `https://${opts.accountId}.r2.cloudflarestorage.com/${opts.bucketName}`;
  const url = (key: string, ttl: number) => {
    const u = new URL(`${base}/${key.split("/").map(encodeURIComponent).join("/")}`);
    u.searchParams.set("X-Amz-Expires", String(ttl));
    return u;
  };
  return {
    async head(key) {
      const o = await opts.bucket.head(key);
      return o ? { size: o.size, etag: o.etag } : null;
    },
    async delete(key) { await opts.bucket.delete(key); },
    async deletePrefix(prefix) {
      // Only ever one asset's or one export's folder: an empty or short prefix would empty the bucket.
      if (!/^u\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/(exports\/)?[0-9a-f-]{36}\/$/i.test(prefix)) throw new Error("bad_prefix");
      let cursor: string | undefined;
      do {
        const page = await opts.bucket.list({ prefix, ...(cursor ? { cursor } : {}) });
        if (page.objects.length) await opts.bucket.delete(page.objects.map((o) => o.key));
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
    },
    async getBytes(key) {
      const o = await opts.bucket.get(key);
      return o ? new Uint8Array(await o.arrayBuffer()) : null;
    },
    async putBytes(key, data, contentType) {
      await opts.bucket.put(key, data, { httpMetadata: { contentType } });
    },
    async presignPut(key, contentType, size, ttl) {
      // allHeaders: bind content-type AND content-length into the signature, so only a file of the declared size fits.
      // The browser sets content-length itself.
      const s = await aws.sign(url(key, ttl).toString(), { method: "PUT", headers: { "content-type": contentType, "content-length": String(size) }, aws: { signQuery: true, allHeaders: true } });
      return s.url;
    },
    async presignGet(key, ttl, downloadName) {
      const u = url(key, ttl);
      // Only fixed names from the Worker reach here (never user text), but strip anything unusual anyway.
      if (downloadName !== undefined) u.searchParams.set("response-content-disposition", `attachment; filename="${downloadName.replace(/[^A-Za-z0-9._-]/g, "_")}"`);
      const s = await aws.sign(new Request(u, { method: "GET" }), { aws: { signQuery: true } });
      return s.url;
    },
  };
}

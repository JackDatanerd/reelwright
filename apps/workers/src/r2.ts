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
      return o ? { size: o.size } : null;
    },
    async delete(key) { await opts.bucket.delete(key); },
    async getBytes(key) {
      const o = await opts.bucket.get(key);
      return o ? new Uint8Array(await o.arrayBuffer()) : null;
    },
    async putBytes(key, data, contentType) {
      await opts.bucket.put(key, data, { httpMetadata: { contentType } });
    },
    async presignPut(key, contentType, ttl) {
      const s = await aws.sign(new Request(url(key, ttl), { method: "PUT", headers: { "content-type": contentType } }), { aws: { signQuery: true, allHeaders: true } }); // allHeaders: bind content-type into the signature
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

import { AwsClient } from "aws4fetch";
import type { ObjectStore, UploadedPart } from "./env";

/**
 * "Save this as". A person's own file name may hold anything, so the plain form keeps only safe characters and the
 * full name is sent percent-encoded beside it (RFC 6266).
 */
function disposition(name: string): string {
  const plain = name.replace(/[^A-Za-z0-9._-]/g, "_");
  if (plain === name) return `attachment; filename="${plain}"`;
  const full = encodeURIComponent(name.replace(/\p{Surrogate}/gu, "_")).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${plain}"; filename*=UTF-8''${full}`;
}

export function createStore(opts: { accountId: string; bucketName: string; accessKeyId: string; secretAccessKey: string; bucket: R2Bucket }): ObjectStore {
  const aws = new AwsClient({ accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey, service: "s3", region: "auto" });
  const base = `https://${opts.accountId}.r2.cloudflarestorage.com/${opts.bucketName}`;
  const url = (key: string, ttl: number) => {
    const u = new URL(`${base}/${key.split("/").map(encodeURIComponent).join("/")}`);
    u.searchParams.set("X-Amz-Expires", String(ttl));
    return u;
  };
  const xmlText = (s: string) => s.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const tag = (xml: string, name: string) => { const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml); return m ? xmlText(m[1]!) : null; };
  const multipartUrl = (key: string, params: Record<string, string>, ttl = 60) => {
    const u = url(key, ttl);
    u.searchParams.delete("X-Amz-Expires"); // signed in the headers, not in the query
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    return u.toString();
  };
  return {
    async createMultipart(key, contentType) {
      const r = await aws.fetch(multipartUrl(key, { uploads: "" }), { method: "POST", headers: { "content-type": contentType } });
      const id = r.ok ? tag(await r.text(), "UploadId") : null;
      if (!id) throw new Error(`multipart_create_${r.status}`);
      return id;
    },
    async presignPart(key, uploadId, partNumber, size, ttl) {
      const u = url(key, ttl);
      u.searchParams.set("partNumber", String(partNumber));
      u.searchParams.set("uploadId", uploadId);
      // content-length is signed, so a part can only be the size that was declared.
      const s = await aws.sign(u.toString(), { method: "PUT", headers: { "content-length": String(size) }, aws: { signQuery: true, allHeaders: true } });
      return s.url;
    },
    async listParts(key, uploadId) {
      const parts: UploadedPart[] = [];
      let marker = "";
      for (;;) {
        const r = await aws.fetch(multipartUrl(key, { uploadId, ...(marker ? { "part-number-marker": marker } : {}) }));
        if (r.status === 404) return null;
        if (!r.ok) throw new Error(`multipart_list_${r.status}`);
        const xml = await r.text();
        for (const m of xml.matchAll(/<Part>([\s\S]*?)<\/Part>/g)) {
          const number = Number(tag(m[1]!, "PartNumber")), size = Number(tag(m[1]!, "Size")), etag = tag(m[1]!, "ETag");
          if (number > 0 && etag) parts.push({ number, size, etag });
        }
        const next = tag(xml, "NextPartNumberMarker");
        if (tag(xml, "IsTruncated") !== "true" || !next || next === marker) return parts;
        marker = next;
      }
    },
    async completeMultipart(key, uploadId, parts) {
      const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const body = `<CompleteMultipartUpload>${parts.map((p) => `<Part><PartNumber>${p.number}</PartNumber><ETag>${esc(p.etag)}</ETag></Part>`).join("")}</CompleteMultipartUpload>`;
      const r = await aws.fetch(multipartUrl(key, { uploadId }), { method: "POST", headers: { "content-type": "application/xml" }, body });
      // S3 can answer 200 and still report a failure in the body.
      const xml = await r.text();
      if (!r.ok || xml.includes("<Error>")) throw new Error(`multipart_complete_${r.status}`);
    },
    async abortMultipart(key, uploadId) {
      const r = await aws.fetch(multipartUrl(key, { uploadId }), { method: "DELETE" });
      if (!r.ok && r.status !== 404) throw new Error(`multipart_abort_${r.status}`);
    },
    async head(key) {
      const o = await opts.bucket.head(key);
      return o ? { size: o.size, etag: o.etag } : null;
    },
    async delete(key) { await opts.bucket.delete(key); },
    async deletePrefix(prefix) {
      // Only ever one asset's or one export's folder: an empty or short prefix would empty the bucket.
      if (!/^u\/[0-9a-f-]{36}\/([0-9a-f-]{36}\/(exports\/)?|fonts\/)[0-9a-f-]{36}\/$/i.test(prefix)) throw new Error("bad_prefix");
      let cursor: string | undefined;
      do {
        const page = await opts.bucket.list({ prefix, ...(cursor ? { cursor } : {}) });
        if (page.objects.length) await opts.bucket.delete(page.objects.map((o) => o.key));
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
    },
    async list(startAfter, limit) {
      const page = await opts.bucket.list({ prefix: "u/", limit, ...(startAfter ? { startAfter } : {}) });
      return { objects: page.objects.map((o) => ({ key: o.key, uploadedMs: o.uploaded.getTime() })), more: page.truncated };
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
      if (downloadName !== undefined) u.searchParams.set("response-content-disposition", disposition(downloadName));
      const s = await aws.sign(new Request(u, { method: "GET" }), { aws: { signQuery: true } });
      // A space is signed as %20 but written into the address as "+", which storage may take literally.
      return s.url.replace(/\+/g, "%20");
    },
  };
}

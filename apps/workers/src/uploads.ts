import { LIMITS, assetPrefix, keys } from "@reelwright/media";
import type { AssetRow, Deps, UploadedPart } from "./env";

export const partCount = (size: number): number => Math.ceil(size / LIMITS.uploadPartBytes);
export const partSize = (size: number, n: number): number => Math.min(LIMITS.uploadPartBytes, size - (n - 1) * LIMITS.uploadPartBytes);
export const originalKey = (a: AssetRow): string => keys.original(assetPrefix(a.owner_id, a.project_id, a.id), a.ext);

export type Finished = "uploaded" | "missing" | "incomplete" | "mismatch" | "moved";

/**
 * An asset that is still "uploading": if its file has arrived, or all its parts have, mark it uploaded. Used by the
 * page's "complete" call and by the sweeper, so either may be first.
 */
export async function finishUpload(d: Deps, asset: AssetRow): Promise<Finished> {
  const key = originalKey(asset);
  let head = await d.storage.head(key);
  // Sent in parts: put them together first. (With the object already there, an earlier call did that.)
  if (!head && asset.upload_id) {
    const parts = await d.storage.listParts(key, asset.upload_id);
    if (parts) {
      const byNumber = new Map(parts.map((p) => [p.number, p]));
      const whole = Array.from({ length: partCount(asset.size_bytes) }, (_, i) => byNumber.get(i + 1));
      // Nothing is thrown away: the page sends what is missing and asks again.
      if (!whole.every((p, i) => p && p.size === partSize(asset.size_bytes, i + 1))) return "incomplete";
      // A second call running at the same time may get there first: then the object is what counts.
      await d.storage.completeMultipart(key, asset.upload_id, whole as UploadedPart[]).catch(async (e: unknown) => {
        if (!(await d.storage.head(key))) throw e;
      });
    }
    head = await d.storage.head(key);
  }
  if (!head) return "missing";
  if (head.size !== asset.size_bytes) {
    // Not the file that was declared: remove it and fail the asset.
    await d.storage.delete(key);
    await d.db.updateAsset(asset.id, { status: "failed", error: "size_mismatch" });
    return "mismatch";
  }
  // Conditional, so a second call that arrives late cannot pull a processing or ready clip backwards.
  return (await d.db.markUploaded(asset.id, head.etag ?? null)) ? "uploaded" : "moved";
}

/** Parts of an unfinished upload are not objects, so nothing else removes them. (The bucket's own rule does after 7 days.) */
export async function dropUpload(d: Deps, asset: AssetRow): Promise<void> {
  if (!asset.upload_id) return;
  await d.storage.abortMultipart(originalKey(asset), asset.upload_id)
    .catch((e: unknown) => console.error("multipart abort failed", e instanceof Error ? e.message : "unknown"));
}

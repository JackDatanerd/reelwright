import { beforeEach, describe, expect, it } from "vitest";
import { assetPrefix, keys } from "@reelwright/media";
import { createApi } from "../src/api";
import { handleJob } from "../src/consumer";
import { P1, U1, U2, auth, makeWorld } from "./fakes";

let w: ReturnType<typeof makeWorld>;
let app: ReturnType<typeof createApi>;
let assetId: string;
let report: string;
beforeEach(async () => {
  w = makeWorld();
  app = createApi(() => w.deps, () => ["https://app.test"]);
  const a = w.addAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" });
  assetId = a.id;
  report = keys.mediaProgress(assetPrefix(U1, P1, a.id));
});
const get = (uid: string) => app.request(`/api/assets/${assetId}/progress`, { headers: auth(uid) });
const write = (percent: unknown) => w.blobs.set(report, new TextEncoder().encode(JSON.stringify({ percent })));

describe("processing progress", () => {
  it("is shown to the owner while the clip is being processed, and to nobody else", async () => {
    write(42.7);
    expect(await (await get(U1)).json()).toEqual({ percent: null }); // not processing
    await w.deps.db.updateAsset(assetId, { status: "processing" });
    expect(await (await get(U1)).json()).toEqual({ percent: 42 });
    expect((await get(U2)).status).toBe(404);
    write(250);
    expect(await (await get(U1)).json()).toEqual({ percent: null });
  });

  it("is removed when a run ends, so the next one does not start with it", async () => {
    await w.deps.db.updateAsset(assetId, { status: "uploaded" });
    const job = (await w.deps.db.createJobIfNone(assetId, U1))!;
    w.setRunner(async () => { write(70); return { ok: false, error: "ffmpeg_failed" }; });
    expect(await handleJob({ jobId: job.id }, w.deps)).toBe("retry");
    expect(w.blobs.has(report)).toBe(false);
  });
});

// Section 15, round 5: a job that is already running is resumed, whatever is left of the day's allowance.
import { beforeEach, describe, expect, it } from "vitest";
import { LIMITS } from "@reelwright/media";
import { createApi } from "../src/api";
import { P1, U1, auth, makeWorld } from "./fakes";

let w: ReturnType<typeof makeWorld>;
let app: ReturnType<typeof createApi>;
let a1: string;
const post = (what: "transcribe" | "faces") => app.request(`/api/assets/${a1}/${what}`, { method: "POST", headers: auth(U1) });

beforeEach(async () => {
  w = makeWorld();
  app = createApi(() => w.deps, () => ["https://app.test"]);
  const a = w.addAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" });
  await w.deps.db.updateAsset(a.id, { status: "ready", has_audio: true, duration_ms: 20_000 });
  a1 = a.id;
});

describe.each([
  ["transcribe", "transcribe_ms", LIMITS.maxTranscribeMsPerDay],
  ["faces", "faces", LIMITS.maxFaceRunsPerDay],
] as const)("%s with the day's allowance used up", (what, kind, limit) => {
  it("answers that the running job is running, and spends nothing", async () => {
    expect((await post(what)).status).toBe(202);
    w.spends.push({ id: "used", owner: U1, kind, amount: limit });
    const before = w.spends.length;
    const r = await post(what);
    expect(r.status).toBe(202);
    expect(await r.json()).toMatchObject({ status: "already_running" });
    expect([w.spends.length, w.jobs.length]).toEqual([before, 1]);
  });
  it("still refuses a new job", async () => {
    w.spends.push({ id: "used", owner: U1, kind, amount: limit });
    expect((await post(what)).status).toBe(429);
  });
});

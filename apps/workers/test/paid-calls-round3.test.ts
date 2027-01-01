// Section 5, round 3: lost paid calls have a limit, replies are kept per language choice, and an unbilled error
// is never later taken for a call that was lost half way.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { TranscriberError, parseScribeResponse } from "@reelwright/core";
import { LIMITS, assetPrefix, keys } from "@reelwright/media";
import { createApi } from "../src/api";
import { handleJob } from "../src/consumer";
import { P1, U1, auth, makeWorld } from "./fakes";

const fixture = JSON.parse(readFileSync(new URL("../../../packages/core/fixtures/scribe-v3-invented.json", import.meta.url), "utf8"));
vi.spyOn(console, "error").mockImplementation(() => {});

async function clip() {
  const w = makeWorld();
  const a = w.addAsset({ project_id: P1, owner_id: U1, filename: "a.mp4", content_type: "video/mp4", size_bytes: 10, ext: "mp4" });
  await w.deps.db.updateAsset(a.id, { status: "ready", has_audio: true, duration_ms: 600_000 });
  const prefix = assetPrefix(U1, P1, a.id);
  w.blobs.set(keys.audio(prefix), new Uint8Array([1]));
  w.objects.set(keys.audio(prefix), 1);
  const app = createApi(() => w.deps, () => []);
  const ask = (b: object = {}) => app.request(`/api/assets/${a.id}/transcribe`, { method: "POST", headers: auth(U1), body: JSON.stringify(b) });
  const run = async () => {
    const job = w.jobs.filter((j) => j.kind === "transcribe").at(-1)!;
    for (let i = 0; i < 3; i++) if ((await handleJob({ jobId: job.id }, w.deps)) === "ack") break;
    return job;
  };
  return { w, ask, run, prefix };
}

describe("paid calls that give nothing back", () => {
  for (const code of ["bad_response", "timeout"] as const) {
    it(`stop after the day's limit (${code})`, async () => {
      const { w, ask, run } = await clip();
      w.setTranscriber(async () => { throw new TranscriberError(code, "x"); });
      const statuses: number[] = [];
      for (let i = 0; i < LIMITS.maxLostTranscribeMsPerDay / 600_000 + 4; i++) {
        const res = await ask();
        statuses.push(res.status);
        if (res.status === 202) await run();
      }
      expect(w.transcribeCalls).toHaveLength(LIMITS.maxLostTranscribeMsPerDay / 600_000);
      expect(statuses.at(-1)).toBe(429);
      expect(await (await ask()).json()).toEqual({ error: "transcribe_failing" });
    });
  }

  it("keeps a reply it could not read", async () => {
    const { w, ask, run, prefix } = await clip();
    w.setTranscriber(async () => { const e = new TranscriberError("bad_response", "x"); e.body = "<html>oops"; throw e; });
    await ask();
    await run();
    expect(new TextDecoder().decode(w.blobs.get([...w.blobs.keys()].find((k) => k.startsWith(`${prefix}transcript.auto.`) && k.endsWith(".rejected.txt"))!)!)).toBe("<html>oops");
  });
});

describe("answers kept per language choice", () => {
  it("does not overwrite the kept transcript's reply, and never asks the same question twice", async () => {
    const { w, ask, run, prefix } = await clip();
    w.setTranscriber(async () => parseScribeResponse(fixture));
    await ask({ mainLanguage: "en" });
    await run();
    w.setTranscriber(async () => parseScribeResponse({ language_code: "swa", words: [] }));
    await ask({ mainLanguage: "sw", replace: true });
    await run();
    expect(JSON.parse(new TextDecoder().decode(w.blobs.get([...w.blobs.keys()].find((k) => k.startsWith(`${prefix}transcript.en.`) && k.endsWith(".raw.json"))!)!))).toEqual(fixture);
    w.setTranscriber(async () => parseScribeResponse(fixture));
    await ask({ mainLanguage: "sw", secondaryLanguages: ["en"], replace: true });
    await run();
    await ask({ mainLanguage: "en", replace: true });
    const job = await run();
    expect(job.status).toBe("done");
    expect(w.transcribeCalls).toHaveLength(3);
  });

  it("still finds an answer stored under the old name", async () => {
    const { w, ask, run, prefix } = await clip();
    const result = { ...parseScribeResponse(fixture), raw: null };
    w.blobs.set(keys.transcriptResult(prefix), new TextEncoder().encode(JSON.stringify({ asked: JSON.stringify({ mainLanguage: "en", secondaryLanguages: [] }), result })));
    await ask({ mainLanguage: "en" });
    expect((await run()).status).toBe("done");
    expect(w.transcribeCalls).toHaveLength(0);
  });
});

it("a rate limit followed by a database failure is not reported as a lost call", async () => {
  const { w, ask } = await clip();
  w.setTranscriber(async () => { throw new TranscriberError("http", "x", 429); });
  await ask();
  const update = w.deps.db.updateIfUnchanged.bind(w.deps.db);
  let once = true;
  w.deps.db.updateIfUnchanged = async (table, row, patch) => {
    if (once && patch.status === "queued") { once = false; throw new Error("db"); }
    return update(table, row, patch);
  };
  const job = w.jobs.at(-1)!;
  await handleJob({ jobId: job.id }, w.deps).catch(() => {});
  await handleJob({ jobId: job.id }, w.deps);
  expect((job as { error?: string | null }).error).not.toBe("transcribe_interrupted");
  expect(w.costs).toHaveLength(0);
});

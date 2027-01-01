import { describe, expect, it } from "vitest";
import { addTranscript, buildTokens, emptyProject, serializeDocument, PlannerError, type Planner, type PlanRequest } from "@reelwright/core";
import { LIMITS } from "@reelwright/media";
import { createApi } from "../src/api";
import { momentsPlannerFor } from "../src/planner";
import { P1, U1, U2, auth, makeWorld } from "./fakes";

const ASSET = "33333333-3333-4333-8333-333333333333";
const words = Array.from({ length: 200 }, (_, i) => ({ text: i % 5 === 4 ? `w${i}.` : `w${i}`, startMs: i * 1000, endMs: i * 1000 + 800 }));
const project = addTranscript(emptyProject(), ASSET, buildTokens({ assetId: ASSET, words, durationMs: 200_000 })).project;
const GOOD = JSON.stringify({ moments: [{ from: 1, to: 12, title: "One", hook: "Hook", why: "Why" }] });

function setup(plan: ((r: PlanRequest) => Promise<string>) | null = async () => GOOD) {
  const w = makeWorld();
  const seen: PlanRequest[] = [];
  const planner: Planner | null = plan && { provider: "anthropic", model: "claude-sonnet-5-6", async plan(r) { seen.push(r); return { text: await plan(r), inputTokens: 20_000, outputTokens: 1000 }; } };
  w.deps.momentsPlanner = planner;
  w.documents.push({ project_id: P1, owner_id: U1, version: project.version, document: serializeDocument(project) });
  const app = createApi(() => w.deps, () => []);
  const search = (body: object = { assetId: ASSET, length: "medium" }, user = U1) => app.request(`/api/projects/${P1}/moments`, { method: "POST", headers: auth(user), body: JSON.stringify(body) });
  const list = (user = U1) => app.request(`/api/projects/${P1}/moments`, { headers: auth(user) });
  return { w, search, list, seen };
}
const errorOf = async (r: Response) => [r.status, ((await r.json()) as { error: string }).error];

describe("finding moments", () => {
  it("returns them, saves them for a reload, and logs the cost", async () => {
    const { w, search, list, seen } = setup();
    const res = await search({ assetId: ASSET, length: "medium", focus: "tips" });
    expect(res.status).toBe(200);
    const found = (await res.json()) as { items: Array<{ title: string }>; saved: boolean };
    expect([found.items.map((i) => i.title), found.saved]).toEqual([["One"], true]);
    expect(seen[0]).toMatchObject({ maxOutputTokens: 16_000, effort: "medium", timeoutMs: 150_000 });
    expect(seen[0]!.user).toContain("What I am looking for: tips");
    expect(w.commandLog.at(-1)).toMatchObject({ kind: "moments", outcome: "ok", input_tokens: 20_000 });
    expect(w.commandLog.at(-1)!.cost_usd).toBeCloseTo(0.05);
    expect(await (await list()).json()).toEqual({ searches: [{ assetId: ASSET, length: "medium", items: found.items }] });
  });
  it("is only for the project's owner", async () => {
    const { search, list, seen } = setup();
    expect((await search(undefined, U2)).status).toBe(404);
    expect((await list(U2)).status).toBe(404);
    expect(seen).toEqual([]);
  });
  it("refuses bad requests and a video with no script without calling the model", async () => {
    const { search, seen } = setup();
    for (const body of [{ assetId: ASSET, length: "huge" }, { assetId: "x", length: "medium" }, { assetId: ASSET, length: "medium", focus: "x".repeat(301) }]) expect((await search(body)).status).toBe(400);
    expect(await errorOf(await search({ assetId: "44444444-4444-4444-8444-444444444444", length: "medium" }))).toEqual([409, "no_script"]);
    expect(seen).toEqual([]);
    expect(await errorOf(await setup(null).search())).toEqual([503, "moments_not_configured"]);
  });
  it("has its own daily limit", async () => {
    const { w, search } = setup();
    for (let i = 0; i < LIMITS.maxMomentSearchesPerDay; i++) expect((await search()).status).toBe(200);
    expect(await errorOf(await search())).toEqual([429, "moments_limit"]);
    expect(w.commandLog.filter((r) => r.kind === "command")).toEqual([]);
  });
  it("keeps the cost of an unreadable or timed-out answer", async () => {
    const bad = setup(async () => "sorry");
    expect(await errorOf(await bad.search())).toEqual([422, "bad_moments"]);
    expect(bad.w.commandLog.at(-1)).toMatchObject({ outcome: "bad_output", output_tokens: 1000 });
    const late = setup(async () => { throw new PlannerError("timeout", "slow"); });
    expect(await errorOf(await late.search())).toEqual([504, "planner_timeout"]);
    expect(late.w.commandLog.at(-1)!.cost_usd).toBeGreaterThan(0);
  });
  it("still answers when saving fails", async () => {
    const { w, search } = setup();
    w.deps.db.saveMoments = async () => { throw new Error("db_500"); };
    const res = await search();
    expect([res.status, ((await res.json()) as { saved: boolean }).saved]).toEqual([200, false]);
  });
});

describe("which model", () => {
  const env = { PLANNER_PROVIDER: "anthropic", PLANNER_MODEL: "claude-haiku-5-5", PLANNER_API_KEY: "k" };
  it("uses MOMENTS_MODEL when it is priced, and the command bar's otherwise", () => {
    expect(momentsPlannerFor({ ...env, MOMENTS_MODEL: "claude-sonnet-5-6" })!.model).toBe("claude-sonnet-5-6");
    for (const MOMENTS_MODEL of [undefined, "", "claude-unknown"]) expect(momentsPlannerFor({ ...env, ...(MOMENTS_MODEL === undefined ? {} : { MOMENTS_MODEL }) })!.model).toBe("claude-haiku-5-5");
    expect(momentsPlannerFor({})).toBeNull();
  });
});

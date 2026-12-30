// Section 5 audit, round 4.
import { describe, expect, it } from "vitest";
import { PlannerError, serializeDocument, type Planner } from "@reelwright/core";
import { LIMITS } from "@reelwright/media";
import { createApi } from "../src/api";
import { sampleProject } from "../scripts/plan-cases";
import { P1, U1, auth, makeWorld } from "./fakes";

function setup(planner: Planner) {
  const w = makeWorld();
  w.deps.planner = planner;
  w.projects.push({ id: P1, owner_id: U1, name: "p" });
  w.documents.push({ project_id: P1, owner_id: U1, version: 1, document: serializeDocument(sampleProject()), updated_at: "" } as never);
  const api = createApi(() => w.deps, () => ["*"]);
  const send = () => api.request(`/api/projects/${P1}/command`, { method: "POST", headers: auth(U1), body: JSON.stringify({ command: "cut the fillers", expectedVersion: 1 }) });
  return { w, send };
}
const ok: Planner = { provider: "openai", model: "gpt-6-luna", plan: async () => ({ text: '{"operations":[]}', inputTokens: 1, outputTokens: 1 }) };

describe("the daily command limit", () => {
  it("does not count a recording against the commands sent", async () => {
    const { w, send } = setup(ok);
    for (let i = 0; i < LIMITS.maxCommandsPerDay; i++) await w.deps.db.addCommandLog({ owner_id: U1, project_id: P1, kind: "voice", provider: "elevenlabs", model: "scribe_v3", outcome: "ok", input_tokens: null, output_tokens: null, audio_ms: 1, cost_usd: 0 }, new Date(w.deps.now()).toISOString());
    expect((await send()).status).toBe(200);
  });
});

describe("a model account with no credit", () => {
  it("is reported as the setup's fault and uses up no command", async () => {
    const error = new PlannerError("http", "x", 429);
    error.reason = "quota";
    const { w, send } = setup({ ...ok, plan: async () => { throw error; } });
    expect(await (await send()).json()).toEqual({ error: "planner_auth" });
    expect(w.commandLog[0]!.outcome).toBe("unavailable");
  });
});

import { describe, expect, it } from "vitest";
import { applyCommands, checkOperations, commandContext, commandPrompt, createPlanner, parsePlan, serializeDocument, type Planner, type PlanRequest } from "@reelwright/core";
import { LIMITS } from "@reelwright/media";
import { TEMPLATES } from "@reelwright/templates";
import { createApi } from "../src/api";
import { plannerFor } from "../src/planner";
import { SAMPLE_COMMANDS, matches, sampleProject } from "../scripts/plan-cases";
import { P1, U1, U2, auth, makeWorld, tok } from "./fakes";

const project = sampleProject();

/** The mocked model: answers each sample command with its expected operations. */
function mockPlanner(reply?: string): Planner & { seen: PlanRequest[] } {
  const seen: PlanRequest[] = [];
  return {
    provider: "anthropic", model: "claude-haiku-5-5", seen,
    async plan(req) {
      seen.push(req);
      const command = req.user.slice(req.user.indexOf("REQUEST:\n") + 9);
      const found = SAMPLE_COMMANDS.find((s) => s.command === command);
      return { text: reply ?? JSON.stringify({ operations: found?.expected ?? [] }), inputTokens: 1000, outputTokens: 100 };
    },
  };
}

function setup(planner: Planner | null = mockPlanner()) {
  const w = makeWorld();
  w.deps.planner = planner;
  w.documents.push({ project_id: P1, owner_id: U1, version: project.version, document: serializeDocument(project) });
  const app = createApi(() => w.deps, () => []);
  const send = (command: string, o: { user?: string; version?: number } = {}) =>
    app.request(`/api/projects/${P1}/command`, { method: "POST", headers: auth(o.user ?? U1), body: JSON.stringify({ command, expectedVersion: o.version ?? project.version }) });
  const voice = (bytes: number, type = "audio/webm;codecs=opus") =>
    app.request(`/api/projects/${P1}/command/voice`, { method: "POST", headers: { authorization: `Bearer ${tok(U1)}`, "content-type": type }, body: new Uint8Array(bytes) });
  return { w, send, voice };
}

describe("20 sample commands with the mocked model", () => {
  it("has 20", () => expect(SAMPLE_COMMANDS).toHaveLength(20));
  it.each(SAMPLE_COMMANDS)("$command", async ({ command, expected }) => {
    const { send } = setup();
    const res = await send(command);
    expect(res.status).toBe(200);
    const { operations } = (await res.json()) as { operations: never[] };
    expect(operations).toEqual(expected);
    const applied = applyCommands(project, operations);
    expect(applied.changed).toBe(expected.length > 0);
    expect(applied.outcomes.filter((o) => !o.changed)).toEqual([]);
    expect(matches(operations, expected)).toBe(true);
    // One undo step: one new version, and the original is untouched.
    if (applied.changed) expect(applied.project.version).toBe(project.version + 1);
    expect(project).toEqual(sampleProject());
  });
});

describe("bad output is refused", () => {
  const bad: Array<[string, string]> = [
    ["not JSON", "Sure! I will cut the fillers."],
    ["JSON with prose", 'Here: {"operations":[]}'],
    ["a list", "[]"],
    ["an extra key", '{"operations":[],"note":"x"}'],
    ["an unknown operation", '{"operations":[{"op":"export"}]}'],
    ["a prototype name", '{"operations":[{"op":"toString"}]}'],
    ["an unknown field", '{"operations":[{"op":"remove_music","force":true}]}'],
    ["a missing field", '{"operations":[{"op":"move_line","line":1}]}'],
    ["a wrong type", '{"operations":[{"op":"delete_line","line":"1"}]}'],
    ["a line that is not there", '{"operations":[{"op":"delete_line","line":9}]}'],
    ["words that are not there", '{"operations":[{"op":"cut_words","line":1,"text":"banana"}]}'],
    ["a speed out of range", '{"operations":[{"op":"set_speed","from":400}]}'],
    ["an unknown template", '{"operations":[{"op":"set_style","template":"nope"}]}'],
    ["nothing to change", '{"operations":[{"op":"set_audio"}]}'],
    ["a sound after no line", '{"operations":[{"op":"add_sound","sound":"hit","at":"after_line"}]}'],
    ["one good and one bad", '{"operations":[{"op":"remove_music"},{"op":"publish"}]}'],
    ["too many", JSON.stringify({ operations: Array.from({ length: 21 }, () => ({ op: "remove_music" })) })],
  ];
  it.each(bad)("%s", async (_name, reply) => {
    expect(parsePlan(reply, project, TEMPLATES).ok).toBe(false);
    const { send, w } = setup(mockPlanner(reply));
    const res = await send("anything");
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: "bad_plan" });
    expect(w.commandLog[0]).toMatchObject({ outcome: "bad_output", input_tokens: 1000 });
  });
});

describe("the command route", () => {
  it("logs tokens and cost per command, and never the command", async () => {
    const { send, w } = setup();
    await send("delete the last line");
    expect(w.commandLog).toHaveLength(1);
    expect(w.commandLog[0]).toMatchObject({ kind: "command", outcome: "ok", input_tokens: 1000, output_tokens: 100, owner_id: U1 });
    expect(w.commandLog[0]!.cost_usd).toBeCloseTo((1000 * 0.1 + 100 * 0.5) / 1e6, 12);
    expect(JSON.stringify(w.commandLog)).not.toContain("delete the last line");
  });

  it("shows the model the script and settings only: no ids, files or times", async () => {
    const planner = mockPlanner();
    await setup(planner).send("delete the last line");
    const sent = planner.seen[0]!.user;
    expect(sent).toContain("biggest mistake");
    for (const hidden of ["take1", "music1", "startMs", P1, U1]) expect(sent).not.toContain(hidden);
  });

  it("refuses another user, an old version and a missing model without calling it", async () => {
    const planner = mockPlanner();
    const { send } = setup(planner);
    expect((await send("x", { user: U2 })).status).toBe(404);
    expect((await send("x", { version: project.version - 1 })).status).toBe(409);
    expect((await send("x".repeat(301))).status).toBe(400);
    expect(planner.seen).toHaveLength(0);
    const none = setup(null);
    expect((await none.send("x")).status).toBe(503);
    expect(none.w.commandLog).toHaveLength(0);
  });

  it("stops at the daily limit", async () => {
    const planner = mockPlanner();
    const { send, w } = setup(planner);
    for (let i = 0; i < LIMITS.maxCommandsPerDay; i++) expect((await send("delete the last line")).status).toBe(200);
    const res = await send("delete the last line");
    expect(res.status).toBe(429);
    expect(planner.seen).toHaveLength(LIMITS.maxCommandsPerDay);
    expect(w.commandLog.at(-1)!.outcome).toBe("limit");
  });

  it("answers 502 when the provider fails, and logs it", async () => {
    const { send, w } = setup({ provider: "openai", model: "gpt-6-luna", plan: async () => { throw new Error("down"); } });
    expect((await send("delete the last line")).status).toBe(502);
    expect(w.commandLog[0]!.outcome).toBe("provider_error");
  });

  it("turns a short recording into text and logs its cost", async () => {
    const { voice, w } = setup();
    w.setTranscriber(async () => ({ provider: "elevenlabs", model: "scribe_v3", language: "en", words: [{ text: "cut", startMs: 0, endMs: 300 }, { text: "fillers", startMs: 340, endMs: 900 }], audioEvents: [], warnings: [], raw: { audio_duration_secs: 3.6 } }));
    const res = await voice(5000);
    expect(await res.json()).toEqual({ text: "cut fillers" });
    expect(w.commandLog[0]).toMatchObject({ kind: "voice", outcome: "ok", audio_ms: 3600 });
    expect(w.commandLog[0]!.cost_usd).toBeCloseTo(0.0002, 10);
    expect((await voice(LIMITS.maxVoiceBytes + 1)).status).toBe(413);
    expect((await voice(10, "text/plain")).status).toBe(400);
    expect(w.transcribeCalls).toHaveLength(1);
  });
});

describe("which planner is used", () => {
  it("needs a provider, a priced model and a key", () => {
    expect(plannerFor({})).toBeNull();
    expect(plannerFor({ PLANNER_PROVIDER: "openai", PLANNER_MODEL: "unlisted", PLANNER_API_KEY: "k" })).toBeNull();
    expect(plannerFor({ PLANNER_PROVIDER: "openai", PLANNER_MODEL: "gpt-6-luna", PLANNER_API_KEY: "k" })).toMatchObject({ provider: "openai" });
  });
});

describe("provider adapters", () => {
  const replies = {
    anthropic: { content: [{ type: "text", text: "{}" }], usage: { input_tokens: 5, output_tokens: 2 } },
    openai: { choices: [{ message: { content: "{}" } }], usage: { prompt_tokens: 5, completion_tokens: 2 } },
    google: { candidates: [{ content: { parts: [{ text: "{}" }] } }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1, thoughtsTokenCount: 1 } },
  };
  it.each(Object.keys(replies) as Array<keyof typeof replies>)("%s: same prompt in, text and tokens out", async (provider) => {
    let sent = "";
    const planner = createPlanner(provider, { apiKey: "k", model: "m", fetch: async (_u, init) => { sent = String(init?.body); return new Response(JSON.stringify(replies[provider])); } });
    const context = commandContext(project, TEMPLATES);
    if (!context.ok) throw new Error("no context");
    expect(await planner.plan(commandPrompt("cut fillers", context.context))).toEqual({ text: "{}", inputTokens: 5, outputTokens: 2 });
    expect(sent).toContain("cut fillers");
    const failing = createPlanner(provider, { apiKey: "k", model: "m", fetch: async () => new Response("no", { status: 401 }) });
    await expect(failing.plan({ system: "s", user: "u" })).rejects.toThrow(/401/);
  });
});

describe("applying", () => {
  it("says why an operation did nothing", () => {
    const r = applyCommands(project, [{ op: "delete_line", line: 1 }, { op: "set_effect", effect: "shake", on: true }, { op: "add_sound", sound: "hit", at: "after_line", line: 1 }]);
    expect(r.outcomes.map((o) => o.changed)).toEqual([true, false, false]);
    expect(r.outcomes[1]!.why).toMatch(/beats/);
    expect(r.outcomes[2]!.why).toMatch(/deleted/);
  });
  it("keeps line numbers meaning what the model saw when lines also move", () => {
    const r = applyCommands(project, [{ op: "move_line", line: 4, to: 1 }, { op: "cut_words", line: 3, text: "you know" }]);
    expect(r.outcomes.every((o) => o.changed)).toBe(true);
    expect(r.project.sequence[0]!.assetId).toBe("take4");
    expect(r.project.sequence.find((c) => c.assetId === "take3")!.removed).toHaveLength(2);
    expect(checkOperations({ operations: [] }, r.project, TEMPLATES).ok).toBe(true);
  });
});

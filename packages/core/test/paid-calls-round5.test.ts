import { describe, expect, it } from "vitest";
import {
  PlannerError, addTranscript, applyCommands, captionSyncProblems, checkOperations, commandContext, createPlanner,
  createTimeMap, emptyProject, removeTokens, restoreTokens, suggestCleanup, transcriptTokens, validateProject,
  type Command, type PlannerProvider, type Project,
} from "../src";

// Paid AI calls audit, round 5: the command bar and the planner adapters.

const make = (words: Array<[string, number, number]>): Project =>
  addTranscript(emptyProject(), "a1", transcriptTokens({ assetId: "a1", words: words.map(([text, startMs, endMs]) => ({ text, startMs, endMs })) })).project;
const run = (p: Project, operations: Command[]) => {
  const checked = checkOperations({ operations }, p, []);
  if (!checked.ok) throw new Error(checked.reason);
  return applyCommands(p, checked.operations);
};
const lines = (p: Project) => {
  const c = commandContext(p, []);
  if (!c.ok) throw new Error(c.reason);
  return c.context.lines.map((l) => l.text);
};
const length = (p: Project) => createTimeMap(p).duration;
const sound = (p: Project) => { expect(validateProject(p)).toEqual([]); expect(captionSyncProblems(p)).toEqual([]); };

const talk = () => make([["So", 0, 300], ["you", 800, 1000], ["know", 1500, 1800], ["what", 2400, 2600], ["happened.", 3000, 3500]]);

describe("cutting words through the command bar", () => {
  it("takes the pauses between them, as a cut in the script does", () => {
    const p = talk();
    const first = p.tokens.findIndex((t) => t.text === "you"), last = p.tokens.findIndex((t) => t.text === "what");
    const inScript = removeTokens(p, p.sequence[0]!.id, p.tokens.slice(first, last + 1).map((t) => t.id));
    const r = run(p, [{ op: "cut_words", line: 1, text: "you know what" }]);
    expect(r.project.sequence[0]!.removed).toEqual(inScript.sequence[0]!.removed);
    expect(length(r.project)).toBe(length(inScript));
    expect(lines(r.project)).toEqual(["So happened."]);
    sound(r.project);
  });

  it("takes the pause between two matches that follow each other", () => {
    const p = make([["Well", 0, 300], ["no", 800, 1000], ["no", 1600, 1800], ["stop.", 2400, 2900]]);
    const r = run(p, [{ op: "cut_words", line: 1, text: "no" }]);
    const gapBetween = p.tokens[p.tokens.findIndex((t) => t.text === "no") + 1]!;
    expect(gapBetween.kind).toBe("gap");
    expect(r.project.sequence[0]!.removed).toContain(gapBetween.id);
    sound(r.project);
  });

  it("leaves the speech between two matches alone", () => {
    const p = make([["no", 0, 200], ["keep", 700, 1000], ["no", 1500, 1700]]);
    const r = run(p, [{ op: "cut_words", line: 1, text: "no" }]);
    expect(lines(r.project)).toEqual(["keep"]);
    const gaps = p.tokens.filter((t) => t.kind === "gap").map((t) => t.id);
    for (const id of gaps) expect(r.project.sequence[0]!.removed).not.toContain(id);
  });
});

describe("a line with every word cut", () => {
  const two = () => run(make([["Hello", 0, 300], ["there.", 800, 1200], ["Bye", 2000, 2300], ["now.", 2900, 3300]]), [{ op: "split_line", line: 1, text: "Bye" }]).project;

  it("plays nothing, keeps its place, and comes back whole", () => {
    const p = two();
    const r = run(p, [{ op: "cut_words", line: 1, text: "Hello there" }]).project;
    const tm = createTimeMap(r);
    expect(tm.clipEnd(r.sequence[0]!.id) - tm.clipStart(r.sequence[0]!.id)).toBe(0);
    expect(lines(r)).toEqual(["", "Bye now."]);
    sound(r);
    const back = run(r, [{ op: "restore_cuts", line: 1 }]).project;
    expect(length(back)).toBe(length(p));
  });

  it("is left alone by Clean up once cut by hand: there is no pause left to shorten", () => {
    const p = two();
    const r = run(p, [{ op: "cut_words", line: 1, text: "Hello there" }]).project;
    expect(suggestCleanup(r).filter((s) => s.clipId === r.sequence[0]!.id)).toEqual([]);
  });

  it("keeps a held pause outside the words that were cut", () => {
    const p = run(make([["Um", 0, 300], ["er", 900, 1100], ["Right.", 2600, 2900]]), [{ op: "split_line", line: 1, text: "Right" }]).project;
    const held = { ...p, tokens: p.tokens.map((t) => (t.kind === "gap" ? { ...t, hold: true } : t)) };
    const r = run(held, [{ op: "cut_words", line: 1, text: "Um er" }]).project;
    expect(createTimeMap(r).clipEnd(r.sequence[0]!.id)).toBeGreaterThan(1000);
    sound(r);
  });

  it("can have its cut words restored one clip at a time", () => {
    const p = two();
    const r = run(p, [{ op: "cut_words", line: 1, text: "Hello there" }]).project;
    const clip = r.sequence[0]!;
    expect(length(restoreTokens(r, clip.id, clip.removed))).toBe(length(p));
  });
});

describe("moves and copies in one request", () => {
  const four = () => {
    let p = make([["One.", 0, 300], ["Two.", 500, 900], ["Three.", 1100, 1500], ["Four.", 1700, 2100]]);
    for (const [line, text] of [[1, "Two"], [2, "Three"], [3, "Four"]] as const) p = run(p, [{ op: "split_line", line, text }]).project;
    return p;
  };
  const after = (ops: Command[]) => { const r = run(four(), ops).project; sound(r); return lines(r); };

  it("puts a moved line where it was asked, whatever is copied ahead of it", () => {
    expect(after([{ op: "move_line", line: 4, to: 2 }, { op: "duplicate_line", line: 3, to: 1 }])).toEqual(["Three.", "Four.", "One.", "Two.", "Three."]);
    expect(after([{ op: "move_line", line: 1, to: 4 }, { op: "duplicate_line", line: 2 }])).toEqual(["Two.", "Two.", "Three.", "One.", "Four."]);
  });

  it("keeps a plain copy behind its line when the line moves", () => {
    expect(after([{ op: "move_line", line: 4, to: 1 }, { op: "duplicate_line", line: 4 }])).toEqual(["Four.", "Four.", "One.", "Two.", "Three."]);
    expect(after([{ op: "move_line", line: 1, to: 3 }, { op: "duplicate_line", line: 4, to: 1 }])).toEqual(["Four.", "Two.", "One.", "Three.", "Four."]);
  });
});

describe("whip on the first line", () => {
  const p = () => run(make([["One.", 0, 300], ["Two.", 500, 900]]), [{ op: "split_line", line: 1, text: "Two" }]).project;

  it("says it will not show", () => {
    expect(run(p(), [{ op: "set_effect", effect: "whip", on: true, line: 1 }]).outcomes[0]!.note).toContain("first line");
  });

  it("says nothing when the line ends up later, or for every line", () => {
    expect(run(p(), [{ op: "set_effect", effect: "whip", on: true, line: 1 }, { op: "move_line", line: 1, to: 2 }]).outcomes[0]!.note).toBeUndefined();
    expect(run(p(), [{ op: "set_effect", effect: "whip", on: true }]).outcomes[0]!.note).toBeUndefined();
  });
});

const reply = (provider: PlannerProvider, status: number, body: unknown) => {
  let calls = 0;
  const planner = createPlanner(provider, { apiKey: "k", model: "m", retryMs: 0, fetch: async () => { calls++; return new Response(JSON.stringify(body), { status }); } });
  return { planner, calls: () => calls };
};
const failure = async (provider: PlannerProvider, status: number, body: unknown) => {
  const r = reply(provider, status, body);
  const e = await r.planner.plan({ system: "s", user: "u" }).then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(PlannerError);
  return { reason: (e as PlannerError).reason, calls: r.calls() };
};

describe("Anthropic billing refusals", () => {
  const bad = (message: string) => ({ type: "error", error: { type: "invalid_request_error", message } });

  it("tells an empty balance and a spend limit apart from a bad request", async () => {
    expect((await failure("anthropic", 400, bad("Your credit balance is too low to access the Anthropic API."))).reason).toBe("quota");
    expect((await failure("anthropic", 400, bad("You have reached your specified API usage limits. You will regain access later."))).reason).toBe("quota");
    expect((await failure("anthropic", 400, bad("You have reached your specified workspace API usage limits."))).reason).toBe("quota");
    expect((await failure("anthropic", 400, bad("max_tokens: field required"))).reason).toBeUndefined();
  });

  it("does not retry a usage tier's monthly cap", async () => {
    const body = { type: "error", error: { type: "rate_limit_error", message: "You have reached your API usage limits: ...", details: { error_code: "enforced_spend_limit_reached" } } };
    expect(await failure("anthropic", 429, body)).toEqual({ reason: "quota", calls: 1 });
    expect(await failure("anthropic", 429, { type: "error", error: { type: "rate_limit_error", message: "slow down" } })).toEqual({ reason: undefined, calls: 2 });
  });
});

describe("Gemini refusals", () => {
  it.each(["SAFETY", "RECITATION", "SPII", "PROHIBITED_CONTENT", "BLOCKLIST"])("reports %s as a refusal", async (finishReason) => {
    const r = reply("google", 200, { candidates: [{ finishReason }], usageMetadata: { promptTokenCount: 10 } });
    expect((await r.planner.plan({ system: "s", user: "u" })).stopped).toBe("refused");
  });
});

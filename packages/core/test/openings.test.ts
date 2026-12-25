import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  addSfx, buildOpening, canUndo, captionSyncProblems, commit, createHistory, createTimeMap, cutsOf, deriveCaptions, openingEvents, openingLines,
  OPENING_KINDS, parseDocument, parseOpeningChoice, placeSfx, removeTokens, serializeDocument, setLabels, suggestOpenings, undo,
  type OpeningChoice, type Project,
} from "../src";
import { S, speech } from "./speech";

const talk = () => speech([
  ...S("Hi everyone, welcome back."), 400,
  ...S("I got 20 minutes back every morning."), 400,
  ...S("Put the phone down."), 400,
  ...S("This glass of water changed my mornings."), 400,
  ...S("It is easy to do."),
]);
const playedWords = (p: Project) => p.sequence.flatMap((c) => {
  const a = p.tokens.findIndex((t) => t.id === c.firstTokenId), b = p.tokens.findIndex((t) => t.id === c.lastTokenId);
  const cut = new Set(c.removed);
  return p.tokens.slice(a, b + 1).filter((t) => t.kind === "word" && !cut.has(t.id)).map((t) => t.id);
});
const built = (p: Project, c: OpeningChoice) => {
  const r = buildOpening(p, c);
  if (!r.ok) throw new Error(r.reason);
  return r;
};
const opening = (p: Project) => createTimeMap(p).segments[0]!;
const choiceFor = (p: Project, kind: OpeningChoice["kind"], extra: Partial<OpeningChoice> = {}): OpeningChoice => ({ kind, line: suggestOpenings(p)[kind]!.line, punch: true, sound: true, ...extra });

describe("suggestOpenings", () => {
  it("picks a different line for each rule, and says why", () => {
    const s = suggestOpenings(talk());
    expect(s.command!.line.text).toBe("Put the phone down.");
    expect(s.result!.line.text).toBe("I got 20 minutes back every morning.");
    expect(s.object!.line.text).toBe("This glass of water changed my mornings.");
    expect(s.command!.why).toMatch(/put/);
    expect(s.result!.why).toMatch(/number/);
  });
  it("prefers the line labelled Payoff for the result", () => {
    let p = talk();
    const r = built(p, { kind: "command", line: openingLines(p)[4]! }); // gives the last line its own clip
    p = setLabels(r.project, { [r.hookClipId]: "Payoff" }).project;
    // it is now first, so it is not suggested; move another in front
    p = built(p, { kind: "command", line: openingLines(p)[3]! }).project;
    expect(suggestOpenings(p).result).toMatchObject({ why: "It is in your Payoff line.", line: { text: "It is easy to do." } });
  });
  it("finds nothing rather than guessing", () => {
    const p = speech([...S("Habari yako rafiki yangu."), 300, ...S("Leo tutaongea kuhusu kazi.")]);
    expect(suggestOpenings(p)).toEqual({ command: null, result: null, object: null });
    expect(suggestOpenings({ ...talk(), sequence: [] })).toEqual({ command: null, result: null, object: null });
  });
  it("does not read a question as a command", () => {
    const p = speech([...S("Welcome to the show."), 300, ...S("Do you sleep enough?")]);
    expect(suggestOpenings(p).command).toBeNull();
  });
});

describe("buildOpening", () => {
  it("command: the line opens the video, punched in, with a hit at 0:00", () => {
    const p = talk();
    const c = choiceFor(p, "command");
    const r = built(p, c);
    expect(r.project.sequence[0]!.id).toBe(r.hookClipId);
    expect(opening(r.project).srcStart).toBe(c.line && p.tokens.find((t) => t.id === c.line.firstTokenId)!.start);
    expect(r.project.sequence[0]!.fx).toEqual({ punch: true });
    expect(r.project.sfx).toEqual([expect.objectContaining({ builtin: "hit", anchor: { on: "start" } })]);
    expect(placeSfx(r.project).placed[0]).toMatchObject({ atMs: 0, cut: false });
    expect(r.project.version).toBe(p.version + 1);
    expect(r.changes).toEqual(["Moves the line to 0:00.", "Punches in on the line.", "Adds a hit at 0:00."]);
  });
  it("result: a riser on the cut where the line ends", () => {
    const p = talk();
    const r = built(p, choiceFor(p, "result"));
    const sound = r.project.sfx![0]!;
    expect(sound.builtin).toBe("riser");
    const tm = createTimeMap(r.project);
    expect(placeSfx(r.project, tm).placed[0]).toMatchObject({ atMs: tm.clipEnd(r.hookClipId), cut: true });
    expect(cutsOf(tm, r.project).map((c) => c.at)).toContain(tm.clipEnd(r.hookClipId));
  });
  it("object: a whoosh, and the chosen video over the line only", () => {
    const p = talk();
    const r = built(p, choiceFor(p, "object", { brollAssetId: "b-video" }));
    expect(r.project.overlays).toEqual([expect.objectContaining({ clipId: r.hookClipId, assetId: "b-video" })]);
    expect(r.project.sfx![0]!.builtin).toBe("whoosh");
    expect(built(p, choiceFor(p, "object")).project.overlays).toBeUndefined();
  });
  it("leaves out what is switched off", () => {
    const p = talk();
    const r = built(p, choiceFor(p, "command", { punch: false, sound: false }));
    expect(r.project.sfx).toBeUndefined();
    expect(r.project.sequence[0]!.fx).toBeUndefined();
  });
  it("can keep the current first line and only add the extras, and says so when nothing would change", () => {
    const p = talk();
    const line = openingLines(p)[0]!;
    const same = built(p, { kind: "command", line });
    expect(same.changed).toBe(false);
    expect(same.project).toBe(p);
    const punched = built(p, { kind: "command", line, punch: true });
    expect(punched.changed).toBe(true);
    expect(createTimeMap(punched.project).clipEnd(punched.hookClipId)).toBeLessThan(createTimeMap(punched.project).duration);
  });
  it("says why a sound could not go on a cut that is not there", () => {
    const p = speech(S("This is one line."));
    const r = built(p, { kind: "object", line: openingLines(p)[0]!, sound: true });
    expect(r.changed).toBe(false);
    expect(r.warnings).toEqual(["No whoosh: there is no cut after the line."]);
  });
  it("warns when a sound the person placed loses its cut", () => {
    let p = removeTokens(talk(), "c1", [talk().tokens.filter((t) => t.kind === "word")[1]!.id]);
    const cut = cutsOf(createTimeMap(p), p)[0]!;
    p = addSfx(p, { builtin: "hit" }, [{ on: "cut", clipId: cut.clipId, wordId: cut.wordId! }]).project;
    const all = openingLines(p).map((line) => built(p, { kind: "command", line }));
    for (const r of all) if (placeSfx(r.project).lost.length) expect(r.warnings.join()).toMatch(/would no longer play/);
  });
  it("refuses a line that is not there", () => {
    expect(buildOpening(talk(), { kind: "command", line: { clipId: "c1", firstTokenId: "nope", lastTokenId: "nope" } })).toEqual({ ok: false, reason: "That line is no longer in the project." });
  });
  it("lists what happens in the first three seconds", () => {
    const p = talk();
    const r = built(p, choiceFor(p, "command"));
    const events = openingEvents(r.project, deriveCaptions(r.project));
    expect(events.every((e) => e.atMs < 3000)).toBe(true);
    expect(events.map((e) => e.text)).toEqual(expect.arrayContaining(["Punched in", "Sound: hit", "Cut"]));
    expect(events.some((e) => e.text.startsWith("Caption: “Put"))).toBe(true);
    expect([...events].sort((a, b) => a.atMs - b.atMs)).toEqual(events);
  });
});

describe("saving an opening", () => {
  it("the start anchor survives the saved form", () => {
    const p = built(talk(), choiceFor(talk(), "command")).project;
    const r = parseDocument(JSON.parse(JSON.stringify(serializeDocument(p))));
    expect(r.ok && r.project.sfx![0]!.anchor).toEqual({ on: "start" });
  });
  it("parseOpeningChoice accepts a choice and nothing else", () => {
    const { clipId, firstTokenId, lastTokenId } = suggestOpenings(talk()).object!.line;
    const c: OpeningChoice = { kind: "object", line: { clipId, firstTokenId, lastTokenId }, punch: true, sound: true, brollAssetId: "v" };
    expect(parseOpeningChoice(JSON.parse(JSON.stringify(c)))).toEqual(c);
    for (const bad of [null, [], "x", {}, { kind: "other", line: c.line }, { kind: "command" }, { kind: "command", line: { ...c.line, clipId: 5 } }, { ...c, sound: "yes" }, { ...c, brollAssetId: "" }]) {
      expect(parseOpeningChoice(bad)).toBeNull();
    }
  });
});

describe("property: an opening is one reversible edit", () => {
  it("keeps every word and its time, stays valid, and Undo gives the original back exactly", () => {
    const sentence = fc.constantFrom("Put it down now.", "This is the thing.", "I saved 3 hours.", "Why does this happen?", "We talk about work.", "Stop doing that.");
    let checked = 0;
    fc.assert(fc.property(
      fc.array(fc.tuple(sentence, fc.integer({ min: 0, max: 900 })), { minLength: 2, maxLength: 7 }),
      fc.array(fc.nat(40), { maxLength: 4 }),
      fc.nat(20), fc.constantFrom(...OPENING_KINDS), fc.boolean(), fc.boolean(), fc.boolean(),
      (parts, cuts, which, kind, punch, sound, broll) => {
        const base = speech(parts.flatMap(([text, gap]) => [...S(text), gap]));
        const words = base.tokens.filter((t) => t.kind === "word");
        const p = removeTokens(base, "c1", [...new Set(cuts.map((i) => words[i % words.length]!.id))]);
        const lines = openingLines(p);
        if (!lines.length) return;
        const before = JSON.stringify(p);
        const r = buildOpening(p, { kind, line: lines[which % lines.length]!, punch, sound, ...(broll ? { brollAssetId: "v" } : {}) });
        expect(JSON.stringify(p)).toBe(before);
        if (!r.ok || !r.changed) return;
        checked++;
        expect([...playedWords(r.project)].sort()).toEqual([...playedWords(p)].sort());
        expect(r.project.tokens).toEqual(p.tokens);
        expect(captionSyncProblems(r.project)).toEqual([]);
        expect(parseDocument(JSON.parse(JSON.stringify(serializeDocument(r.project)))).ok).toBe(true);
        const used = commit(createHistory(p), r.project);
        expect(canUndo(used)).toBe(true);
        const back = undo(used);
        expect(canUndo(back)).toBe(false);
        expect({ ...back.present, version: p.version }).toEqual(p);
      },
    ), { numRuns: 300 });
    expect(checked).toBeGreaterThan(100);
  });
});

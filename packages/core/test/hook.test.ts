import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { acceptHook, applyDraft, captionSyncProblems, createTimeMap, removeTokens, suggestHooks, type Project } from "../src";
import { S, speech } from "./speech";

const talk = () => speech([
  ...S("Hi everyone, welcome back."), 400,
  ...S("Today I want to talk about editing."), 400,
  ...S("Why do most videos lose people in three seconds?"), 400,
  ...S("Never start with a long intro."), 400,
  ...S("It is easy to fix."),
]);
const words = (p: Project) => createTimeMap(p).segments.map((s) => [s.srcStart, s.srcEnd] as const);
const playedWords = (p: Project) => p.sequence.flatMap((c) => {
  const a = p.tokens.findIndex((t) => t.id === c.firstTokenId), b = p.tokens.findIndex((t) => t.id === c.lastTokenId);
  const cut = new Set(c.removed);
  return p.tokens.slice(a, b + 1).filter((t) => t.kind === "word" && !cut.has(t.id)).map((t) => t.id);
});

describe("suggestHooks", () => {
  it("offers a question first, then a strong word, and never the opening sentence", () => {
    const h = suggestHooks(talk());
    expect(h.map((x) => [x.kind, x.text])).toEqual([
      ["question", "Why do most videos lose people in three seconds?"],
      ["claim", "Never start with a long intro."],
    ]);
    expect(h[0]!.why).toMatch(/question/);
    expect(h[1]!.why).toMatch(/never/);
  });
  it("finds numbers, and respects the length limits", () => {
    const p = speech([...S("Welcome to the show."), 300, ...S("I made 3 videos."), 300, ...S("Hi."), 300, ...S("Why?")]);
    expect(suggestHooks(p).map((x) => x.kind)).toEqual(["number"]); // "Hi." and "Why?" are under three words
  });
  it("does not offer a sentence that takes more than seven seconds", () => {
    const long = Array.from({ length: 14 }, () => "wonderful"); // about 8 s
    long[13] += "?";
    expect(suggestHooks(speech([...S("Welcome to the show."), 300, ...long]))).toEqual([]);
    const short = long.slice(0, 9); // about 5 s
    short[8] += "?";
    expect(suggestHooks(speech([...S("Welcome to the show."), 300, ...short])).map((x) => x.kind)).toEqual(["question"]);
  });
  it("skips rejected lines and never shows the same line twice", () => {
    const p = talk();
    const first = suggestHooks(p);
    const next = suggestHooks(p, new Set([first[0]!.id]));
    expect(next.map((x) => x.id)).toEqual([first[1]!.id]);
    expect(suggestHooks(p, new Set(first.map((x) => x.id)))).toEqual([]);
  });
  it("ignores words that were cut and offers nothing for an empty or plain project", () => {
    expect(suggestHooks({ ...talk(), sequence: [] })).toEqual([]);
    expect(suggestHooks(speech([...S("This is a plain sentence about nothing special."), 300, ...S("Another plain sentence here today.")]))).toEqual([]);
    const p = talk();
    const q = suggestHooks(p)[0]!;
    // cutting the question mark word leaves a sentence that no longer ends in one
    const cut = removeTokens(p, "c1", [q.lastTokenId]);
    expect(suggestHooks(cut).some((x) => x.id === q.id && x.kind === "question")).toBe(false);
  });
});

describe("acceptHook", () => {
  it("moves the line to the start; every word keeps its time and the captions stay locked", () => {
    const p = talk();
    const h = suggestHooks(p)[0]!;
    const r = acceptHook(p, h);
    expect(r.changed).toBe(true);
    const q = r.project;
    expect(q.sequence).toHaveLength(3);
    expect(q.sequence[0]!.id).toBe(r.hookClipId);
    expect(q.sequence[0]!.firstTokenId).toBe(h.firstTokenId);
    expect(q.sequence[0]!.lastTokenId).toBe(h.lastTokenId);
    expect([...playedWords(q)].sort()).toEqual([...playedWords(p)].sort());
    expect(captionSyncProblems(q)).toEqual([]);
    expect(createTimeMap(q).duration).toBe(createTimeMap(p).duration);
    // the sentence itself plays as one piece, exactly as before
    expect(words(q)[0]).toEqual([h.srcMs, h.srcMs + h.durationMs].map((x, i) => (i === 0 ? x : createTimeMap(q).segments[0]!.srcEnd)));
  });
  it("works on a drafted project: pauses shortened by clean-up are split exactly and shortened again at the new edges", () => {
    const raw = speech([...S("Hi everyone, welcome back."), 700, "um", 700, ...S("Today we talk about editing."), 1500, ...S("Why do videos lose people early?"), 1500, ...S("Never start with a long intro.")]);
    const p = applyDraft(raw, "a", { kind: "tall" }).project;
    const tight = p.sequence.flatMap((c) => c.tightened ?? []);
    expect(tight.length).toBeGreaterThan(0);
    const offered = suggestHooks(p, new Set(), 5);
    expect(offered.map((x) => x.kind)).toEqual(["question", "claim"]);
    for (const h of offered) {
      const r = acceptHook(p, h);
      expect(r.changed, h.text).toBe(true);
      expect([...playedWords(r.project)].sort()).toEqual([...playedWords(p)].sort());
      expect(captionSyncProblems(r.project)).toEqual([]);
      expect(r.project.sequence.flatMap((c) => c.tightened ?? []).sort()).toEqual([...tight].sort()); // every shortened pause is still shortened
      expect(createTimeMap(r.project).duration).toBeLessThan(createTimeMap(raw).duration);
      expect(createTimeMap(r.project).duration).toBeGreaterThan(createTimeMap(p).duration - 600); // at most the lead-in at the new edges is lost
    }
  });
  it("works for the last line of a clip (one split) and refuses what is already first", () => {
    const p = talk();
    const last = suggestHooks(p, new Set(), 9).find((x) => x.text.startsWith("Never"))!;
    expect(acceptHook(p, last).changed).toBe(true);
    const first = p.sequence[0]!;
    const r = acceptHook(p, { clipId: first.id, firstTokenId: first.firstTokenId, lastTokenId: first.lastTokenId });
    expect(r).toMatchObject({ changed: false, note: "already_first" });
    expect(r.project).toBe(p);
    expect(acceptHook(p, { clipId: "nope", firstTokenId: "x", lastTokenId: "y" })).toMatchObject({ changed: false, note: "unknown_line" });
  });
  it("property: whatever is offered can be accepted, loses no word, trims no word, and keeps cuts", () => {
    let offered = 0;
    const sentence = fc.tuple(fc.integer({ min: 2, max: 8 }), fc.constantFrom(".", "?", "!"), fc.boolean(), fc.integer({ min: 0, max: 900 }));
    fc.assert(fc.property(fc.array(sentence, { minLength: 2, maxLength: 6 }), fc.nat(40), (sentences, cutAt) => {
      const spec: Array<string | number> = [];
      sentences.forEach(([n, end, strong, pause], i) => {
        const w = Array.from({ length: n }, (_, k) => (k === 0 && strong ? "never" : `w${i}x${k}`));
        w[n - 1] += end;
        spec.push(...w, pause);
      });
      let p = speech(spec);
      const ids = p.tokens.filter((t) => t.kind === "word").map((t) => t.id);
      if (cutAt % 3 === 0) p = removeTokens(p, "c1", [ids[cutAt % ids.length]!]);
      if (cutAt % 2 === 0) p = applyDraft(p, "a", { kind: "tall" }).project; // clean-up shortens pauses: the hard case for a split
      const tight = p.sequence.flatMap((c) => c.tightened ?? []).sort();
      for (const h of suggestHooks(p, new Set(), 20)) {
        offered++;
        const r = acceptHook(p, h);
        expect(r.changed).toBe(true);
        expect([...playedWords(r.project)].sort()).toEqual([...playedWords(p)].sort());
        expect(captionSyncProblems(r.project)).toEqual([]);
        expect(r.project.sequence.flatMap((c) => c.removed).sort()).toEqual(p.sequence.flatMap((c) => c.removed).sort());
        expect(r.project.sequence[0]!.firstTokenId).toBe(h.firstTokenId);
        // Every shortened pause stays shortened. The only new ones are silences that had to move with the line.
        const now = r.project.sequence.flatMap((c) => c.tightened ?? []);
        for (const id of tight) expect(now).toContain(id);
        const added = now.filter((id) => !tight.includes(id));
        for (const id of added) expect(r.project.sequence[0]!.tightened).toContain(id);
        expect(r.shortened === true).toBe(added.length > 0);
      }
    }), { numRuns: 80 });
    expect(offered).toBeGreaterThan(50); // the property is not empty
  });
});

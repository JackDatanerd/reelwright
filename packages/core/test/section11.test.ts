import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  acceptHook, applyCleanup, applyDraft, buildOpening, captionSyncProblems, createTimeMap, cutsOf, normWord, openingLines, parseDocument,
  placeSfx, removeTokens, sentencesOf, serializeDocument, setClipSpeed, splitClip, suggestCleanup, suggestEmphasis, suggestHooks,
  suggestOpenings, type Project,
} from "../src";
import { S, speech } from "./speech";

const idOf = (p: Project, text: string) => p.tokens.find((t) => t.text === text)!.id;
const lineStarting = (p: Project, word: string) => openingLines(p).find((l) => l.text.startsWith(word))!;
const drafted = (p: Project) => applyDraft(p, "a", { kind: "tall" }).project;
const ms = (p: Project) => createTimeMap(p).duration;
/** Clips with nothing to hear: no word and no held shot. */
const silentClips = (p: Project) => p.sequence.filter((c) => {
  const a = p.tokens.findIndex((t) => t.id === c.firstTokenId), b = p.tokens.findIndex((t) => t.id === c.lastTokenId);
  return !p.tokens.slice(a, b + 1).some((t) => !c.removed.includes(t.id) && (t.kind === "word" || t.hold === true));
});

describe("moving a line never strands silence", () => {
  it("first line after a long lead-in: nothing is split off in front of it", () => {
    const p = drafted(speech([1500, ...S("Stop doing that."), 600, ...S("Then try this one.")]));
    const r = buildOpening(p, { kind: "command", line: openingLines(p)[0]!, punch: true });
    if (!r.ok) throw new Error(r.reason);
    expect(silentClips(r.project)).toEqual([]);
    expect(ms(r.project)).toBeLessThanOrEqual(ms(p));
    expect(r.changes).not.toContain("Moves the line to 0:00.");
    expect(acceptHook(p, openingLines(p)[0]!)).toMatchObject({ changed: false, note: "already_first" });
  });
  it("a cut filler and a lead-in before the first line", () => {
    const p = drafted(speech([800, "Um,", 600, ...S("Stop doing that."), 600, ...S("Then try this.")]));
    const r = buildOpening(p, { kind: "command", line: openingLines(p)[0]!, punch: true });
    if (!r.ok) throw new Error(r.reason);
    expect(silentClips(r.project)).toEqual([]);
    expect(ms(r.project)).toBeLessThanOrEqual(ms(p));
  });
  it("the last line takes its trailing silence along, shortened", () => {
    for (const tail of [3000]) {
      const raw = speech([...S("Hello there friends."), 700, ...S("Why does this happen?"), tail]);
      for (const p of [raw, drafted(raw)]) {
        const r = acceptHook(p, lineStarting(p, "Why"));
        expect(r.changed).toBe(true);
        expect(silentClips(r.project)).toEqual([]);
        expect(ms(r.project)).toBeLessThanOrEqual(ms(p));
      }
    }
  });
});

describe("a drafted line next to a cut filler can still be moved", () => {
  const cases: Record<string, Array<string | number>> = {
    "pause, filler, line": [...S("I did it."), 700, "um", 50, ...S("Why does this happen?"), 600, "Bye."],
    "line, filler, pause": [...S("I did it."), 700, ...S("Why does this happen?"), 50, "um", 700, "Okay.", 600, "Bye."],
    "pause, filler, pause, line": [...S("I did it."), 700, "um", 700, ...S("Why does this happen?"), 600, "Bye."],
  };
  for (const [name, spec] of Object.entries(cases)) {
    it(name, () => {
      const p = drafted(speech(spec));
      expect(suggestHooks(p).map((h) => h.text)).toContain("Why does this happen?");
      const r = acceptHook(p, lineStarting(p, "Why"));
      expect(r.changed).toBe(true);
      expect(captionSyncProblems(r.project)).toEqual([]);
    });
  }
});

describe("words and sentences", () => {
  it("finds contractions in the word lists", () => {
    const p = speech([...S("Welcome back friends."), 300, ...S("Don't do that again."), 300, ...S("Here's the thing friends."), 300, ...S("They can't believe it.")]);
    expect(suggestOpenings(p).command?.line.text).toBe("Don't do that again.");
    expect(suggestOpenings(p).command?.why).toContain("don't");
    expect(suggestOpenings(p).object?.line.text).toBe("Here's the thing friends.");
    expect(suggestHooks(p).map((h) => h.text)).toContain("They can't believe it.");
  });
  it("an abbreviation or a trailing off does not end a sentence", () => {
    const p = speech(S("Hello there friends. I asked Dr. Smith why it failed? So I was... never going back there."));
    expect(sentencesOf(p).map((s) => s.words.map((w) => w.text).join(" "))).toEqual(["Hello there friends.", "I asked Dr. Smith why it failed?", "So I was... never going back there."]);
    expect(sentencesOf(speech(S("So am I. Then go."))).length).toBe(2);
  });
  it("does not offer half of a sentence that a split cuts through", () => {
    const base = speech(S("Hello there everyone watching. I want to tell you why this never works for people."));
    const p = splitClip(base, "c1", idOf(base, "why"), "c2").project;
    expect(suggestHooks(p)).toEqual([]);
    expect(suggestOpenings(p)).toEqual({ command: null, result: null, object: null });
    expect(sentencesOf(p).map((s) => s.whole)).toEqual([true, false, false]);
  });
  it("measures a line as it plays, speed included", () => {
    const base = speech(["Hello", "there.", 600, "Why", "does", "everything", "keep", "happening", "to", "absolutely", "everybody", "nowadays", "friend?"]);
    const split = splitClip(base, "c1", idOf(base, "Why"), "c2").project;
    expect(suggestHooks(split)).toHaveLength(1);
    const slow = setClipSpeed(split, "c2", 50).project;
    expect(suggestHooks(slow)).toEqual([]);
    expect(lineStarting(slow, "Why").durationMs).toBeGreaterThan(lineStarting(split, "Why").durationMs * 1.9);
  });
  it("remembers a rejected line after the clips around it are split", () => {
    const p = speech(S("Hello there friends. Why is this so? Nothing else matters here. Why do they stay?"));
    const all = suggestHooks(p, new Set(), 9);
    const r = acceptHook(p, all[0]!);
    expect(suggestHooks(r.project, new Set([all[1]!.id]), 9).map((h) => h.text)).not.toContain(all[1]!.text);
  });
  it("normalises quotes and keeps vowel marks", () => {
    expect(["'stop'", "\u2018never\u2019", "word.'", "don't", "\u0915\u093f", "cafe\u0301!"].map(normWord)).toEqual(["stop", "never", "word", "don't", "\u0915\u093f", "cafe\u0301"]);
  });
  it("suggests emphasis on teens, not on contractions, titles or a word after a cut sentence end", () => {
    const base = speech(S("I left yesterday. The dog saw Dr. Smith. We ate fifteen. That's it that's all that's fine."));
    const p = removeTokens(base, "c1", [idOf(base, "yesterday.")]);
    expect(suggestEmphasis(p).map((s) => `${s.text}:${s.reason}`)).toEqual(["Smith.:name", "fifteen.:number"]);
  });
});

describe("the opening's sound and B-roll", () => {
  it("puts the riser only on the cut where the line ends", () => {
    const base = speech([...S("I finally um got results."), 600, ...S("More words here.")]);
    const p = removeTokens(base, "c1", [idOf(base, "um")]);
    const r = buildOpening(p, { kind: "result", line: openingLines(p)[0]!, sound: true });
    if (!r.ok) throw new Error(r.reason);
    const tm = createTimeMap(r.project);
    const placed = placeSfx(r.project, tm).placed;
    if (placed.length) expect(placed[0]!.atMs).toBe(tm.clipEnd(r.hookClipId));
    else expect(r.warnings).toContain("No riser: there is no cut after the line.");
    expect(cutsOf(tm, r.project).some((c) => c.at < tm.clipEnd(r.hookClipId))).toBe(true); // the internal cut is still there
  });
  it("says when it replaces B-roll already on the line", () => {
    const p = speech([...S("Welcome to the show."), 300, ...S("This glass is mine.")]);
    const one = buildOpening(p, { kind: "object", line: lineStarting(p, "This"), brollAssetId: "v1" });
    if (!one.ok) throw new Error(one.reason);
    const two = buildOpening(one.project, { kind: "object", line: openingLines(one.project)[0]!, brollAssetId: "v2" });
    expect(two.ok && two.warnings).toEqual(["This replaces the B-roll already on the line."]);
  });
});

describe("property: clean-up, then move any sentence", () => {
  const sentence = fc.tuple(fc.integer({ min: 2, max: 6 }), fc.constantFrom(".", "?", "!"));
  const noise = fc.oneof(fc.constant(null), fc.integer({ min: 210, max: 1500 }));
  const piece = fc.record({ sentence, before: noise, filler: fc.boolean(), after: noise, inside: fc.boolean() });
  it("is never refused, never strands silence, never gets longer than the lead-ins allow, loses no word", () => {
    let moved = 0;
    fc.assert(fc.property(fc.array(piece, { minLength: 2, maxLength: 6 }), noise, noise, (parts, lead, tail) => {
      const spec: Array<string | number> = lead ? [lead] : [];
      parts.forEach((x, i) => {
        if (x.before) spec.push(x.before);
        if (x.filler) spec.push("um");
        if (x.after) spec.push(x.after);
        const w = Array.from({ length: x.sentence[0] }, (_, k) => `W${i}x${k}`);
        w[w.length - 1] += x.sentence[1];
        if (x.inside) w.splice(1, 0, "uh");
        spec.push(...w);
      });
      if (tail) spec.push(tail);
      const raw = speech(spec);
      const p = applyCleanup(raw, suggestCleanup(raw));
      const words = createTimeMap(p).duration;
      for (const line of openingLines(p)) {
        const r = acceptHook(p, line);
        if (r.note === "already_first") continue;
        expect(r.note).toBeUndefined();
        moved++;
        expect(silentClips(r.project)).toEqual([]);
        expect(captionSyncProblems(r.project)).toEqual([]);
        expect(ms(r.project)).toBeLessThan(words + 600);
        expect(r.project.sequence.flatMap((c) => c.removed).sort()).toEqual(p.sequence.flatMap((c) => c.removed).sort());
        expect(parseDocument(JSON.parse(JSON.stringify(serializeDocument(r.project)))).ok).toBe(true);
      }
    }), { numRuns: 500 });
    expect(moved).toBeGreaterThan(500);
  });
});

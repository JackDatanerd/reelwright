import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  acceptHook, applyCleanup, applyDraft, buildOpening, createTimeMap, heldPauses, holdSoundPauses, openingEvents, openingLines,
  parseDocument, serializeDocument, setClipFx, suggestCleanup, suggestEmphasis, suggestHooks, suggestOpenings, type Project,
} from "../src";
import { S, speech } from "./speech";

const talk = () => speech([...S("Hello there."), 1000, ...S("Why do this?"), 1000, ...S("Because of reasons.")]);
const lineAt = (p: Project, i: number) => openingLines(p)[i]!;
/** How long the opening piece plays before its first word and after its last. */
const edges = (p: Project) => {
  const c = p.sequence[0]!;
  const t = (id: string) => p.tokens.find((x) => x.id === id)!;
  const own = createTimeMap(p).segments.filter((s) => s.clipId === c.id);
  return [t(c.firstTokenId).start - own[0]!.srcStart, own.at(-1)!.srcEnd - t(c.lastTokenId).end];
};

describe("a moved line keeps the silence beside it", () => {
  it("gives a drafted hook back the half pause on each side, so the video is no shorter", () => {
    const p = applyDraft(talk(), "a", { kind: "tall" }).project;
    const r = acceptHook(p, suggestHooks(p)[0]!);
    expect(edges(r.project)).toEqual([125, 125]);
    expect(createTimeMap(r.project).duration).toBe(createTimeMap(p).duration);
    expect(parseDocument(serializeDocument(r.project)).ok).toBe(true);
  });
  it("keeps the padding of a cut when no pause was shortened", () => {
    const p = talk();
    expect(edges(acceptHook(p, suggestHooks(p)[0]!).project)).toEqual([40, 40]);
  });
  it("does the same for a line that is split off where it stands", () => {
    const p = applyDraft(talk(), "a", { kind: "tall" }).project;
    const r = buildOpening(p, { kind: "command", line: lineAt(p, 0), punch: true });
    expect(r.ok && edges(r.project)[1]).toBe(125);
    expect(r.ok && createTimeMap(r.project).duration).toBe(createTimeMap(p).duration);
  });
  it("never reaches into another word, whatever the spacing", () => {
    fc.assert(fc.property(fc.array(fc.integer({ min: 0, max: 900 }), { minLength: 2, maxLength: 2 }), fc.boolean(), ([a, b], draft) => {
      let p = speech([...S("Hello there."), a!, ...S("Why do this?"), b!, ...S("Because of reasons.")]);
      if (draft) p = applyDraft(p, "a", { kind: "tall" }).project;
      const r = acceptHook(p, lineAt(p, 1));
      const words = p.tokens.filter((t) => t.kind === "word");
      for (const s of createTimeMap(r.project).segments.filter((x) => x.clipId === r.hookClipId)) {
        for (const w of words) {
          if (["Why", "do", "this?"].includes(w.text!)) continue; // the line's own words
          expect(Math.min(s.srcEnd, w.end) - Math.max(s.srcStart, w.start)).toBeLessThanOrEqual(0);
        }
      }
    }), { numRuns: 60 });
  });
});

describe("numbers written out", () => {
  const said = (t: string) => speech([...S("Hello there friend."), 300, ...S(t)]);
  it("count for hooks, the result opening and keywords", () => {
    for (const t of ["I made ten thousand shillings.", "We sold twenty-five units."]) {
      expect(suggestHooks(said(t)).map((h) => h.kind), t).toEqual(["number"]);
      expect(suggestOpenings(said(t)).result?.line.text, t).toBe(t);
      expect(suggestEmphasis(said(t)).some((e) => e.reason === "number"), t).toBe(true);
    }
  });
  it("do not include a lone \"one\" or a compound that is not a number", () => {
    for (const t of ["This one is mine.", "It was a one-off thing."]) expect(suggestHooks(said(t)), t).toEqual([]);
  });
});

describe("keyword suggestions", () => {
  const names = (t: string) => suggestEmphasis(speech(S(t))).filter((e) => e.reason === "name").map((e) => e.text);
  it("do not take the word after \"I.\" or \"...\" for a name", () => {
    expect(names("So am I. The idea was mine.")).toEqual([]);
    expect(names("Wait... The idea was mine.")).toEqual([]);
    expect(names("I went to Nairobi today.")).toEqual(["Nairobi"]);
  });
  it("do not offer grammar and verbal habits as repeated words", () => {
    expect(suggestEmphasis(speech(S("their these actually okay their these actually okay their these actually okay")))).toEqual([]);
  });
});

describe("the opening line is not offered again", () => {
  it("skips a reused copy of it", () => {
    const p = speech([...S("Why do this thing?"), 300, ...S("Because it works well.")]);
    const first = p.sequence[0]!;
    const q = acceptHook(p, lineAt(p, 1)).project;
    const again: Project = { ...p, sequence: [first, { ...first, id: "copy" }] };
    expect(suggestHooks(again).filter((h) => h.firstTokenId === lineAt(p, 0).firstTokenId)).toEqual([]);
    expect(Object.values(suggestOpenings(again)).filter((o) => o?.line.firstTokenId === lineAt(p, 0).firstTokenId)).toEqual([]);
    expect(q.sequence.length).toBeGreaterThan(1);
  });
});

describe("object opening", () => {
  it("is no change when that B-roll is already on the line", () => {
    const p = speech([...S("Hello there friend."), 300, ...S("This is the thing.")]);
    const a = buildOpening(p, { kind: "object", line: lineAt(p, 1), brollAssetId: "b" });
    if (!a.ok) throw new Error(a.reason);
    const b = buildOpening(a.project, { kind: "object", line: lineAt(a.project, 0), brollAssetId: "b" });
    expect(b.ok && [b.changed, b.warnings]).toEqual([false, []]);
  });
});

describe("pauses held for a sound", () => {
  const p = talk();
  const gap = p.tokens.find((t) => t.kind === "gap")!;
  const held = (text: string) => holdSoundPauses(p.tokens, [{ text, startMs: gap.start, endMs: gap.end }]).some((t) => t.hold);
  it("holds for a laugh or an unknown sound, not for a cough or background noise", () => {
    for (const t of ["(laughs)", "[applause]", "(car engine)", "(music)"]) expect(held(t), t).toBe(true);
    for (const t of ["(coughs)", "(clears throat)", "[inhales]", "(lip smack)", "(background noise)", "(footsteps)"]) expect(held(t), t).toBe(false);
  });
  it("counts the long pauses clean-up leaves alone", () => {
    const q = { ...p, tokens: holdSoundPauses(p.tokens, [{ text: "(laughs)", startMs: gap.start, endMs: gap.end }]) };
    expect(heldPauses(p)).toBe(0);
    expect(heldPauses(q)).toBe(1);
  });
});

describe("the first three seconds", () => {
  it("lists a whip-pan and triggered effects, not only a punch-in on the first line", () => {
    let p = talk();
    p = acceptHook(p, lineAt(p, 1)).project;
    p = setClipFx(p, p.sequence[0]!.id, { shake: "beat" });
    p = setClipFx(p, p.sequence[1]!.id, { whip: true, punch: true });
    p = { ...p, music: { assetId: "m", triggers: { beats: [500], hits: [] } } as never };
    const texts = openingEvents(p, []).map((e) => e.text);
    expect(texts).toEqual(expect.arrayContaining(["Shake", "Whip-pan", "Punched in"]));
  });
});

describe("clean-up on a long recording", () => {
  it("finds the same savings as it applies", () => {
    const p = speech(Array.from({ length: 300 }, (_, i) => (i % 7 === 0 ? ["um", 600] : [`w${i}`, 400])).flat() as never);
    const s = suggestCleanup(p);
    const saved = createTimeMap(p).duration - createTimeMap(applyCleanup(p, s)).duration;
    expect(saved).toBeGreaterThan(0);
    expect(suggestCleanup(applyCleanup(p, s))).toEqual([]);
  });
});

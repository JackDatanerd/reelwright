import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  buildTokens, commit, createClip, createHistory, deriveCaptions, emptyProject, mergeCaption, redo, setCaptionStyle, splitCaption, undo,
  type History, type Project,
} from "@reelwright/core";
import { CASE_MODES, PUNCTUATION_MODES, TEMPLATES, captionOptionsOf, resolveTemplate, withCase, withPunctuation, withTemplate, type CaptionStyleSetting } from "../src";

// SESSION 7 "Done when": switching templates and back keeps breaks and transcript.
// (SPEC 11 test 4: template changes keep user breaks.) Everything here goes through the real core.

const TEXT = (
  "So, I went to the market on Saturday morning. It was crowded, loud, and honestly a bit much! " +
  "Then I met Mary Wanjiku and she said: let's get some food. We ate chapati and beans for twenty five shillings. " +
  "Anyway — that was the best part of my whole week, really."
).split(" ");

/** One clip "c1" over the words above, spoken at a steady pace with a pause after every sentence end. */
function project(): Project {
  let t = 0;
  const words = TEXT.map((text) => {
    const startMs = t;
    const endMs = t + Math.max(140, [...text].length * 62);
    t = endMs + (/[.!?]$/u.test(text) ? 520 : 30);
    return { text, startMs, endMs };
  });
  const tokens = buildTokens({ assetId: "a", words, durationMs: t + 400 });
  return createClip({ ...emptyProject(), tokens }, { id: "c1", firstTokenId: tokens[0]!.id, lastTokenId: tokens[tokens.length - 1]!.id });
}

const optionsOf = (p: Project) => captionOptionsOf(resolveTemplate(p.captionStyle));
const captionsOf = (p: Project) => deriveCaptions(p, optionsOf(p));
const starts = (p: Project) => captionsOf(p).map((c) => c.firstTokenId);
const flags = (p: Project) => p.tokens.filter((t) => t.break !== undefined).map((t) => `${t.id}:${t.break}`);
const words = (p: Project) => p.tokens.filter((t) => t.kind === "word");
const switchTo = (h: History, s: CaptionStyleSetting): History => commit(h, setCaptionStyle(h.present, { ...s }));

describe("switching templates and back", () => {
  it("keeps the transcript and every break the user made, and the captions come back exactly", () => {
    let h = createHistory(project());
    const ws = words(h.present);
    // The user splits in four places and joins in two, under the default template.
    for (const i of [6, 15, 24, 33]) h = commit(h, splitCaption(h.present, "c1", ws[i]!.id, optionsOf(h.present)).project);
    for (const i of [10, 28]) h = commit(h, mergeCaption(h.present, "c1", ws[i]!.id, optionsOf(h.present)).project);
    const before = h.present;
    expect(flags(before).length).toBeGreaterThan(0);
    const captionsBefore = JSON.stringify(captionsOf(before));

    const originalStyle = normalized(before);
    let seenDifferent = 0;
    for (const id of ["first-pop", "boxed-word", "subtitle"]) {
      h = switchTo(h, withTemplate(h.present.captionStyle, id));
      // Same words, same flags, same objects: only the style changed.
      expect(h.present.tokens).toBe(before.tokens);
      expect(h.present.sequence).toBe(before.sequence);
      expect(JSON.stringify(h.present.tokens)).toBe(JSON.stringify(before.tokens));
      expect(flags(h.present)).toEqual(flags(before));
      // Every break the user forced is still a caption start in this template.
      for (const t of before.tokens) if (t.break === "force") expect(starts(h.present), `${id}: ${t.id}`).toContain(t.id);
      if (JSON.stringify(captionsOf(h.present)) !== captionsBefore) seenDifferent++;
    }
    // The test means something only if the templates really do caption this speech differently.
    expect(seenDifferent).toBeGreaterThanOrEqual(2);
    // Back where we started: the captions are what they were.
    h = switchTo(h, originalStyle);
    expect(JSON.stringify(captionsOf(h.present))).toBe(captionsBefore);
  });

  it("the full round trip first-pop -> boxed-word -> subtitle -> first-pop restores the captions of the first template", () => {
    let h = createHistory(project());
    h = switchTo(h, withTemplate(h.present.captionStyle, "first-pop"));
    const ws = words(h.present);
    h = commit(h, splitCaption(h.present, "c1", ws[8]!.id, optionsOf(h.present)).project);
    h = commit(h, splitCaption(h.present, "c1", ws[20]!.id, optionsOf(h.present)).project);
    const base = JSON.stringify(captionsOf(h.present));
    for (const id of ["boxed-word", "subtitle", "first-pop"]) h = switchTo(h, withTemplate(h.present.captionStyle, id));
    expect(JSON.stringify(captionsOf(h.present))).toBe(base);
  });

  it("a break set while one template is chosen is still there under the others", () => {
    let h = createHistory(project());
    h = switchTo(h, withTemplate(h.present.captionStyle, "boxed-word"));
    const target = words(h.present)[12]!;
    h = commit(h, splitCaption(h.present, "c1", target.id, optionsOf(h.present)).project);
    expect(target.id && flags(h.present)).toContain(`${target.id}:force`);
    for (const t of TEMPLATES) {
      h = switchTo(h, withTemplate(h.present.captionStyle, t.id));
      expect(starts(h.present), t.id).toContain(target.id);
    }
  });

  it("changing case or punctuation changes only the saved style, never words or breaks", () => {
    let h = createHistory(project());
    h = commit(h, splitCaption(h.present, "c1", words(h.present)[5]!.id, optionsOf(h.present)).project);
    const before = h.present;
    h = switchTo(h, withCase(before.captionStyle, "upper"));
    h = switchTo(h, withPunctuation(h.present.captionStyle, "strip"));
    expect(h.present.tokens).toBe(before.tokens);
    expect(words(h.present).map((t) => t.text)).toEqual(TEXT);
    expect(JSON.stringify(captionsOf(h.present))).toBe(JSON.stringify(captionsOf(before)));
  });

  it("undo and redo walk through template switches without losing the user's breaks", () => {
    let h = createHistory(project());
    h = commit(h, splitCaption(h.present, "c1", words(h.present)[9]!.id, optionsOf(h.present)).project);
    const afterSplit = h.present;
    h = switchTo(h, withTemplate(h.present.captionStyle, "first-pop"));
    h = switchTo(h, withTemplate(h.present.captionStyle, "boxed-word"));
    h = undo(h);
    expect(h.present.captionStyle).toEqual({ templateId: "first-pop" });
    h = undo(h);
    expect(h.present.captionStyle).toEqual(afterSplit.captionStyle);
    expect(JSON.stringify(h.present.tokens)).toBe(JSON.stringify(afterSplit.tokens));
    h = redo(h);
    h = redo(h);
    expect(h.present.captionStyle).toEqual({ templateId: "boxed-word" });
    expect(flags(h.present)).toEqual(flags(afterSplit));
  });
});

function normalized(p: Project): CaptionStyleSetting {
  return withTemplate(p.captionStyle, resolveTemplate(p.captionStyle).id);
}

describe("template switching (property)", () => {
  const op = fc.oneof(
    fc.record({ k: fc.constant("split" as const), i: fc.nat(TEXT.length - 1) }),
    fc.record({ k: fc.constant("merge" as const), i: fc.nat(TEXT.length - 1) }),
    fc.record({ k: fc.constant("template" as const), id: fc.constantFrom(...TEMPLATES.map((t) => t.id)) }),
    fc.record({ k: fc.constant("case" as const), v: fc.constantFrom(...CASE_MODES, null) }),
    fc.record({ k: fc.constant("punct" as const), v: fc.constantFrom(...PUNCTUATION_MODES, null) }),
  );

  it("whatever the user does, words never change, style changes never touch breaks, and forced breaks always start a caption", () => {
    fc.assert(fc.property(fc.array(op, { maxLength: 30 }), (ops) => {
      let h = createHistory(project());
      for (const o of ops) {
        const before = h.present;
        if (o.k === "split" || o.k === "merge") {
          const id = words(before)[o.i]!.id;
          h = commit(h, (o.k === "split" ? splitCaption : mergeCaption)(before, "c1", id, optionsOf(before)).project);
        } else {
          const style = o.k === "template" ? withTemplate(before.captionStyle, o.id) : o.k === "case" ? withCase(before.captionStyle, o.v) : withPunctuation(before.captionStyle, o.v);
          h = switchTo(h, style);
          expect(h.present.tokens).toBe(before.tokens);
          expect(h.present.sequence).toBe(before.sequence);
        }
        expect(words(h.present).map((t) => t.text)).toEqual(TEXT);
        const st = starts(h.present);
        for (const t of h.present.tokens) if (t.break === "force") expect(st).toContain(t.id);
        for (const t of h.present.tokens) if (t.break === "forbid" && t.id !== h.present.tokens[0]!.id) expect(st).not.toContain(t.id);
      }
      // Wherever we ended up, a trip through every template and back gives the same captions.
      const home = h.present.captionStyle;
      const homeCaptions = JSON.stringify(captionsOf(h.present));
      for (const t of TEMPLATES) h = switchTo(h, withTemplate(h.present.captionStyle, t.id));
      h = switchTo(h, normalizedStyle(home));
      expect(JSON.stringify(captionsOf(h.present))).toBe(homeCaptions);
    }), { numRuns: 120 });
  });

  it("split then join, and join then split, give back the same captions under every template, and the same flags unless one was dead", () => {
    // A "dead" flag changes nothing right now (a force on a word that starts a caption anyway). It cannot be
    // restored exactly because the display does not show it; core documents this (caption-props.test.ts). What the
    // user sees is always restored, under every template's limits.
    fc.assert(fc.property(fc.constantFrom(...TEMPLATES.map((t) => t.id)), fc.nat(TEXT.length - 1), fc.array(fc.nat(TEXT.length - 1), { maxLength: 6 }), (id, i, pre) => {
      let p = setCaptionStyle(project(), { templateId: id });
      for (const j of pre) p = splitCaption(p, "c1", words(p)[j]!.id, optionsOf(p)).project;
      const tok = words(p)[i]!.id;
      const own = p.tokens.find((t) => t.id === tok)!.break;
      // A word held in place by an earlier split's pin becomes the person's own choice once they act on it.
      const pinned = p.tokens.find((t) => t.id === tok)!.pin !== undefined;
      // A pin can outlive its purpose (a later split forces a break right before it). Join and split have no reason to
      // put such a dead pin back, so it is left out of the comparison of what is stored.
      const unflagged = (t: Project["tokens"][number]) => (({ break: _b, pin: _p, joined: _j, ...rest }) => rest)(t);
      const dead = new Set(p.tokens.filter((t) => t.pin !== undefined && starts({ ...p, tokens: p.tokens.map((x) => (x.id === t.id ? unflagged(x) : x)) }).join() === starts(p).join()).map((t) => t.id));
      const stored = (q: Project) => JSON.stringify(q.tokens.map((t) => (dead.has(t.id) ? unflagged(t) : pinned && t.id === tok ? (({ pin: _p, ...rest }) => rest)(t) : t)));
      const shown = (q: Project) => JSON.stringify(captionsOf(q).map((c) => [c.text, c.start, c.end]));
      const startsNow = starts(p).includes(tok);
      const withoutOwn = starts({ ...p, tokens: p.tokens.map((t) => (t.id === tok ? (({ break: _b, ...rest }) => rest)(t) : t)) }).includes(tok);

      const s = splitCaption(p, "c1", tok, optionsOf(p));
      if (s.changed) {
        const back = mergeCaption(s.project, "c1", tok, optionsOf(p)).project;
        expect(shown(back)).toBe(shown(p));
        if (!(own === "forbid" && !withoutOwn)) expect(stored(back)).toBe(stored(p));
      }
      const m = mergeCaption(p, "c1", tok, optionsOf(p));
      if (m.changed) {
        const back = splitCaption(m.project, "c1", tok, optionsOf(p)).project;
        expect(shown(back)).toBe(shown(p));
        if (!(own === "force" && withoutOwn)) expect(stored(back)).toBe(stored(p));
      }
      expect(startsNow || s.changed).toBe(true); // a word either starts a caption or can be split (the first word aside)
    }), { numRuns: 400 });
  });
});

function normalizedStyle(raw: unknown): CaptionStyleSetting {
  return withTemplate(raw, resolveTemplate(raw).id);
}

describe("split and join round trip (found by the property above)", () => {
  // A later split at word 49 had left word 47's pin in place; joining and splitting word 45 pinned word 46 instead.
  it("puts an earlier split's pin back where it was", () => {
    let p = setCaptionStyle(project(), { templateId: "impact-stack" });
    for (const j of [45, 49]) p = splitCaption(p, "c1", words(p)[j]!.id, optionsOf(p)).project;
    const tok = words(p)[45]!.id;
    const back = splitCaption(mergeCaption(p, "c1", tok, optionsOf(p)).project, "c1", tok, optionsOf(p)).project;
    const flags = (q: Project) => q.tokens.filter((t) => t.break !== undefined).map((t) => [t.id, t.break, t.pin ?? null]);
    expect(flags(back)).toEqual(flags(p));
  });
});

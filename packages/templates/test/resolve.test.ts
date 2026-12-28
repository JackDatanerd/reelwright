import { resolveOptions } from "@reelwright/core";
import { describe, expect, it } from "vitest";
import { DEFAULT_TEMPLATE_ID, TEMPLATES, captionOptionsOf, normalizeCaptionStyle, resolveTemplate, sameStyle, templateById, withActiveColor, withMaxWords, withCase, withPunctuation, withTemplate } from "../src";

describe("normalizeCaptionStyle (saved JSON is untrusted)", () => {
  it("an empty style, which every project had before templates, means the default template", () => {
    expect(normalizeCaptionStyle({})).toEqual({ templateId: DEFAULT_TEMPLATE_ID });
  });
  it("anything that is not a usable object means the default template", () => {
    for (const bad of [null, undefined, 5, "first-pop", true, [], [{ templateId: "first-pop" }]]) expect(normalizeCaptionStyle(bad)).toEqual({ templateId: DEFAULT_TEMPLATE_ID });
  });
  it("an unknown or odd template id means the default template", () => {
    for (const id of ["nope", "", 5, null, {}, ["first-pop"], "__proto__", "constructor", "toString", "FIRST-POP"]) expect(normalizeCaptionStyle({ templateId: id }).templateId).toBe(DEFAULT_TEMPLATE_ID);
  });
  it("keeps a known template and valid case and punctuation, and drops invalid ones and anything else", () => {
    expect(normalizeCaptionStyle({ templateId: "first-pop", case: "lower", punctuation: "strip", extra: 1, fill: "#ff0000" })).toEqual({ templateId: "first-pop", case: "lower", punctuation: "strip" });
    expect(normalizeCaptionStyle({ templateId: "boxed-word", case: "shout", punctuation: 3 })).toEqual({ templateId: "boxed-word" });
  });
  it("cannot be tricked by a polluted object", () => {
    const evil = JSON.parse('{"templateId":"subtitle","__proto__":{"case":"upper"},"constructor":{"prototype":{"case":"upper"}}}');
    expect(normalizeCaptionStyle(evil)).toEqual({ templateId: "subtitle" });
    expect(({} as Record<string, unknown>).case).toBeUndefined();
  });
});

describe("resolveTemplate", () => {
  it("gives the chosen template with the user's case and punctuation on top", () => {
    const t = resolveTemplate({ templateId: "first-pop", case: "title", punctuation: "keep" });
    expect(t.id).toBe("first-pop");
    expect(t.text).toEqual({ case: "title", punctuation: "keep" });
    expect(t.font).toEqual(templateById("first-pop")!.font);
  });
  it("without a choice it uses what the template itself says", () => {
    for (const base of TEMPLATES) expect(resolveTemplate({ templateId: base.id }).text).toEqual(base.text);
  });
  it("hands out copies: changing one never changes the built-in template or the next caller's", () => {
    const a = resolveTemplate({ templateId: "first-pop" });
    (a.font as { px: number }).px = 1;
    (a.limits as { maxWords: number }).maxWords = 99;
    (a.safeZone as { top: number }).top = 0.9;
    (a.text as { case: string }).case = "lower";
    const b = resolveTemplate({ templateId: "first-pop" });
    expect(b.font.px).toBe(84);
    expect(b.limits.maxWords).toBe(4);
    expect(b.safeZone.top).toBe(0.12);
    expect(b.text.case).toBe("upper");
    expect(templateById("first-pop")!.font.px).toBe(84);
  });
  it("never throws on garbage", () => {
    for (const bad of [undefined, null, 1, "x", [], { templateId: {} }]) expect(resolveTemplate(bad).id).toBe(DEFAULT_TEMPLATE_ID);
  });
});

describe("changing the setting", () => {
  it("withTemplate keeps the user's case and punctuation choices", () => {
    const s = withTemplate({ templateId: "subtitle", case: "upper", punctuation: "strip" }, "boxed-word");
    expect(s).toEqual({ templateId: "boxed-word", case: "upper", punctuation: "strip" });
  });
  it("withTemplate with an unknown id falls back to the default rather than saving a broken id", () => {
    expect(withTemplate({ templateId: "first-pop" }, "nope").templateId).toBe(DEFAULT_TEMPLATE_ID);
  });
  it("withCase and withPunctuation set a choice, and null goes back to the template's own", () => {
    const a = withCase({ templateId: "first-pop" }, "lower");
    expect(a).toEqual({ templateId: "first-pop", case: "lower" });
    expect(withCase(a, null)).toEqual({ templateId: "first-pop" });
    const b = withPunctuation(a, "trim_end");
    expect(b).toEqual({ templateId: "first-pop", case: "lower", punctuation: "trim_end" });
    expect(withPunctuation(b, null)).toEqual({ templateId: "first-pop", case: "lower" });
  });
  it("does not change the setting it was given", () => {
    const s = { templateId: "first-pop", case: "lower" };
    withTemplate(s, "subtitle"); withCase(s, null); withPunctuation(s, "strip");
    expect(s).toEqual({ templateId: "first-pop", case: "lower" });
  });
  it("never puts anything but the three known keys in the saved style", () => {
    const s = withPunctuation(withCase(withTemplate({ junk: 1, templateId: "x" }, "first-pop"), "upper"), "strip");
    expect(Object.keys(s).sort()).toEqual(["case", "punctuation", "templateId"]);
  });
});

describe("captionOptionsOf", () => {
  it("hands the template's limits to the chunker", () => {
    expect(captionOptionsOf(resolveTemplate({ templateId: "first-pop" }))).toEqual({ maxWords: 4, maxChars: 24, maxDurationMs: 2400, idealChars: 16 });
  });
  it("Subtitle, the default, has exactly the limits the chunker used before templates existed, so old projects keep their captions", () => {
    const old = resolveOptions();
    const o = captionOptionsOf(resolveTemplate({}));
    expect(o).toEqual({ maxWords: old.maxWords, maxChars: old.maxChars, maxDurationMs: old.maxDurationMs, idealChars: old.idealChars });
  });
});

describe("sameStyle", () => {
  it("treats an empty style and an explicit default as the same, so picking what is already shown is not an edit", () => {
    expect(sameStyle({}, { templateId: DEFAULT_TEMPLATE_ID })).toBe(true);
    expect(sameStyle({ templateId: "nope" }, {})).toBe(true);
    expect(sameStyle({ templateId: "first-pop", case: "upper" }, { case: "upper", templateId: "first-pop" })).toBe(true);
  });
  it("notices any real difference", () => {
    expect(sameStyle({}, { templateId: "first-pop" })).toBe(false);
    expect(sameStyle({ templateId: "first-pop" }, { templateId: "first-pop", case: "upper" })).toBe(false);
    expect(sameStyle({ templateId: "first-pop", punctuation: "keep" }, { templateId: "first-pop", punctuation: "strip" })).toBe(false);
  });
});

describe("words per caption and the active word colour", () => {
  const base = TEMPLATES.find((t) => t.activeWord.mode !== "none")!;
  const set = (maxWords: number | null, color: string | null) => withActiveColor(withMaxWords({ templateId: base.id }, maxWords), color);
  it("change the limit and the colour, and can be taken back", () => {
    const t = resolveTemplate(set(2, "#ffd60a"));
    expect(t.limits.maxWords).toBe(2);
    expect(JSON.stringify(t.activeWord)).toContain("#ffd60a");
    expect(resolveTemplate(set(null, null))).toEqual(resolveTemplate({ templateId: base.id }));
    expect(sameStyle(set(2, null), set(3, null))).toBe(false);
    expect(sameStyle(set(2, "#ffd60a"), set(2, "#ffd60a"))).toBe(true);
  });
  it("ignore saved values that are not usable", () => {
    const n = normalizeCaptionStyle({ templateId: base.id, maxWords: 4000, activeColor: "url(x)" });
    expect(n.activeColor).toBeUndefined();
    expect(n.maxWords === undefined || n.maxWords <= 8).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import { chunkWords, deriveCaptions, isSentenceEnd, joinsName, joinsNumber, mergeCaption, normWord, resolveOptions, splitCaption, type CaptionOptions } from "../src";
import { S, speech, texts } from "./speech";

const caps = (spec: Array<string | number>, o?: Parameters<typeof deriveCaptions>[1]) => deriveCaptions(speech(spec), o);

describe("intelligent breaks: where captions are allowed to break", () => {
  it("does not end a caption on 'the' or 'to' when a better break exists", () => {
    const c = caps(S("we decided to build the product for the people who really need it"));
    expect(texts(c)).toEqual(["we decided to build the product", "for the people", "who really need it"]);
  });

  it("prefers a pause to an arbitrary word count", () => {
    const c = caps([...S("dogs chase cats"), 250, ...S("birds sing songs loudly today")]);
    expect(texts(c)).toEqual(["dogs chase cats", "birds sing songs loudly today"]);
  });

  it("prefers a comma", () => {
    const c = caps(S("honestly speaking, nobody expected those numbers to climb so quickly"));
    expect(c[0]!.text).toBe("honestly speaking,");
  });

  it("starts a new caption before a conjunction rather than after it", () => {
    const c = caps(S("the rent went up again and nobody could afford staying anymore"));
    expect(texts(c).some((t) => t.startsWith("and "))).toBe(true);
    expect(texts(c).some((t) => t.endsWith(" and"))).toBe(false);
  });

  it("keeps numbers and names together", () => {
    const c = texts(caps(S("In 2024 John Smith raised twenty five thousand dollars from Nairobi County Council for the project")));
    expect(c.find((t) => t.includes("twenty"))).toContain("twenty five thousand dollars");
    expect(c.find((t) => t.includes("John"))).toContain("John Smith");
    expect(c.find((t) => t.includes("Nairobi"))).toContain("Nairobi County Council");
  });

  it("does not leave a lone short word when the limit splits a sentence", () => {
    const c = texts(caps(S("everyone loved the new design of the app too")));
    expect(c).not.toContain("too");
  });

  it("never exceeds the template limits when nothing forbids a break", () => {
    const o = { maxWords: 3, maxChars: 18, maxDurationMs: 1500 };
    for (const c of caps(S("this is a long unpunctuated run of ordinary words that must be broken up by the limits alone"), o)) {
      expect(c.tokenIds.length).toBeLessThanOrEqual(3);
      expect(c.text.length).toBeLessThanOrEqual(18);
      expect(c.wordEnd - c.start).toBeLessThanOrEqual(1500);
    }
  });

  it("handles Swahili connectors: no caption ends on 'kwa' or 'ya'", () => {
    const c = texts(caps(S("Habari za asubuhi na karibuni kwenye video yangu leo tutazungumza kuhusu biashara ndogo ndogo na jinsi ya kuanza")));
    for (const t of c) expect(/\s(kwa|ya|wa|za|kwenye)$/.test(t)).toBe(false);
    expect(c.some((t) => t.startsWith("na "))).toBe(true);
  });
});

describe("hard breaks (priorities 1 to 3)", () => {
  it("always breaks after sentence punctuation, and says why", () => {
    const c = caps(S("Yes. I know. But that is not the point."));
    expect(texts(c)).toEqual(["Yes.", "I know.", "But that is not the point."]);
    expect(c.map((x) => x.startReason)).toEqual(["clip_start", "sentence_end", "sentence_end"]);
  });

  it("is not fooled by abbreviations, initials, decimals or ellipses", () => {
    expect(isSentenceEnd("Dr.")).toBe(false);
    expect(isSentenceEnd("J.")).toBe(false);
    expect(isSentenceEnd("e.g.")).toBe(false);
    expect(isSentenceEnd("3.5")).toBe(false);
    expect(isSentenceEnd("well...")).toBe(false);
    expect(isSentenceEnd("done.")).toBe(true);
    expect(isSentenceEnd('"done."')).toBe(true);
    expect(isSentenceEnd("really?!")).toBe(true);
  });

  it("breaks on a pause over 350 ms but not on exactly 350", () => {
    const over = caps([...S("so today I"), 351, ...S("want to talk")]);
    expect(over.map((c) => c.startReason)).toEqual(["clip_start", "pause"]);
    const exact = caps([...S("so today I"), 350, ...S("want to talk")]);
    expect(exact).toHaveLength(1);
  });

  it("honours a changed pause threshold", () => {
    const c = caps([...S("so today I"), 300, ...S("want to talk")], { pauseBreakMs: 250 });
    expect(c).toHaveLength(2);
  });
});

describe("lexicon helpers", () => {
  it("normalises words", () => {
    expect(normWord("Hello,")).toBe("hello");
    expect(normWord("\u201CIt\u2019s\u201D")).toBe("it's");
    expect(normWord("\u2014")).toBe("");
  });
  it("recognises numbers and names", () => {
    expect(joinsNumber("twenty", "five")).toBe(true);
    expect(joinsNumber("$", "5,000")).toBe(true);
    expect(joinsNumber("10", "percent")).toBe(true);
    expect(joinsNumber("ten", "dogs")).toBe(false);
    expect(joinsName("John", "Smith")).toBe(true);
    expect(joinsName("The", "Smith")).toBe(false);
    expect(joinsName("I", "Smith")).toBe(false);
    expect(joinsName("Smith,", "Jones")).toBe(false);
  });
});

describe("user flags beat everything", () => {
  it("forbid removes a sentence break and a pause break", () => {
    const base = speech([...S("Yes. I know."), 600, ...S("so there")]);
    expect(deriveCaptions(base)).toHaveLength(3);
    let p = base;
    p = { ...p, tokens: p.tokens.map((t) => (t.id === "a-w1" || t.id === "a-w3" ? { ...t, break: "forbid" as const } : t)) };
    expect(deriveCaptions(p)).toHaveLength(1);
  });

  it("forbid may exceed a limit when it leaves no other choice", () => {
    const base = speech(S("alpha beta gamma delta"));
    const p = { ...base, tokens: base.tokens.map((t) => (t.kind === "word" && t.id !== "a-w0" ? { ...t, break: "forbid" as const } : t)) };
    const c = deriveCaptions(p, { maxWords: 2 });
    expect(c).toHaveLength(1);
    expect(c[0]!.tokenIds).toHaveLength(4);
  });

  it("split and merge are visible in the derived captions", () => {
    const p = speech(S("one two three"));
    const s = splitCaption(p, "c1", "a-w2");
    expect(texts(deriveCaptions(s.project))).toEqual(["one two", "three"]);
    const m = mergeCaption(s.project, "c1", "a-w2");
    expect(texts(deriveCaptions(m.project))).toEqual(["one two three"]);
  });
});

// One minimal case per cost term. Each was found by searching for an input where switching that
// term off changes the result, so each test fails if its rule is removed (checked by mutation).
describe("each readability rule is decisive on a minimal case", () => {
  const lines = (texts: string[], o: CaptionOptions): string[] => {
    const words = texts.map((text, i) => ({ text, start: i * 100, end: i * 100 + 90 }));
    const opts = resolveOptions({ maxDurationMs: 100000, ...o });
    const starts = chunkWords(words, opts).map((x) => x.index);
    return starts.map((a, k) => texts.slice(a, starts[k + 1] ?? texts.length).join(" "));
  };

  it("never ends a caption on a function word ('to') when it can avoid it", () => {
    const l = lines(["ffff", "to", "eeee", "ffff"], { maxChars: 19, maxWords: 3, idealChars: 10 });
    expect(l).toEqual(["ffff to eeee", "ffff"]);
    expect(l.some((x) => x.endsWith(" to"))).toBe(false);
  });
  it("avoids starting a caption with 'of' or 'to', which attach to the word before", () => {
    const l = lines(["aaaa", "eeee", "of", "aaaa"], { maxChars: 25, maxWords: 3, idealChars: 14 });
    expect(l.some((x) => x.startsWith("of "))).toBe(false);
  });
  it("avoids starting a caption with a clitic such as 's", () => {
    const l = lines(["bbbb", "cccc", "'s", "dddd"], { maxChars: 7, maxWords: 4, idealChars: 14 });
    expect(l.some((x) => x.startsWith("'s"))).toBe(false);
  });
  it("keeps a spelled-out number together", () => {
    const l = lines(["cccc", "five", "five", "dddd"], { maxChars: 14, maxWords: 7, idealChars: 13 });
    expect(l.some((x) => x.includes("five five"))).toBe(true);
  });
  it("prefers evenly sized captions when the limits force a split", () => {
    expect(lines(["ffff", "eeee", "dddd", "gg"], { maxChars: 14, maxWords: 3, idealChars: 13 })).toEqual(["ffff eeee", "dddd gg"]);
  });
  it("does not leave a lone short word", () => {
    const l = lines(["I", "I", "gggggggggg", "go"], { maxChars: 32, maxWords: 3, idealChars: 16 });
    expect(l).not.toContain("go");
  });
});

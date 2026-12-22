import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CASE_MODES, PUNCTUATION_MODES, applyCase, displayWords } from "../src";

const show = (words: string[], c: "as_typed" | "upper" | "lower" | "title" = "as_typed", punctuation: "keep" | "strip" | "trim_end" = "keep") => displayWords(words, { case: c, punctuation });

describe("applyCase", () => {
  it("handles each mode", () => {
    expect(applyCase("Hello wOrld", "as_typed")).toBe("Hello wOrld");
    expect(applyCase("Hello", "upper")).toBe("HELLO");
    expect(applyCase("Hello", "lower")).toBe("hello");
    expect(applyCase("hello", "title")).toBe("Hello");
  });
  it("title capitalises only the first letter and leaves the rest as typed", () => {
    expect(applyCase("iPhone", "title")).toBe("IPhone");
    expect(applyCase("NASA", "title")).toBe("NASA");
  });
  it("title skips leading marks and digits-only words are left alone", () => {
    expect(applyCase("(hello", "title")).toBe("(Hello");
    expect(applyCase("\"quoted\"", "title")).toBe("\"Quoted\"");
    expect(applyCase("$5", "title")).toBe("$5");
    expect(applyCase("", "title")).toBe("");
  });
  it("works for letters outside ASCII", () => {
    expect(applyCase("élan", "title")).toBe("Élan");
    expect(applyCase("élan", "upper")).toBe("ÉLAN");
    expect(applyCase("ÉLAN", "lower")).toBe("élan");
  });
  it("is not affected by the computer's language (Turkish i)", () => {
    expect(applyCase("iii", "upper")).toBe("III");
  });
});

describe("displayWords: punctuation", () => {
  it("keep changes nothing", () => expect(show(["Hello,", "world."])).toEqual(["Hello,", "world."]));
  it("strip removes marks at the edges of every word", () => {
    expect(show(["Hello,", "(wow!)", "\"quoted\"", "really?!", "“smart”", "wait…", "«salut»"], "as_typed", "strip")).toEqual(["Hello", "wow", "quoted", "really", "smart", "wait", "salut"]);
  });
  it("strip keeps what is inside a word and what carries meaning at its edges", () => {
    expect(show(["don't", "ng'ombe", "3.5", "5,000,", "$5.", "100%", "-5", "well-known", "#1", "@sam", "U.S."], "as_typed", "strip")).toEqual(["don't", "ng'ombe", "3.5", "5,000", "$5", "100%", "-5", "well-known", "#1", "@sam", "U.S"]);
  });
  it("strip removes a word that was only punctuation (an empty string stays in its place)", () => {
    expect(show(["so", "—", "yes", "..."], "as_typed", "strip")).toEqual(["so", "", "yes", ""]);
  });
  it("trim_end takes . , ; : … off the end of the caption only, and keeps ? and !", () => {
    expect(show(["so,", "well,", "done."], "as_typed", "trim_end")).toEqual(["so,", "well,", "done"]);
    expect(show(["really", "now?"], "as_typed", "trim_end")).toEqual(["really", "now?"]);
    expect(show(["stop!"], "as_typed", "trim_end")).toEqual(["stop!"]);
    expect(show(["wait", "for", "it..."], "as_typed", "trim_end")).toEqual(["wait", "for", "it"]);
    expect(show(["he", "said", "yes.\""], "as_typed", "trim_end")).toEqual(["he", "said", "yes\""]);
  });
  it("trim_end removes a run of marks even when a closing quote hides some of them", () => {
    expect(show([".'…"], "as_typed", "trim_end")).toEqual(["'"]);
  });
  it("trim_end looks past a last word that is only punctuation", () => {
    expect(show(["so,", "well,", "…"], "as_typed", "trim_end")).toEqual(["so,", "well", ""]);
  });
  it("applies punctuation first and then case", () => {
    expect(show(["hello,", "world."], "upper", "strip")).toEqual(["HELLO", "WORLD"]);
    expect(show(["\"hello\"", "world"], "title", "strip")).toEqual(["Hello", "World"]);
  });
  it("does not change the list it was given", () => {
    const input = ["Hello,", "world."];
    const copy = [...input];
    show(input, "upper", "strip");
    expect(input).toEqual(copy);
  });
  it("copes with no words", () => expect(show([], "upper", "trim_end")).toEqual([]));
});

describe("displayWords (property)", () => {
  const word = fc.stringOf(fc.constantFrom(..."abcXYZé'’.,;:!?…\"“”()-—$%0123456789"), { minLength: 0, maxLength: 12 });
  const words = fc.array(word, { maxLength: 8 });
  const modes = fc.record({
    case: fc.constantFrom(...CASE_MODES),
    punctuation: fc.constantFrom(...PUNCTUATION_MODES),
  });
  it("never changes how many words there are", () => {
    fc.assert(fc.property(words, modes, (ws, m) => { expect(displayWords(ws, m)).toHaveLength(ws.length); }), { numRuns: 400 });
  });
  it("only ever removes characters or changes their case: letters and digits inside words survive", () => {
    fc.assert(fc.property(words, fc.constantFrom(...PUNCTUATION_MODES), (ws, punctuation) => {
      const out = displayWords(ws, { case: "as_typed", punctuation });
      ws.forEach((w, i) => {
        const o = out[i]!;
        // The shown word is the original with some marks removed: its characters are a subsequence of the original's.
        let at = 0;
        for (const ch of o) { at = w.indexOf(ch, at) + 1; expect(at, `${o} from ${w}`).toBeGreaterThan(0); }
        expect([...o].filter((c) => /[\p{L}\p{N}]/u.test(c))).toEqual([...w].filter((c) => /[\p{L}\p{N}]/u.test(c)));
      });
    }), { numRuns: 400 });
  });
  it("is idempotent: showing already-shown words changes nothing more", () => {
    fc.assert(fc.property(words, modes, (ws, m) => {
      const once = displayWords(ws, m);
      expect(displayWords(once, m)).toEqual(once);
    }), { numRuns: 400 });
  });
  it("keep with as_typed is the identity", () => {
    fc.assert(fc.property(words, (ws) => { expect(displayWords(ws, { case: "as_typed", punctuation: "keep" })).toEqual(ws); }), { numRuns: 200 });
  });
});

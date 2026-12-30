import { describe, expect, it } from "vitest";
import * as C from "../src";

const tokens = (assetId: string) =>
  C.transcriptTokens({ assetId, words: ["one", "two", "three", "four", "five", "six"].map((text, i) => ({ text, startMs: i * 900, endMs: i * 900 + 400 })), durationMs: 5800 });
const base = () => C.addTranscript(C.addTranscript(C.emptyProject(), "a", tokens("a")).project, "b", tokens("b")).project;
/** The saved form, as plain JSON a test can spoil. */
const saved = (p: C.Project): any => JSON.parse(JSON.stringify(C.serializeDocument(p))); // eslint-disable-line @typescript-eslint/no-explicit-any
const repair = (d: unknown) => {
  expect(C.parseDocument(d).ok).toBe(false);
  return C.salvageDocument(d)!;
};

describe("a repair says everything it leaves out", () => {
  it.each([
    ["removed", "cuts on 1 line"], ["tightened", "shortened pauses on 1 line"],
  ])("a line's %s list that is not a list, or names nothing", (key, said) => {
    for (const bad of ["gone", ["no-such-word"], [7]]) {
      const d = saved(base());
      d.project.sequence[0][key] = bad;
      expect(repair(d).lost).toContain(said);
    }
  });

  it.each([
    ["overlays", "the B-roll"], ["sfx", "the sound effects"], ["excluded", "part of the list of videos left out of the script"],
  ])("%s that is not a list", (key, said) => {
    const d = saved(base());
    d.project[key] = { broken: true };
    d.project.tokens[0].start = -1; // for the fields the reader lets pass, something that makes the file unreadable
    expect(repair(d).lost).toContain(said);
  });

  it("does not report a cut whose word it already reported", () => {
    const d = saved(base());
    d.project.sequence[0].removed = [d.project.tokens[1].id];
    d.project.tokens[1].start = -1;
    expect(repair(d).lost).toEqual(["1 word or pause"]);
  });
});

describe("a repair keeps what is sound beside what is not", () => {
  it("keeps a word's other settings", () => {
    const d = saved(base());
    Object.assign(d.project.tokens[0], { pin: 7, captionHidden: true, emphasis: true });
    const out = repair(d);
    expect(out.lost).toEqual(["caption settings on 1 word"]);
    expect(out.project.tokens[0]).toMatchObject({ captionHidden: true, emphasis: true });
  });

  it("keeps a line's other effects", () => {
    const d = saved(base());
    d.project.sequence[0].fx = { punch: true, whip: 5 };
    const out = repair(d);
    expect(out.lost).toEqual(["settings on 1 line"]);
    expect(out.project.sequence[0]!.fx).toEqual({ punch: true });
  });

  it("keeps the post text when one hashtag or the title is too long", () => {
    const d = saved(base());
    d.project.publish = { title: "T".repeat(C.PUBLISH_LIMITS.titleChars + 5), caption: "hello", hashtags: ["ok", "x".repeat(500)], coverTitle: true };
    const out = repair(d);
    expect(out.lost).toEqual(["the end of the title", "1 hashtag"]);
    expect(out.project.publish).toEqual({ title: "T".repeat(C.PUBLISH_LIMITS.titleChars), caption: "hello", hashtags: ["ok"], coverTitle: true });
  });

  it("keeps the other brand colours and the end card", () => {
    const d = saved(base());
    d.project.brand = { colors: { text: "red", accent: "#FF0000" }, endCard: { lines: ["Follow"], ms: 999_999 } };
    const out = repair(d);
    expect(out.lost).toEqual(["part of the brand"]);
    expect(out.project.brand).toEqual({ colors: { accent: "#ff0000" }, endCard: { lines: ["Follow"], ms: C.BRAND_LIMITS.maxMs } });
  });
});

it("cleans a line label the same way before and after a save", () => {
  for (const hidden of ["\u0000", "\ud800"]) {
    const p = C.setLabels(base(), { "clip-a": `a ${hidden} b` }).project;
    expect(p.sequence[0]!.label).toBe("a b");
    const read = C.parseDocument(saved(p));
    expect(read.ok && read.project.sequence[0]!.label).toBe("a b");
  }
});

it("makes no Undo step of changes that cancel out", () => {
  const h = C.createHistory(base());
  const marked = C.setEmphasis(h.present, [h.present.tokens[0]!.id], true);
  const back = C.setEmphasis(marked, [h.present.tokens[0]!.id], false);
  expect(back).not.toBe(h.present);
  expect(C.commit(h, { ...back, version: 9 })).toBe(h);
});

it("checks one line the same way the whole project is checked", () => {
  const p = base();
  const index = new Map(p.tokens.map((t, i) => [t.id, i]));
  expect(C.clipProblems(p.tokens, index, p.sequence[1]!)).toEqual([]);
  expect(C.clipProblems(p.tokens, index, { ...p.sequence[1]!, spanStart: 99_999 })).toHaveLength(1);
});

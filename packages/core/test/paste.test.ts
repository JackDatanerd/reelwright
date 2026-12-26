import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  addPastedCues, addTranscript, applySpelling, buildExportPlan, buildTokens, commit, createHistory, deriveCaptions, emptyProject, looksLikeSrt,
  parseDocument, parseSrt, reorderClip, reviewSpelling, serializeDocument, splitClip, toSrt, undo, validateProject, type Project,
} from "../src/index";

const SRT = readFileSync(new URL("../fixtures/paste-invented.srt", import.meta.url), "utf8");
const LIMITS = { maxWords: 7, maxChars: 32, maxDurationMs: 3000, idealChars: 20 };
const exported = (p: Project) => {
  const built = buildExportPlan(p, LIMITS);
  if (!built.ok) throw new Error(built.error);
  return toSrt(built.plan.captions, (w) => [...w]);
};
const cueList = (srt: string) => parseSrt(srt).cues.map((c) => [c.start, c.end, c.words.join(" ")]);
const times = (p: Project) => p.tokens.map((t) => [t.id, t.start, t.end]);

/** Word i runs from i*400 to i*400+300 ms. */
function spoken(text: string, assetId = "a", p: Project = emptyProject()): Project {
  const words = text.split(" ").map((w, i) => ({ text: w, startMs: i * 400, endMs: i * 400 + 300 }));
  return addTranscript(p, assetId, buildTokens({ assetId, words })).project;
}
const words = (p: Project) => p.tokens.filter((t) => t.kind === "word").map((t) => t.text).join(" ");

/** Each source cue is one or more exported captions: same first start, same words, never past the cue's end. */
function withinCues(out: ReturnType<typeof cueList>, source: ReturnType<typeof cueList>) {
  let at = 0;
  for (const [start, end, text] of source as unknown as Array<[number, number, string]>) {
    expect(out[at]![0]).toBe(start);
    const words: string[] = [];
    while (at < out.length && Number(out[at]![0]) < end) {
      expect(out[at]![1]).toBeLessThanOrEqual(end);
      words.push(String(out[at++]![2]));
    }
    expect(words.join(" ").split(/\s+/)).toEqual(text.split(/\s+/));
  }
  expect(at).toBe(out.length);
}

describe("reading SRT", () => {
  it("handles a byte order mark, CRLF, markup, two-line cues, dots and missing blank lines", () => {
    const messy = "\uFEFF1\r\n00:00:01.5 --> 00:00:02.000 X1:10\r\n<i>one</i>\r\ntwo {\\an8}\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\nthree\r\n";
    expect(parseSrt(messy)).toEqual({ cues: [{ start: 1500, end: 2000, words: ["one", "two"] }, { start: 3000, end: 4000, words: ["three"] }], skipped: 0, overlapped: 0 });
  });
  it("sorts cues, moves an overlapping start and skips empty or backward cues", () => {
    const r = parseSrt("00:00:05,000 --> 00:00:06,000\nlate\n\n00:00:01,000 --> 00:00:03,000\nfirst\n\n00:00:02,000 --> 00:00:04,000\nsecond\n\n00:00:07,000 --> 00:00:07,000\nnothing\n");
    expect(r.cues.map((c) => [c.start, c.end])).toEqual([[1000, 3000], [3000, 4000], [5000, 6000]]);
    expect([r.skipped, r.overlapped]).toEqual([1, 1]);
  });
  it("tells an SRT from plain text", () => {
    expect(looksLikeSrt(SRT)).toBe(true);
    expect(looksLikeSrt("an arrow --> in a sentence")).toBe(false);
  });
});

describe("a script from SRT cues", () => {
  const built = () => addPastedCues(emptyProject(), "a", SRT, 14_000);

  it("round-trips: every cue keeps its start and words, split only where the caption rules require", () => {
    const r = built();
    expect(r.changed).toBe(true);
    expect(r.report).toEqual({ cues: 4, words: 25, skipped: 0, overlapped: 0, pastEnd: 0 });
    withinCues(cueList(exported(r.project)), cueList(SRT));
  });
  it("marks every word estimated, spreads them evenly, starts at the video's start and saves", () => {
    const { project } = built();
    const all = project.tokens.filter((t) => t.kind === "word");
    expect(all.every((t) => t.estimated === true)).toBe(true);
    expect(all.slice(0, 5).map((t) => [t.start, t.end])).toEqual([[100, 460], [460, 820], [820, 1180], [1180, 1540], [1540, 1900]]);
    expect(project.sequence[0]).toMatchObject({ assetId: "a", spanStart: 0 });
    expect(validateProject(project)).toEqual([]);
    const reread = parseDocument(JSON.parse(JSON.stringify(serializeDocument(project))));
    expect(reread.ok && reread.project).toEqual(project);
  });
  it("is one undo step that restores exactly", () => {
    const before = emptyProject();
    const h = undo(commit(createHistory(before), built().project));
    expect({ ...h.present, version: 0 }).toEqual(before);
  });
  it("shortens a cue that runs past the video and leaves out those after it", () => {
    const r = addPastedCues(emptyProject(), "a", SRT, 11_000);
    expect(r.report).toMatchObject({ cues: 3, pastEnd: 2 });
    expect(r.project.tokens.at(-1)!.end).toBe(11_000);
  });
  it("refuses, changing nothing, when it cannot be used", () => {
    const p = built().project;
    expect(addPastedCues(p, "a", SRT, 14_000)).toMatchObject({ project: p, problem: "asset_has_script" });
    expect(addPastedCues(emptyProject(), "a", "just words", 14_000).problem).toBe("no_cues");
    expect(addPastedCues(emptyProject(), "a", SRT, 50).problem).toBe("outside_video");
    expect(addPastedCues(emptyProject(), "a", `00:00:01,000 --> 00:00:02,000\n${"x".repeat(101)}`, 5000).problem).toBe("word_too_long");
  });
  it("keeps the start and words of any clean cue list", () => {
    const word = fc.constantFrom("go", "now,", "stop.", "why?", "kettle", "the", "Asante!", "extraordinarily");
    const cue = fc.record({ gap: fc.integer({ min: 0, max: 2000 }), perWord: fc.integer({ min: 1, max: 900 }), extra: fc.integer({ min: 0, max: 500 }), words: fc.array(word, { minLength: 1, maxLength: 14 }) });
    fc.assert(fc.property(fc.array(cue, { minLength: 1, maxLength: 12 }), (list) => {
      let at = 0;
      const stamp = (n: number) => `00:${String(Math.floor(n / 60_000)).padStart(2, "0")}:${String(Math.floor(n / 1000) % 60).padStart(2, "0")},${String(n % 1000).padStart(3, "0")}`;
      const srt = list.map((c) => {
        const start = at + c.gap;
        at = start + c.words.length * c.perWord + c.extra;
        return `${stamp(start)} --> ${stamp(at)}\n${c.words.join(" ")}\n`;
      }).join("\n");
      const r = addPastedCues(emptyProject(), "a", srt, at + 100);
      withinCues(cueList(exported(r.project)), cueList(srt));
    }), { numRuns: 300 });
  });
});

describe("fixing spelling from a paste", () => {
  const p = spoken("so wanjiru opened her shop in nairobi last yeer");

  it("lists spelling and style changes and never changes a time", () => {
    const r = reviewSpelling(p, "So Wanjiru opened her shop in Nairobi last year.");
    expect(r.changes.map((c) => [c.from, c.to, c.kind])).toEqual([["so", "So", "style"], ["wanjiru", "Wanjiru", "style"], ["nairobi", "Nairobi", "style"], ["yeer", "year.", "spelling"]]);
    const after = applySpelling(p, r.changes).project;
    expect(words(after)).toBe("So Wanjiru opened her shop in Nairobi last year.");
    expect(times(after)).toEqual(times(p));
    expect(after.version).toBe(p.version + 1);
    const h = undo(commit(createHistory(p), after));
    expect({ ...h.present, version: p.version }).toEqual(p);
  });
  it("applies only the ticked changes, and skips a word edited since the review", () => {
    const r = reviewSpelling(p, "So Wanjiru opened her shop in Nairobi last year.");
    expect(words(applySpelling(p, [r.changes[1]!]).project)).toBe("so Wanjiru opened her shop in nairobi last yeer");
    expect(applySpelling(p, [{ ...r.changes[1]!, from: "other" }]).changed).toBe(false);
  });
  it("reports extra and missing words instead of adding or cutting them", () => {
    const r = reviewSpelling(p, "so Wanjiru really opened shop in nairobi");
    expect(r.extra).toEqual(["really"]);
    expect(r.missing).toEqual(["her"]);
    expect(r.changes.map((c) => c.to)).toEqual(["Wanjiru"]);
  });
  it("takes part of a script, and the text of an SRT without its times", () => {
    expect(reviewSpelling(p, "Nairobi last year").changes.map((c) => c.to)).toEqual(["Nairobi", "year"]);
    const r = reviewSpelling(p, "1\n00:59:00,000 --> 00:59:01,000\nshop in Nairobi\n");
    expect(r.changes.map((c) => c.to)).toEqual(["Nairobi"]);
    expect(times(applySpelling(p, r.changes).project)).toEqual(times(p));
  });
  it("does not rewrite different words or numbers", () => {
    const r = reviewSpelling(spoken("we sold 15 red hats"), "they gave 50 big dogs");
    expect(r.changes).toEqual([]);
  });
  it("follows lines that were moved", () => {
    let q = spoken("first we boil the water then we poor the tea");
    q = splitClip(q, "clip-a", "a-w5", "b").project;
    q = reorderClip(q, "b", 0).project;
    const r = reviewSpelling(q, "Then we pour the tea. First we boil the water.");
    expect(r.missing).toEqual([]);
    expect(r.changes.map((c) => c.to)).toEqual(["Then", "pour", "tea.", "First", "water."]);
  });
  it("covers two videos", () => {
    const two = spoken("and nairoby again", "b", spoken("hello nairoby"));
    expect(reviewSpelling(two, "hello Nairobi and Nairobi again").changes).toHaveLength(2);
  });
  it("says when there is nothing to compare or too much", () => {
    expect(reviewSpelling(emptyProject(), "hello").problem).toBe("no_words");
    expect(reviewSpelling(p, " - ").problem).toBe("no_words");
    expect(reviewSpelling(p, "a ".repeat(20_001)).problem).toBe("too_long");
  });
  it("for any paste, applying every change keeps every time and the word count", () => {
    const w = fc.constantFrom("tea", "Tea,", "teas", "water", "watter", "boil", "we", "pour", "poor.");
    fc.assert(fc.property(fc.array(w, { minLength: 1, maxLength: 20 }), fc.array(w, { minLength: 1, maxLength: 20 }), (heard, pasted) => {
      const q = spoken(heard.join(" "));
      const after = applySpelling(q, reviewSpelling(q, pasted.join(" ")).changes).project;
      expect(times(after)).toEqual(times(q));
      expect(after.sequence).toEqual(q.sequence);
    }), { numRuns: 300 });
  });
  it("gives estimated words no caption hold, and measured words still get it", () => {
    expect(deriveCaptions(spoken("hi. there"))[0]!.hold).toBe(100);
    expect(deriveCaptions(addPastedCues(emptyProject(), "a", SRT, 14_000).project, LIMITS).every((c) => c.hold === 0)).toBe(true);
  });
});

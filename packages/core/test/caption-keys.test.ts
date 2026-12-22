import { describe, expect, it } from "vitest";
import { CAPTION_KEY_MESSAGE, commit, createHistory, deriveCaptions, mergeAtWord, redo, splitAtWord, undo } from "../src";
import { S, speech, texts } from "./speech";

const p0 = () => speech(S("one two three four five six"), "a");

describe("Enter and Backspace on a word", () => {
  it("Enter starts a caption on the chosen word", () => {
    const r = splitAtWord(p0(), "c1", "a-w3");
    expect(r.changed).toBe(true);
    const caps = deriveCaptions(r.project);
    expect(caps.some((c) => c.firstTokenId === "a-w3")).toBe(true);
    expect(texts(caps)).toEqual(["one two three", "four five six"]);
  });

  it("Backspace on any word of a caption joins that caption to the one before, and the pair restores", () => {
    const split = splitAtWord(p0(), "c1", "a-w3").project;
    const back = mergeAtWord(split, "c1", "a-w4");
    expect(back.changed).toBe(true);
    expect(texts(deriveCaptions(back.project))).toEqual(["one two three four five six"]);
    expect(JSON.stringify(back.project.tokens)).toBe(JSON.stringify(p0().tokens));
  });

  it("says why nothing happened, and returns the same project object", () => {
    const p = p0();
    for (const [r, note] of [
      [splitAtWord(p, "c1", null), "no_word"],
      [splitAtWord(p, "c1", "a-w0"), "clip_start"],
      [mergeAtWord(p, "c1", "a-w2"), "clip_start"],
      [splitAtWord(p, "c1", "no-such-word"), "not_shown"],
    ] as const) {
      expect(r.changed).toBe(false);
      expect(r.note).toBe(note);
      expect(r.project).toBe(p);
      expect(CAPTION_KEY_MESSAGE[note]).toBeTruthy();
    }
    const split = splitAtWord(p, "c1", "a-w3").project;
    const again = splitAtWord(split, "c1", "a-w3");
    expect(again).toMatchObject({ changed: false, note: "already_starts" });
    expect(again.project).toBe(split);
  });

  it("goes through undo and redo", () => {
    let h = createHistory(p0());
    h = commit(h, splitAtWord(h.present, "c1", "a-w3").project);
    expect(deriveCaptions(h.present)).toHaveLength(2);
    h = undo(h);
    expect(deriveCaptions(h.present)).toHaveLength(1);
    h = redo(h);
    expect(deriveCaptions(h.present)).toHaveLength(2);
  });
});

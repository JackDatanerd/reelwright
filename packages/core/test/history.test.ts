import { describe, expect, it } from "vitest";
import { canRedo, canUndo, commit, createHistory, editWordText, redo, splitCaption, undo } from "../src";
import { S, speech } from "./speech";

describe("undo / redo", () => {
  it("restores content, redoes it, and never lets version go backwards", () => {
    const p0 = speech(S("one two three"));
    let h = createHistory(p0);
    h = commit(h, splitCaption(h.present, "c1", "a-w2").project);
    h = commit(h, editWordText(h.present, "a-w0", "uno").project);
    const final = h.present;

    h = undo(h);
    expect(h.present.tokens.find((t) => t.id === "a-w0")!.text).toBe("one");
    expect(h.present.version).toBeGreaterThan(final.version);
    h = undo(h);
    expect({ ...h.present, version: 0 }).toEqual({ ...p0, version: 0 });
    expect(canUndo(h)).toBe(false);
    expect(undo(h)).toBe(h);

    h = redo(redo(h));
    expect({ ...h.present, version: 0 }).toEqual({ ...final, version: 0 });
    expect(canRedo(h)).toBe(false);
    expect(redo(h)).toBe(h);
  });

  it("a no-op edit adds no history entry, and a new edit clears redo", () => {
    const p0 = speech(S("one two three"));
    let h = createHistory(p0);
    const noop = splitCaption(h.present, "c1", "a-w0"); // first word: nothing to do
    expect(noop.changed).toBe(false);
    expect(commit(h, noop.project)).toBe(h);

    h = commit(h, splitCaption(h.present, "c1", "a-w2").project);
    h = undo(h);
    expect(canRedo(h)).toBe(true);
    h = commit(h, editWordText(h.present, "a-w1", "dos").project);
    expect(canRedo(h)).toBe(false);
  });

  it("keeps at most `limit` undo steps", () => {
    let h = createHistory(speech(S("a b c d")), 2);
    for (const t of ["x", "y", "z"]) h = commit(h, editWordText(h.present, "a-w0", t).project);
    expect(h.past).toHaveLength(2);
  });
});
